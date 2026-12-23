import { checkRuntimeDiagnostic, type RuntimeDiagnostic } from './runtimeDiagnostic'
import { checkStorageBufferCacheMode } from './storageCache'
import { splitPinnedHead, type SplitGraph } from './outputHead'
import type { WorkerBudget } from './memoryBudget'
import { checkBuildIdentity } from './buildIdentity'
import { fixture } from './fixture'
import { embedding, hash, plan, reconstruct, type TensorSpec } from './recipe'
import { checkedPackets } from './iframeProtocol'
import { chunkLimit, scratchDirectory, weightPlan } from './weightRanges'
import { transferList, type Packets } from './tensors'
import type { Job, Reporter, Result } from './protocol'
import { checkBlobWeights } from './stagedWeights'
import { retainedWorker, workerRunner } from './workerRunner'

export const embeddingInputs: TensorSpec[] = [{ name: 'input_ids', elem_type: 7, shape: [1, 'sequence_length'] }]
const embeddingOutputs: TensorSpec[] = [plan.stages[0].inputs.find(spec => spec.name === embedding.output)!]
export const maxGraphBytes = 2 * 1024 * 1024
export const embeddingWeightBytes = 367513600

export const decodeBase64 = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0))

export function graphSpec(target: number, override?: SplitGraph['part']) {
  const small = fixture.stages.find(stage => stage.stage === -target)
  if (small) return { path: '', part: undefined, digest: '', names: ['weights.bin'],
    inputs: small.inputs, outputs: small.outputs, referenceBytes: atob(fixture.weights).length, small: small.graph }

  if (override && (target !== override.stage || (target !== 3 && target !== 4))) throw new Error('分離グラフのステージが不正です。')
  const part = override ?? plan.stages.find(stage => stage.stage === target)
  if (part) return { path: plan.source_graph, part, digest: part.sha256, names: part.external_locations,
    inputs: part.inputs, outputs: part.outputs, referenceBytes: part.external_reference_bytes, small: undefined }
  if (target !== 0) throw new Error('グラフのステージ番号が不正です。')
  return { path: embedding.graph, part: undefined, digest: embedding.hash, names: [embedding.weight.split('/').at(-1)!],
    inputs: embeddingInputs, outputs: embeddingOutputs, referenceBytes: embeddingWeightBytes, small: undefined }
}

export async function checkedGraph(buffer: unknown, target: number, override?: SplitGraph['part']) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength <= 0 || buffer.byteLength > maxGraphBytes) {
    throw new Error('グラフのサイズが不正です。')
  }
  const spec = graphSpec(target, override)
  const graph = new Uint8Array(buffer)
  if (await hash(graph) !== (spec.small ? await hash(decodeBase64(spec.small)) : spec.digest)) throw new Error('供給グラフの SHA-256 が一致しません。')
  return { graph, spec }
}

export function realStage(stage: number, signal: AbortSignal, report: Reporter) {
  type Transaction = {
    id: number
    target: number
    graph: ArrayBuffer
    override?: SplitGraph['part']
    weights: ReturnType<typeof weightPlan>
    offset: number
    index: number
    sealed: boolean
    writeMilliseconds: number
    ioBusy: boolean
    running?: Promise<Result>
    abort: AbortController
  } & ({ mode: 'direct'; files: File[] } |
    { mode: 'disk'; writer: Worker; unlock: () => void; lock: Promise<unknown> })
  let transaction: Transaction | undefined
  let resident: { target: number; worker: ReturnType<typeof retainedWorker> } | undefined
  const diagnostics = new Map<'JSPI' | 'Asyncify', RuntimeDiagnostic>()
  let certifiedHead: StageCertification | undefined
  let certifying = false
  type StageCertification = Map<number, SplitGraph['part']>

  let cleanupInProgress: Promise<void> | undefined
  let epoch = 0
  let writerRequest = 0
  async function dropResident(cancel = false) {
    const previous = resident
    resident = undefined
    await previous?.worker.close(cancel)
  }
  const cancel = async () => {
    epoch++
    const results = await Promise.allSettled([dropResident(true), cleanup()])
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }

  function cleanup() {
    if (!cleanupInProgress) cleanupInProgress = release().finally(() => { cleanupInProgress = undefined })
    return cleanupInProgress
  }

  async function release() {
    const active = transaction
    if (!active) return
    transaction = undefined
    active.abort.abort()
    await active.running?.catch(() => {})
    if (active.mode === 'direct') {
      active.files.length = 0
      report('Blob 供給参照の解放要求完了', { completed: true, target: active.target, route: 'A' })
      return
    }
    try {
      if (!active.sealed) {
        try {
          await io(active, { kind: 'close' }, [], AbortSignal.timeout(1500))
        } catch {
          // If the writer has crashed, termination is followed by an OPFS deletion attempt.
        }
      }
    } finally {
      if (!active.sealed) active.writer.terminate()
    }
    try {
      const root = await navigator.storage.getDirectory()
      await root.removeEntry(scratchDirectory, { recursive: true }).catch(error => {
        if (error?.name !== 'NotFoundError') throw error
      })
      report('Memory Sweeper · 一時 OPFS と Writer を解放')
    } finally {
      active.unlock()
      await active.lock
    }
  }

  function io(active: Extract<Transaction, { mode: 'disk' }>, data: { kind: string; offset?: number; buffer?: ArrayBuffer }, transfer: ArrayBuffer[] = [], ioSignal = active.abort.signal) {
    return new Promise<void>((resolve, reject) => {
      const { writer } = active
      const id = ++writerRequest
      function finish(error?: unknown) {
        writer.onmessage = null
        writer.onerror = null
        writer.onmessageerror = null
        ioSignal.removeEventListener('abort', cancelled)
        if (error !== undefined) reject(error)
        else resolve()
      }
      const cancelled = () => finish(new DOMException('一時重み処理を中断しました。', 'AbortError'))
      if (ioSignal.aborted) return cancelled()
      ioSignal.addEventListener('abort', cancelled, { once: true })
      writer.onmessage = ({ data: reply }) => {
        if (reply.id !== id) return
        try {
          if (reply.error) throw new Error(reply.error)
          if (data.kind === 'identity') checkBuildIdentity(reply.identity)
          finish()
        } catch (error) { finish(error) }
      }
      writer.onerror = event => { event.preventDefault(); finish(new Error(event.message || '一時書き込み Worker エラー')) }
      writer.onmessageerror = () => finish(new Error('一時書き込みの応答を復号できません。'))
      try { writer.postMessage({ ...data, id }, transfer) } catch (error) { finish(error) }
    })
  }

  async function execute(request: Record<string, unknown> & { runId: number }) {
    signal.throwIfAborted()
    if (request.action === 'probe') {
      if (transaction || cleanupInProgress) throw new Error('一時 OPFS は処理中です。')
      diagnostics.clear()
      const run = workerRunner(signal, report)
      const { environment } = await run({ kind: 'probe' }, [], 'iframe Stage ' + stage)
      async function testRuntime(backend: 'JSPI' | 'Asyncify') {
        try {
          const { runtimeDiagnostic } = await run({ kind: 'runtime-probe', backend }, [], 'iframe Stage ' + stage)
          checkRuntimeDiagnostic(runtimeDiagnostic, backend, location.origin)
          diagnostics.set(backend, runtimeDiagnostic)
          return true
        } catch (error) {
          signal.throwIfAborted()
          report(backend + ' 利用不可', { error: String(error) })
          return false
        }
      }
      const jspi = await testRuntime('JSPI')
      const asyncify = await testRuntime('Asyncify')
      return { environment: { ...environment, jspi, asyncify }, runtimeDiagnostics: [...diagnostics.values()] }
    }
    if (request.action === 'blob-probe') {
      const { sample } = request
      if (transaction || cleanupInProgress || !(sample instanceof File) || sample.name !== 'probe.bin' || sample.size !== 3) {
        throw new Error('別 origin File の検査データが不正です。')
      }
      return { crossOriginBlob: await sample.slice(1, 2).text() === 'b' }
    }
    if (request.action === 'cancel') {
      const retainedWorkerPresent = resident !== undefined
      await cancel()
      return { retainedWorkerPresent }
    }
    if (request.action === 'release-retained') {
      await dropResident()
      return {}
    }
    const generation = epoch
    if (request.action === 'certify-head') {
      if (stage !== 3 || transaction || cleanupInProgress || certifying) throw new Error('Output Head の照合を開始できません。')
      const { graph } = request
      if (!(graph instanceof ArrayBuffer) || graph.byteLength <= 0 || graph.byteLength > maxGraphBytes) {
        throw new Error('固定デコーダーグラフのサイズが不正です。')
      }
      certifying = true
      try {
        const { split } = await splitPinnedHead(new Uint8Array(graph))
        signal.throwIfAborted()
        if (generation !== epoch) throw new DOMException('Output Head の照合を中断しました。', 'AbortError')
        certifiedHead = new Map(split.map(({ part }) => [part.stage, part]))
        return { certified: true }
      } finally {
        certifying = false
      }
    }
    const target = request.target
    if (typeof target !== 'number') throw new Error('推論ステージが不正です。')
    if (request.action === 'prepare') {
      const started = performance.now()
      if (transaction || cleanupInProgress) throw new Error('別の初期化工程が進行中です。')
      const spec = graphSpec(target)
      const source = request.graph
      if (!(source instanceof ArrayBuffer) || source.byteLength <= 0 || source.byteLength > maxGraphBytes) {
        throw new Error('入力グラフのサイズが不正です。')
      }
      const graph = spec.part ? await reconstruct(new Uint8Array(source), spec.part) : (await checkedGraph(source, target)).graph
      const weights = weightPlan(graph, spec.names)
      report('分割グラフ準備完了', { completed: true, milliseconds: performance.now() - started, bytes: graph.byteLength, target })
      return { graph: graph.buffer, bytes: weights.bytes }
    }
    if ((target === 4 ? 3 : Math.abs(target) || 1) !== stage) throw new Error('実行側 iframe のステージ不一致。')
    const governor = request.governor as WorkerBudget | undefined
    function checkGovernor(value: WorkerBudget | undefined): asserts value is WorkerBudget {
      if (!value || ![value.limit, value.reserve, value.hostBytes].every(Number.isSafeInteger) ||
          value.limit < 1 || value.reserve < 0 || value.hostBytes < 0 || value.reserve + value.hostBytes >= value.limit) {
        throw new Error('実行側メモリ予算の形式が不正です。')
      }
    }
    if (request.action === 'resume') {
      if (!resident || resident.target !== target || transaction || cleanupInProgress) throw new Error('常駐セッションがありません。')
      checkGovernor(governor)
      const current = resident
      const spec = graphSpec(target)
      const inputs = checkedPackets(request.packets, spec.inputs)
      try {
        const result = await current.worker.run({ inputs, governor }, transferList(inputs))
        if (!result.retained && resident === current) resident = undefined
        return { packets: checkedPackets(result.packets, spec.outputs), retained: result.retained, gpuCounts: result.gpuCounts }
      } catch (error) {
        if (resident === current) {
          await dropResident(true).catch(cleanupError => report('常駐解放失敗', { error: String(cleanupError) }))
        }
        throw error
      }
    }
    if (request.action === 'begin') {
      await cleanupInProgress
      if (transaction || certifying || generation !== epoch) throw new Error('実行側 iframe は処理中です。')
      const override = request.splitHead === true ? certifiedHead?.get(target) : undefined
      if ((request.splitHead === true || target === 4) && !override) throw new Error('実行側で分離グラフを検証してください。')
      const { graph, spec } = await checkedGraph(request.graph, target, override)
      const weights = weightPlan(graph, spec.names)
      signal.throwIfAborted()
      if (generation !== epoch) throw new DOMException('外部重み供給を停止しました。', 'AbortError')
      if (request.action === 'begin' && request.blobWeights !== undefined) {
        const files = checkBlobWeights(request.blobWeights, plan.revision, spec.names, weights.ranges, !!spec.small)
        transaction = { mode: 'direct', target, id: request.runId, graph: graph.buffer, override, weights, files,
          offset: 0, index: 0, sealed: true, writeMilliseconds: 0, ioBusy: false, abort: new AbortController() }
        return { bytes: weights.bytes, route: 'A', revision: plan.revision, target }
      }
      if (!navigator.locks) throw new Error('実行側の Web Locks を利用できません。')
      const writer = new Worker(new URL('./weightWriter.worker.ts', import.meta.url), { type: 'module' })
      let unlock!: () => void
      let acquired!: (ok: boolean) => void
      const ready = new Promise<boolean>(resolve => { acquired = resolve })
      const hold = new Promise<void>(resolve => { unlock = resolve })
      const lock = navigator.locks.request(scratchDirectory, { ifAvailable: true }, async lock => {
        acquired(!!lock)
        if (lock) await hold
      })
      let active: Extract<Transaction, { mode: 'disk' }> | undefined
      try {
        if (!await Promise.race([ready, lock.then(() => false)])) throw new Error('一時重み領域は別の実行で使用中です。')
        signal.throwIfAborted()
        if (generation !== epoch) throw new DOMException('外部重み供給を停止しました。', 'AbortError')
        active = transaction = { mode: 'disk', target, id: request.runId, graph: graph.buffer, override, weights, writer, offset: 0, index: 0,
          sealed: false, writeMilliseconds: 0, ioBusy: false, unlock, lock, abort: new AbortController() }
        await io(active, { kind: 'identity' })
        report('一時保存 Worker 成果物照合完了', { completed: true })
        await io(active, { kind: 'open' })
        const { usage, quota } = await navigator.storage.estimate()
        if (typeof usage === 'number' && typeof quota === 'number' && weights.bytes > quota - usage) {
          throw new Error('実行側 OPFS の概算空き容量が、一時重みの必要量を下回ります。')
        }
        active.abort.signal.throwIfAborted()
        return { bytes: weights.bytes }
      } catch (error) {
        try {
          if (!active) { writer.terminate(); unlock(); await lock }
          else if (transaction === active) await cleanup()
          else await cleanupInProgress
        } catch (cleanupError) {
          report('一時重みの解放失敗', { completed: false, error: String(cleanupError) })
        }
        throw error
      }
    }
    const active = transaction
    if (!active || active.target !== target || active.id !== request.runId || active.ioBusy) {
      throw new Error('外部重みの実行 ID または段階が不正です。')
    }
    active.ioBusy = true
    try {
      if (request.action === 'chunk') {
        const range = active.weights.ranges[active.index]
        const { name, offset, buffer } = request
        if (active.mode !== 'disk' || active.sealed || !range || name !== range.name || offset !== range.offset + active.offset ||
            !(buffer instanceof ArrayBuffer) || !buffer.byteLength ||
            buffer.byteLength > Math.min(chunkLimit, range.length - active.offset)) {
          throw new Error('外部重みチャンクの範囲またはサイズが不正です。')
        }
        const bytes = buffer.byteLength
        const started = performance.now()
        await io(active, { kind: 'write', offset: range.packedOffset + active.offset, buffer }, [buffer])
        active.writeMilliseconds += performance.now() - started
        active.offset += bytes
        if (active.offset === range.length) { active.index++; active.offset = 0 }
        return { name, offset, bytes }
      }
      if (request.action === 'seal') {
        if (active.mode !== 'disk' || active.sealed || active.index !== active.weights.ranges.length) throw new Error('外部重みが未完了です。')
        const started = performance.now()
        await io(active, { kind: 'seal' })
        active.abort.signal.throwIfAborted()
        report('一時 OPFS 書き込み完了', { completed: true, milliseconds: active.writeMilliseconds + performance.now() - started, bytes: active.weights.bytes })
        active.writer.terminate()
        active.sealed = true
        return {}
      }
      if (request.action !== 'infer' || !active.sealed) throw new Error('推論実行の段階が不正です。')
      if (request.backend !== 'Asyncify' && request.backend !== 'JSPI') throw new Error('WASM ランタイムが不正です。')
      const { backend } = request
      const storageBufferCacheMode = checkStorageBufferCacheMode(request.storageBufferCacheMode)
      if (active.mode === 'direct' && backend !== 'JSPI') throw new Error('Blob 直接供給には JSPI が必要です。')
      const spec = graphSpec(target, active.override)
      const runtimeDiagnostic = diagnostics.get(backend)
      if (!spec.small) checkRuntimeDiagnostic(runtimeDiagnostic, backend, location.origin)
      const inputs = checkedPackets(request.packets, spec.inputs)
      report('ステージ状態受領・実行側', { completed: true,
        messageDeliveryMilliseconds: typeof request.sentAt === 'number'
          ? Math.max(0, performance.timeOrigin + performance.now() - request.sentAt) : undefined,
        bytes: transferList(inputs).reduce((sum, buffer) => sum + buffer.byteLength, 0) })
      const contextTokens = request.contextTokens
      if (target > 0 && (typeof contextTokens !== 'number' || !Number.isSafeInteger(contextTokens) ||
          contextTokens < 1 || contextTokens > 143 || typeof request.discardFinalState !== 'boolean')) {
        throw new Error('推論のコンテキスト長が不正です。')
      }
      const job: Extract<Job, { kind: 'embedding' | 'decoder' | 'fixture' }> = spec.small
        ? { kind: 'fixture', backend, inputs, graph: spec.small, weights: fixture.weights }
        : target === 0
        ? { kind: 'embedding', backend, inputs, runtimeDiagnostic }
        : { kind: 'decoder', stage: target, backend, inputs, runtimeDiagnostic, split: active.override ? { part: active.override, graph: active.graph } : undefined, contextTokens: contextTokens as number, discardFinalState: request.discardFinalState === true }
      checkGovernor(governor)
      const graph = active.graph
      const workerJob = { ...job, governor, storageBufferCacheMode,
        prepared: { graph, maxRead: active.weights.largestRead, files: active.mode === 'direct' ? active.files : undefined } }
      const transfers = [graph, ...transferList(inputs)]
      const label = 'iframe Stage ' + stage
      const retainBytes = request.retainBytes
      if (retainBytes !== undefined) {
        if (resident || (target !== 0 && target !== -1) || typeof retainBytes !== 'number' || !Number.isSafeInteger(retainBytes) ||
            retainBytes <= 0 || retainBytes >= governor.limit - governor.reserve) throw new Error('常駐ステージ予算が不正です。')
        const worker = retainedWorker(signal, report, label)
        resident = { target, worker }
        active.running = worker.start(workerJob, retainBytes, transfers)
      } else {
        active.running = workerRunner(active.abort.signal, report)(workerJob, transfers, label)
      }
      const result = await active.running
      if (retainBytes !== undefined && !result.retained) resident = undefined
      const packets: Packets = checkedPackets(result.packets, spec.outputs.filter(output =>
        !('discardFinalState' in job && job.discardFinalState && output.name.startsWith('present'))))
      await cleanup()
      return { packets, retained: result.retained, gpuCounts: result.gpuCounts }
    } catch (error) {
      try {
        if (transaction === active) await cleanup()
        else await cleanupInProgress
      } catch (cleanupError) {
        report('ステージ解放失敗', { completed: false, error: String(cleanupError) })
      }
      if (request.retainBytes !== undefined) await dropResident(true).catch(cleanupError => report('常駐解放失敗', { error: String(cleanupError) }))
      throw error
    } finally {
      active.ioBusy = false
    }
  }

  return { execute, cleanup: cancel, active: () => !!transaction || !!cleanupInProgress || certifying }
}
