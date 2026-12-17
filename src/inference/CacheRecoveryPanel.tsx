import { useEffect, useRef, useState } from 'react'
import type { CacheInventory, CacheTransfer, RecoveryAction, RecoveryUpdate } from './cacheRecovery'
import type { Manifest } from './protocol'

const journalKey = 'axforge-cache-recovery-v1'
type Journal = { status: 'running' | 'done' | 'stopped' | 'error'; at: number; detail?: string; transfer?: CacheTransfer }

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
  const timer = useRef<number | undefined>(undefined)
  const handlers = useRef({ onRunning, onRepaired })
  useEffect(() => { handlers.current = { onRunning, onRepaired } }, [onRunning, onRepaired])

  function run(next: RecoveryAction) {
    if (active.current) return
    let latest: CacheTransfer | undefined
    let lastSaved = 0
    const note = (status: Journal['status'], detail?: string) => {
      const value = { status, at: Date.now(), detail, transfer: latest }
      setJournal(value)
      if (status === 'running' && value.at - lastSaved < 1000) return
      try {
        localStorage.setItem(journalKey, JSON.stringify(value))
        lastSaved = value.at
      } catch { /* The current result remains visible if localStorage is unavailable. */ }
    }
    setAction(next)
    setTransfer(undefined)
    if (next !== 'local') {
      handlers.current.onRunning(true)
      note('running')
    }
    const finish = () => {
      window.clearTimeout(timer.current)
      active.current?.terminate()
      active.current = null
      setAction(undefined)
      setStopping(false)
      if (next !== 'local') handlers.current.onRunning(false)
    }
    try {
      const instance = new Worker(new URL('./cacheRecovery.worker.ts', import.meta.url), { type: 'module' })
      active.current = instance
      const workerFailed = (detail: string) => {
        note('error', 'キャッシュ Worker 異常終了。原因未確認。' + detail)
        finish()
      }
      instance.onerror = event => {
        event.preventDefault()
        if (active.current === instance) workerFailed(event.message)
      }
      instance.onmessageerror = () => {
        if (active.current === instance) workerFailed('応答を読み取れませんでした。')
      }
      instance.onmessage = ({ data }: MessageEvent<RecoveryUpdate>) => {
        if (active.current !== instance) return
        switch (data.type) {
          case 'inventory': setInventory(data.value); break
          case 'transfer':
            latest = data.value
            setTransfer(latest)
            note('running')
            break
          case 'done':
            if (next !== 'local') note('done', data.manifest ? '必須ファイルの検証と manifest の復旧が完了しました。' : 'キャッシュ調査が完了しました。')
            finish()
            if (data.manifest) handlers.current.onRepaired(data.manifest)
            break
          case 'stopped': note('stopped', 'ユーザー操作で取得を中断しました。'); finish(); break
          case 'error': note('error', errorLabel(data.detail) + ' · ' + data.detail); finish(); break
        }
      }
      instance.postMessage(next)
    } catch (error) {
      note('error', 'キャッシュ Worker を起動できません。' + String(error))
      finish()
    }
  }

  useEffect(() => {
    run('local')
    return () => {
      window.clearTimeout(timer.current)
      active.current?.terminate()
      active.current = null
    }
  }, [])

  function stop() {
    const instance = active.current
    if (!instance || stopping) return
    setStopping(true)
    instance.postMessage('stop')
    timer.current = window.setTimeout(() => {
      if (active.current !== instance) return
      instance.terminate()
      active.current = null
      setAction(undefined)
      setStopping(false)
      handlers.current.onRunning(false)
      const value: Journal = { status: 'stopped', at: Date.now(), detail: '中断への応答がなく、キャッシュ Worker を終了しました。', transfer }
      setJournal(value)
      try { localStorage.setItem(journalKey, JSON.stringify(value)) } catch { /* Current result remains visible. */ }
    }, 3000)
  }

  const entries = inventory?.files ?? []
  const measured = entries.filter(entry => entry.expected !== undefined)
  const verified = entries.filter(entry => entry.verified).length
  const incomplete = entries.filter(entry => !entry.verified && (entry.expected !== undefined || !entry.saved)).length
  const required = entries.length && measured.length === entries.length ? measured.reduce((sum, entry) => sum + entry.expected!, 0) : undefined
  const saved = entries.reduce((sum, entry) => sum + entry.saved + entry.partial, 0)
  const current = action === 'repair' ? transfer : undefined
  const completed = measured.reduce((sum, entry) =>
    sum + (entry.verified ? entry.expected! : Math.min(entry.partial, entry.expected! - 1)), 0)
  const resume = current?.resumeAt ?? Math.max(0, ...entries.filter(entry => !entry.verified).map(entry => entry.partial))
  return <section className="download-progress grid min-w-0 gap-2" aria-label="固定モデルキャッシュ復旧">
    <strong>固定モデルキャッシュ復旧</strong>
    <div role="status" className="grid gap-1">
      <span>必須 {inventory ? entries.length : '未確認'} 件 · サイズ・形式確認 {measured.length ? verified : '未確認'} 件 · 不足・不完全 {incomplete}{measured.length !== entries.length ? ' 件以上（残りは未確認）' : ' 件'}</span>
      <span>公式ハッシュ一致 {entries.filter(entry => entry.integrity === 'verified').length} 件 · 不一致 {entries.filter(entry => entry.integrity === 'mismatch').length} 件 · 完全性未確認 {inventory ? entries.filter(entry => entry.integrity === 'unknown').length : '—'} 件</span>
      <span>保存済み容量（直近の調査） {inventory ? bytes(saved) : '未確認'} · 必要総容量 {required === undefined ? '未確認' : bytes(required)}</span>
      <span>manifest {inventory?.manifest === 'present' ? '固定リビジョンの記録あり' : inventory?.manifest === 'other' ? '別リビジョン' : inventory?.manifest === 'missing' ? '欠落' : inventory?.manifest === 'invalid' ? '破損・形式不正' : inventory?.manifest === 'inconsistent' ? '実ファイルまたは必須一覧と不整合' : '未確認'}</span>
      {current && <span className="break-all">取得中 {current.path} · {bytes(current.loaded)} / {bytes(current.total)} · {percent(current.loaded, current.total)}%</span>}
      {current && <progress aria-label="ファイル取得進捗" max={current.total} value={current.loaded} />}
      <span>再開位置 {inventory || current ? bytes(resume) : '未確認'}{!current && resume > 0 ? '（保存済みの最長位置）' : ''}</span>
      <span>全体進捗 {current ? percent(current.completed + current.loaded, current.required) + '%' : required === undefined ? '未確認' : percent(completed, required) + '%'}</span>
      <progress aria-label="キャッシュ復旧の全体進捗" max={current?.required ?? required ?? 1} value={current ? current.completed + current.loaded : required === undefined ? undefined : completed} />
    </div>
    <div className="diagnostic-actions">
      <button disabled={disabled || !!action} onClick={() => run('inspect')}>公式サイズとキャッシュを調査</button>
      <button disabled={disabled || !!action} onClick={() => run('repair')}>不足分を復旧 / 再開</button>
      {action === 'repair' && <button disabled={stopping} onClick={stop}>取得を中断</button>}
    </div>
    {journal?.detail && <p role={journal.status === 'error' ? 'alert' : 'status'}>{journal.detail}</p>}
    {previous && <details>
      <summary>前回のキャッシュ復旧記録</summary>
      <p>{new Date(previous.at).toLocaleString()} · {previous.status === 'running' ? (reloaded ? 'ページ再読み込みを検出。前回の完了記録なし' : '前回の完了記録なし（原因未確認）') : previous.detail}</p>
      {previous.transfer && <p className="break-all">{previous.transfer.path} · {bytes(previous.transfer.loaded)} / {bytes(previous.transfer.total)}</p>}
    </details>}
    {inventory && <details>
      <summary>必須ファイルの内訳</summary>
      <ul>{entries.map(entry => <li key={entry.path} className="break-all">
        {entry.path} · {entry.verified ? '検証済み' : !entry.saved || entry.expected !== undefined ? '不足・不完全' : '未確認'}
        {' · '}{bytes(entry.saved)} / {entry.expected === undefined ? '公式サイズ未確認' : bytes(entry.expected)}
        {entry.partial > 0 && ' · 途中 ' + bytes(entry.partial)}
        {' · '}{entry.integrity === 'verified' ? '公式ハッシュ一致' : entry.integrity === 'mismatch' ? '完全性検証失敗' : '完全性未確認'}
      </li>)}</ul>
    </details>}
  </section>
}
