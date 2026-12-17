import { useEffect, useRef, useState } from 'react'
import type { CacheInventory, CacheTransfer, RecoveryAction, RecoveryRequest, RecoveryUpdate } from './cacheRecovery'
import type { CachePhase } from './storage'
import type { Manifest } from './protocol'

const journalKey = 'axforge-cache-recovery-v1'
type Journal = {
  status: 'running' | 'done' | 'stopped' | 'error'
  at: number
  detail?: string
  transfer?: CacheTransfer
  files?: RecoveryRequest['previousFiles']
}
const phaseLabels: Record<CachePhase, string> = {
  scan: 'OPFS 調査',
  network: '通信待機',
  hash: 'ハッシュ・形式検証',
  write: 'ファイル書き込み',
}
const heartbeatInterval = 1000
const heartbeatTimeout = 30_000

function readJournal(): Journal | undefined {
  try {
    const raw = localStorage.getItem(journalKey)
    return raw ? JSON.parse(raw) as Journal : undefined
  } catch { return undefined }
}

function errorLabel(detail: string) {
  if (/QuotaExceededError/.test(detail)) return 'OPFS 容量不足'
  if (/HTTP \d{3}/.test(detail)) return '配布元からの取得失敗'
  if (/公式ハッシュ/.test(detail)) return 'ファイル完全性の検証失敗'
  if (/Content-Range|再開位置/.test(detail)) return 'Range 応答の検証失敗'
  if (/サイズが一致|配布サイズを超え/.test(detail)) return 'ファイルサイズ不一致'
  if (/NetworkError|Failed to fetch|fetch failed|Load failed|network|disconnected/i.test(detail)) return '通信エラー（切断・通信制限の詳細は未確認）'
  return 'キャッシュ処理エラー'
}

const percent = (value: number, total: number) => Math.min(100, Math.floor(100 * value / Math.max(1, total)))
const bytes = (size: number) => `${size.toLocaleString()} B`

export default function CacheRecoveryPanel({ disabled, onRunning, onRepaired }: {
  disabled: boolean
  onRunning: (running: boolean) => void
  onRepaired: (manifest: Manifest) => void
}) {
  const [previous] = useState(readJournal)
  const [reloaded] = useState(() =>
    (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload')
  const [journal, setJournal] = useState<Journal>()
  const [inventory, setInventory] = useState<CacheInventory>()
  const [transfer, setTransfer] = useState<CacheTransfer>()
  const [action, setAction] = useState<RecoveryAction>()
  const [stopping, setStopping] = useState(false)
  const active = useRef<Worker | null>(null)
  const [scanError, setScanError] = useState<string>()
  const [phase, setPhase] = useState<CachePhase>('scan')
  const stopActive = useRef<() => void>(undefined)
  const disposeActive = useRef<() => void>(undefined)
  const handlers = useRef({ onRunning, onRepaired })
  useEffect(() => { handlers.current = { onRunning, onRepaired } }, [onRunning, onRepaired])

  function run(next: RecoveryAction, previousFiles?: RecoveryRequest['previousFiles'], keepRunning = next !== 'local') {
    if (active.current) return
    let latest: CacheTransfer | undefined
    let files = previousFiles
    let lastSaved = 0
    let heartbeatTimer: number | undefined
    let stopTimer: number | undefined
    let stopRequested = false
    const note = (status: Journal['status'], detail?: string) => {
      const value = { status, at: Date.now(), detail, transfer: latest, files }
      setJournal(value)
      if (status === 'running' && value.at - lastSaved < 1000) return
      try {
        localStorage.setItem(journalKey, JSON.stringify(value))
        lastSaved = value.at
      } catch { /* The current result remains visible if localStorage is unavailable. */ }
    }
    setAction(next)
    setScanError(undefined)
    setPhase('scan')
    setInventory(undefined)
    setTransfer(undefined)
    const reportResult = next !== 'local'
    if (reportResult) note('running')
    const dispose = () => {
      window.clearInterval(heartbeatTimer)
      window.clearTimeout(stopTimer)
      document.removeEventListener('visibilitychange', resetHeartbeat)
      active.current?.terminate()
      active.current = null
      disposeActive.current = undefined
      stopActive.current = undefined
    }
    let lastTick = performance.now()
    let lastResponse = lastTick
    let lastPhase: CachePhase = 'scan'
    const resetHeartbeat = () => { lastResponse = performance.now() }
    const finish = (rescan = false) => {
      dispose()
      setStopping(false)
      if (rescan && next !== 'local') {
        run('local', files, keepRunning)
      } else {
        setAction(undefined)
        if (keepRunning) handlers.current.onRunning(false)
      }
    }
    const failed = (detail: string) => {
      if (reportResult) note(stopRequested ? 'stopped' : 'error', detail)
      else setScanError('OPFS の保存状態を確認できませんでした。' + detail)
      setInventory(undefined)
      finish(true)
    }
    disposeActive.current = () => {
      dispose()
      if (keepRunning) handlers.current.onRunning(false)
    }
    try {
      const instance = new Worker(new URL('./cacheRecovery.worker.ts', import.meta.url), { type: 'module' })
      active.current = instance
      if (next !== 'local') handlers.current.onRunning(true)
      instance.onerror = event => {
        event.preventDefault()
        if (active.current === instance) failed('キャッシュ Worker 異常終了。原因未確認。' + event.message)
      }
      instance.onmessageerror = () => {
        if (active.current === instance) failed('キャッシュ Worker の応答を読み取れませんでした。')
      }
      instance.onmessage = ({ data }: MessageEvent<RecoveryUpdate>) => {
        if (active.current !== instance) return
        resetHeartbeat()
        switch (data.type) {
          case 'heartbeat':
            lastPhase = data.phase
            setPhase(data.phase)
            break
          case 'inventory':
            files = data.value.files.map(({ path, expected }) => ({ path, expected }))
            setInventory(data.value)
            break
          case 'transfer':
            latest = data.value
            setTransfer(latest)
            note('running')
            break
          case 'done':
            if (reportResult) note('done', data.manifest ? '必須ファイルの検証と manifest の復旧が完了しました。' : 'キャッシュ調査が完了しました。')
            finish()
            if (data.manifest) handlers.current.onRepaired(data.manifest)
            break
          case 'stopped':
            if (reportResult) note('stopped', 'ユーザー操作でキャッシュ処理を中断しました。')
            else setScanError('OPFS の調査を中断しました。')
            setInventory(undefined)
            finish(true)
            break
          case 'error':
            failed(errorLabel(data.detail) + ' · ' + data.detail)
            break
        }
      }
      document.addEventListener('visibilitychange', resetHeartbeat)
      heartbeatTimer = window.setInterval(() => {
        const now = performance.now()
        // Suspension or main-thread throttling does not demonstrate that the Worker is stuck.
        if (document.hidden || now - lastTick > heartbeatInterval * 3) resetHeartbeat()
        lastTick = now
        if (now - lastResponse >= heartbeatTimeout) {
          failed('キャッシュ Worker 無応答のため終了しました。最後の応答で確認した処理 · ' + phaseLabels[lastPhase])
          return
        }
        instance.postMessage('ping')
      }, heartbeatInterval)
      stopActive.current = () => {
        if (stopRequested) return
        stopRequested = true
        setStopping(true)
        instance.postMessage('stop')
        stopTimer = window.setTimeout(() => {
          if (active.current === instance) failed('中断への応答がなく、キャッシュ Worker を終了しました。')
        }, 3000)
      }
      instance.postMessage({ action: next, previousFiles, waitForRelease: next === 'local' && keepRunning } satisfies RecoveryRequest)
    } catch (error) {
      failed('キャッシュ Worker を起動できません。' + String(error))
    }
  }

  useEffect(() => {
    const oldTransfer = previous?.transfer
    run('local', previous?.files ?? (oldTransfer ? [{ path: oldTransfer.path, expected: oldTransfer.total }] : undefined))
    return () => { disposeActive.current?.() }
  }, [])

  const entries = inventory?.files ?? []
  const measured = entries.filter(entry => entry.expected !== undefined)
  const verified = entries.filter(entry => entry.verified).length
  const incomplete = entries.filter(entry => !entry.saved || !inventory?.storageOnly && !entry.verified && entry.expected !== undefined).length
  const required = entries.length && measured.length === entries.length ? measured.reduce((sum, entry) => sum + entry.expected!, 0) : undefined
  const saved = entries.reduce((sum, entry) => sum + entry.saved + entry.partial, 0)
  const current = action === 'repair' ? transfer : undefined
  const completed = measured.reduce((sum, entry) =>
    sum + (entry.verified ? entry.expected! : Math.min(entry.partial, entry.expected! - 1)), 0)
  const resume = Math.max(0, ...entries.filter(entry => !entry.verified && (entry.expected === undefined || entry.partial < entry.expected)).map(entry => entry.partial))
  const progressTotal = inventory?.storageOnly ? undefined : required
  return <section className="download-progress grid min-w-0 gap-2" aria-label="固定モデルキャッシュ復旧">
    <strong>固定モデルキャッシュ復旧</strong>
    <div role="status" className="grid gap-1">
      <span>必須 {inventory ? entries.length : '未確認'} 件 · サイズ・形式確認 {measured.length && !inventory?.storageOnly ? verified : '未確認'} 件 · 不足・不完全 {incomplete}{inventory?.storageOnly || measured.length !== entries.length ? ' 件以上（残りは未確認）' : ' 件'}</span>
      <span>公式ハッシュ一致 {entries.filter(entry => entry.integrity === 'verified').length} 件 · 不一致 {entries.filter(entry => entry.integrity === 'mismatch').length} 件 · 完全性未確認 {inventory ? entries.filter(entry => entry.integrity === 'unknown').length : '—'} 件</span>
      <span>保存済み容量（直近の調査） {inventory ? bytes(saved) : '未確認'} · 必要総容量 {required === undefined ? '未確認' : bytes(required)}</span>
      <span>manifest {inventory?.manifest === 'present' ? '固定リビジョンの記録あり' : inventory?.manifest === 'other' ? '別リビジョン' : inventory?.manifest === 'missing' ? '欠落' : inventory?.manifest === 'invalid' ? '破損・形式不正' : inventory?.manifest === 'inconsistent' ? '実ファイルまたは必須一覧と不整合' : '未確認'}</span>
      {action && <span>処理状況 {stopping ? '中断を待機中' : phaseLabels[phase]}</span>}
      {current && <span className="break-all">取得中 {current.path} · {bytes(current.loaded)} / {bytes(current.total)} · {percent(current.loaded, current.total)}%</span>}
      {current && <progress aria-label="ファイル取得進捗" max={current.total} value={current.loaded} />}
      {current && <span>取得開始位置 {bytes(current.resumeAt)}</span>}
      <span>再開位置 {inventory ? bytes(resume) : '未確認'}{resume > 0 ? '（直近の OPFS 調査で確認した最長の途中位置）' : ''}</span>
      <span>全体進捗 {current ? percent(current.completed + current.loaded, current.required) + '%' : progressTotal === undefined ? '未確認' : percent(completed, progressTotal) + '%'}</span>
      <progress aria-label="キャッシュ復旧の全体進捗" max={current?.required ?? progressTotal ?? 1} value={current ? current.completed + current.loaded : progressTotal === undefined ? undefined : completed} />
    </div>
    <div className="diagnostic-actions">
      <button disabled={disabled || !!action} onClick={() => run('inspect')}>2. 公式サイズとキャッシュを調査</button>
      <button disabled={disabled || !!action} onClick={() => run('repair')}>3. 不足分を復旧 / 再開</button>
      {action && <button disabled={stopping} onClick={() => stopActive.current?.()}>{action === 'repair' ? '取得を中断' : '調査を中断'}</button>}
    </div>
    {scanError && <p role="status">{scanError}</p>}
    {journal?.detail && <p role={journal.status === 'error' ? 'alert' : 'status'}>{journal.detail}</p>}
    {journal?.status !== 'running' && journal?.transfer && <p className="break-all">最後に受信した取得進捗 {journal.transfer.path} · {bytes(journal.transfer.loaded)} / {bytes(journal.transfer.total)}</p>}
    {previous && <details>
      <summary>前回のキャッシュ復旧記録</summary>
      <p>{new Date(previous.at).toLocaleString()} · {previous.status === 'running' ? (reloaded ? 'ページ再読み込みを検出。前回の完了記録なし' : '前回の完了記録なし（原因未確認）') : previous.detail}</p>
      {previous.transfer && <p className="break-all">最後に受信した取得進捗 {previous.transfer.path} · {bytes(previous.transfer.loaded)} / {bytes(previous.transfer.total)}</p>}
    </details>}
    {inventory && <details>
      <summary>必須ファイルの内訳</summary>
      <ul>{entries.map(entry => <li key={entry.path} className="break-all">
        {entry.path} · {entry.verified ? '検証済み' : !entry.saved || !inventory.storageOnly && entry.expected !== undefined ? '不足・不完全' : '未確認'}
        {' · '}{bytes(entry.saved)} / {entry.expected === undefined ? '公式サイズ未確認' : bytes(entry.expected)}
        {entry.partial > 0 && ' · 途中 ' + bytes(entry.partial)}
        {' · '}{entry.integrity === 'verified' ? '公式ハッシュ一致' : entry.integrity === 'mismatch' ? '完全性検証失敗' : '完全性未確認'}
      </li>)}</ul>
    </details>}
  </section>
}
