import type { TokenCount } from './protocol'
import { cachedFile, readManifest } from '../storage'
import { fixture } from './fixture'
import { checkedPackets } from './iframeProtocol'
import { MemoryBudget, streamWeights } from './memoryBudget'
import type { Backend, Job, Reporter, Result } from './protocol'
import { plan, type TensorSpec } from './recipe'
import { checkedGraph, decodeBase64, graphSpec, maxGraphBytes } from './realStage'
import { elementTypes, transferList, type Packets } from './tensors'
import type { BlobWeights } from './stagedWeights'
import { chunkLimit, weightPlan } from './weightRanges'

function repliesBytes(value: unknown) {
  if (!value || typeof value !== 'object') return undefined
  return Object.values(value).reduce((bytes, packet) => bytes +
    (packet?.buffer instanceof ArrayBuffer ? packet.buffer.byteLength : 0), 0)
}

type ModelJob = Extract<Job, { kind: 'embedding' | 'decoder' }> |
  { kind: 'fixture'; stage: number; inputs: Packets; backend: Backend }
export type WeightRoute = 'A' | 'B'
export type StageCommand = { action: 'prepare'; target: number; graph: ArrayBuffer } |
  { action: 'begin'; target: number; graph: ArrayBuffer; blobWeights?: BlobWeights } |
  { action: 'chunk'; target: number; name: string; offset: number; buffer: ArrayBuffer } |
  { action: 'seal'; target: number } |
  { action: 'infer'; target: number; packets: Packets; backend: Backend; sentAt: number; contextTokens?: number; discardFinalState?: boolean } |
  { action: 'cancel' } | { action: 'probe' } | { action: 'blob-probe'; sample: File }
type Command = (stage: number, id: number, fields: StageCommand, transfer?: ArrayBuffer[]) => Promise<Record<string, unknown>>

function tensorBytes(specs: TensorSpec[], sequence: number, total: number) {
  const symbols: Record<string, number> = { batch_size: 1, sequence_length: sequence, total_token_count: sequence,
    total_sequence_length: total, past_sequence_length: total - sequence, num_logits_to_keep: 1 }
  const widths = { float32: 4, float16: 2, int64: 8, int32: 4, bool: 1 }
  return specs.reduce((bytes, spec) => {
    const size = spec.shape.reduce<number>((product, axis) => {
      const dimension = typeof axis === 'number' ? axis : symbols[axis ?? '']
      if (!Number.isSafeInteger(dimension)) throw new Error('テンソル予算の次元が不明です: ' + spec.name)
      return product * dimension
    }, widths[elementTypes[spec.elem_type]])
    return bytes + size
  }, 0)
}

export function preflightModel(budget: MemoryBudget, tokens: number, count: TokenCount) {
  const state = tensorBytes(plan.stages.flatMap(stage => stage.inputs.filter(spec => spec.name.startsWith('past_'))), tokens, tokens)
  budget.check('初期推論状態の確保', state, '親ページ')
  for (let step = 0; step < count; step++) {
    const sequence = step ? 1 : tokens
    const total = tokens + step
    const stateBytes = tensorBytes(plan.stages.flatMap(stage => stage.inputs.filter(spec => spec.name.startsWith('past_'))), sequence, total)
    for (const target of [0, 1, 2, 3]) {
      const spec = graphSpec(target)
      const feeds = tensorBytes(spec.inputs, sequence, total)
      const outputs = tensorBytes(spec.outputs, sequence, total)
      // All referenced weight bytes are a logical payload estimate for session initialization.
      budget.check('推論工程の事前見積もり', spec.referenceBytes + stateBytes + feeds + 2 * outputs + 3 * maxGraphBytes,
        '親ページ・実行側 Worker', target)
    }
  }
}

export async function runStagedJob(
  job: ModelJob, transfer: ArrayBuffer[], retained: number, id: number, command: Command, origins: string[],
  budget: MemoryBudget, signal: AbortSignal, report: Reporter, route: WeightRoute = 'B',
): Promise<Result> {
  const target = job.kind === 'embedding' ? 0 : job.kind === 'decoder' ? job.stage : -job.stage
  const stage = Math.abs(target) || 1
  const executionOrigin = origins[stage - 1]
  const preparation = (origins.findIndex(origin => new URL(origin).hostname !== new URL(executionOrigin).hostname) + 1) ||
    origins.findIndex(origin => origin !== executionOrigin) + 1
  const spec = graphSpec(target)
  const feeds = transferList(job.inputs).reduce((total, buffer) => total + buffer.byteLength, 0)
  const baseBytes = retained + feeds
  // Source and reconstructed graph plus digest input copies. OPFS File handles are not buffered.
  const graphReserve = target < 0 ? 4096 : 4 * maxGraphBytes
  const manifest = target < 0 ? undefined : await readManifest()
  if (target >= 0 && manifest?.revision !== plan.revision) throw new Error('固定リビジョンのキャッシュを検証してください。')
  let prepared: ArrayBuffer | undefined
  let begun = false
  let completed = false
  let removeSample: (() => Promise<void>) | undefined
  const files = new Map<string, File>()
  if (route === 'A' && job.backend !== 'JSPI') throw new Error('経路 A には JSPI が必要です。')
  try {
    prepared = await budget.phase('グラフ準備と転送', origins[preparation - 1], baseBytes + graphReserve, async () => {
      const file = spec.small ? undefined : await cachedFile(plan.revision, spec.path)
      if (!spec.small && (!file || file.size !== manifest?.files[spec.path] || file.size <= 0 || file.size > maxGraphBytes)) {
        throw new Error('グラフのファイルサイズが不一致です。')
      }
      const source = spec.small ? decodeBase64(spec.small).buffer : await file!.arrayBuffer()
      const bytes = source.byteLength
      const reply = await command(preparation, id, { action: 'prepare', target, graph: source }, [source])
      report('グラフ供給・準備側参照解放', { context: origins[preparation - 1], stage, readBytes: bytes,
        transferBytes: bytes + (reply.graph instanceof ArrayBuffer ? reply.graph.byteLength : 0) })
      return (await checkedGraph(reply.graph, target)).graph.buffer
    }, stage)
    const weights = weightPlan(new Uint8Array(prepared), spec.names)
    const sequence = job.kind === 'embedding' ? job.inputs.input_ids.dims[1] :
      job.kind === 'decoder' ? job.inputs.position_ids?.dims[2] ??
        Object.values(job.inputs).find(packet => packet.dims.length === 3 && packet.dims[2] === 2560)?.dims[1] : 1
    if (!sequence || !Number.isSafeInteger(sequence)) throw new Error('推論入力の系列長を特定できません。')
    const total = job.kind === 'decoder' ? job.contextTokens ?? sequence : sequence
    const outputs = tensorBytes(spec.outputs, sequence, total)
    // The JSPI stream has an additional 1 MiB scratch in the pinned runtime.
    report('ステージ予算内訳', { context: origins[stage - 1], stage, graphBytes: prepared.byteLength,
      feedBytes: feeds, retainedBytes: retained, estimatedOutputBytes: outputs, maxTensorReadBytes: weights.largestRead,
      route, stagedDiskBytes: route === 'B' ? weights.bytes : 0, estimatedWeightPayloadBytes: Math.max(weights.bytes, spec.referenceBytes) })
    const inferenceBytes = baseBytes + feeds + Math.max(weights.bytes, spec.referenceBytes) + 2 * weights.largestRead + 2 * outputs +
      2 * prepared.byteLength + (job.backend === 'JSPI' ? chunkLimit : 0)
    budget.check('セッション・GPU・推論', inferenceBytes, origins[stage - 1], stage)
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
      const file = target < 0 ? sample ?? new File([decodeBase64(fixture.weights)], name) : await cachedFile(plan.revision, path)
      if (!file || (target >= 0 && file.size !== manifest?.files[path]) ||
          weights.ranges.some(range => range.name === name && range.offset + range.length > file.size)) {
        throw new Error('外部重みの供給範囲またはファイルサイズが不正です: ' + name)
      }
      files.set(name, file)
    }
    if (route === 'A') {
      const graph = prepared
      const blobWeights = { revision: plan.revision, ranges: weights.ranges,
        files: spec.names.map(name => ({ name, size: files.get(name)!.size, file: files.get(name)! })) }
      prepared = undefined
      begun = true
      const started = performance.now()
      const ready = await command(stage, id, { action: 'begin', target, graph, blobWeights }, [graph])
      if (ready.bytes !== weights.bytes || ready.route !== 'A' || ready.target !== target || ready.revision !== plan.revision) throw new Error('Blob 供給の受信確認が不正です。')
      files.clear()
      report('親 OPFS File の構造化クローン受信確認', { route, stage, target, milliseconds: performance.now() - started,
        readBytes: 0, referencedBytes: weights.bytes, completed: true })
    } else {
      const graphBytes = prepared.byteLength
      const transferBase = baseBytes + graphBytes
      const chunkSize = Math.min(chunkLimit, budget.available(transferBase))
      if (chunkSize < 1) budget.check('外部重み転送', transferBase + 1, origins[stage - 1], stage)
      await budget.phase('外部重み転送', origins[stage - 1], transferBase + chunkSize, async () => {
        const graph = prepared!
        prepared = undefined
        begun = true
        const ready = await command(stage, id, { action: 'begin', target, graph }, [graph])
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
    const reply = await budget.phase('セッション・GPU・推論・解放', origins[stage - 1], inferenceBytes, () =>
      command(stage, id, { action: 'infer', target, packets: job.inputs, backend: job.backend,
        sentAt: performance.timeOrigin + performance.now(), contextTokens: total, discardFinalState: job.kind === 'decoder' && !!job.discardFinalState }, transfer), stage)
    completed = true
    report('ステージ状態受領', { context: origins[stage - 1], stage,
      millisecondsIncludingExecution: performance.now() - stateStarted,
      messageDeliveryMilliseconds: typeof reply.sentAt === 'number'
        ? Math.max(0, performance.timeOrigin + performance.now() - reply.sentAt) : undefined,
      transferBytes: repliesBytes(reply.packets) })
    return { packets: checkedPackets(reply.packets, spec.outputs.filter(output =>
      !(job.kind === 'decoder' && job.discardFinalState && output.name.startsWith('present')))) }
  } finally {
    prepared = undefined
    files.clear()
    try {
      if (begun && !completed) {
        await command(stage, id, { action: 'cancel' })
        report('ステージ解放要求の応答確認', { context: origins[stage - 1], stage, route, completed: true })
      }
    } finally {
      await removeSample?.()
    }
  }
}
