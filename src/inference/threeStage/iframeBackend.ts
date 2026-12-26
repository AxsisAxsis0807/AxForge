import { checkRuntimeDiagnostic, type RuntimeDiagnostic } from './runtimeDiagnostic'
import { cachedFile } from '../storage'
import { plan } from './recipe'
import { PipelineCache } from './pipelineCache'
import { graphSpec, maxGraphBytes } from './realStage'
import { lifecyclePolicy, retentionAllowance, type LifecycleProfile } from './lifecycle'
import type { PrefillSize } from './prefill'
import { buildIdentity, checkBuildIdentity } from './buildIdentity'
import { checkTrialPrefix, checkTrialStart, deploymentSites, stageEndpoints } from './trial'
import { modelEstimates, modelSequence, preflightModel, tensorBytes } from './partitionLoad'
import type { TokenCount } from './protocol'
import { generateDiagnostic, runFixture, verifyIframeCache, withDiagnosticLock } from './controller'
import type { SplitGraph } from './outputHead'
import { bufferBytes, initialWasmBytes, memoryBytes, MemoryBudgetExceeded, MemoryBudget, modelBudgetBytes, modelReserveBytes } from './memoryBudget'
import { checkedPackets, iframeVersion, isEnvelope, stageIds, stageUrl, type ReplyKind, type RequestKind, type StageId } from './iframeProtocol'
import { runStagedJob, type StageCommand, type WeightReferences, type WeightRoute } from './stagedInference'
import type { Backend, Reporter, Result } from './protocol'
import type { Step } from './sequential'
import type { Packets } from './tensors'
import { checkStorageBufferCacheMode, type StorageBufferCacheMode } from './storageCache'

type StageState = '接続中' | '初期化中' | '待機中' | '実行中' | '解放済み' | '異常終了・解放済み'
export type StageStatus = {
  stage: StageId
  origin: string
  state: StageState
  milliseconds?: number
  heartbeatMs?: number
  build?: string
  protocol?: number
  timing?: '接続・初期化' | '実行往復'
  error?: string
}
type Pending = {
  runId: number
  expected: ReplyKind
  report?: Reporter
  resolve: (response: Record<string, unknown>) => void
  reject: (error: Error) => void
}
const stopped = () => new DOMException('iframe を停止・解放しました。', 'AbortError')
class StageDeadlineExceeded extends Error {}

class IframeStage {
  private frame: HTMLIFrameElement | undefined
  private port: MessagePort | undefined
  private requestId = 0
  private pending = new Map<number, Pending>()
  private heartbeat: number | undefined
  private heartbeatRequest: number | undefined
  private heartbeatPaused = false
  private status: StageStatus

  private options: {
    stage: StageId
    url: URL
    publish: (status: StageStatus) => void
    onFailure: (stage: StageId, error: unknown) => void
    timeout: number
    report: Reporter
  }

  constructor(options: IframeStage['options']) {
    this.options = options
    this.status = { stage: options.stage, origin: options.url.origin, state: '接続中' }
  }

  private update(values: Partial<StageStatus>) {
    this.status = { ...this.status, ...values }
    this.options.publish(this.status)
  }

  private exchange(kind: RequestKind, expected: ReplyKind, runId: number, packets?: Packets,
    transfer: Transferable[] = [], send?: (request: object) => void, fields?: object, report?: Reporter, timeout?: number) {
    const id = ++this.requestId
    const request = { version: iframeVersion, stage: this.options.stage, requestId: id, runId, kind, packets, ...fields }
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id)
        const action = (fields as { action?: string } | undefined)?.action
        const error = new StageDeadlineExceeded(`Stage ${this.options.stage} · ${action ?? kind} がタイムアウトしました。`)
        reject(error)
        if (kind !== 'ping') (report ?? this.options.report)('iframe 処理期限超過', {
          stage: this.options.stage, context: this.origin, kind, action, runId, requestId: id, error: String(error),
        })
      }, timeout ?? this.options.timeout)
      this.pending.set(id, {
        runId, expected, report,
        resolve: response => { window.clearTimeout(timer); resolve(response) },
        reject: error => { window.clearTimeout(timer); reject(error) },
      })
      try {
        if (send) send(request)
        else this.port!.postMessage(request, transfer)
      } catch (error) {
        this.pending.delete(id)
        window.clearTimeout(timer)
        reject(error)
      }
    })
  }

  async connect() {
    this.update({ state: '接続中' })
    const started = performance.now()
    let phase = 'iframe 読み込み開始'
    const progress = (next: string, values?: Record<string, unknown>) => {
      phase = next
      this.options.report('Stage ' + this.options.stage + ' · ' + next, {
        ...values, stage: this.options.stage, context: this.origin, milliseconds: performance.now() - started,
      })
    }
    progress(phase, { parentVisibility: document.visibilityState })
    const frame = this.frame = document.createElement('iframe')
    // Give WebKit an in-viewport layout box while keeping this transport frame non-interactive.
    frame.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none'
    frame.tabIndex = -1
    frame.setAttribute('aria-hidden', 'true')
    frame.loading = 'eager'
    frame.title = 'AxForge Stage ' + this.options.stage
    frame.referrerPolicy = 'no-referrer'
    frame.sandbox.add('allow-scripts', 'allow-same-origin')
    this.options.url.searchParams.set('stage', String(this.options.stage))
    frame.src = this.options.url.href

    const channel = new MessageChannel()
    this.port = channel.port1
    this.port.onmessageerror = () => this.options.onFailure(this.options.stage, new Error('iframe 応答を読み取れません。'))
    this.port.onmessage = ({ data, ports }: MessageEvent<unknown>) => {
      for (const port of ports) port.close()
      if (ports.length || !isEnvelope(data) || data.stage !== this.options.stage) return
      const pending = this.pending.get(data.requestId)
      if (!pending || data.runId !== pending.runId) return
      if (data.kind === 'stage-event' && typeof data.phase === 'string' && data.phase.length <= 200 &&
          (data.values === undefined || (data.values && typeof data.values === 'object'))) {
        pending.report?.(data.phase, { ...data.values, stage: data.stage, context: this.options.url.origin })
        return
      }
      if (data.kind === 'error' && typeof data.error === 'string' && data.error.length <= 1000) {
        this.pending.delete(data.requestId)
        pending.reject(new Error(data.error))
      } else if (data.kind === pending.expected) {
        this.pending.delete(data.requestId)
        pending.resolve(data)
      }
    }

    this.port.start()
    let transferred = false
    try {
      const connected = await this.exchange('connect', 'connected', 0, undefined, [], request => {
        frame.onload = () => {
          // Only this WindowProxy at the configured origin can receive the port.
          // The ACK comes back on that exclusive port, never on the global listener.
          try {
            const bounds = frame.getBoundingClientRect()
            progress('iframe 読み込み完了', { completed: true, frameWidth: bounds.width, frameHeight: bounds.height })
            progress('MessageChannel 接続開始')
            frame.contentWindow!.postMessage(request, this.options.url.origin, [channel.port2])
            transferred = true
            frame.onload = () => this.options.onFailure(this.options.stage, new Error('接続中の iframe が再読み込みされました。'))
          } catch (error) {
            this.options.onFailure(this.options.stage, error)
          }
        }
        frame.onerror = () => this.options.onFailure(this.options.stage, new Error('iframe を読み込めません。'))
        document.body.appendChild(frame)
      }, { identity: buildIdentity })
      checkBuildIdentity(connected.identity)
      progress('MessageChannel 接続完了', { completed: true })
      if (!this.port) throw stopped()
      this.update({ state: '初期化中' })
      progress('init 送信開始')
      await this.exchange('init', 'ready', 0, undefined, [], undefined, undefined, progress)
      if (!this.port) throw stopped()
      progress('ready 受信完了', { completed: true })
    } catch (error) {
      progress('接続・初期化エラー', { failedPhase: phase, error: String(error) })
      throw error
    } finally {
      // After transfer the child owns port2. Only close an unsent endpoint.
      if (!transferred) channel.port2.close()
    }
    this.update({ state: '待機中', build: buildIdentity.build, protocol: iframeVersion, timing: '接続・初期化', milliseconds: performance.now() - started })
    this.scheduleHeartbeat()
  }

  private scheduleHeartbeat() {
    if (!this.port || this.heartbeatPaused || this.heartbeat !== undefined || this.heartbeatRequest !== undefined) return
    this.heartbeat = window.setTimeout(async () => {
      this.heartbeat = undefined
      const id = this.heartbeatRequest = this.requestId + 1
      const started = performance.now()
      try {
        await this.exchange('ping', 'pong', 0)
        if (!this.port || this.heartbeatRequest !== id) return
        this.update({ heartbeatMs: performance.now() - started })
      } catch (error) {
        if (this.port && this.heartbeatRequest === id) {
          this.options.report('iframe 待機中のハートビート失敗', { stage: this.options.stage, context: this.origin, error: String(error) })
          this.options.onFailure(this.options.stage, error)
        }
      } finally {
        if (this.heartbeatRequest === id) {
          this.heartbeatRequest = undefined
          this.scheduleHeartbeat()
        }
      }
    }, 3000)
  }

  pauseHeartbeat() {
    this.heartbeatPaused = true
    window.clearTimeout(this.heartbeat)
    this.heartbeat = undefined
    const id = this.heartbeatRequest
    this.heartbeatRequest = undefined
    if (id !== undefined) {
      const ping = this.pending.get(id)
      this.pending.delete(id)
      ping?.reject(new DOMException('ステージ処理の開始により ping を取り消しました。', 'AbortError'))
      this.options.report('iframe 処理開始に伴うハートビート延期', { stage: this.options.stage, context: this.origin, requestId: id })
    }
  }

  resumeHeartbeat() {
    this.heartbeatPaused = false
    this.scheduleHeartbeat()
  }

  async run(step: Step, runId: number, packets: Packets, transfer: ArrayBuffer[]) {
    this.update({ state: '実行中' })
    const started = performance.now()
    const reply = await this.exchange('run', 'result', runId, packets, transfer)
    if (!this.port) throw stopped()
    const output = checkedPackets(reply.packets, step.outputs)
    this.update({ state: '待機中', timing: '実行往復', milliseconds: performance.now() - started })
    return output
  }

  async command(runId: number, fields: StageCommand, transfer: ArrayBuffer[], report: Reporter) {
    const timed = fields.action === 'prepare' || fields.action === 'infer' || fields.action === 'resume' || fields.action === 'certify-head'
    const started = performance.now()
    if (timed || fields.action === 'begin') this.update({ state: '実行中' })
    try {
      return await this.exchange('real', 'real-result', runId, undefined, transfer, undefined, fields, report,
        fields.action === 'infer' || fields.action === 'resume' ? 30 * 60_000 :
          fields.action === 'cancel' ? 5000 : fields.action === 'release-retained' ? 15_000 : undefined)
    } catch (error) {
      if (error instanceof StageDeadlineExceeded && ['probe', 'blob-probe', 'prepare', 'certify-head'].includes(fields.action)) {
        this.options.onFailure(this.options.stage, error)
      }
      throw error
    } finally {
      if (this.port && (timed || fields.action === 'cancel')) {
        this.update({ state: '待機中', timing: '実行往復', milliseconds: performance.now() - started })
      }
    }
  }

  get origin() { return this.options.url.origin }

  dispose(reason: Error, error?: unknown) {
    window.clearTimeout(this.heartbeat)
    this.heartbeat = undefined
    this.heartbeatRequest = undefined
    for (const pending of this.pending.values()) pending.reject(reason)
    this.pending.clear()
    if (this.port) {
      const port = this.port
      this.port = undefined
      try {
        port.postMessage({ version: iframeVersion, stage: this.options.stage, requestId: ++this.requestId, runId: 0, kind: 'release' })
      } catch {
        // The remote endpoint may already be gone. Continue local teardown.
      } finally {
        port.onmessage = null
        port.onmessageerror = null
        port.close()
        if (this.frame) {
          this.frame.onload = null
          this.frame.onerror = null
          this.frame.remove()
          this.frame = undefined
        }
      }
    }
    this.update(error === undefined ? { state: '解放済み' } : { state: '異常終了・解放済み', error: String(error) })
  }
}

// The stages can share a WebKit process, including stages hosted on the same child site.
function pauseHeartbeats(clients: IframeStage[]) {
  clients.forEach(client => client.pauseHeartbeat())
  return () => clients.forEach(client => client.resumeHeartbeat())
}

export class CrossSiteIframeBackend {
  private stages: IframeStage[] = []
  private state: 'idle' | 'connecting' | 'ready' | 'running' = 'idle'
  private operation: AbortController | undefined
  private runId = 0
  private staged = false
  private runtimeDiagnostics = new Map<IframeStage, RuntimeDiagnostic[]>()
  private smallCheck: string | undefined
  private cacheCheck: WeightRoute | undefined
  private failedReuseSettings?: string
  private initialPassed = false
  private trial: { key: string; ids: number[] } | undefined
  private wholePrefill: { key: string; ids: number[] } | undefined
  private activeRoute: WeightRoute | undefined
  private stopping: Promise<unknown> | undefined
  private pageHide = () => this.stop()

  private publish: (status: StageStatus) => void
  private timeout: number

  constructor(publish: (status: StageStatus) => void, timeout = 30_000) {
    this.publish = publish
    this.timeout = timeout
  }

  async connect(values: string[], report: Reporter = () => {}) {
    if (this.state !== 'idle' || this.stopping) throw new Error('先に既存の接続を停止してください。')
    const urls = stageEndpoints(values).map(stageUrl)
    if (urls.some(url => url.origin === location.origin)) throw new Error('親画面と異なる origin を指定してください。')
    if (urls[2].origin === urls[1].origin && urls[2].origin !== urls[0].origin) {
      throw new Error('Stage 3 は子Aまたは子Bと異なる専用の子Cを指定してください。')
    }
    const operation = this.operation = new AbortController()
    this.state = 'connecting'
    window.addEventListener('pagehide', this.pageHide, { once: true })
    const clients = this.stages = stageIds.map((id, index) =>
      new IframeStage({
        stage: id, url: urls[index], publish: this.publish, timeout: this.timeout, report,
        onFailure: (stage, error) => {
          if (this.stages === clients) this.release(stage, error)
        },
      }))
    const resumeHeartbeats = pauseHeartbeats(clients)
    try {
      for (const [index, client] of clients.entries()) {
        operation.signal.throwIfAborted()
        try {
          await client.connect()
        } catch (error) {
          if (this.stages === clients) this.release(stageIds[index], error)
          throw error
        }
      }
      operation.signal.throwIfAborted()
      this.state = 'ready'
    } finally {
      resumeHeartbeats()
      if (this.operation === operation) this.operation = undefined
    }
  }

  async run(report: Reporter) {
    if (this.state !== 'ready') throw new Error('3 ステージの接続を確認してください。')
    const clients = this.stages
    const operation = this.operation = new AbortController()
    const runId = ++this.runId
    this.state = 'running'
    const resumeHeartbeats = pauseHeartbeats(clients)
    try {
      return await runFixture('Asyncify', operation.signal, report, async (step, inputs, transfer) => {
        operation.signal.throwIfAborted()
        const stage = stageIds[step.stage - 1]
        report('iframe Stage ' + stage, { runId, transferBytes: transfer.reduce((size, buffer) => size + buffer.byteLength, 0) })
        try {
          return await clients[stage - 1].run(step, runId, inputs, transfer)
        } catch (error) {
          if (this.stages === clients) this.release(stage, error)
          throw error
        }
      })
    } finally {
      resumeHeartbeats()
      if (this.operation === operation) {
        this.operation = undefined
        this.state = 'ready'
      }
    }
  }

  async checkEnvironment(report: Reporter) {
    if (this.state !== 'ready') throw new Error('3 ステージに接続してください。')
    this.runtimeDiagnostics.clear()
    this.smallCheck = undefined
    this.cacheCheck = undefined
    this.trial = undefined
    this.wholePrefill = undefined
    const operation = this.operation = new AbortController()
    this.state = 'running'
    const resumeHeartbeats = pauseHeartbeats(this.stages)
    try {
      return await withDiagnosticLock(false, async () => {
        const environments: Record<string, unknown>[] = []
        for (const client of this.stages) {
          operation.signal.throwIfAborted()
          let value: Record<string, unknown> | undefined
          try {
            const reply = await client.command(++this.runId, { action: 'probe' }, [], report)
            value = reply.environment as Record<string, unknown> | undefined
            if (Array.isArray(reply.runtimeDiagnostics)) {
              this.runtimeDiagnostics.set(client, reply.runtimeDiagnostics)
            }
          } catch (error) {
            operation.signal.throwIfAborted()
            report('iframe Worker 環境検査失敗', { context: client.origin, error: String(error) })
          }
          let crossOriginBlob = false
          try {
            const reply = await client.command(++this.runId, { action: 'blob-probe', sample: new File(['abc'], 'probe.bin') }, [], report)
            crossOriginBlob = reply.crossOriginBlob === true
          } catch (error) {
            operation.signal.throwIfAborted()
            report('別 origin File 供給不可', { context: client.origin, error: String(error) })
          }
          environments.push({ worker: false, ...value, messageChannel: true, crossOriginIframe: true, crossOriginBlob })
        }
        return environments
      })
    } finally {
      resumeHeartbeats()
      if (this.operation === operation) {
        this.operation = undefined
        this.state = 'ready'
      }
    }
  }

  async checkCache(report: Reporter, environments: Record<string, unknown>[], route: WeightRoute = 'B') {
    if (this.state !== 'ready' || environments.length !== 3) throw new Error('先に iframe の実行環境を確認してください。')
    this.cacheCheck = undefined
    this.trial = undefined
    this.wholePrefill = undefined
    if (!this.smallCheck) throw new Error('先に手順14で小型モデルを検証してください。')
    if (environments.some(value => value.shaderF16 !== true)) throw new Error('実4B に必要な shader-f16 を使えないステージがあります。')
    const operation = this.operation = new AbortController()
    this.state = 'running'
    try {
      const bytes = await verifyIframeCache(operation.signal, report, true)
      if (route === 'A') { this.cacheCheck = route; return }
      for (const [index, { quota, usage }] of environments.entries()) {
        const required = index === 0 ? Math.max(bytes[0], bytes[1]) : index === 2 ? Math.max(bytes[3], bytes[4]) : bytes[2]
        const available = typeof quota === 'number' && typeof usage === 'number' ? quota - usage : undefined
        report('一時 OPFS 容量見積もり', { completed: true, stage: index + 1, context: this.stages[index]?.origin,
          requiredBytes: required, availableBytes: available, estimated: true })
        if (available !== undefined && available < required) throw new Error('Stage ' + (index + 1) + ' の一時 OPFS 容量の見積もりが不足しています。')
      }
      this.cacheCheck = route
    } finally {
      if (this.operation === operation) {
        this.operation = undefined
        this.state = 'ready'
      }
    }
  }

  async runStaged(report: Reporter, limit: number, runtime: Backend, prompt?: string, count: TokenCount = 1, route: WeightRoute = 'B', reserve = 0, sitesConfirmed = false, chunkSize?: PrefillSize, profile: LifecycleProfile = 'Ultra Low Memory', requireCheckpoint?: () => void, storageBufferCacheMode?: StorageBufferCacheMode, fixtureSteps: 1 | 2 = 1) {
    if (this.state !== 'ready' || this.stopping) throw new Error('3 ステージの接続を確認してください。')
    checkStorageBufferCacheMode(storageBufferCacheMode, prompt !== undefined)
    const clients = this.stages
    if (new Set(clients.map(client => client.origin)).size < 2) throw new Error('グラフ準備と実行に異なるステージ origin を設定してください。')
    const policy = lifecyclePolicy(profile, route)
    const settings = JSON.stringify([route, runtime, limit, reserve, storageBufferCacheMode, policy.maxRetainedStages])
    const baselineKey = JSON.stringify([settings, prompt, profile])
    const baseline = this.wholePrefill?.key === baselineKey ? this.wholePrefill.ids : undefined
    const trialKey = JSON.stringify([baselineKey, chunkSize])
    const prefix = this.trial?.key === trialKey ? this.trial.ids : undefined
    const comparison = baseline && baseline.length > (prefix?.length ?? 0) ? baseline : prefix
    if (prompt !== undefined) {
      if (this.smallCheck !== settings || this.cacheCheck !== route) throw new Error('同じ設定で手順14と14aを完了してください。')
      for (const client of clients) {
        const diagnostic = this.runtimeDiagnostics.get(client)?.find(value => value?.backend === runtime)
        checkRuntimeDiagnostic(diagnostic, runtime, client.origin)
      }
      const sites = deploymentSites(new URL(location.href), clients.map(client => new URL(client.origin)))
      if (sites === 'same' || (sites === 'unknown' && !sitesConfirmed)) throw new Error('親・準備側・実行側の別サイト構成を確認してください。')
      checkTrialStart(count, prompt, prefix, this.initialPassed)
      this.trial = prefix && count > 1 ? { key: trialKey, ids: prefix.slice(0, count / 2) } : undefined
    } else {
      this.smallCheck = undefined
      this.cacheCheck = undefined
      this.trial = undefined
      this.wholePrefill = undefined
    }
    const reportBudget: Reporter = (phase, values) => {
      report(phase, values)
      if (phase.endsWith('開始')) requireCheckpoint?.()
    }
    const reportGeneration: Reporter = (phase, values) => {
      report(phase, values)
      // workerRunner reports this synchronously before creating the Worker.
      if (phase.endsWith('Worker 起動要求')) requireCheckpoint?.()
    }
    const budget = prompt === undefined ? new MemoryBudget(limit, reportBudget, reserve) :
      new MemoryBudget(Math.min(limit, modelBudgetBytes), reportBudget, Math.max(reserve, modelReserveBytes))
    let executionBudget = budget
    let pipeline: PipelineCache | undefined
    let allowance = 0
    let resident = false
    let failed = false
    const operation = this.operation = new AbortController()
    this.state = 'running'
    this.staged = true
    this.activeRoute = route
    const resumeHeartbeats = pauseHeartbeats(clients)
    const command = async (stage: number, id: number, fields: StageCommand, transfer: ArrayBuffer[] = []) => {
      if (fields.action === 'cancel' && this.stopping && this.stages === clients) {
        const failure = await this.stopping
        if (failure !== undefined) throw failure
        return {}
      }
      if (this.stages !== clients) throw operation.signal.reason ?? stopped()
      if (fields.action !== 'cancel') operation.signal.throwIfAborted()
      try {
        const reply = await clients[stage - 1].command(id, fields, transfer, report)
        if (fields.action !== 'cancel') operation.signal.throwIfAborted()
        return reply
      } catch (error) {
        if (fields.action === 'cancel' && this.stages === clients && !this.stopping) {
          this.release(stageIds[stage - 1], error)
          report('一時ストレージの解放は未確認・強制切断', { stage, context: clients[stage - 1].origin, error: String(error) })
        }
        throw error
      }
    }
    const references: WeightReferences | undefined = prompt !== undefined && policy.reuseWeightReferences ? { files: new Map() } : undefined
    const closeResident = async () => {
      if (!resident) return
      resident = false
      if (operation.signal.aborted) return
      try {
        await command(1, ++this.runId, { action: 'release-retained' })
      } catch (error) {
        if (this.stages === clients) this.release(1, error)
        report('常駐解放失敗', { error: String(error) })
        throw error
      }
    }
    const certifyHead = async (split?: SplitGraph[]) => {
      if (!split) throw new Error('Output Head の分離検証が未完了です。')
      const retained = split.reduce((bytes, value) => bytes + value.graph.byteLength, 0)
      report('Stage 3・Output Head 実行先', { stage: 3, context: clients[2].origin, outputHeadTarget: 4, completed: true })
      await executionBudget.phase('実行側 Output Head 構造照合', clients[2].origin, retained + 8 * maxGraphBytes, async () => {
        const file = await cachedFile(plan.revision, plan.source_graph)
        if (!file || file.size <= 0 || file.size > maxGraphBytes) throw new Error('固定デコーダーグラフがありません。')
        const source = await file.arrayBuffer()
        const reply = await command(3, ++this.runId, { action: 'certify-head', graph: source }, [source])
        if (reply.certified !== true) throw new Error('実行側の Output Head 構造照合を確認できません。')
      }, 3)
    }
    const dispatch = async (job: Parameters<typeof runStagedJob>[0], transfer: ArrayBuffer[], retained: number) => {
      const retainGraph = job.kind === 'decoder' || (job.kind === 'embedding' && profile === 'Performance')
      const target = job.kind === 'embedding' ? 0 : job.kind === 'fixture' ? -job.stage : job.stage
      const retainTarget = allowance > 0 && (target === 0 || target === -1)
      try {
        let result: Result
        if (retainTarget && resident) {
          const spec = graphSpec(target)
          const sequence = target === 0 ? modelSequence(target, job.inputs) : 1
          const hostBytes = retained + 2 * bufferBytes(Object.values(job.inputs).map(packet => packet.buffer)) +
            2 * tensorBytes(spec.outputs, sequence, sequence)
          if (budget.available(hostBytes + allowance) < 0) {
            await closeResident()
            allowance = 0
            report('常駐解除・逐次解放へ切り替え', { reason: '次の入力と常駐予算の合計', completed: true })
            return dispatch(job, transfer, retained)
          }
          const reply = await budget.phase('常駐セッション推論', clients[0].origin, hostBytes + allowance,
            () => command(1, ++this.runId, { action: 'resume', target, packets: job.inputs,
              governor: { limit: budget.limit, reserve: budget.reserve, baseHostBytes: hostBytes, maxInitializerBytes: 0 } }, transfer), 1)
          result = { packets: checkedPackets(reply.packets, spec.outputs), retained: reply.retained === true,
            gpuCounts: reply.gpuCounts as Result['gpuCounts'] }
        } else {
          const activeBudget = resident ? new MemoryBudget(budget.limit, reportBudget, budget.reserve + allowance) : executionBudget
          result = await runStagedJob({ ...job, storageBufferCacheMode }, transfer, retained, ++this.runId, command, clients.map(client => client.origin),
            activeBudget, operation.signal, report, route, references, retainGraph ? pipeline : undefined, retainTarget ? allowance : undefined)
        }
        if (retainTarget) {
          resident = result.retained === true
          if (!resident) {
            allowance = 0
            report('常駐解除・逐次解放へ切り替え', { reason: '常駐メモリを確認できないか予約量を超過', completed: true })
          }
        }
        return result
      } catch (error) {
        if (!retainTarget && resident && error instanceof MemoryBudgetExceeded && !operation.signal.aborted) {
          try { await closeResident() } catch { throw error }
          if (operation.signal.aborted) throw error
          allowance = 0
          report('常駐解除・逐次解放へ切り替え', { reason: '新規ステージの合算予算不足', completed: true })
          return dispatch(job, transfer, retained)
        }
        if (pipeline && !operation.signal.aborted) this.failedReuseSettings = settings
        throw error
      }
    }
    try {
      const childOrigins = new Set(clients.map(client => client.origin)).size
      report('iframe 実行経路', { route, runtime, profile, ...policy, childOrigins,
        configuration: childOrigins === 3 ? policy.maxRetainedStages ? 'D' : 'B' : policy.maxRetainedStages ? 'C' : 'A',
        storageBufferCacheMode: storageBufferCacheMode ?? 'default', completed: true })
      if (prompt === undefined) {
        if (policy.maxRetainedStages && fixtureSteps > 1) {
          const candidate = 24 * 1024 * 1024
          allowance = retentionAllowance(budget.available(0), candidate, candidate) ? candidate : 0
          report('小型常駐予算評価', { reservedBytes: allowance, reason: allowance ? 'Stage 1 のみ' : '逐次解放へ切り替え', completed: true })
        }
        const fixtureBudget = allowance ? new MemoryBudget(budget.limit, reportBudget, budget.reserve + allowance) : budget
        const result = await runFixture(runtime, operation.signal, report, (step, inputs, transfer, retained) =>
            dispatch({ kind: 'fixture', stage: step.stage, inputs, backend: runtime }, transfer, retained).then(result => result.packets!), fixtureBudget, undefined, fixtureSteps)
        await closeResident()
        this.smallCheck = settings
        return result
      }
      const result = await generateDiagnostic(prompt, count, runtime, operation.signal, reportGeneration, {
        preflight: (inputTokens, requested, size, split, embeddingLoad) => {
          if (size !== undefined && inputTokens <= size) throw new Error('分割比較にはチャンクサイズを超える入力トークンが必要です。')
          const capacity = profile === 'Performance' ? 4 * maxGraphBytes :
            profile === 'Balanced' ? 3 * maxGraphBytes : 0
          if (capacity && this.failedReuseSettings !== settings && budget.available(capacity) > 0) {
            const candidate = new MemoryBudget(budget.limit, reportBudget, budget.reserve + capacity)
            try {
              preflightModel(candidate, inputTokens, requested, runtime, size, split, embeddingLoad)
              executionBudget = candidate
              pipeline = new PipelineCache(capacity)
              report('Pipeline Cache 予算確保', { profile, capacity, physicalMemory: '未計測' })
              return certifyHead(split)
            } catch (error) {
              if (!(error instanceof MemoryBudgetExceeded)) throw error
            }
          }
          if (capacity) report('Pipeline Cache 保留', { profile, reason: this.failedReuseSettings === settings ? '前回の実行失敗' : '予算不足' })
          preflightModel(budget, inputTokens, requested, runtime, size, split, embeddingLoad)
          if (policy.maxRetainedStages && requested > 1 && embeddingLoad) {
            const estimates = [...modelEstimates(inputTokens, requested, runtime, size, split, embeddingLoad)]
            const largestOtherStage = Math.max(...estimates.filter(estimate => estimate.target !== 0).map(estimate => memoryBytes(estimate.memory)))
            const minimumResidentBytes = embeddingLoad.logicalBytes + initialWasmBytes
            allowance = retentionAllowance(budget.available(0), largestOtherStage, minimumResidentBytes)
            report('実4B 常駐予算評価', { maxRetainedStages: allowance ? 1 : 0, target: 0, largestOtherStage, minimumResidentBytes,
              reservedBytes: allowance, reason: allowance ? '埋め込みのみ' : '合算予算不足・逐次解放', completed: true })
          }
          return certifyHead(split)
        },
        run: dispatch,
        finish: closeResident,
      }, budget, comparison, chunkSize)
      checkTrialPrefix(result.ids, prefix)
      if (chunkSize === undefined && (!baseline || result.ids.length > baseline.length)) {
        this.wholePrefill = { key: baselineKey, ids: result.ids }
      }
      if (chunkSize !== undefined) {
        report('実4B 一括・分割 prefill の生成 ID 照合', { completed: !!baseline, chunkSize,
          comparedTokens: Math.min(count, baseline?.length ?? 0) })
      }
      this.trial = { key: trialKey, ids: result.ids }
      this.initialPassed = true
      report('実4B段階のトークン照合完了', { completed: true, count, comparedTokens: Math.min(count, prefix?.length ?? 0) })
      return result
    } catch (error) {
      failed = true
      throw error
    } finally {
      try {
        await closeResident()
      } catch (error) {
        if (!failed) throw error
      } finally {
        pipeline?.clear()
        references?.files.clear()
        if (this.stages === clients && this.stopping) await this.stopping
        resumeHeartbeats()
        if (this.operation === operation) {
          this.staged = false
          this.activeRoute = undefined
          this.operation = undefined
          this.state = 'ready'
        }
      }
    }
  }

  stop(report?: Reporter) {
    if (this.stopping) return this.stopping
    if (!this.staged) { this.release(); return Promise.resolve() }
    this.operation?.abort(stopped())
    const route = this.activeRoute
    const clients = this.stages
    this.stopping = Promise.allSettled(clients.map(async (client, index) => {
      const started = performance.now()
      const reply = await client.command(++this.runId, { action: 'cancel' }, [], report ?? (() => {}))
      report?.('ステージ停止・解放要求の応答確認', { route, stage: index + 1, context: client.origin,
        retainedWorkerPresent: reply.retainedWorkerPresent === true, milliseconds: performance.now() - started, completed: true })
    })).then(results => {
      const failed = results.findIndex(result => result.status === 'rejected')
      const failure = results[failed]
      const error = failure?.status === 'rejected' ? failure.reason : undefined
      if (this.stages === clients) this.release(stageIds[failed], error)
      return error
    }).finally(() => { this.stopping = undefined })
    return this.stopping
  }

  private release(failedStage?: StageId, error?: unknown) {
    this.runtimeDiagnostics.clear()
    this.smallCheck = undefined
    this.cacheCheck = undefined
    this.trial = undefined
    this.wholePrefill = undefined
    this.failedReuseSettings = undefined
    this.initialPassed = false
    window.removeEventListener('pagehide', this.pageHide)
    const reason = error instanceof Error ? error : stopped()
    this.operation?.abort(reason)
    this.operation = undefined
    this.staged = false
    this.activeRoute = undefined
    const clients = this.stages
    this.stages = []
    this.state = 'idle'
    clients.forEach((client, index) => client.dispose(reason, stageIds[index] === failedStage ? error : undefined))
  }
}
