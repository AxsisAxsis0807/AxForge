import { pipelineKey, type PipelineCache } from './pipelineCache'
import type { Manifest } from '../protocol'
import { cachedFile, readManifest } from '../storage'
import { compareSites } from './trial'
import { fixture } from './fixture'
import { checkedPackets } from './iframeProtocol'
import { bufferBytes, MemoryBudget, streamWeights, type WorkerBudget } from './memoryBudget'
import type { Backend, Job, Reporter, Result } from './protocol'
import { plan } from './recipe'
import { checkedGraph, decodeBase64, graphSpec, maxGraphBytes } from './realStage'
import { transferList, type Packets } from './tensors'
import { modelSequence, stageMemory, tensorBytes } from './partitionLoad'
import type { BlobWeights } from './stagedWeights'
import { chunkLimit, weightPlan } from './weightRanges'
import type { StorageBufferCacheMode } from './storageCache'

function repliesBytes(value: unknown) {
  if (!value || typeof value !== 'object') return undefined
  return Object.values(value).reduce((bytes, packet) => bytes +
    (packet?.buffer instanceof ArrayBuffer ? packet.buffer.byteLength : 0), 0)
}

type ModelJob = Extract<Job, { kind: 'embedding' | 'decoder' }> |
  { kind: 'fixture'; stage: number; inputs: Packets; backend: Backend; storageBufferCacheMode?: StorageBufferCacheMode }
export type WeightRoute = 'A' | 'B'
// Lives inside one real inference trial under the existing model-cache lock.
export type WeightReferences = { manifest?: Manifest; files: Map<string, File> }

export type StageCommand = { action: 'certify-head'; graph: ArrayBuffer } |
  { action: 'prepare'; target: number; graph: ArrayBuffer } |
  { action: 'begin'; target: number; graph: ArrayBuffer; splitHead?: boolean; blobWeights?: BlobWeights } |
  { action: 'chunk'; target: number; name: string; offset: number; buffer: ArrayBuffer } |
  { action: 'seal'; target: number } |
  { action: 'infer'; target: number; packets: Packets; backend: Backend; sentAt: number; governor: WorkerBudget; contextTokens?: number; discardFinalState?: boolean; storageBufferCacheMode?: StorageBufferCacheMode; retainBytes?: number } |
  { action: 'resume'; target: number; packets: Packets; governor: WorkerBudget } |
  { action: 'release-retained' } |
  { action: 'cancel' } | { action: 'probe' } | { action: 'blob-probe'; sample: File }
type Command = (stage: number, id: number, fields: StageCommand, transfer?: ArrayBuffer[]) => Promise<Record<string, unknown>>

export async function runStagedJob(
  job: ModelJob, transfer: ArrayBuffer[], retained: number, id: number, command: Command, origins: string[],
  budget: MemoryBudget, signal: AbortSignal, report: Reporter, route: WeightRoute = 'B', references?: WeightReferences, pipeline?: PipelineCache, retainBytes?: number,
): Promise<Result> {
  const target = job.kind === 'embedding' ? 0 : job.kind === 'decoder' ? job.stage : -job.stage
  const stage = target === 4 ? 3 : Math.abs(target) || 1
  const split = job.kind === 'decoder' ? job.split : undefined
  const executionOrigin = origins[stage - 1]
  const preparation = (origins.findIndex(origin => compareSites(new URL(origin), new URL(executionOrigin)) === 'distinct') + 1) ||
    origins.findIndex(origin => origin !== executionOrigin) + 1
  const spec = graphSpec(target, split?.part)
  const feeds = bufferBytes(transferList(job.inputs))
  const clones = feeds - bufferBytes(transfer)
  const baseBytes = retained + feeds
  // Source and reconstructed graph plus digest input copies. OPFS File handles are not buffered.
  const graphReserve = target < 0 ? 4096 : 4 * maxGraphBytes
  const manifest = target < 0 ? undefined : references?.manifest ?? await readManifest()
  if (references && manifest) references.manifest = manifest
  if (target >= 0 && manifest?.revision !== plan.revision) throw new Error('固定リビジョンのキャッシュを検証してください。')
  let prepared: ArrayBuffer | undefined
  let begun = false
  let completed = false
  let failed = false
  let removeSample: (() => Promise<void>) | undefined
  const files = new Map<string, File>()
  if (route === 'A' && job.backend !== 'JSPI') throw new Error('経路 A には JSPI が必要です。')
  try {
    const key = pipeline && pipelineKey(plan.revision, spec.digest, job.backend, route, target)
    const preparationOrigin = split ? '親ページ' : origins[preparation - 1]
    const weights = await budget.phase('グラフ準備と転送', preparationOrigin, baseBytes + graphReserve, async () => {
      const started = performance.now()
      if (split) {
        const graph = (await checkedGraph(split.graph, target, split.part)).graph
        prepared = graph.buffer.slice(0)
        return weightPlan(graph, spec.names)
      }
      const hit = key && pipeline?.read(key)
      if (hit) {
        report('Pipeline Cache ヒット', { stage, target, graphBytes: hit.graph.byteLength,
          milliseconds: hit.copyMilliseconds, previousPreparationMilliseconds: hit.prepareMilliseconds,
          evictedForSlowCopies: hit.evicted })
        prepared = hit.graph
        return hit.weights
      }
      const file = spec.small ? undefined : await cachedFile(plan.revision, spec.path)
      if (!spec.small && (!file || file.size !== manifest?.files[spec.path] || file.size <= 0 || file.size > maxGraphBytes)) {
        throw new Error('グラフのファイルサイズが不一致です。')
      }
      const source = spec.small ? decodeBase64(spec.small).buffer : await file!.arrayBuffer()
      const bytes = source.byteLength
      const reply = await command(preparation, id, { action: 'prepare', target, graph: source }, [source])
      report('グラフ供給・準備側参照解放', { context: origins[preparation - 1], stage, readBytes: bytes,
        transferBytes: bytes + (reply.graph instanceof ArrayBuffer ? reply.graph.byteLength : 0) })
      const graph = (await checkedGraph(reply.graph, target)).graph
      const result = { graph: graph.buffer, weights: weightPlan(graph, spec.names) }
      if (key) pipeline?.remember(key, result, performance.now() - started)
      prepared = result.graph
      return result.weights
    }, stage)
    if (!prepared) throw new Error('準備済みグラフがありません。')
    const sequence = job.kind === 'fixture' ? 1 : (job.kind === 'decoder' ? job.sequenceTokens : undefined) ?? modelSequence(target, job.inputs)
    const total = job.kind === 'decoder' ? job.contextTokens ?? sequence : sequence
    const outputs = tensorBytes(spec.outputs, sequence, total)
    const logicalWeightBytes = weights.initializerRanges.reduce((sum, range) => sum + range.length, 0)
    const weightBytes = target === 0 ? logicalWeightBytes : Math.max(logicalWeightBytes, spec.referenceBytes)
    // The JSPI stream has an additional 1 MiB scratch in the pinned runtime.
    report('ステージ予算内訳', { context: origins[stage - 1], stage, graphBytes: prepared.byteLength,
      feedBytes: feeds, retainedBytes: retained, estimatedOutputBytes: outputs, maxTensorReadBytes: weights.largestRead,
      route, stagedDiskBytes: route === 'B' ? weights.bytes : 0, estimatedWeightPayloadBytes: weightBytes })
    const estimate = stageMemory(job.backend, { retained, feeds, clones, outputs, graph: prepared.byteLength,
      weights: weightBytes, largest: Math.max(weights.largestRead, spec.part?.max_external_tensor_bytes ?? 0) })
    const governor = { baseHostBytes: estimate.baseHostBytes, maxInitializerBytes: estimate.maxInitializerBytes, limit: budget.limit, reserve: budget.reserve }
    budget.check('セッション・GPU・推論', estimate.parts, origins[stage - 1], stage)
    let sample: File | undefined
    if (target < 0 && route === 'A') {
      const root = await navigator.storage.getDirectory()
      const folder = 'axforge-blob-fixture-' + crypto.randomUUID()
      const directory = await root.getDirectoryHandle(folder, { create: true })
      removeSample = () => root.removeEntry(folder, { recursive: true })
      const handle = await directory.getFileHandle('weights.bin', { create: true })
      const writer = await handle.createWritable()
      try {
        await writer.write(decodeBase64(fixture.weights))
        await writer.close()
      } catch (error) {
        await writer.abort().catch(() => {})
        throw error
      }
      sample = await handle.getFile()
    }
    for (const name of spec.names) {
      const path = 'onnx/' + name
      const existing = references?.files.get(path)
      const file = target < 0 ? sample ?? new File([decodeBase64(fixture.weights)], name) :
        existing ?? await cachedFile(plan.revision, path)
      if (!file || (target >= 0 && file.size !== manifest?.files[path]) ||
          weights.ranges.some(range => range.name === name && range.offset + range.length > file.size)) {
        throw new Error('外部重みの供給範囲またはファイルサイズが不正です: ' + name)
      }
      if (target >= 0 && references) {
        references.files.set(path, file)
        if (existing) report('固定重み File 参照を再利用', { stage, revision: plan.revision, path, payloadBufferedBytes: 0 })
      }
      files.set(name, file)
    }
    if (route === 'A') {
      await budget.phase('Blob 参照供給', executionOrigin, { retained, feeds, graph: prepared.byteLength }, async () => {
        const graph = prepared!
        const blobWeights = { revision: plan.revision, ranges: weights.ranges,
          files: spec.names.map(name => ({ name, size: files.get(name)!.size, file: files.get(name)! })) }
        prepared = undefined
        begun = true
        const started = performance.now()
        const ready = await command(stage, id, { action: 'begin', target, graph, splitHead: !!split, blobWeights }, [graph])
        if (ready.bytes !== weights.bytes || ready.route !== 'A' || ready.target !== target || ready.revision !== plan.revision) throw new Error('Blob 供給の受信確認が不正です。')
        files.clear()
        report('親 OPFS File の構造化クローン受信確認', { route, stage, target, milliseconds: performance.now() - started,
          readBytes: 0, referencedBytes: weights.bytes, completed: true })
      }, stage)
    } else {
      const graphBytes = prepared.byteLength
      const transferBase = baseBytes + graphBytes
      const chunkSize = Math.min(chunkLimit, budget.available(transferBase))
      if (chunkSize < 1) budget.check('外部重み転送', transferBase + 1, origins[stage - 1], stage)
      await budget.phase('外部重み転送', origins[stage - 1], transferBase + chunkSize, async () => {
        const graph = prepared!
        prepared = undefined
        begun = true
        const ready = await command(stage, id, { action: 'begin', target, graph, splitHead: !!split }, [graph])
        if (ready.bytes !== weights.bytes) throw new Error('実行側の外部重み範囲が一致しません。')
        report('外部重み転送設定', { context: origins[stage - 1], stage, chunkSize, totalBytes: weights.bytes })
        let readBytes = 0
        let acknowledgedBytes = 0
        try {
          await streamWeights(weights.ranges, chunkSize, signal,
            async (name, offset, length) => {
              const buffer = await files.get(name)!.slice(offset, offset + length).arrayBuffer()
              readBytes += buffer.byteLength
              return buffer
            },
            async (name, offset, buffer) => {
              const size = buffer.byteLength
              const ack = await command(stage, id, { action: 'chunk', target, name, offset, buffer }, [buffer])
              if (ack.name !== name || ack.offset !== offset || ack.bytes !== size || buffer.byteLength !== 0) {
                throw new Error('外部重みの受信確認が不正です。')
              }
              acknowledgedBytes += size
            })
          await command(stage, id, { action: 'seal', target })
        } finally {
          files.clear()
          report('重み転送実績・送信元参照解放', { context: origins[stage - 1], stage, readBytes, transferBytes: acknowledgedBytes })
        }
      }, stage)
    }
    const stateStarted = performance.now()
    const reply = await budget.phase('セッション・GPU・推論・解放', origins[stage - 1], estimate.parts, () =>
      command(stage, id, { action: 'infer', target, packets: job.inputs, backend: job.backend, governor,
        storageBufferCacheMode: job.storageBufferCacheMode,
        retainBytes,
        sentAt: performance.timeOrigin + performance.now(), contextTokens: total, discardFinalState: job.kind === 'decoder' && !!job.discardFinalState }, transfer), stage)
    completed = true
    report('ステージ状態受領', { context: origins[stage - 1], stage,
      millisecondsIncludingExecution: performance.now() - stateStarted,
      messageDeliveryMilliseconds: typeof reply.sentAt === 'number'
        ? Math.max(0, performance.timeOrigin + performance.now() - reply.sentAt) : undefined,
      transferBytes: repliesBytes(reply.packets) })
    return { retained: reply.retained === true, gpuCounts: reply.gpuCounts as Result['gpuCounts'], packets: checkedPackets(reply.packets, spec.outputs.filter(output =>
      !(job.kind === 'decoder' && job.discardFinalState && output.name.startsWith('present')))) }
  } catch (error) {
    failed = true
    throw error
  } finally {
    prepared = undefined
    files.clear()
    const settleCleanup = async (phase: string, work: () => Promise<void>) => {
      try {
        await work()
      } catch (error) {
        report(phase, { context: executionOrigin, stage, route, completed: false, error: String(error) })
        if (!failed) throw error
      }
    }
    try {
      if (begun && !completed) {
        await settleCleanup('ステージ解放要求失敗', async () => {
          await command(stage, id, { action: 'cancel' })
          report('ステージ解放要求の応答確認', { context: executionOrigin, stage, route, completed: true })
        })
      }
    } finally {
      if (removeSample) await settleCleanup('小型試験用 OPFS の解放失敗', removeSample)
    }
  }
}
