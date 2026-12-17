import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import AutoDiagnostics from './AutoDiagnostics'
import { buildId as build, dtype, engine, generationLimit, modelId, promptLimit, stages, type Command, type Gpu,
  type LoadMode, type Manifest, type Metrics, type Phase, type Request, type Update, type WasmRuntime, type WeightProgress } from './protocol'

import { advance, closeAttempt, persistAttempt, previousAttempt, type Attempt, type Stage } from './initializationLog'

const ThreeStageDiagnostics = lazy(() => import('./threeStage/ThreeStageDiagnostics'))

type Active = { id: string; action: Command['action']; accepted: boolean; stage: Stage; elapsed: number }
const date = (timestamp?: number) => timestamp ? new Date(timestamp).toISOString() : '未記録'
const weightMethods = { whole: 'SDK ファイル一括読み込み', sync: '同期 OPFS 範囲読み込み', blob: 'JSPI Blob 範囲読み込み' }
const onnxWaitMinutes = [15, 30, 60] as const
const lockLabels = { waiting: '取得待ち', held: '保持中', busy: '競合', released: '解放済み' }

const labels: Record<Phase, string> = {
  checking: '環境確認中',
  idle: '待機中',
  downloading: '取得中',
  loading: '読み込み中',
  ready: '読み込み済み',
  generating: '生成中',
  stopping: '停止処理中',
  releasing: '解放中',
  clearing: 'キャッシュ削除中',
}

const loadModes: Record<LoadMode, string> = {
  standard: '標準',
  'ultra-low-memory': '超低メモリ（Ultra Low Memory Mode）',
  opfs: 'OPFS から範囲読み込み（実験）',
  'no-folding': 'Constant Folding 無効（実験）',
}

function bytes(value?: number) {
  if (value === undefined) return '未取得'
  return value >= 1024 ** 3
    ? `${(value / 1024 ** 3).toFixed(2)} GiB`
    : `${(value / 1024 ** 2).toFixed(2)} MiB`
}

function readBytes(value?: number) {
  return value === undefined ? '計測不能' : `${value.toLocaleString('ja-JP')} B`
}

function weightRows(weights?: WeightProgress) {
  return [
    ['外部重みの読み込み方式', weights ? weightMethods[weights.method] : '未確認'],
    ['累積読み込み量（重複を含む）', readBytes(weights?.cumulative)],
    ['重複を除いた読み込み量', readBytes(weights?.unique)],
    ['読み込み対象の総容量', readBytes(weights?.total)],
    ['完了した読み込み単位数', weights?.ranges ?? '計測不能'],
    ['最後に観測した読み込み単位', weights?.path
      ? `${weights.path} / ${readBytes(weights.unit)} / ${weights.method === 'whole' ? 'ファイル' : 'テンソル範囲'}` : '未記録'],
    ['最大一時バッファ（観測範囲）', readBytes(weights?.maxBuffer)],
    ['外部重みの最終進捗更新', date(weights?.at)],
  ] as const
}

function time(value?: number) {
  return value === undefined ? '未計測' : `${value.toFixed(0)} ms`
}

// This percentage counts confirmed completed steps, not estimated elapsed work.
function initializationProgress(attempt: Attempt) {
  const sequence: Stage[] = ['sent', 'accepted', 'cacheLock', 'manifest', 'files', 'sessionLock',
    'engine', 'config', 'tokenizer', 'adapter', 'device']
  if (attempt.mode === 'opfs' || attempt.mode === 'ultra-low-memory') sequence.push('external')
  sequence.push('onnx', 'cacheRelease')
  const completed = attempt.outcome === 'success' ? sequence.length :
    attempt.lastCompleted ? Math.min(sequence.length - 1, Math.max(0, sequence.indexOf(attempt.lastCompleted) + 1)) : 0
  return { completed, total: sequence.length, percent: Math.floor(completed / sequence.length * 100) }
}

function duration(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  return `${Math.floor(seconds / 60)}分${String(seconds % 60).padStart(2, '0')}秒`
}

export default function Diagnostics() {
  const [automatic, setAutomatic] = useState(false)
  const [threeStage, setThreeStage] = useState(false)
  const [automaticRunning, setAutomaticRunning] = useState(false)
  const worker = useRef<Worker | null>(null)
  const active = useRef<Active | null>(null)
  const interrupts = useRef(new Set<string>())
  const actualPhase = useRef<Phase>('checking')
  const currentAttempt = useRef<Attempt | undefined>(undefined)
  const [previous] = useState(previousAttempt)
  const [attempt, setAttempt] = useState<Attempt>()
  const [journalAvailable, setJournalAvailable] = useState(true)
  const attemptError = useRef('')
  const lastSaved = useRef<Attempt | undefined>(undefined)
  const lastSavedAt = useRef(-Infinity)
  const waitMinutes = useRef<number | undefined>(undefined)
  const [waitOverride, setWaitOverride] = useState<number>()
  const [request, setRequest] = useState('')
  const [lastResponse, setLastResponse] = useState<number>()
  const [foreground, setForeground] = useState(!document.hidden)
  const [locks, setLocks] = useState<Partial<Record<'cache' | 'session', string>>>({})
  const [file, setFile] = useState<Extract<Update, { type: 'file' }>>()
  const [fileTimes, setFileTimes] = useState<Record<string, number>>({})
  const [clock, setClock] = useState(Date.now)
  const [busy, setBusy] = useState(true)
  const [workerBuild, setWorkerBuild] = useState('')
  const [runningWorker, setRunningWorker] = useState(false)
  const [epoch, setEpoch] = useState(0)
  const [workerStage, setWorkerStage] = useState<Stage>('startup')
  const [phase, setPhase] = useState<Phase>('checking')
  const [requestJspi, setRequestJspi] = useState(false)
  const [runtime, setRuntime] = useState<WasmRuntime>()
  const [mode, setMode] = useState<LoadMode>('standard')
  const ultra = mode === 'ultra-low-memory'
  const preferJspi = ultra || requestJspi
  const wait = waitOverride ?? (ultra ? 30 : 15)
  const [gpu, setGpu] = useState<Gpu>()
  const [manifest, setManifest] = useState<Manifest | null>(null)
  const [progress, setProgress] = useState<Extract<Update, { type: 'progress' }>>()
  const [initializeMs, setInitializeMs] = useState<number>()
  const [metrics, setMetrics] = useState<Metrics>()
  const [error, setError] = useState('')
  const [output, setOutput] = useState('')
  const [prompt, setPrompt] = useState('')
  const [copyStatus, setCopyStatus] = useState('')

  function save(value: Attempt) {
    if (lastSaved.current === value) return
    lastSaved.current = value
    lastSavedAt.current = performance.now()
    setJournalAvailable(persistAttempt(value))
  }

  function record(value: Attempt, persist = true) {
    currentAttempt.current = value
    setAttempt(value)
    if (persist) save(value)
  }

  function endAttempt(outcome: NonNullable<Attempt['outcome']>) {
    const value = currentAttempt.current
    if (value && !value.outcome) record(closeAttempt(value, outcome, Date.now(), attemptError.current || undefined))
  }

  function clearActive() {
    active.current = null
    setBusy(false)
  }

  function stopWorker(reason: string, retry: boolean, outcome: 'failed' | 'cancelled' = 'failed') {
    if (active.current?.action === 'load') {
      if (reason) attemptError.current = reason
      endAttempt(outcome)
    }
    clearActive()
    interrupts.current.clear()
    worker.current?.terminate()
    worker.current = null
    actualPhase.current = retry ? 'checking' : 'idle'
    setPhase(actualPhase.current)
    setBusy(retry)
    setRunningWorker(false)
    setGpu(undefined)
    setManifest(null)
    setWorkerStage('startup')
    setLocks((value) => {
      const previous = (state?: string) =>
        state && !state.startsWith('前回 Worker: ') ? `前回 Worker: ${state}` : state
      return { cache: previous(value.cache), session: previous(value.session) }
    })
    setInitializeMs(undefined)
    setRuntime(undefined)
    if (reason) setError(reason)
    if (retry) setEpoch((value) => value + 1)
  }

  useEffect(() => {
    let instance: Worker
    try {
      instance = new Worker(new URL('./inference.worker.ts', import.meta.url), { type: 'module' })
    } catch (cause) {
      stopWorker(`推論 Worker の起動: ${String(cause)}`, false)
      return
    }
    worker.current = instance
    setRunningWorker(true)
    setLastResponse(undefined)
    setWorkerBuild('')
    let lastMessage = 0
    let previousTick = performance.now()
    let pingAt = 0

    function resetBudget(stage: Stage) {
      if (!active.current) return
      active.current.stage = stage
      active.current.elapsed = 0
      previousTick = performance.now()
    }

    instance.onmessage = ({ data }: MessageEvent<Update>) => {
      if (worker.current !== instance) return
      lastMessage = Date.now()
      setLastResponse(lastMessage)
      const action = active.current
      switch (data.type) {
        case 'hello':
          setWorkerBuild(data.build)
          if (data.build !== build) stopWorker(`BuildMismatch: UI ${build} / Worker ${data.build}`, false)
          break
        case 'pong': pingAt = 0; break
        case 'accepted':
          if (action?.id !== data.id) break
          action.accepted = true
          if (action.action !== 'inspect') setRequest(`受理 · ${data.id}`)
          if (action.action === 'load' && currentAttempt.current) {
            resetBudget('accepted')
            record(advance(currentAttempt.current, 'accepted', lastMessage))
          } else if (action.action === 'inspect') resetBudget('startup')
          break
        case 'rejected':
          if (action?.id !== data.id) {
            if (interrupts.current.delete(data.id)) setError(data.reason)
            break
          }
          if (action.action === 'load') {
            attemptError.current = data.reason
            endAttempt('failed')
          }
          setRequest(`拒否 · ${data.id} · ${data.reason}`)
          setPhase(data.phase)
          actualPhase.current = data.phase
          setError(data.reason)
          clearActive()
          break
        case 'finished':
          if (action?.id !== data.id) {
            interrupts.current.delete(data.id)
            break
          }
          if (action.action === 'load') endAttempt(data.success ? 'success' : 'failed')
          if (action.action !== 'inspect') setRequest(`${data.success ? '完了' : '失敗'} · ${data.id}`)
          clearActive()
          break
        case 'status':
          actualPhase.current = data.phase
          setPhase(data.phase)
          break
        case 'stage':
          if (action?.id !== data.id) break
          resetBudget(data.stage)
          setWorkerStage(data.stage)
          if (action.action === 'load' && currentAttempt.current) {
            record(advance(currentAttempt.current, data.stage, data.at))
          }
          break
        case 'file':
          if (action?.id !== data.id) break
          resetBudget('files')
          setFile(data)
          if (data.milliseconds !== undefined) {
            const milliseconds = data.milliseconds
            setFileTimes((times) => ({ ...times, [data.path]: milliseconds }))
          }
          break
        case 'lock': setLocks((value) => ({ ...value, [data.name]: lockLabels[data.state] })); break
        case 'gpu': setGpu(data.gpu); break
        case 'cache': setManifest(data.manifest); break
        case 'progress': setProgress(data); break
        case 'runtime':
          setRuntime(data.runtime)
          if (action?.action === 'load' && currentAttempt.current) {
            record({ ...currentAttempt.current, runtime: data.runtime, recordedAt: lastMessage })
          }
          break
        case 'weights': {
          const attempt = currentAttempt.current
          if (action?.action !== 'load' || action.id !== data.id || !attempt) break
          const increased = data.progress.cumulative > (attempt.weights?.cumulative ?? 0)
          if (increased && action.stage === 'onnx') resetBudget('onnx')
          const persist = (increased && !attempt.weights?.at) || performance.now() - lastSavedAt.current >= 5000
          record({ ...attempt, weights: data.progress, recordedAt: lastMessage }, persist)
          break
        }
        case 'loaded': setInitializeMs(data.milliseconds); break
        case 'restart': stopWorker('', true); break
        case 'text': setOutput((previous) => previous + data.text); break
        case 'metrics': setMetrics(data.metrics); break
        case 'error':
          if (action?.action === 'load') attemptError.current = data.error
          setError(data.error)
          break
      }
    }
    instance.onerror = (event) => {
      if (worker.current !== instance) return
      const step = active.current?.stage ?? 'startup'
      stopWorker(`${stages[step][0]}: WorkerError: ${event.message || 'Worker が終了しました。'}`, active.current?.action === 'load')
    }
    instance.onmessageerror = () => {
      if (worker.current === instance) stopWorker('DataCloneError: Worker の応答を読み取れません。', active.current?.action === 'load')
    }
    function visibility() {
      previousTick = performance.now()
      setForeground(!document.hidden)
      if (document.hidden && currentAttempt.current) save(currentAttempt.current)
    }
    function pagehide(event: PageTransitionEvent) {
      if (worker.current !== instance) return
      if (currentAttempt.current) save(currentAttempt.current)
      if (!event.persisted) return
      // A BFCache snapshot cannot safely retain a loaded model's Web Lock.
      instance.terminate()
      worker.current = null
    }
    function pageshow(event: PageTransitionEvent) {
      if (event.persisted && !worker.current) stopWorker('ページ復帰: 推論 Worker を再起動しました。', true, 'cancelled')
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', pagehide)
    window.addEventListener('pageshow', pageshow)
    const watchdog = window.setInterval(() => {
      if (worker.current !== instance) return
      const now = performance.now()
      const delta = now - previousTick
      previousTick = now
      if (document.hidden) return
      if (active.current || Date.now() - lastMessage > 15_000) setClock(Date.now())
      if (now - pingAt > 5_000 && Date.now() - lastMessage > 5_000) {
        pingAt = now
        instance.postMessage({ ping: true } satisfies Request)
      }
      const action = active.current
      if (!action) return
      // A sleeping or throttled page does not accrue foreground wait time.
      if (delta <= 4_000) action.elapsed += delta
      const limit = action.action === 'load' && action.stage === 'onnx' ? (waitMinutes.current ?? 15) * 60_000
        : !action.accepted ? 10_000
        : action.action === 'load' || action.action === 'inspect' ? stages[action.stage][1] : 0
      if (limit && action.elapsed >= limit) {
        const name = action.accepted ? stages[action.stage][0] : action.action === 'inspect' ? 'Worker 起動' : 'Worker 受理確認'
        setRequest(`タイムアウト · ${action.id}`)
        stopWorker(`${name}: TimeoutError（前面待機 ${Math.round(action.elapsed / 1000)} 秒）`, action.action !== 'inspect')
      }
    }, 1_000)

    const id = crypto.randomUUID()
    active.current = { id, action: 'inspect', accepted: false, stage: 'startup', elapsed: 0 }
    instance.postMessage({ id, command: { action: 'inspect', requestJspi: preferJspi } } satisfies Request)
    return () => {
      clearInterval(watchdog)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', pagehide)
      window.removeEventListener('pageshow', pageshow)
      instance.terminate()
      if (worker.current === instance) worker.current = null
    }
  }, [epoch, preferJspi])

  function send(command: Command) {
    if (!worker.current) {
      setError('推論 Worker を再起動してください。')
      return
    }
    const id = crypto.randomUUID()
    const interrupt = command.action === 'stop' || command.action === 'cancelDownload'
    if (!interrupt) {
      if (active.current || (actualPhase.current !== 'idle' && actualPhase.current !== 'ready')) return
      const stage = command.action === 'load' ? 'sent' : 'startup'
      active.current = { id, action: command.action, accepted: false, stage, elapsed: 0 }
      setBusy(true)
      setError('')
      setRequest(`受理待ち · ${id}`)
      if (command.action === 'load') {
        const now = Date.now()
        setInitializeMs(undefined)
        waitMinutes.current = wait
        attemptError.current = ''
        setLocks({})
        setFile(undefined)
        setFileTimes({})
        record({
          id, build, revision: manifest?.revision, mode: command.mode, runtime,
          steps: [{ stage: 'sent', start: now }], recordedAt: now,
        })
      }
    } else {
      interrupts.current.add(id)
    }
    worker.current.postMessage({ id, command } satisfies Request)
  }

  function reset() {
    setError('')
    setProgress(undefined)
    stopWorker('', true, 'cancelled')
  }

  const loadProgress = attempt ? initializationProgress(attempt) : undefined
  const currentStep = attempt?.steps.at(-1)
  const attemptElapsed = attempt ? Math.max(0, (attempt.outcome ? attempt.recordedAt : clock) - attempt.steps[0].start) : 0
  const foregroundIdle = active.current?.elapsed ?? 0
  const stageElapsed = currentStep ? Math.max(0, (currentStep.end ?? clock) - currentStep.start) : 0
  const downloadPercent = progress?.total && progress.total > 0
    ? Math.min(100, Math.max(0, Math.floor(progress.received / progress.total * 100))) : undefined

  const rows = [
    ['モデル', modelId],
    ['量子化', `${dtype}（4-bit 重み / FP16）`],
    ['推論エンジン', engine],
    ['状態', labels[phase]],
    ['WASM バックエンド', runtime?.backend ?? '未選択'],
    ['WASM フォールバック', runtime?.fallback ?? 'なし'],
    ['初期化設定', loadModes[mode]],
    ['ビルド', build],
    ['Worker ビルド', workerBuild || '未確認'],
    ['読み込み試行 ID', attempt?.id ?? '未開始'],
    ['要求状況', request || '未送信'],
    ['初期化工程', attempt ? stages[attempt.steps.at(-1)!.stage][0] : '未開始'],
    ['初期化工程の完了率', loadProgress ? `${loadProgress.percent}%（${loadProgress.completed}/${loadProgress.total} 工程、時間・容量の割合ではない）` : '未開始'],
    ['試行の配布リビジョン', attempt?.revision ?? '未確認'],
    ['試行の WASM バックエンド', attempt?.runtime?.backend ?? '未記録'],
    ['試行のフォールバック', attempt?.runtime?.fallback ?? 'なし'],
    ['試行の初期化設定', attempt ? loadModes[attempt.mode] : '未開始'],
    ['最後に完了した工程', attempt?.lastCompleted ? stages[attempt.lastCompleted][0] : 'なし'],
    ['試行結果', attempt?.outcome ?? '未確定'],
    ['Constant Folding', (attempt?.mode ?? mode) === 'no-folding' || (attempt?.mode ?? mode) === 'ultra-low-memory' ? '無効' : 'ORT 既定'],
    ...weightRows(attempt?.weights),
    ['初期化エラー', attempt?.error ?? 'なし'],
    ['Worker 工程', stages[workerStage][0]],
    ['試行の最終記録時刻', date(attempt?.recordedAt)],
    ['全体の経過時間（壁時計）', attempt ? time(Math.max(0, (attempt.outcome ? attempt.recordedAt : clock) - attempt.steps[0].start)) : '未計測'],
    ['前面での進捗なし待機', active.current?.action === 'load' ? duration(foregroundIdle) : '—'],
    ['Worker 生存確認', !runningWorker ? '停止' : !foreground ? 'バックグラウンド・監視休止' :
      !lastResponse || clock - lastResponse > 15_000 ? '応答待ち' : '応答あり'],
    ['Worker 最終応答', date(lastResponse)],
    ['キャッシュロック', locks.cache ?? '未確認'],
    ['モデルセッションロック', locks.session ?? '未確認'],
    ['OPFS 検査中 / 最終ファイル', file?.path ?? '未開始'],
    ['OPFS 検査済み', file ? `${file.checked} / ${file.total}` : '未開始'],
    ['前回の初期化記録', previous ?
      `${previous.build} / ${previous.id} / ${previous.revision ?? '不明'} / ${previous.mode} / ${previous.runtime?.backend ?? 'WASM 未記録'} / 到達 ${stages[previous.steps.at(-1)!.stage][0]} / 完了 ${previous.lastCompleted ? stages[previous.lastCompleted][0] : 'なし'} / ${date(previous.recordedAt)}`
      : 'なし'],
    ...(previous ? [
      ['前回の正常完了', previous.outcome === 'success' ? '確認済み' : previous.outcome ?? '完了記録なし（原因不明）'],
      ...weightRows(previous.weights).map(([label, value]) => [`前回 · ${label}`, value] as const),
    ] as const : []),
    ['診断ログ保存', journalAvailable ? '端末内' : '保存できません'],
    ['WebGPU', gpu ? gpu.detail : '確認中'],
    ['shader-f16', gpu?.shaderF16 === undefined ? '未取得' : gpu.shaderF16 ? '対応' : '非対応'],
    ['GPU バッファ上限', bytes(gpu?.maxBufferSize)],
    ['GPU ストレージバッファ割り当て上限', bytes(gpu?.maxStorageBufferBindingSize)],
    ['シェーダーステージあたりのストレージバッファ上限', gpu?.maxStorageBuffersPerShaderStage ?? '未取得'],
    ['キャッシュ容量（マニフェスト）', manifest ? bytes(Object.values(manifest.files).reduce((sum, size) => sum + size, 0)) : '取得未完了'],
    ['配布リビジョン', manifest?.revision ?? '取得未完了'],
    ['配布元のモデルライセンス表記', manifest?.license ?? '未取得'],
    ['オリジンのストレージ使用量（概算）', bytes(gpu?.storageUsage)],
    ['オリジンのストレージ上限（概算）', bytes(gpu?.storageQuota)],
    ['RAM / GPU メモリ使用量', 'ブラウザから取得不可'],
    ['初期化時間', time(initializeMs)],
    ['最初の生成トークンまで', time(metrics?.firstTokenMs)],
    ['生成トークン数', metrics?.tokens ?? '未計測'],
    ['生成速度', metrics?.tokensPerSecond === undefined ? '未計測' : `${metrics.tokensPerSecond.toFixed(2)} tokens/sec`],
    ['エラー', error || 'なし'],
  ] as const

  const timeline = attempt?.steps.map(({ stage, start, end }) =>
    `${stages[stage][0]} · 開始 ${date(start)} · 終了 ${date(end)} · ${time(Math.max(0, (end ?? clock) - start))}`) ?? []

  async function copy() {
    try {
      await navigator.clipboard.writeText([
        ...rows.map(([label, value]) => `${label}\t${value}`),
        ...timeline,
        ...Object.entries(fileTimes).map(([path, ms]) => `OPFS ${path}\t${time(ms)}`),
      ].join('\n'))
      setCopyStatus('診断結果をコピーしました。')
    } catch {
      setCopyStatus('コピーできませんでした。診断結果を選択してコピーしてください。')
    }
  }

  const modeButton = (
    <div className="diagnostic-actions">
      <button aria-pressed={automatic} disabled={automaticRunning || (!automatic && !threeStage && runningWorker && (busy || phase !== 'idle'))}
        onClick={() => { if (automatic && !worker.current) stopWorker('', true); setThreeStage(false); setAutomatic(!automatic) }}>{automatic ? '手動検証に戻る' : '自動診断モード'}</button>
      <button aria-pressed={threeStage} disabled={automaticRunning || (!automatic && !threeStage && runningWorker && (busy || phase !== 'idle'))}
        onClick={() => { if (threeStage) { if (!worker.current) stopWorker('', true) } else { stopWorker('', false) }; setAutomatic(false); setThreeStage(!threeStage) }}>{threeStage ? '手動検証に戻る' : '三段階推論実験'}</button>
    </div>
  )
  if (threeStage) {
    return <div className="diagnostics-content">
      {modeButton}
      <Suspense fallback={<p role="status">三段階推論実験を準備中…</p>}>
        <ThreeStageDiagnostics onRunning={setAutomaticRunning} />
      </Suspense>
    </div>
  }
  if (automatic) {
    return (
      <div className="diagnostics-content">
        {modeButton}
        <AutoDiagnostics running={automaticRunning} onRunning={setAutomaticRunning} />
      </div>
    )
  }
  const supported = gpu?.status === 'available'
  return (
    <div className="diagnostics-content">
      {modeButton}
      <p>Qwen3.5 4B をこの端末で検証します。Safari を前面に保ち、端末をロックしないでください。検証ダイアログを閉じても処理は続きますが、タブ切り替えやアプリ移動で停止する場合があります。</p>
      {attempt && loadProgress && currentStep && (
        <section className="download-progress rounded-xl border p-3" style={{ borderColor: 'var(--line)' }} aria-label="モデル初期化進捗">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <strong className="text-2xl tabular-nums">{loadProgress.percent}%</strong>
            <span>{loadProgress.completed} / {loadProgress.total} 工程完了</span>
          </div>
          <progress aria-label="初期化工程の完了率" max={loadProgress.total} value={loadProgress.completed} />
          <span>工程数ベース（残り時間やモデル容量の割合ではありません）</span>
          <strong>{attempt.outcome === 'success' ? '初期化完了' : attempt.outcome === 'failed' ? '初期化失敗' : attempt.outcome === 'cancelled' ? '初期化中断' : '現在の工程'}</strong>
          <span>{stages[currentStep.stage][0]}</span>
          <span>全体経過 {duration(attemptElapsed)} · 工程経過 {duration(stageElapsed)}</span>
          {!attempt.outcome && currentStep.stage === 'files' && file && (
            <>
              <span>ファイル検査: {file.checked} / {file.total} 件</span>
              <progress aria-label="OPFS ファイル検査進捗" max={file.total || 1} value={file.checked} />
              <span>対象: {file.path}</span>
            </>
          )}
          {!attempt.outcome && currentStep.stage === 'onnx' && (
            <>
              <progress aria-label="ONNX 初期化の内部進捗は計測不能" />
              <span>SDK 内部の進捗率と残り時間は計測不能です。Worker の応答は生存確認です。</span>
              {attempt.weights && (
                <span>{weightMethods[attempt.weights.method]} · 重複除外 {readBytes(attempt.weights.unique)} / {readBytes(attempt.weights.total)} · 累積 {readBytes(attempt.weights.cumulative)}</span>
              )}
            </>
          )}
          {!attempt.outcome && !foreground && <span>バックグラウンド中は処理が中断される場合があります。</span>}
          {!attempt.outcome && foreground && foregroundIdle >= 30_000 && (
            <span>前面で 30 秒以上、工程または読み込みの更新を観測できていません。処理中か停止中かは未確定です。</span>
          )}
          {!attempt.outcome && lastResponse !== undefined && <span>Worker 最終応答から {duration(clock - lastResponse)}</span>}
        </section>
      )}
      {error && <p role="alert" className="diagnostic-error">{error}</p>}
      {progress && (
        <div className="download-progress">
          <strong>モデル取得: {downloadPercent === undefined ? '総容量未取得' : `${downloadPercent}%`}</strong>
          <span>{progress.file} · {bytes(progress.received)}{progress.total ? ` / ${bytes(progress.total)}` : ''}</span>
          {phase === 'downloading' && <progress aria-label="モデル取得進捗" max={progress.total || 1} value={progress.total ? progress.received : undefined} />}
        </div>
      )}
      <div className="diagnostic-actions">
        <button disabled={!supported || (phase !== 'idle' || busy)} onClick={() => {
          setProgress(undefined)
          send({ action: 'download' })
        }}>{manifest ? 'キャッシュを検査・修復' : 'モデルをダウンロード / 修復'}</button>
        {phase === 'downloading' && <button onClick={() => send({ action: 'cancelDownload' })}>取得を中断</button>}
        <label className="diagnostic-input">
          初期化設定
          <select value={mode} disabled={(phase !== 'idle' || busy)} onChange={(event) => {
            const nextMode = event.target.value as LoadMode
            if ((nextMode === 'ultra-low-memory' || requestJspi) !== preferJspi) stopWorker('', true)
            setMode(nextMode)
          }}>
            {Object.entries(loadModes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="diagnostic-input">
          WASM ランタイム
          <select value={ultra ? 'auto' : requestJspi ? 'jspi' : 'asyncify'} disabled={ultra || phase !== 'idle' || busy}
            onChange={(event) => {
              stopWorker('', true)
              setRequestJspi(event.target.value === 'jspi')
            }}>
            {ultra && <option value="auto">JSPI 優先（OPFS 範囲読み込みへ切替可）</option>}
            <option value="asyncify">Asyncify（既定）</option>
            <option value="jspi">JSPI（実験）</option>
          </select>
        </label>
        <label className="diagnostic-input">
          ONNX の進捗なし待機（前面）
          <select value={wait} onChange={(event) => {
            const minutes = Number(event.target.value)
            setWaitOverride(minutes)
            waitMinutes.current = minutes
          }}>
            {onnxWaitMinutes.map((minutes) => <option key={minutes} value={minutes}>{minutes} 分</option>)}
          </select>
        </label>
        <button disabled={!supported || !manifest || phase !== 'idle' || busy}
          onClick={() => send({ action: 'load', mode })}>モデルを読み込む</button>
        {(phase === 'loading' || (busy && attempt && !attempt.outcome)) &&
          <button onClick={() => {
            setRequest('読み込みを中断')
            stopWorker('モデル読み込みを中断しました。', true, 'cancelled')
          }}>モデル読み込みを中断</button>}
        <button disabled={(phase !== 'ready' || busy)} onClick={() => send({ action: 'release' })}>モデルを解放</button>
        <button disabled={(phase !== 'idle' || busy)} onClick={() => {
          setProgress(undefined)
          send({ action: 'clear' })
        }}>キャッシュを削除</button>
        <button disabled={phase === 'downloading' || phase === 'clearing'} onClick={reset}>推論 Worker を再起動</button>
      </div>
      <label className="diagnostic-input">
        テスト文章（入力上限 {promptLimit} トークン、生成上限 {generationLimit} トークン）
        <textarea value={prompt} rows={3} maxLength={2048} onChange={(event) => setPrompt(event.target.value)} />
      </label>
      <div className="diagnostic-actions">
        <button disabled={phase !== 'ready' || busy || !prompt.trim()} onClick={() => {
          setOutput('')
          setMetrics(undefined)
          send({ action: 'generate', prompt: prompt.trim() })
        }}>推論を開始</button>
        <button disabled={phase !== 'generating'} onClick={() => send({ action: 'stop' })}>推論を停止</button>
        <button onClick={copy}><Copy size={16} aria-hidden="true" /> 診断結果をコピー</button>
      </div>
      {copyStatus && <p role="status">{copyStatus}</p>}
      <details open>
        <summary>詳細診断情報（タップで開閉）</summary>
        <dl className="diagnostic-values">
          {rows.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>
        {timeline.length > 0 && <details>
          <summary>初期化工程の記録</summary>
          <ul>{timeline.map((line) => <li key={line}>{line}</li>)}</ul>
          <p>SDK 内では WASM、ONNX グラフ、標準モードの外部重み、セッション確立を個別に計測できません。</p>
        </details>}
      </details>
      {output && <section aria-label="生成結果" className="diagnostic-output">{output}</section>}
    </div>
  )
}
