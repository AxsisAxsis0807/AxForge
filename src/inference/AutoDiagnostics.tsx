import { useEffect, useRef, useState } from 'react'
import {
  currentEntry, diagnosticLock, fullChecks, instrumentationRevision, journalArchiveKey, journalKey, lowChecks, nextRound, readJournal, recoverJournal, saveJournal, smallChecks,
  type Check, type Entry, type FullCheck, type Journal, type LowCheck, type Outcome,
} from './autoDiagnosticLog'
import { comparisonModes, type SmallCheck } from './comparisonModes'
import { comparisonReport } from './comparisonReport'
import { ComparisonResults } from './ComparisonResults'
import { buildId, modelId } from './protocol'
import { runAutoDiagnostic } from './runAutoDiagnostic'

const lowNames: Record<LowCheck, string> = {
  webgpu: 'WebGPU', 'gpu-limits': 'GPU バッファ上限', 'gpu-allocation': '小型 GPU バッファの確保',
  'tensor-range': '外部テンソル範囲', wasm: 'WASM', jspi: 'JSPI', asyncify: 'Asyncify', opfs: 'OPFS',
  config: 'モデル設定', tokenizer: 'トークナイザー', onnx: 'ONNX（小型 Add / WebGPU 指定）',
}
function checkName(check: Check) {
  const mode = comparisonModes.find((item) => item.full === check || item.small === check)
  return mode ? `${mode.full === check ? '実 4B' : '小型'} ${mode.id} · ${mode.label}` : lowNames[check as LowCheck]
}

const outcomes: Record<Outcome, string> = {
  success: '成功', failed: '失敗', timeout: 'タイムアウト', interrupted: '中断',
  missing: '完了記録なし（原因不明）', unmeasurable: '計測不能',
}
const date = (time: number) => new Date(time).toISOString()

export default function AutoDiagnostics({ running, onRunning }: { running: boolean; onRunning: (running: boolean) => void }) {
  const [journal, setJournal] = useState<Journal>({ version: 1, entries: [] })
  const [selected, setSelected] = useState<SmallCheck[]>(smallChecks)
  const [retry, setRetry] = useState<FullCheck[]>([])
  const [status, setStatus] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [copyText, setCopyText] = useState('')
  const [canRun, setCanRun] = useState(false)
  const [remoteRunning, setRemoteRunning] = useState(false)
  const hydrated = useRef(false)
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
        if (!hydrated.current && !snapshot.locked) {
          hydrated.current = true
          if (snapshot.journal.selectedSmall) setSelected(snapshot.journal.selectedSmall)
        }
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
      if (event.key === journalKey || event.key === journalArchiveKey || event.key === null) void refresh()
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
    setRetry([])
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
        const fullMode = comparisonModes.find((mode) => selection.includes(mode.full))
        if (fullMode && (!currentEntry(snapshot, fullMode.small)?.outcome ||
          (snapshot.priorMissing?.includes(fullMode.full) && !retry.includes(fullMode.full)))) {
          setStatus('先に今回の小型検査を実行し、完了記録なしの設定では再試行を個別に確認してください。')
          return
        }
        if (!fullMode) {
          snapshot = { ...(restart ? nextRound(snapshot) : snapshot), selectedSmall: smallChecks.filter((check) => selection.includes(check)) }
          saveJournal(snapshot, restart)
          setJournal(snapshot)
        }
        const pending = selection.filter((check) => !currentEntry(snapshot, check))
        function persist() {
          saveJournal(snapshot)
          setJournal(snapshot)
        }
        for (const check of pending) {
          if (abort.signal.aborted) break
          const startTime = performance.now()
          let entry: Entry = { check, instrumentation: instrumentationRevision, round: snapshot.round ?? 1, build: buildId, startedAt: Date.now(), samples: [], elapsedMs: 0 }
          function update(changes: Partial<Entry>) {
            entry = { ...entry, ...changes, elapsedMs: Math.round(performance.now() - startTime) }
            snapshot = { ...snapshot, entries: [...snapshot.entries.slice(0, -1), entry] }
            persist()
          }
          snapshot = { ...snapshot, entries: [...snapshot.entries, entry] }
          persist()
          function record(stage: string, values?: Record<string, unknown>) {
            const replaceable = ['ONNX 初期化の詳細計測', '外部重みの読み込み', '生成の計測値'].includes(stage)
            const samples = replaceable ? entry.samples.filter((sample) => sample.stage !== stage) : entry.samples
            update({ samples: [...samples, { at: Date.now(), stage, values }] })
          }
          record('Worker 起動要求')
          const result = await runAutoDiagnostic(check, abort.signal,
            ({ stage, values }) => record(stage, values), () => update({}))
          update({
            outcome: result.outcome, ...(result.outcome !== 'missing' && { finishedAt: Date.now() }), detail: result.detail,
            ...(result.values && { samples: [...entry.samples, { at: Date.now(), stage: '結果', values: result.values }] }),
          })
          if (result.outcome === 'missing') {
            snapshot = recoverJournal(snapshot)
            persist()
            break
          }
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
  const smallCompleted = smallChecks.filter((check) => currentEntry(journal, check)?.outcome).length
  const lowSelection = [...lowChecks, ...smallChecks.filter((check) => selected.includes(check))]
  const lowPending = lowSelection.some((check) => !currentEntry(journal, check))
  const results = comparisonReport(journal)
  const lastStarted = journal.entries.at(-1)
  const activeStage = lastStarted?.samples.at(-1)
  const traceStage = activeStage?.stage === 'ONNX 初期化の詳細計測'
    ? (activeStage.values?.trace as import('./initializationTrace').InitializationSnapshot | undefined)?.lastStarted?.stage : undefined
  const lastFinished = journal.entries.findLast((entry) => entry.finishedAt !== undefined)
  const disabled = running || remoteRunning || !canRun

  async function copy() {
    const report = JSON.stringify({
      model: modelId, userAgent: navigator.userAgent, ramUsage: '計測不能',
      lastStarted: lastStarted?.check ?? null, lastFinished: lastFinished?.check ?? null, comparison: results, ...journal,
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
    <section className="grid min-w-0 gap-3" aria-label="自動診断モード">
      <p>基礎検査の後に、選択した小型モデルの設定を比較します。実 4B の初期化と固定入力での生成は、設定ごとに開始できます。</p>
      <details>
        <summary>詳細計測の値の読み方</summary>
        <ul>
          <li>measured は実行境界の時刻や実際に読み出したバイト数です。</li>
          <li>api は公開 API の戻り値、上限値、割り当てや転送の要求値です。</li>
          <li>GPU の同時バッファ量は、作成要求から観測済みの destroy を差し引いた推定値です。</li>
          <li>unavailable は WASM 内部の各工程など、今回の計測境界で観測できない項目です。</li>
        </ul>
      </details>
      <fieldset disabled={disabled} className="grid gap-1">
        <legend>小型モデルの比較設定</legend>
        {comparisonModes.map((mode) => (
          <label key={mode.id} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={selected.includes(mode.small)}
              onChange={(event) => setSelected(event.target.checked ? [...selected, mode.small] : selected.filter((item) => item !== mode.small))} />
            {mode.id} · {mode.label}
          </label>
        ))}
      </fieldset>
      <div className="diagnostic-actions">
        {lowPending && <button disabled={disabled} onClick={() => void start(lowSelection)}>
          {completed || smallCompleted ? '未実行の低負荷検査を再開' : '低負荷検査を開始'}
        </button>}
        {!lowPending && <button disabled={disabled} onClick={() => void start(lowSelection, true)}>低負荷検査を新規実行</button>}
        {running && <button onClick={() => controller.current?.abort()}>自動診断を中断</button>}
        <button disabled={!journal.entries.length} onClick={() => void copy()}>自動診断結果をコピー</button>
      </div>
      <p>比較回 {journal.round ?? 1} · 小型モデルの記録 {smallCompleted} / {smallChecks.length}</p>
      <p>低負荷検査の記録 {completed} / {lowChecks.length}</p>
      <p role="status">
        {running && lastStarted && !lastStarted.outcome && `実行中 ${checkName(lastStarted.check)} · ${traceStage ?? activeStage?.stage ?? 'Worker 起動前'} · ${Math.floor(lastStarted.elapsedMs / 1000)} 秒`}
        {remoteRunning && '別のタブで実行中'}
      </p>
      <progress aria-label="基礎検査の記録件数" max={lowChecks.length} value={completed} />
      <details>
        <summary>実 4B の検査を選択</summary>
        <div className="grid gap-2">
          {comparisonModes.map((mode) => {
            const recorded = Boolean(currentEntry(journal, mode.full))
            const smallOutcome = currentEntry(journal, mode.small)?.outcome
            const needsConfirmation = Boolean(journal.priorMissing?.includes(mode.full))
            const unsupported = smallOutcome === 'unmeasurable'
            return (
              <div key={mode.id} className="grid gap-1">
                {needsConfirmation && !recorded && <label className="flex min-h-11 items-center gap-2">
                  <input type="checkbox" checked={retry.includes(mode.full)} disabled={disabled || !smallOutcome || unsupported}
                    onChange={(event) => setRetry(event.target.checked ? [...retry, mode.full] : retry.filter((item) => item !== mode.full))} />
                  {mode.id} の前回に完了記録がないことを確認し、再試行を許可する
                </label>}
                <div className="diagnostic-actions">
                  <button disabled={disabled || !smallOutcome || unsupported || recorded || (needsConfirmation && !retry.includes(mode.full))}
                    onClick={() => void start([mode.full])}>実 4B 初期化（{mode.label}）を開始</button>
                </div>
              </div>
            )
          })}
        </div>
      </details>
      <ComparisonResults report={results} />
      {status && <p role="alert">{status}</p>}
      {copyStatus && <p role="status">{copyStatus}</p>}
      {copyText && <textarea aria-label="コピー用の自動診断結果" readOnly rows={6} value={copyText} />}
      <dl className="diagnostic-values">
        <div><dt>最後に開始した検査</dt><dd>{lastStarted ? `${checkName(lastStarted.check)} · ${date(lastStarted.startedAt)}` : '未記録'}</dd></div>
        <div><dt>最後に完了を記録した検査</dt><dd>{lastFinished?.finishedAt === undefined ? '未記録' : `${checkName(lastFinished.check)} · ${date(lastFinished.finishedAt)}`}</dd></div>
        <div><dt>RAM 使用量</dt><dd>計測不能</dd></div>
      </dl>
      {journal.entries.length > 0 && <details>
        <summary>診断履歴（{journal.entries.length} 件）</summary>
        <ol className="grid gap-1">
          {[...journal.entries].reverse().map((entry, index) => (
            <li key={index}>{date(entry.startedAt)} · {entry.round ? `比較回 ${entry.round}` : '旧診断'} · {checkName(entry.check)} · {entry.outcome ? outcomes[entry.outcome] : '実行中'}</li>
          ))}
        </ol>
      </details>}
      {[...lowChecks, ...smallChecks, ...fullChecks].map((check) => {
        const current = currentEntry(journal, check)
        const previous = journal.entries.findLast((item) => item.check === check && item !== current)
        const entry = current ?? previous
        const lastSample = entry?.samples.at(-1)
        return (
          <details key={check}>
            <summary>{checkName(check)} · {entry?.outcome ? outcomes[entry.outcome] : entry ? '実行中' : '未実行'}{!current && previous && '（前回の記録）'}</summary>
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
