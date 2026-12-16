import { useEffect, useRef, useState } from 'react'
import {
  currentEntry, diagnosticLock, fullChecks, instrumentationRevision, journalKey, lowChecks, readJournal, recoverJournal, saveJournal,
  type Check, type Entry, type Journal, type Outcome,
} from './autoDiagnosticLog'
import { buildId, modelId } from './protocol'
import { runAutoDiagnostic } from './runAutoDiagnostic'

const names: Record<Check, string> = {
  webgpu: 'WebGPU', 'gpu-limits': 'GPU バッファ上限', 'gpu-allocation': '小型 GPU バッファの確保',
  'tensor-range': '外部テンソル範囲', wasm: 'WASM', jspi: 'JSPI', asyncify: 'Asyncify', opfs: 'OPFS',
  config: 'モデル設定', tokenizer: 'トークナイザー', onnx: 'ONNX（小型 Add / WebGPU 指定）',
  '4b-standard': '実 4B 初期化（標準）', '4b-ultra': '実 4B 初期化（超低メモリ）',
}
const outcomes: Record<Outcome, string> = {
  success: '成功', failed: '失敗', timeout: 'タイムアウト', interrupted: '中断',
  missing: '完了記録なし（原因不明）', unmeasurable: '計測不能',
}
const date = (time: number) => new Date(time).toISOString()

export default function AutoDiagnostics({ running, onRunning }: { running: boolean; onRunning: (running: boolean) => void }) {
  const [journal, setJournal] = useState<Journal>({ version: 1, entries: [] })
  const [status, setStatus] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [copyText, setCopyText] = useState('')
  const [canRun, setCanRun] = useState(false)
  const [remoteRunning, setRemoteRunning] = useState(false)
  const controller = useRef<AbortController | null>(null)

  useEffect(() => {
    let disposed = false
    async function refresh() {
      if (controller.current) return
      try {
        const snapshot = navigator.locks
          ? await navigator.locks.request(diagnosticLock, { ifAvailable: true }, (lock) => ({
            journal: lock ? recoverJournal(readJournal()) : readJournal(), locked: !lock,
          }))
          : { journal: recoverJournal(readJournal()), locked: false }
        if (disposed || controller.current) return
        setJournal(snapshot.journal)
        if (!snapshot.locked && navigator.locks) setStatus((current) => current === '別のタブで自動診断を実行中です。' ? '' : current)
        setRemoteRunning(snapshot.locked)
        setCanRun(Boolean(navigator.locks))
        if (!navigator.locks) setStatus('Web Locks を利用できないため、自動診断を開始できません。')
      } catch (error) {
        if (!disposed) {
          setCanRun(false)
          setStatus(`診断記録を読み取れません。 ${String(error)}`)
        }
      }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === journalKey || event.key === null) void refresh()
    }
    void refresh()
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', refresh)
    // A second tab may observe the last write before the running tab releases its lock.
    const poll = remoteRunning ? window.setInterval(refresh, 2_000) : undefined
    return () => {
      disposed = true
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', refresh)
      window.clearInterval(poll)
    }
  }, [remoteRunning])

  useEffect(() => () => controller.current?.abort(), [])

  async function start(selection: readonly Check[], restart = false) {
    if (controller.current || !navigator.locks) return
    setStatus('')
    setCopyStatus('')
    setCopyText('')
    const abort = new AbortController()
    controller.current = abort
    onRunning(true)
    try {
      await navigator.locks.request(diagnosticLock, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          setRemoteRunning(true)
          setStatus('別のタブで自動診断を実行中です。')
          return
        }
        let snapshot = recoverJournal(readJournal())
        if (restart) snapshot = { ...snapshot, entries: snapshot.entries.filter((entry) => !(lowChecks as readonly Check[]).includes(entry.check)) }
        const pending = selection.filter((check) => !currentEntry(snapshot, check))
        function persist() {
          saveJournal(snapshot)
          setJournal(snapshot)
        }
        for (const check of pending) {
          if (abort.signal.aborted) break
          const startTime = performance.now()
          let entry: Entry = { check, instrumentation: instrumentationRevision, build: buildId, startedAt: Date.now(), samples: [], elapsedMs: 0 }
          function update(changes: Partial<Entry>) {
            entry = { ...entry, ...changes, elapsedMs: Math.round(performance.now() - startTime) }
            snapshot = { ...snapshot, entries: [...snapshot.entries.slice(0, -1), entry] }
            persist()
          }
          snapshot = { ...snapshot, entries: [...snapshot.entries, entry] }
          persist()
          function record(stage: string, values?: Record<string, unknown>) {
            const replaceable = stage === 'ONNX 初期化の詳細計測' || stage === '外部重みの読み込み'
            const samples = replaceable ? entry.samples.filter((sample) => sample.stage !== stage) : entry.samples
            update({ samples: [...samples, { at: Date.now(), stage, values }] })
          }
          record('Worker 起動要求')
          const result = await runAutoDiagnostic(check, abort.signal,
            ({ stage, values }) => record(stage, values), () => update({}))
          update({
            outcome: result.outcome, finishedAt: Date.now(), detail: result.detail,
            ...(result.values && { samples: [...entry.samples, { at: Date.now(), stage: '結果', values: result.values }] }),
          })
        }
      })
    } catch (error) {
      setStatus(`自動診断を停止しました。 ${String(error)}`)
      try {
        setJournal(recoverJournal(readJournal()))
      } catch {
        setCanRun(false)
      }
    } finally {
      controller.current = null
      onRunning(false)
    }
  }

  const completed = lowChecks.filter((check) => currentEntry(journal, check)?.outcome).length
  const lastStarted = journal.entries.at(-1)
  const lastFinished = journal.entries.findLast((entry) => entry.finishedAt !== undefined)
  const disabled = running || remoteRunning || !canRun

  async function copy() {
    const report = JSON.stringify({
      model: modelId, userAgent: navigator.userAgent, ramUsage: '計測不能',
      lastStarted: lastStarted?.check ?? null, lastFinished: lastFinished?.check ?? null, ...journal,
    }, null, 2)
    try {
      await navigator.clipboard.writeText(report)
      setCopyStatus('自動診断結果をコピーしました。')
    } catch {
      setCopyText(report)
      setCopyStatus('自動診断結果を選択してコピーしてください。')
    }
  }

  return (
    <section className="grid gap-3" aria-label="自動診断モード">
      <p>低負荷の検査から順に実行します。実 4B の初期化は、低負荷検査の後で設定ごとに開始できます。</p>
      <details>
        <summary>詳細計測の値の読み方</summary>
        <ul>
          <li>measured は実行境界の時刻や実際に読み出したバイト数です。</li>
          <li>api は公開 API の戻り値、上限値、割り当てや転送の要求値です。</li>
          <li>GPU の同時バッファ量は、作成要求から観測済みの destroy を差し引いた推定値です。</li>
          <li>unavailable は WASM 内部の各工程など、今回の計測境界で観測できない項目です。</li>
        </ul>
      </details>
      <div className="diagnostic-actions">
        {completed < lowChecks.length && <button disabled={disabled} onClick={() => void start(lowChecks)}>
          {completed > 0 ? '未実行の低負荷検査を再開' : '低負荷検査を開始'}
        </button>}
        {completed === lowChecks.length && <button disabled={disabled} onClick={() => void start(lowChecks, true)}>
          低負荷検査を新規実行
        </button>}
        {fullChecks.map((check) => <button key={check}
          disabled={disabled || completed !== lowChecks.length || Boolean(currentEntry(journal, check))}
          onClick={() => void start([check])}>{names[check]}を開始</button>)}
        {running && <button onClick={() => controller.current?.abort()}>自動診断を中断</button>}
        <button disabled={!journal.entries.length} onClick={() => void copy()}>自動診断結果をコピー</button>
      </div>
      <p role="status">低負荷検査の記録 {completed} / {lowChecks.length}
        {running && lastStarted && !lastStarted.outcome && ` · 実行中 ${names[lastStarted.check]} · ${lastStarted.samples.at(-1)?.stage ?? 'Worker 起動前'} · ${Math.floor(lastStarted.elapsedMs / 1000)} 秒`}
        {remoteRunning && ' · 別のタブで実行中'}
      </p>
      <progress aria-label="低負荷検査の進捗" max={lowChecks.length} value={completed} />
      {status && <p role="alert">{status}</p>}
      {copyStatus && <p role="status">{copyStatus}</p>}
      {copyText && <textarea aria-label="コピー用の自動診断結果" readOnly rows={6} value={copyText} />}
      <dl className="diagnostic-values">
        <div><dt>最後に開始した検査</dt><dd>{lastStarted ? `${names[lastStarted.check]} · ${date(lastStarted.startedAt)}` : '未記録'}</dd></div>
        <div><dt>最後に完了を記録した検査</dt><dd>{lastFinished?.finishedAt === undefined ? '未記録' : `${names[lastFinished.check]} · ${date(lastFinished.finishedAt)}`}</dd></div>
        <div><dt>RAM 使用量</dt><dd>計測不能</dd></div>
      </dl>
      {[...lowChecks, ...fullChecks].map((check) => {
        const current = currentEntry(journal, check)
        const previous = journal.entries.findLast((item) => item.check === check && item.instrumentation !== instrumentationRevision)
        const entry = current ?? previous
        const lastSample = entry?.samples.at(-1)
        return (
          <details key={check}>
            <summary>{names[check]} · {entry?.outcome ? outcomes[entry.outcome] : entry ? '実行中' : '未実行'}{!current && previous && '（旧診断）'}</summary>
            {entry && <p>最終計測 {entry.elapsedMs} ms · {lastSample?.stage ?? 'Worker 起動前'} {entry.detail}</p>}
            {entry?.samples.map(({ at, stage, values }, index) => (
              <p key={index}>{date(at)} · {stage}{values && <> <code className="break-all">{JSON.stringify(values)}</code></>}</p>
            ))}
          </details>
        )
      })}
    </section>
  )
}
