import { lifecycleProfiles, type LifecycleProfile } from './lifecycle'
import { checkStorageBufferCacheMode, storageBufferCacheModes, type StorageBufferCacheMode } from './storageCache'
import MemoryDiagnostics from './MemoryDiagnostics'
import { useEffect, useRef, useState } from 'react'
import { buildId } from '../protocol'
import { CrossSiteIframeBackend, type StageStatus } from './iframeBackend'
import { deploymentSites, fixedTrialPrompt, stageEndpoints } from './trial'
import { stageIds } from './iframeProtocol'
import { readIframeCheckpoint, readInterruptedIframeCheckpoint, saveIframeCheckpoint, type IframeCheckpoint } from './iframeJournal'
import type { WeightRoute } from './stagedInference'
import { diagnosticTokenCounts, type Backend, type JournalEvent, type TokenCount } from './protocol'

const settingsKey = 'axforge-iframe-settings-v1'
const gpuTokenLogLimit = Math.max(...diagnosticTokenCounts)
function savedSettings(): Record<string, unknown> {
  try { const value = JSON.parse(localStorage.getItem(settingsKey) ?? '{}'); return value && typeof value === 'object' ? value : {} } catch { return {} }
}
function savedNumber(key: string, fallback: string): string {
  const value = savedSettings()[key]; return typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) && Number(value) >= 0 ? value : fallback
}
export default function IframeDiagnostics({ disabled, headBudgetPassed, onRunning, presetRequest = 0 }: {
  presetRequest?: number
  disabled: boolean
  headBudgetPassed: boolean
  onRunning: (value: boolean) => void
}) {
  const [urls, setUrls] = useState(() => {
    const first = import.meta.env.VITE_IFRAME_STAGE_A_URL
    const second = import.meta.env.VITE_IFRAME_STAGE_B_URL
    if (first && second) return [first, second, import.meta.env.VITE_IFRAME_STAGE_C_URL ?? '']
    return stageIds.map(stage => (import.meta.env['VITE_IFRAME_STAGE_' + stage + '_URL'] as string | undefined) ?? '')
  })
  const [stages, setStages] = useState<StageStatus[]>([])
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState('未接続')
  const [preparationStarted, setPreparationStarted] = useState<number>()
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [output, setOutput] = useState<number[] | { ids: number[]; text: string }>()
  const [budgetMiB, setBudgetMiB] = useState(() => savedNumber('budgetMiB', '1536'))
  const [reserveMiB, setReserveMiB] = useState(() => savedNumber('reserveMiB', '256'))
  const [route, setRoute] = useState<WeightRoute>(() => savedSettings().route === 'B' ? 'B' : 'A')
  const [runtime, setRuntime] = useState<Backend>(() => savedSettings().runtime === 'Asyncify' ? 'Asyncify' : 'JSPI')
  const [profile, setProfile] = useState<LifecycleProfile>('Ultra Low Memory')
  const [fixtureSteps, setFixtureSteps] = useState<1 | 2>(1)
  const [storageBufferCacheMode, setStorageBufferCacheMode] = useState<StorageBufferCacheMode>()
  const [chunkedPrefill, setChunkedPrefill] = useState(false)
  const [prompt, setPrompt] = useState(fixedTrialPrompt)
  const [sitesConfirmed, setSitesConfirmed] = useState(false)
  const [firstTrial, setFirstTrial] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [smallPass, setSmallPass] = useState(false)
  const [environments, setEnvironments] = useState<Record<string, unknown>[]>([])
  const [cachePass, setCachePass] = useState(false)
  const [passed, setPassed] = useState(0)
  const [previous] = useState(readIframeCheckpoint)
  const [persistence, setPersistence] = useState(true)
  const checkpoint = useRef<IframeCheckpoint | undefined>(undefined)
  const [savedInterrupted] = useState(readInterruptedIframeCheckpoint)
  const saveTimer = useRef<number | undefined>(undefined)
  const [lastCompleted, setLastCompleted] = useState('未実行')
  const [error, setError] = useState('')
  const [log, setLog] = useState<JournalEvent[]>([])
  const [copyStatus, setCopyStatus] = useState('')
  const [copyText, setCopyText] = useState('')
  const operation = useRef(false)
  const stopping = useRef(false)
  const mounted = useRef(false)
  const timings = useRef<Record<string, { samples: number; totalMilliseconds: number; maxMilliseconds: number }>>({})
  const latestStatus = useRef(new Map<number, StageStatus>())
  const [backend] = useState(() => new CrossSiteIframeBackend(status => {
    if (!mounted.current) return
    setStages(current => [...current.filter(item => item.stage !== status.stage), status])
    if (status.error) {
      setPhase('異常終了・解放済み')
      setSmallPass(false)
      setPassed(0)
      setFirstTrial(false)
      setPrompt(fixedTrialPrompt)
    }
    const previous = latestStatus.current.get(status.stage)
    latestStatus.current.set(status.stage, status)
    if (status.state !== previous?.state || status.milliseconds !== previous.milliseconds) {
      report('Stage ' + status.stage + ' · ' + status.state, { ...status, context: status.origin, completed: status.state === '待機中' })
    }
  }))
  useEffect(() => {
    mounted.current = true
    const pageHide = () => flush()
    window.addEventListener('pagehide', pageHide)
    return () => {
      mounted.current = false
      window.removeEventListener('pagehide', pageHide)
      flush()
      backend.stop()
    }
  }, [backend])
  useEffect(() => {
    if (preparationStarted === undefined) return
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((performance.now() - preparationStarted) / 1000))
    }, 250)
    return () => window.clearInterval(timer)
  }, [preparationStarted])
  useEffect(() => {
    try { localStorage.setItem(settingsKey, JSON.stringify({ budgetMiB, reserveMiB, route, runtime })) } catch { /* Storage unavailable; manual settings remain usable. */ }
  }, [budgetMiB, reserveMiB, route, runtime])
  const handledPreset = useRef(0)
  const [pendingPreset, setPendingPreset] = useState(false)
  const connected = stages.length === 3 && stages.every(stage => stage.state === '待機中')
  const live = stages.some(stage => !stage.state.endsWith('解放済み'))

  function flush() {
    window.clearTimeout(saveTimer.current)
    saveTimer.current = undefined
    if (checkpoint.current && !saveIframeCheckpoint(checkpoint.current) && mounted.current) setPersistence(false)
  }

  function report(phase: string, values?: Record<string, unknown>) {
    const completed = values?.completed === true || phase.includes('待機中') || phase.endsWith('転送実績・送信元参照解放')
    if (completed) setLastCompleted(phase)
    const milliseconds = values?.milliseconds ?? values?.messageDeliveryMilliseconds
    if (typeof milliseconds === 'number' && Number.isFinite(milliseconds) && milliseconds >= 0) {
      const key = [values?.stage ?? '', phase].join(' ')
      const existing = timings.current[key] ?? { samples: 0, totalMilliseconds: 0, maxMilliseconds: 0 }
      if (Object.hasOwn(timings.current, key) || Object.keys(timings.current).length < 100) {
        timings.current[key] = { samples: existing.samples + 1, totalMilliseconds: existing.totalMilliseconds + milliseconds,
          maxMilliseconds: Math.max(existing.maxMilliseconds, milliseconds) }
      }
    }
    const entry = { at: Date.now(), phase, values }
    setLog(current => {
      // A trace snapshot already includes all observations made by that Worker.
      const events = phase.endsWith(' · 詳細計測') && values?.workerId
        ? current.filter(event => event.phase !== phase || event.values?.workerId !== values.workerId)
        : current
      return [...events.slice(-299), entry]
    })
    const active = checkpoint.current
    if (active?.operation === 'supply' && /(?:小型トークン開始|小型トークン照合完了|iframe 実行経路|小型常駐予算評価|セッション作成完了|セッション解放完了|外部重み参照準備完了|Worker 生成|Worker 終了要求完了|CPU 出力回収完了|WebGPU ステージ計測|常駐ステージ計測|ORT 使用終了)$/.test(phase)) {
      active.fixtureObservations = [...(active.fixtureObservations ?? []).slice(-139), entry]
    }
    if (active && (completed || phase.endsWith('開始') || phase.endsWith('Worker 起動要求') || phase.includes('エラー') || phase === '失敗' || phase.startsWith('メモリ予算') || phase.endsWith('解放処理結果') ||
        /(?:ORT 使用終了|ランタイム診断計測|Tokenizer ORT 構成計測|初期化失敗工程)$/.test(phase))) {
      // Persist bounded metadata only. Detailed runtime events stay in the current session.
      const keys = ['stage', 'context', 'route', 'offset', 'length', 'completed', 'milliseconds', 'readBytes', 'transferBytes', 'managedBytes', 'budgetBytes', 'reserveBytes', 'remainingBytes', 'releasedCount', 'failureCount', 'failedPhase', 'parentVisibility', 'childVisibility', 'childMilliseconds', 'frameWidth', 'frameHeight', 'observedGPUBytesAtDestroy', 'observedWasmBytesAtDestroy', 'error', 'status', 'physicalRelease', 'observedWasmBytes',
        'moduleLoads', 'wasmInstantiationAttemptsObserved', 'wasmInstancesObserved', 'smallProbeSessionCreates',
        'fixtureSessionCreates', 'modelSessionCreates', 'moduleLoadMilliseconds', 'wasmInstantiationMillisecondsObserved',
        'workersCreated', 'workersTerminated', 'count', 'bytes', 'copyCount', 'copiedBytes', 'avoidedCopyBytes', 'directOutputs', 'transferMode',
        'storageBufferCacheMode', 'token', 'measuredStages', 'bindGroupsCreated', 'commandEncodersCreated', 'commandBuffersFinished',
        'queueSubmissions', 'bufferBytesCreated', 'bufferBytesDestroyed', 'observedBytesAfterRun', 'observedBytesBeforeSessionRelease', 'peakBytesWithoutObservedDestroy',
        'bytesWithoutObservedDestroy', 'cumulativeBindGroupsCreated', 'cumulativeBufferBytesCreated', 'cumulativeBufferBytesDestroyed',
        'inferenceMilliseconds', 'sessionsCreated', 'sessionsReleased', 'backend', 'configuration', 'childOrigins',
        'id', 'contextTokens', 'stateBytes', 'stateTensors', 'logitsBytes', 'workerId', 'target', 'intervalMilliseconds',
        'residentBytes', 'wasmBytes', 'gpuBytes', 'retainedCpuTensorBytes', 'reservedBytes', 'retained', 'maxRetainedStages', 'reason']
      const detail = Object.fromEntries(keys.filter(key => ['number', 'string', 'boolean'].includes(typeof values?.[key]))
        .map(key => [key, values?.[key]]))
      const checkpointEntry = { ...entry, values: detail }
      active.checkpoints = [...active.checkpoints.slice(-31), checkpointEntry]
      if (phase === 'WebGPU トークン計測') {
        active.gpuTokens = [...(active.gpuTokens ?? []).slice(1 - gpuTokenLogLimit), checkpointEntry]
        flush()
      }
      if (phase.endsWith('開始') || phase.endsWith('Worker 起動要求') || phase.startsWith('メモリ予算') || phase === '実 4B トークン計算完了') flush()
      else if (saveTimer.current === undefined) saveTimer.current = window.setTimeout(flush, 1000)
    }
  }

  function routeSupported(values: Record<string, unknown>[], mode: WeightRoute) {
    const requirements = mode === 'A' ? ['jspi', 'clone', 'blobRange', 'crossOriginBlob'] :
      ['opfs', 'locks', runtime === 'JSPI' ? 'jspi' : 'asyncify']
    return values.length === 3 && values.every(value =>
      ['secureContext', 'worker', 'webgpu', 'messageChannel', ...requirements].every(key => value[key] === true))
  }

  function requireCheckpoint() {
    const active = checkpoint.current
    if (!active || !saveIframeCheckpoint(active)) {
      setPersistence(false)
      throw new Error('安全条件: 工程開始前の診断ログを保存できません。')
    }
  }

  const budgetBytes = Math.floor(Number(budgetMiB) * 1024 * 1024)
  const reserveBytes = Math.floor(Number(reserveMiB) * 1024 * 1024)
  const budgetSet = Number.isSafeInteger(budgetBytes) && budgetBytes > 0 &&
    Number.isSafeInteger(reserveBytes) && reserveBytes >= 0 && reserveBytes < budgetBytes

  async function start(kind: 'prepare-device' | 'connect' | 'run' | 'environment' | 'supply' | 'cache' | TokenCount) {
    if (operation.current) return
    const record: IframeCheckpoint = { build: buildId, operation: String(kind), started: Date.now(), outcome: 'running', checkpoints: [],
      storageBufferCacheMode: storageBufferCacheMode ?? 'default' }
    if (typeof kind === 'number' && !saveIframeCheckpoint(record)) {
      setPersistence(false)
      setPhase('安全条件による保留')
      setError('開始前の診断記録を保存できません。')
      return
    }
    operation.current = true
    stopping.current = false
    setError('')
    setOutput(undefined)
    setBusy(true)
    onRunning(true)
    setLastCompleted('未実行')
    timings.current = {}
    checkpoint.current = record
    flush()
    if (kind === 'connect' || kind === 'prepare-device') {
      setElapsedSeconds(0)
      setPreparationStarted(performance.now())
    }
    if (kind === 'connect' || kind === 'prepare-device' || kind === 'environment') setEnvironments([])
    if (typeof kind !== 'number' && kind !== 'run') {
      setCachePass(false)
      setPassed(0)
      if (kind !== 'cache') setSmallPass(false)
    }
    if (typeof kind === 'number') setPassed(kind === 1 ? 0 : kind / 2)
    setPhase(kind === 'connect' || kind === 'prepare-device' ? '接続・初期化中' : kind === 'environment' ? '実行環境確認中' :
      kind === 'cache' ? '固定キャッシュ確認中' : typeof kind === 'number' ? '実 4B 推論中' : '小型モデル比較中')
    try {
      if (kind === 'connect' || kind === 'prepare-device') {
        if (kind === 'prepare-device') {
          report('実機準備・接続 開始')
          requireCheckpoint()
        }
        setFirstTrial(false); setChunkedPrefill(false); setProfile('Ultra Low Memory'); setPrompt(fixedTrialPrompt); setSitesConfirmed(false)
        await backend.connect(urls, (step, values) => {
          report(step, values)
          if (!stopping.current && !values?.error) setPhase(step)
        })
        setPhase('3 ステージ接続済み')
        if (kind === 'prepare-device') {
          setPhase('実行環境確認中')
          report('実機準備・環境検査 開始')
          requireCheckpoint()
          const capabilities = await backend.checkEnvironment(report)
          setEnvironments(capabilities)
          if (stopping.current) throw new Error('実機準備を停止しました。')
          if (!routeSupported(capabilities, route) || capabilities.some(value => value.shaderF16 !== true)) {
            throw new Error('安全条件: 選択した経路と実4Bに必要な機能が揃っていません。')
          }
          setPhase('小型モデル比較中')
          report('実機準備・小型推論 開始')
          requireCheckpoint()
          const usedRuntime = route === 'A' ? 'JSPI' : runtime
          const result = await backend.runStaged(report, budgetBytes, usedRuntime, undefined, 1, route, reserveBytes,
            false, undefined, 'Ultra Low Memory', undefined, storageBufferCacheMode, fixtureSteps)
          if (stopping.current) throw new Error('実機準備を停止しました。')
          setOutput(result)
          setSmallPass(true)
          setPhase('固定キャッシュ確認中')
          report('実機準備・固定キャッシュ検査 開始')
          requireCheckpoint()
          await backend.checkCache(report, capabilities, route)
          if (stopping.current) throw new Error('実機準備を停止しました。')
          setCachePass(true)
          setPhase('実機準備完了 · 初回実4Bは手順15')
        }
      } else if (kind === 'environment') {
        setEnvironments(await backend.checkEnvironment(report))
        setPhase('実行環境確認完了')
      } else if (kind === 'cache') {
        await backend.checkCache(report, environments, route)
        setCachePass(true)
        setPhase('固定キャッシュ確認完了')
      } else if (kind === 'run') {
        setOutput(await backend.run(report))
        setPhase('小型比較合格')
      } else {
        const result = await backend.runStaged(report, budgetBytes, route === 'A' ? 'JSPI' : runtime,
          kind === 'supply' ? undefined : prompt, kind === 'supply' ? 1 : kind, route, reserveBytes, sitesConfirmed, chunkedPrefill ? 64 : undefined, profile,
          typeof kind === 'number' ? requireCheckpoint : undefined, storageBufferCacheMode, fixtureSteps)
        setOutput(result)
        if (kind === 'supply') setSmallPass(true)
        else { setPassed(kind); setFirstTrial(true) }
        setPhase(kind === 'supply' ? '重み供給・分散初期化合格' : '実 4B 推論完了')
      }
      checkpoint.current.outcome = 'passed'
    } catch (cause) {
      checkpoint.current.outcome = stopping.current ? 'stopped' : 'failed'
      checkpoint.current.error = String(cause)
      if (mounted.current && !stopping.current) {
        setError(String(cause))
        setPhase(/予算|安全条件|別サイト構成|公式ハッシュの記録/.test(String(cause)) ? '安全条件による保留' : '失敗')
        report('失敗', { error: String(cause) })
      }
    } finally {
      flush()
      operation.current = false
      if (mounted.current) {
        setPreparationStarted(undefined)
        setBusy(false)
        onRunning(false)
      }
    }
  }

  async function stop() {
    stopping.current = true
    setSmallPass(false)
    setPassed(0)
    setConfirmed(false)
    setFirstTrial(false)
    setPrompt(fixedTrialPrompt)
    setSitesConfirmed(false)
    setEnvironments([])
    setCachePass(false)
    const failure = await backend.stop(report)
    if (failure) {
      setError(String(failure))
      setPhase('停止・一部の解放要求結果は未確認')
      report('停止・一部の解放要求結果は未確認', { error: String(failure) })
    } else {
      setPhase('停止・解放済み')
      report('停止・解放済み')
    }
  }

  async function copy() {
    const text = JSON.stringify({ previous, checkpoint: checkpoint.current ?? readIframeCheckpoint(), interrupted: readInterruptedIframeCheckpoint(), build: buildId, userAgent: navigator.userAgent, phase, stages, output, error, budgetBytes, reserveBytes, timings: timings.current, ram: '未計測', processIsolation: '未確認', lastCompleted, log }, null, 2)
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus('iframe 診断ログをコピーしました。')
    } catch {
      setCopyText(text)
      setCopyStatus('診断ログを選択してコピーしてください。')
    }
  }

  useEffect(() => {
    if (!presetRequest || handledPreset.current === presetRequest || disabled || busy || live || !headBudgetPassed) return
    handledPreset.current = presetRequest
    setUrls(['https://axforge-prep.github.io/axforge-stage/iframe-stage.html', 'https://axforge-runtime.github.io/axforge-stage/iframe-stage.html', ''])
    setBudgetMiB('1536'); setReserveMiB('256'); setRoute('A'); setRuntime('JSPI')
    setProfile('Ultra Low Memory'); setFixtureSteps(1); setStorageBufferCacheMode(undefined); setChunkedPrefill(false); setPrompt(fixedTrialPrompt)
    setConfirmed(false); setSmallPass(false); setCachePass(false); setPassed(0); setFirstTrial(false)
    setPendingPreset(true)
  }, [presetRequest, disabled, busy, live, headBudgetPassed])
  useEffect(() => {
    if (!pendingPreset || disabled || busy || live || !headBudgetPassed || operation.current) return
    setPendingPreset(false)
    void start('prepare-device')
  }, [pendingPreset, disabled, busy, live, headBudgetPassed, budgetMiB, reserveMiB, route, runtime, urls])
  const routeA = routeSupported(environments, 'A')
  const routeB = routeSupported(environments, 'B')
  const routeReady = route === 'A' ? routeA : routeB
  const availability = (supported: boolean) => environments.length === 0
    ? (phase === '実行環境確認中' ? '検証中' : '未検証') : supported ? '利用可能' : '利用不可'
  const siteStatus = connected ? deploymentSites(new URL(location.href), stages.map(stage => new URL(stage.origin))) : 'unknown'
  const missingStageUrl = stageEndpoints(urls).some(url => !url)
  const sitesReady = siteStatus === 'distinct' || (siteStatus === 'unknown' && sitesConfirmed)
  const canGenerate = headBudgetPassed && sitesReady && routeReady && connected && smallPass && cachePass && confirmed && budgetSet &&
    !!prompt.trim() && storageBufferCacheMode !== 'disabled' && !disabled && !busy
  return <section className="grid gap-2" aria-label="別サイト iframe 診断">
    <p>各ステージの iframe URL を設定し、小型モデルで出力を比較します。ブラウザーのプロセス分離や物理 RAM の解放時刻はこの診断では計測できません。</p>
    {stageIds.map(stage => {
      const status = stages.find(item => item.stage === stage)
      return <div key={stage} className="grid gap-1">
        <label className="grid gap-1">Stage {stage} URL
          <input type="url" value={urls[stage - 1]} disabled={disabled || busy || live}
            placeholder={stage === 3 ? '子C（空欄は Stage 1 と同じ子A）' : undefined}
            onChange={event => setUrls(current => current.map((value, index) => index === stage - 1 ? event.target.value : value))} />
        </label>
        <p className="break-all">Stage {stage} · {status?.state ?? '未接続'} · {status?.origin ?? 'origin 未確定'}
          {status?.protocol && <> · プロトコル {status.protocol} · {status.build}</>}
          {status?.milliseconds !== undefined && <> · {status.timing} {status.milliseconds.toFixed(1)} ms</>}
          {status?.heartbeatMs !== undefined && <> · ハートビート {status.heartbeatMs.toFixed(1)} ms</>}
        </p>
        {status?.error && <p role="alert">{status.error}</p>}
      </div>
    })}
    <div className="diagnostic-actions">
      <button disabled={disabled || busy || live} onClick={() => {
        setUrls(["https://axforge-prep.github.io/axforge-stage/iframe-stage.html", "https://axforge-runtime.github.io/axforge-stage/iframe-stage.html", ""])
        setBudgetMiB("1536"); setReserveMiB("256"); setRoute("A"); setRuntime("JSPI")
        setProfile("Ultra Low Memory"); setFixtureSteps(1); setStorageBufferCacheMode(undefined); setChunkedPrefill(false); setPrompt(fixedTrialPrompt)
        setConfirmed(false); setSmallPass(false); setCachePass(false); setPassed(0); setFirstTrial(false)
      }}>iPhone 16e 安定動作優先プリセットを適用</button>
      <button disabled={disabled || busy || live || !budgetSet || missingStageUrl}
        onClick={() => void start('prepare-device')}>実機検証の事前準備をまとめて実行</button>
      <button disabled={disabled || busy || live || missingStageUrl} onClick={() => void start('connect')}>9. 3 ステージ接続・再接続</button>
      <button disabled={disabled || busy || !connected} onClick={() => void start('environment')}>9a. iframe 実行環境を確認</button>
      <button disabled={disabled || busy || !connected} onClick={() => void start('run')}>10. iframe 小型三分割テスト</button>
      <button disabled={!live && !busy} onClick={stop}>11. iframe 停止・解放</button>
      <button disabled={!log.length && !previous && !savedInterrupted} onClick={() => void copy()}>12. iframe 診断ログをコピー</button>
    </div>
    <label>13. 管理対象メモリ予算 (MiB)
      <input type="number" min="0.001" step="any" value={budgetMiB} disabled={busy || disabled}
        onChange={event => { setBudgetMiB(event.target.value); setSmallPass(false); setCachePass(false); setPassed(0) }} />
    </label>
    <label>13a. 外部重みの供給経路
      <select value={route} disabled={busy || disabled} onChange={event => {
        setRoute(event.target.value as WeightRoute); setSmallPass(false); setCachePass(false); setPassed(0); setConfirmed(false)
      }}>
        <option value="A">A. JSPI と親 OPFS の Blob 直接供給</option>
        <option value="B">B. iframe の一時 OPFS</option>
      </select>
    </label>
    <label>13b. 安全余裕 (MiB)
      <input type="number" min="0" step="any" value={reserveMiB} disabled={busy || disabled}
        onChange={event => { setReserveMiB(event.target.value); setSmallPass(false); setCachePass(false); setPassed(0) }} />
    </label>
    <label>iframe の WASM ランタイム
      <select value={route === 'A' ? 'JSPI' : runtime} disabled={busy || disabled || route === 'A'} onChange={event => {
        setRuntime(event.target.value as Backend); setSmallPass(false); setCachePass(false); setPassed(0)
      }}>
        <option>Asyncify</option><option>JSPI</option>
      </select>
    </label>
    <label>WebGPU ストレージバッファのキャッシュ方式
      <select value={storageBufferCacheMode ?? ''} disabled={busy || disabled} onChange={event => {
        setStorageBufferCacheMode(checkStorageBufferCacheMode(event.target.value || undefined))
        setSmallPass(false); setCachePass(false); setPassed(0); setConfirmed(false)
      }}>
        <option value="">ORT 既定</option>
        {storageBufferCacheModes.map(mode => <option key={mode} value={mode}>{mode === 'disabled' ? 'disabled（小型診断のみ）' : mode}</option>)}
      </select>
    </label>
    <p>実 RAM は未計測です。予算は管理対象バッファと既知の処理量の見積もりに適用します。経路 A は JSPI で必要範囲を読み込みます。経路 B は一時 OPFS に書き込み、終了時に削除します。</p>
    <label>
      <input type="checkbox" checked={chunkedPrefill} disabled={busy || disabled || !firstTrial}
        onChange={event => { setChunkedPrefill(event.target.checked); setPassed(0) }} /> 実験用の64トークン分割 prefill
    </label>
    <label>実験用のリソース再利用
      <select value={profile} disabled={busy || disabled} onChange={event => {
        const next = event.target.value as LifecycleProfile
        if (next === 'Retained Stages' || profile === 'Retained Stages') {
          setSmallPass(false); setCachePass(false); setConfirmed(false)
        }
        if (next === 'Retained Stages') setFixtureSteps(2)
        setProfile(next); setPassed(0)
      }}>
        {lifecycleProfiles.map(value => <option key={value} disabled={!firstTrial && (value === 'Balanced' || value === 'Performance')}>{value}</option>)}
      </select>
    </label>
    <label>小型試験のステップ数
      <select value={fixtureSteps} disabled={busy || disabled} onChange={event => setFixtureSteps(event.target.value === '2' ? 2 : 1)}>
        <option value="1">1</option><option value="2">2</option>
      </select>
    </label>
    <label>実4B の入力
      <textarea value={prompt} readOnly={!firstTrial} disabled={busy || disabled} onChange={event => { setPrompt(event.target.value); setPassed(0) }} />
    </label>
    <p>別サイト構成 {siteStatus === 'distinct' ? '確認済み' : siteStatus === 'same' ? '安全条件による保留（同一サイト）' : '未確認'}。実機確認待ちの初回は固定入力で1トークンを検証します。</p>
    {connected && siteStatus === 'unknown' && <label>
      <input type="checkbox" checked={sitesConfirmed} disabled={busy || disabled}
        onChange={event => setSitesConfirmed(event.target.checked)} /> 配備先の schemeful site と公開サフィックスを照合し、親・準備側・実行側が別サイトであることを確認した
    </label>}
    <label><input type="checkbox" checked={confirmed} disabled={busy || disabled}
      onChange={event => setConfirmed(event.target.checked)} /> {route === 'B' ? '重みの一時保存と実4B処理を許可する' : '実4B処理を許可する'}</label>
    <div className="diagnostic-actions">
      <button disabled={disabled || busy || !connected || !budgetSet || !routeReady}
        onClick={() => void start('supply')}>14. 小型重み供給・分散初期化テスト</button>
      <button disabled={disabled || busy || !connected || !smallPass}
        onClick={() => void start('cache')}>14a. {route === 'B' ? '固定キャッシュと一時 OPFS 容量を確認' : '固定キャッシュと外部重み範囲を確認'}</button>
      {([1, 2, 4, 8, 16] as const).map((count, index) => <button key={count}
        disabled={!canGenerate || (count > 1 && passed < count / 2)}
        onClick={() => void start(count)}>{15 + index}. iframe 実 4B {count} トークン</button>)}
    </div>
    <p role="status">{phase}{output && <> · 出力 {Array.isArray(output) ? output.join(', ') : JSON.stringify(output)}</>}</p>
    {preparationStarted !== undefined && <p role="timer">経過時間 {elapsedSeconds} 秒</p>}
    <MemoryDiagnostics events={log} route={route} />
    {lastCompleted !== '未実行' && <p>最後に完了した工程 {lastCompleted}</p>}
    <p>経路 A {availability(routeA)} · 経路 B {availability(routeB)} · 経路 C は手順8で Sequential を選択して検証</p>
    <p>{environments.length === 0 ? '接続後に手順9aで機能を確認してください。' :
      routeReady && smallPass
        ? cachePass ? headBudgetPassed ? '実4Bを試す場合は確認欄を選び、手順15から進めてください。' : 'Output Head 分離とメモリ予算を確認し、全工程が1280 MiB以内であることを確認してください。' : '手順14で検証成功。実4Bを試す場合は手順14aで固定キャッシュを確認してください。'
        : routeReady ? '予算を入力し、手順14で選択中の経路を検証してください。' :
        '利用可能な経路を手順13aで選択してください。Sequential は手順8から選べます。'}</p>
    {environments.map((value, index) => <p key={index}>Stage {index + 1} · {
      [['secureContext', 'Secure Context'], ['worker', 'Worker'], ['webgpu', 'WebGPU'], ['shaderF16', 'shader-f16'],
        ['jspi', 'JSPI'], ['asyncify', 'Asyncify'], ['clone', 'File クローン'], ['crossOriginBlob', '別 origin File 供給'],
        ['blobRange', 'Blob 範囲'], ['opfs', 'OPFS'], ['locks', 'Web Locks'], ['storageEstimate', '容量見積もり'],
        ['messageChannel', 'MessageChannel'], ['crossOriginIframe', '別 origin iframe']].map(([key, label]) =>
        label + ' ' + (value[key] === true ? '利用可能' : value[key] === false ? '利用不可' : '未検証')).join(' · ')
    } · 別 site 判定・物理プロセス分離 未検証</p>)}
    {previous && <p>前回の記録 {previous.outcome === 'running' ? '終了記録なし（原因未確認）' : previous.outcome}
      {' · 最後の開始 '}{[...previous.checkpoints].reverse().find(entry => entry.phase.endsWith('開始'))?.phase ?? '記録なし'}
      {' · 最後の完了 '}{[...previous.checkpoints].reverse().find(entry => entry.values?.completed === true)?.phase ?? '完了工程の記録なし'}</p>}
    {!persistence && <p role="status">永続診断ログの保存に失敗しました。</p>}
    {error && <p role="alert">{error}</p>}
    {copyStatus && <p role="status">{copyStatus}</p>}
    {copyText && <textarea aria-label="iframe 診断ログ" rows={6} readOnly value={copyText} />}
  </section>
}
