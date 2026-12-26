import { drainAndDestroyGpu } from './gpuQueueDrain'
import { compareCases, type TokenizerMessage } from './tokenizerComparison'
import { tokenizerStopIds } from './tokenizerCache'
import { checkRuntimeDiagnostic, runtimeDiagnostic } from './runtimeDiagnostic'
/// <reference types="@webgpu/types" />
import { diagnosticInputLimit } from './prefill'
import type * as Ort from 'onnxruntime-web/webgpu'
import type { Manifest } from '../protocol'
import { cachedFile, readManifest, verifyManifest, findCachedRevision, inventoryCachedRevision, listCachedRevisions, inventoryCacheFiles } from '../storage'
import { openDirectWeights, openStagedWeights } from './stagedWeights'
import { splitPinnedHead } from './outputHead'
import { graphIntegrity } from './integrity'
import { collectOutputPackets } from './outputPackets'
import { checkStorageBufferCacheMode } from './storageCache'
import { ResourceScope } from './resourceScope'
import {
  initialWasmBytes,
  MemoryBudget,
  nextInitializerScratchHighWater,
  resetInitializerScratchHighWater,
  runtimeGpuBudgetParts,
  type WorkerBudget,
} from './memoryBudget'
import { uniqueWeightBytes, weightPlan, type WeightRange } from './weightRanges'
import { openExternalWeights } from '../externalWeights'
import { createInitializationTrace } from '../initializationTrace'
import { observeGpu } from '../gpuTrace'
import { observeBlobReads, trackWeights } from '../weightProgress'
import { embedding, hash, pinnedCacheFiles, plan, reconstruct } from './recipe'
import { type Job, type Reporter, type Result } from './protocol'
import { validatePacket, view, type Packet, type Packets } from './tensors'

export { buildIdentity } from './buildIdentity'
export { transferList } from './tensors'

const decode64 = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0))

async function manifest(report?: Reporter) {
  const saved = await readManifest()
  report?.('キャッシュ管理情報', { savedRevision: saved?.revision ?? null, requiredRevision: plan.revision })
  if (!saved || saved.revision !== plan.revision) {
    if (report) {
      report('OPFS ファイル一覧', { files: await inventoryCacheFiles() })
      for (const revision of await listCachedRevisions()) {
        const entry = await inventoryCachedRevision(revision)
        report('保存済みリビジョン一覧', { revision, files: entry?.files ?? {} })
      }
    }
    const inventory = await inventoryCachedRevision(plan.revision)
    if (inventory) {
      const missing = pinnedCacheFiles.filter(path => !inventory.files[path])
      if (missing.length) {
        throw new Error('固定リビジョンのキャッシュが不完全です: ' + [...new Set(missing)].join(', ') + '。既存ファイルは保持されています。')
      }
      throw new Error('不足分を復旧 / 再開から固定リビジョンの配布サイズを照合してください。')
    }
  }
  if (!saved) {
    const found = await findCachedRevision()
    throw new Error(`キャッシュ管理情報がありません、または不正です。保存ファイルのリビジョン: ${found ?? 'なし'} / 必要: ${plan.revision}。既存ファイルは保持されています。`)
  }
  if (saved.revision !== plan.revision) throw new Error(`キャッシュリビジョン不一致: 保存済み ${saved.revision} / 必要 ${plan.revision}。既存ファイルは保持されています。`)
  return saved
}
async function graphFile(saved: Manifest, path: string, max: number) {
  const size = saved.files[path]
  const file = await cachedFile(saved.revision, path)
  if (!file || !Number.isSafeInteger(size) || size <= 0 || size > max || file.size !== size) {
    throw new Error(`グラフキャッシュが不正です: ${path}`)
  }
  return new Uint8Array(await file.arrayBuffer())
}
async function tokenize(job: Extract<Job, { kind: 'tokenize' | 'decode' | 'tokenizer-reference' }>, report: Reporter) {
  // Tokenizer worker is separate from GPU sessions and only uses existing cache.
  const saved = await manifest()
  if (job.governor) {
    const { limit, reserve } = job.governor
    const fileBytes = (saved.files['tokenizer.json'] ?? 0) + (saved.files['tokenizer_config.json'] ?? 0) +
      (saved.files['chat_template.jinja'] ?? 0)
    new MemoryBudget(limit, report, reserve).check('トークナイザー JSON 読込',
      { filePayloadEstimate: fileBytes, decodedTextEstimate: 2 * fileBytes }, '親 Worker')
  }
  const ort = await import('../ortRuntime')
  const trace = createInitializationTrace(snapshot => report('詳細計測', { trace: snapshot }))
  ort.setOrtTrace(trace)
  try {
    await ort.initializeOrt(false)
  } catch (error) {
    report('初期化失敗工程', { failedPhase: 'tokenizer ORT module configuration', error: String(error) })
    throw error
  } finally {
    ort.setOrtTrace()
    trace.close()
    report('Tokenizer ORT 構成計測', { ...trace.ortMeasurements(), physicalRelease: '未確認' })
  }
  const { loadTokenizer } = await import('../engine')
  const started = performance.now()
  const tokenizer = await loadTokenizer(saved.revision, Object.hasOwn(saved.digests ?? {}, 'chat_template.jinja'),
    values => report('Tokenizer OPFS 照合計測', { ...values, completed: true }))
  const decode = (ids: number[], skipSpecial = true) => tokenizer.decode(ids, { skip_special_tokens: skipSpecial })
  if (job.kind === 'decode') return { text: decode(job.ids) }
  const options = { tokenize: false, add_generation_prompt: true, enable_thinking: false } as const
  const format = (messages: TokenizerMessage[]) => tokenizer.apply_chat_template(messages, options)
  const encode = (formatted: string, addSpecial = false) => {
    const input = tokenizer(formatted, { add_special_tokens: addSpecial })
    try {
      const ids = Array.from(input.input_ids.data, Number)
      if (input.input_ids.dims[0] !== 1 || input.input_ids.dims.at(-1) !== ids.length) throw new Error('入力 Tensor の形状が不正です。')
      return ids
    } finally {
      input.input_ids.dispose()
      input.attention_mask?.dispose()
      input.token_type_ids?.dispose()
    }
  }
  if (job.kind === 'tokenizer-reference') {
    report('Tokenizer 従来経路計測', { initializationMs: performance.now() - started, physicalMemory: '未計測' })
    const { EosTokenCriteria, MaxLengthCriteria, InterruptableStoppingCriteria } = await import('@huggingface/transformers')
    return { tokenizerCases: compareCases({ format, decode, encode: (text, addSpecial) => {
      const ids = encode(text, addSpecial)
      const plain = tokenizer(text, { add_special_tokens: addSpecial ?? false, return_tensor: false }).input_ids
      if (ids.length !== plain.length || ids.some((id, index) => id !== plain[index])) throw new Error('Tensor を省いた入力 ID が一致しません。')
      return ids
    }, controls: { bos: tokenizer.bos_token_id ?? undefined, eos: tokenizer.eos_token_id ?? undefined, special: tokenizer.all_special_ids },
    stops: (ids, eos, limit) => {
      const interrupt = new InterruptableStoppingCriteria()
      interrupt.interrupt()
      return { eos: new EosTokenCriteria(eos)(ids.map(id => [id]), []),
        length: new MaxLengthCriteria(limit)([limit - 1, limit, limit + 1].map(length => Array(length).fill(0)), []),
        interrupted: interrupt([[0]], [])[0] }
    } }, await tokenizerStopIds(saved)) }
  }
  if (job.kind !== 'tokenize') throw new Error('Tokenizer 要求が不正です。')
  const ids = tokenizer(format([{ role: 'user', content: job.prompt }]), { add_special_tokens: false, return_tensor: false }).input_ids
  report('Tokenizer 入力準備', { tokenizer: 'Transformers.js', tokenCount: ids.length, inputTensorsCreated: 0, completed: true })
  if (ids.length < 1 || ids.length > diagnosticInputLimit) throw new Error(`入力はチャット形式で 1〜${diagnosticInputLimit} トークンにしてください。`)
  if (ids.some(id => !Number.isSafeInteger(id) || id < 0)) throw new Error('トークン ID が不正です。')
  return { ids }

}

function ortTensor(Tensor: typeof Ort.Tensor, packet: Packet): Ort.Tensor {
  const data = view(packet)
  switch (packet.type) {
    case 'float32': return new Tensor('float32', data as Float32Array, packet.dims)
    case 'float16': return new Tensor('float16', data as Uint16Array, packet.dims)
    case 'int64': return new Tensor('int64', data as BigInt64Array, packet.dims)
    case 'int32': return new Tensor('int32', data as Int32Array, packet.dims)
    case 'bool': return new Tensor('bool', data as Uint8Array, packet.dims)
  }
}
async function probe(report: Reporter): Promise<Result> {
  async function check<T>(name: string, run: () => T | Promise<T>) {
    try { return await run() }
    catch (error) {
      report(name + ' 利用不可', { error: String(error) })
      return undefined
    }
  }
  const adapter = await check('WebGPU', () => navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }))
  const opfs = await check('一時 OPFS', async () => {
    const root = await navigator.storage.getDirectory()
    const name = 'axforge-iframe-probe-' + crypto.randomUUID()
    try {
      const file = await root.getFileHandle(name, { create: true })
      const handle = await file.createSyncAccessHandle()
      try {
        const written = handle.write(new Uint8Array([42]), { at: 0 })
        handle.flush()
        const data = new Uint8Array(1)
        if (written !== 1 || handle.read(data, { at: 0 }) !== 1 || data[0] !== 42) {
          throw new Error('一時 OPFS の読み書きが一致しません。')
        }
      } finally { handle.close() }
    } finally {
      await root.removeEntry(name).catch(error => { if (error?.name !== 'NotFoundError') throw error })
    }
    return true
  })
  const estimate = await check('ストレージ容量見積もり', () => navigator.storage.estimate())
  const locks = await check('Web Locks', () => navigator.locks.request('axforge-iframe-environment-probe', lock => !!lock))
  const clone = await check('File 構造化クローン', () => {
    const copy = structuredClone(new File(['abc'], 'probe.bin'))
    return copy instanceof File && copy.name === 'probe.bin' && copy.size === 3
  })
  const blobRange = await check('Blob 範囲読み込み', async () => await new Blob(['abc']).slice(1, 2).text() === 'b')
  const environment = { maxBufferSize: adapter?.limits.maxBufferSize,
    maxStorageBufferBindingSize: adapter?.limits.maxStorageBufferBindingSize, secureContext: self.isSecureContext, worker: true, webgpu: !!adapter,
    shaderF16: adapter?.features.has('shader-f16') ?? false, opfs: opfs === true, locks: locks === true,
    quota: estimate?.quota, usage: estimate?.usage, storageEstimate: typeof estimate?.quota === 'number' && typeof estimate?.usage === 'number',
    crossOriginIsolated: self.crossOriginIsolated, clone: clone === true, blobRange: blobRange === true }
  report('iframe Worker 環境確認完了', { completed: true, ...environment })
  return { environment }
}

export type RetainedInput = { inputs: Packets; governor: WorkerBudget }
export type RetainedStage = {
  budget: number
  failed: AbortController
  hold: (result: Result, step: (input: RetainedInput) => Promise<Result>) => Promise<Result>
}

export async function run(job: Job, report: Reporter, retention?: RetainedStage): Promise<Result> {
  if (job.kind === 'probe') return probe(report)
  if (job.kind === 'runtime-probe') {
    const trace = createInitializationTrace(snapshot => report('詳細計測', { trace: snapshot }))
    let failedPhase = 'ORT module loader'
    try {
      const ort = await import('../ortRuntime')
      if (job.backend === 'JSPI' && !ort.supportsJspi()) throw new Error('WebAssembly JSPI を利用できません。')
      failedPhase = 'ORT module configuration'
      await ort.probeOnnx(job.backend, 'wasm', phase => { failedPhase = phase; report(phase) }, trace, job.backend === 'Asyncify')
      return { environment: { supported: true }, runtimeDiagnostic: runtimeDiagnostic(job.backend, self.location.origin) }
    } catch (error) {
      report('初期化失敗工程', { failedPhase, error: String(error) })
      throw error
    } finally {
      report('ランタイム診断計測', { backend: job.backend, ...trace.ortMeasurements(), physicalRelease: '未確認' })
    }
  }
  if (job.kind === 'tokenize' || job.kind === 'decode' || job.kind === 'tokenizer-reference') return tokenize(job, report)
  if (job.kind === 'verify') {
    const saved = await manifest(report)
    if (job.strict) {
      for (const path of new Set([...pinnedCacheFiles, ...Object.keys(saved.files)])) {
        if (!Object.hasOwn(saved.files, path) || !Object.hasOwn(saved.digests ?? {}, path)) {
          throw new Error('固定キャッシュに必要なファイルまたは公式ハッシュの記録がありません: ' + path)
        }
      }
    }
    const verifyStarted = performance.now()
    report('固定キャッシュ検証開始')
    await verifyManifest(saved, (path, checked, total) => report('キャッシュ検査', { path, checked, total }))
    report('固定キャッシュ検証完了', { completed: true, milliseconds: performance.now() - verifyStarted,
      files: Object.keys(saved.files).length, officialDigestsRequired: !!job.strict,
      filesWithoutOfficialDigest: Object.keys(saved.files).filter(path => !Object.hasOwn(saved.digests ?? {}, path)) })
    const source = await graphFile(saved, plan.source_graph, 2 * 1024 * 1024)
    const hashes: string[] = []
    const stageBytes: number[] = []
    const decoderRanges: WeightRange[] = []
    function checkRanges(graph: Uint8Array, names: string[], stage: number) {
      const { ranges, bytes, initializerRanges, largestRead } = weightPlan(graph, names)
      for (const range of ranges) {
        const size = saved.files['onnx/' + range.name]
        if (!Number.isSafeInteger(size) || range.offset + range.length > size) throw new Error('固定外部重み範囲が不正です: ' + range.name)
      }
      const logicalBytes = initializerRanges.reduce((sum, range) => sum + range.length, 0)
      report('固定グラフの重み範囲分析', { graphBytes: graph.byteLength, uniqueBytes: bytes, logicalBytes,
        duplicateBytesWithinGraph: logicalBytes - bytes, largestWeightReadBytes: largestRead,
        stage, completed: true })
      return { bytes, ranges, logicalBytes, largestRead, graphBytes: graph.byteLength }
    }
    const integrity = job.strict ? graphIntegrity(source, plan.stages, plan.original_outputs) : undefined
    for (const stage of plan.stages) {
      const graph = await reconstruct(source, stage)
      integrity?.part(graph, stage)
      hashes.push(stage.sha256)
      if (job.exactRanges) {
        const checked = checkRanges(graph, stage.external_locations, stage.stage)
        stageBytes.push(checked.bytes)
        decoderRanges.push(...checked.ranges)
      }
      report('分割グラフ検証済み', { stage: stage.stage, bytes: graph.byteLength, hash: hashes.at(-1) })
    }
    if (integrity) report('固定グラフ構造照合完了', { ...integrity.finish(), completed: true })
    const embed = await graphFile(saved, embedding.graph, 2 * 1024 * 1024)
    if (await hash(embed) !== embedding.hash) throw new Error('埋め込みグラフの SHA-256 が一致しません。')
    let embeddingLoad: Result['embeddingLoad']
    if (job.exactRanges) {
      const uniqueDecoderBytes = uniqueWeightBytes(decoderRanges)
      report('分割間の重み範囲分析', { uniqueDecoderBytes,
        duplicateBytesAcrossStages: stageBytes.reduce((sum, bytes) => sum + bytes, 0) - uniqueDecoderBytes, completed: true })
      const estimate = checkRanges(embed, [embedding.weight.split('/').at(-1)!], 0)
      stageBytes.unshift(estimate.bytes)
      embeddingLoad = { logicalBytes: estimate.logicalBytes, largestRead: estimate.largestRead, graphBytes: estimate.graphBytes }
    }
    // Max referenced offset + length, from the pinned source graphs.
    const required: Record<string, number> = {
      'onnx/decoder_model_merged_q4f16.onnx_data': 2065635328,
      'onnx/decoder_model_merged_q4f16.onnx_data_1': 367513600,
      'onnx/embed_tokens_q4f16.onnx_data': 367513600,
    }
    for (const [path, minimum] of Object.entries(required)) {
      if (!Number.isSafeInteger(saved.files[path]) || saved.files[path] < minimum) {
        throw new Error(`既存外部重みが不足しています: ${path}`)
      }
    }
    const missing = pinnedCacheFiles.filter(path => !Object.hasOwn(saved.files, path))
    if (missing.length) throw new Error('固定リビジョンのキャッシュが不完全です: ' + missing.join(', '))
    report('外部重み範囲検証完了', { revision: saved.revision, files: Object.keys(required).length })
    let split: Result['split']
    let splitStageBytes: number[] | undefined
    if (job.splitHead) {
      try {
        const result = await splitPinnedHead(source)
        split = result.split
        splitStageBytes = [...stageBytes]
        for (const { graph, part } of split) {
          if (graph.byteLength > 2 * 1024 * 1024) throw new Error('分離グラフがサイズ上限を超えました。')
          splitStageBytes[part.stage] = checkRanges(new Uint8Array(graph), part.external_locations, part.stage).bytes
        }
        report('Output Head 構造照合完了', { completed: true, ...result.checked, cut: split[1].part.node_start,
          boundary: split[1].part.inputs, stage3Bytes: split[0].part.external_reference_bytes,
          headBytes: split[1].part.external_reference_bytes, beforeStage3Bytes: plan.stages[2].external_reference_bytes })
      } catch (error) {
        report('Output Head 分離失敗', { error: String(error) })
        throw error
      }
    }
    return { hashes, split, embeddingLoad, stageBytes: job.exactRanges ? splitStageBytes ?? stageBytes : undefined }
  }
  if (job.kind === 'tokenizer-candidate') throw new Error('Tokenizer 専用 Worker が必要です。')
  const isFixture = job.kind === 'fixture'
  if (retention && !isFixture && job.kind !== 'embedding') throw new Error('このステージは常駐できません。')
  if (retention && (!job.governor || !Number.isSafeInteger(retention.budget) || retention.budget <= 0 ||
      retention.budget >= job.governor.limit - job.governor.reserve)) throw new Error('常駐セッションの予算が不正です。')
  if (!isFixture) {
    checkRuntimeDiagnostic(job.runtimeDiagnostic, job.backend, self.location.origin)
    report('ORT 診断成果物照合完了', { completed: true, ...job.runtimeDiagnostic })
  }
  const prepared = job.prepared
  const localManifest = !prepared && !isFixture ? await manifest() : undefined
  const stage = job.kind === 'decoder' ? job.split?.part ?? plan.stages.find(s => s.stage === job.stage) : undefined
  if (job.kind === 'decoder' && stage?.stage !== job.stage) throw new Error('分割番号が不正です。')
  let graph: Uint8Array<ArrayBuffer>
  let paths: string[] = []
  report('Worker 起動確認', { completed: true })
  let governor = job.governor
  const guard = governor && new MemoryBudget(governor.limit, report, governor.reserve)
  if (governor) guard?.check('WASM 初期容量', { estimatedHost: governor.baseHostBytes, wasmInitialCapacity: initialWasmBytes }, '実行 Worker')
  report('グラフ準備')
  if (prepared) {
    graph = new Uint8Array(prepared.graph)
    const expected = isFixture ? await hash(decode64(job.graph)) : stage?.sha256 ?? embedding.hash
    if (await hash(graph) !== expected) throw new Error('準備済みグラフの SHA-256 が一致しません。')
    paths = isFixture ? ['weights.bin'] : stage?.external_locations ?? [embedding.weight.split('/').at(-1)!]
  } else if (job.kind === 'decoder' && job.split) {
    graph = new Uint8Array(job.split.graph)
    if (await hash(graph) !== stage!.sha256) throw new Error('分離グラフの SHA-256 が一致しません。')
    paths = stage!.external_locations.map(path => 'onnx/' + path)
  } else if (job.kind === 'fixture') {
    graph = decode64(job.graph)
  } else if (job.kind === 'embedding') {
    graph = await graphFile(localManifest!, embedding.graph, 2 * 1024 * 1024)
    if (await hash(graph) !== embedding.hash) throw new Error('埋め込みグラフの SHA-256 が一致しません。')
    paths = [embedding.weight]
  } else {
    graph = await reconstruct(await graphFile(localManifest!, plan.source_graph, 2 * 1024 * 1024), stage!)
    paths = stage!.external_locations.map(path => 'onnx/' + path)
  }
  report('グラフハッシュ確認・準備完了', { bytes: graph.byteLength })
  const trace = createInitializationTrace(snapshot => report('詳細計測', { trace: snapshot }))
  const ort = await import('../ortRuntime').catch(error => {
    report('初期化失敗工程', { failedPhase: 'ORT module loader', error: String(error) })
    throw error
  })
  ort.setOrtTrace(trace)
  const resources = new ResourceScope()
  let gpuFailure: Error | undefined
  let latestDeviceFailure: Error | undefined
  let initializerScratchHighWater = 0
  let trackInitializerScratch = false
  function checkCapacity(
    nextGpuBytes: number,
    outstandingGpuBytes: number,
    staging: boolean,
  ) {
    if (gpuFailure) throw gpuFailure
    if (!governor || !guard) return

    const wasm = trace.currentWasmBytes() ?? initialWasmBytes
    const cpuInitializerScratch = trackInitializerScratch
      ? nextInitializerScratchHighWater(
          initializerScratchHighWater,
          nextGpuBytes,
          staging,
        )
      : 0

    guard.check(
      'GPUBuffer 確保前',
      runtimeGpuBudgetParts(
        governor,
        wasm,
        outstandingGpuBytes,
        nextGpuBytes,
        cpuInitializerScratch,
      ),
      '実行 Worker',
    )
  }
  let weights: { externalData: NonNullable<Ort.InferenceSession.SessionOptions['externalData']>; close: () => void } | undefined
  let tracker: ReturnType<typeof trackWeights> | undefined
  const feeds: Record<string, Ort.Tensor> = {}
  const interval = setInterval(() => { trace.observeMemory(); trace.flush(); tracker?.flush() }, 1000)
  let initializationPhase: string | undefined = 'ORT module configuration'
  let jobFailed = false
  let result: Result = {}
  let sessionsCreated = 0
  let sessionsReleased = 0
  let observedBytesAfterRun: number | undefined
  let observedBytesBeforeSessionRelease: number | undefined
  let inferenceMilliseconds: number | undefined
  let cacheMode: ReturnType<typeof checkStorageBufferCacheMode>
  try {
    cacheMode = checkStorageBufferCacheMode(job.storageBufferCacheMode, !isFixture)
    const wasmStarted = performance.now()
    report('ORT 構成開始', { requested: job.backend })
    const runtime = isFixture
      ? await ort.initializeOrt(job.backend === 'JSPI', job.backend === 'JSPI')
      : await ort.configureStageOrt(job.backend)
    report('ORT 構成完了', { backend: runtime.backend, completed: true, milliseconds: performance.now() - wasmStarted,
      wasmMayInitializeDuringSession: !isFixture || runtime.backend === 'Asyncify' })
    initializationPhase = 'WebGPU device'
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter || (!isFixture && !adapter.features.has('shader-f16'))) throw new Error('必要な WebGPU / shader-f16 が利用できません。')
    report('WebGPU 利用確認', { completed: true, shaderF16: adapter.features.has('shader-f16') })
    const gpuStarted = performance.now()
    report('GPUDevice 取得開始')
    const device = await adapter.requestDevice({
      requiredFeatures: isFixture ? [] : ['shader-f16'],
      requiredLimits: {
        maxBufferSize: adapter.limits.maxBufferSize,
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
        maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
      },
    })
    let stopGpu: (() => void) | undefined
    resources.own(device, 'GPUDevice', async () => {
      try {
        const failureBeforeDrain = latestDeviceFailure
        await drainAndDestroyGpu(device, trace, report, () => {
          if (latestDeviceFailure && latestDeviceFailure !== failureBeforeDrain) throw latestDeviceFailure
        }, gpuFailure?.message)
      } finally { stopGpu?.() }
    })
    ort.env.webgpu.device = device
    stopGpu = observeGpu(device, trace, {
      beforeCreate(size, outstanding, staging) {
        try {
          checkCapacity(size, outstanding, staging)

          if (trackInitializerScratch) {
            initializerScratchHighWater =
              nextInitializerScratchHighWater(
                initializerScratchHighWater,
                size,
                staging,
              )
          }
        } catch (error) {
          gpuFailure ??= error instanceof Error ? error : new Error(String(error))
          throw error
        }
      },
      onFailure(error) { latestDeviceFailure = error; gpuFailure ??= error; retention?.failed.abort(gpuFailure) },
    })
    if (isFixture) {
      // The tiny ONNX may be placed on CPU by ORT. Exercise the diagnostic
      // allocation and teardown hooks independently of operator placement.
      const probeBuffer = device.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_DST })
      try { device.queue.writeBuffer(probeBuffer, 0, new Uint32Array([1])) }
      finally { probeBuffer.destroy() }
    }
    report('GPU デバイス制限', { maxBufferSize: device.limits.maxBufferSize,
      maxStorageBufferBindingSize: device.limits.maxStorageBufferBindingSize,
      maxStorageBuffersPerShaderStage: device.limits.maxStorageBuffersPerShaderStage })
    report('GPU デバイス初期化完了', { completed: true, milliseconds: performance.now() - gpuStarted })
    initializationPhase = 'external weights'
    report('外部重み参照準備開始')
    let externalData: NonNullable<Ort.InferenceSession.SessionOptions['externalData']>
    if (prepared) {
      const plan = weightPlan(graph, paths)
      if (prepared.files) {
        if (runtime.backend !== 'JSPI') throw new Error('Blob 直接供給には JSPI が必要です。')
        tracker = trackWeights('blob', plan.bytes, progress => report('ORT Blob ストリーム読込実績', {
          ...progress, route: 'A', readBytes: progress.cumulative,
        }))
        const direct = openDirectWeights(prepared.files, paths, plan.initializerRanges, prepared.maxRead, (name, offset, length) =>
          report('ORT Blob.slice 範囲要求', { route: 'A', name, offset, length }))
        for (const { data, path } of direct.externalData) observeBlobReads(data, path, tracker.read, trace)
        weights = direct
        report('ORT Blob 直接供給', { route: 'A', completed: true })
      } else {
        weights = await openStagedWeights(plan.ranges, runtime.backend === 'JSPI' ? 'blob' : 'sync', prepared.maxRead)
      }
      externalData = weights.externalData
    } else if (job.kind === 'fixture') {
      externalData = [{ path: 'weights.bin', data: decode64(job.weights) }]
    } else {
      const saved = localManifest!
      const source = runtime.backend === 'JSPI' ? 'blob' : 'sync'
      tracker = trackWeights(source, paths.reduce((n, p) => n + (saved.files[p] ?? 0), 0),
        progress => report('重み範囲読み込み', { ...progress }))
      weights = await openExternalWeights(saved, source, paths, tracker.read, trace)
      externalData = weights.externalData
    }
    trackInitializerScratch =
      runtime.backend === 'JSPI' &&
      externalData.some(
        file =>
          typeof file !== 'string' &&
          file.data instanceof Blob,
      )

    if (weights) {
      const opened = weights
      resources.own(opened, '外部重み参照', () => opened.close())
    }
    report('外部重み参照準備完了', { completed: true })
    checkCapacity(0, 0, false)
    report('セッション作成開始', { referenceBytes: stage?.external_reference_bytes, backend: runtime.backend,
      disabledOptimizers: 'ConstantFolding' })
    const start = performance.now()
    initializationPhase = 'ORT session creation (including lazy WASM initialization)'
    const session = await ort.createStageSession(graph, {
      // The native WebGPU EP registers the device from the provider option.
      // Use the same device for ORT, the budget governor, and Queue Drain.
      executionProviders: [{ name: 'webgpu', device, storageBufferCacheMode: cacheMode }],
      externalData, preferredOutputLocation: 'cpu',
      extra: { 'optimization.disable_specified_optimizers': 'ConstantFolding' },
    }, isFixture ? 'fixture-session-create' : 'model-session-create', trace).finally(() => {
      initializerScratchHighWater =
        resetInitializerScratchHighWater()
    })
    initializationPhase = undefined
    sessionsCreated++
    resources.own(session, 'ORT セッション', async () => {
      report('セッション解放開始')
      await session.release()
      sessionsReleased++
      report('セッション解放完了')
    })
    checkCapacity(0, trace.currentGpuBytes(), false)
    report('セッション作成完了', { completed: true, milliseconds: performance.now() - start })
    tracker?.flush()
    if (weights) await resources.release(weights)
    weights = undefined
    if (prepared) prepared.graph = new ArrayBuffer(0)
    if (job.kind === 'decoder' && job.split) job.split.graph = new ArrayBuffer(0)
    graph = new Uint8Array(0)
    report('Memory Sweeper · グラフ・外部重み読み込み参照を解放')
    externalData = []
    if (prepared) prepared.files = undefined
    async function infer(inputs: Packets): Promise<Result> {
      checkCapacity(0, trace.currentGpuBytes(), false)
      if (session.inputNames.length !== Object.keys(inputs).length ||
          session.inputNames.some(name => !Object.hasOwn(inputs, name))) throw new Error('セッション入力の名前が一致しません。')
      for (const name of session.inputNames) {
        validatePacket(inputs[name], stage?.inputs.find(s => s.name === name))
        const tensor = ortTensor(ort.Tensor, inputs[name])
        resources.own(tensor, '入力 Tensor', () => tensor.dispose())
        feeds[name] = tensor
        delete inputs[name]
      }
      report('推論開始')
      const inferenceStarted = performance.now()
      const discardFinalState = job.kind === 'decoder' && job.discardFinalState
      // Select only outputs with consumers. ORT can omit collecting state into CPU outputs.
      const outputNames = discardFinalState ? session.outputNames.filter(name => !name.startsWith('present')) : session.outputNames
      const outputs = discardFinalState ? await session.run(feeds, outputNames) : await session.run(feeds)
      inferenceMilliseconds = performance.now() - inferenceStarted
      observedBytesAfterRun = trace.currentGpuBytes()
      for (const tensor of Object.values(outputs)) resources.own(tensor, '出力 Tensor', () => tensor.dispose())
      checkCapacity(0, trace.currentGpuBytes(), false)
      report('推論完了・CPU 出力回収', { completed: true, milliseconds: inferenceMilliseconds, target: job.kind })
      for (const name of outputNames) {
        const tensor = outputs[name]
        if (job.kind === 'decoder' && name.startsWith('present')) {
          const spec = stage!.outputs.find(s => s.name === name)
          if (!spec || tensor.dims[0] !== 1 || (spec.shape.includes('total_sequence_length') && job.contextTokens !== undefined && tensor.dims[spec.shape.indexOf('total_sequence_length')] !== job.contextTokens)) {
            throw new Error('継続状態の形状不一致: ' + name)
          }

        }
      }
      const { packets, diagnostics } = await collectOutputPackets(outputs, outputNames, feeds, trace.currentWasmBuffer())
      for (const name of outputNames) validatePacket(packets[name], stage?.outputs.find(s => s.name === name))
      report('CPU 出力回収完了', { completed: true, ...diagnostics })
      // Keep feeds and all returned tensors alive until packet ownership and aliases have been checked.
      const tensors = new Set([...Object.values(outputs), ...Object.values(feeds)])
      for (const tensor of tensors) await resources.release(tensor)
      for (const name of Object.keys(feeds)) delete feeds[name]
      observedBytesBeforeSessionRelease = trace.currentGpuBytes()
      report('推論 Tensor 解放完了', { completed: true, count: tensors.size })
      return { packets }
    }
    result = await infer(job.inputs)
    if (retention) {
      let prior: NonNullable<Result['gpuCounts']> | undefined
      const resident = (value: Result) => {
        const wasmBytes = trace.currentWasmBytes()
        const gpu = trace.gpuMeasurements()
        // A zero sample is insufficient if the createBuffer hook did not run.
        const gpuBytes = gpu?.createRequests ? gpu.bytesWithoutObservedDestroy : undefined
        const residentBytes = wasmBytes === undefined || gpuBytes === undefined ? undefined : wasmBytes + gpuBytes
        value.retained = residentBytes !== undefined && residentBytes <= retention.budget
        if (gpu) {
          const counts = { bindGroupsCreated: gpu.bindGroupsCreated, commandEncodersCreated: gpu.commandEncodersCreated,
            commandBuffersFinished: gpu.commandBuffersFinished, queueSubmissions: gpu.queueSubmissions,
            bufferBytesCreated: gpu.bufferBytesCreated, bufferBytesDestroyed: gpu.bufferBytesDestroyed, sessionsCreated, sessionsReleased }
          value.gpuCounts = { ...counts }
          if (prior) for (const key of Object.keys(counts) as (keyof typeof counts)[]) value.gpuCounts[key] -= prior[key]
          prior = counts
        }
        report('常駐ステージ計測', { completed: true, residentBytes, wasmBytes, gpuBytes, retainedCpuTensorBytes: 0,
          ...value.gpuCounts, inferenceMilliseconds, retained: value.retained, reservedBytes: retention.budget, physicalRelease: '未確認' })
        return value
      }
      if (resident(result).retained) {
        result = await retention.hold(result, async next => {
          if (next.governor.limit !== governor?.limit || next.governor.reserve !== governor.reserve) {
            throw new Error('常駐セッションの予算設定が変わりました。')
          }
          governor = next.governor
          return resident(await infer(next.inputs))
        })
      }
    }
    return result
  } catch (error) {
    jobFailed = true
    if (initializationPhase) report('初期化失敗工程', { failedPhase: initializationPhase, error: String(error) })
    throw error
  } finally {
    const releaseStarted = performance.now()
    clearInterval(interval)
    try {
      tracker?.flush()
    } finally {
      try {
        const released = await resources.close()
        for (const name of Object.keys(feeds)) delete feeds[name]
        const failures = released.filter(item => item.outcome === 'failed')
        const gpu = trace.gpuMeasurements()
        if (gpu) {
          const { bindGroupsCreated, commandEncodersCreated, commandBuffersFinished, queueSubmissions, bufferBytesCreated, bufferBytesDestroyed } = gpu
          result.gpuCounts ??= { bindGroupsCreated, commandEncodersCreated, commandBuffersFinished, queueSubmissions,
            bufferBytesCreated, bufferBytesDestroyed, sessionsCreated, sessionsReleased }
          report('WebGPU ステージ計測', { ...gpu, sessionsCreated, sessionsReleased, inferenceMilliseconds,
            observedBytesAfterRun, observedBytesBeforeSessionRelease, completed: !jobFailed && failures.length === 0,
            storageBufferCacheMode: cacheMode ?? 'default', physicalRelease: '未確認' })
        }
        report('Memory Sweeper · 解放処理結果', { completed: failures.length === 0, released, releasedCount: released.length - failures.length, failureCount: failures.length,
          physicalRelease: '未確認', milliseconds: performance.now() - releaseStarted })
        if (failures.length && !jobFailed) throw new Error(
          'リソース解放に失敗しました。 ' + failures.map(item => item.error).join(', '),
        )
      } finally {
        const status = ort.finishStageOrt()
        report('ORT 使用終了', { status, ...trace.ortMeasurements(), physicalRelease: '未確認' })
        try { trace.close() } finally { ort.setOrtTrace() }
      }
    }
  }
}
