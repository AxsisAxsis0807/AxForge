import { externalWeightMethod, optimizationOptions } from './comparisonModes'
import {
  AutoConfig,
  AutoModelForCausalLM,
  AutoTokenizer,
  InterruptableStoppingCriteria,
  ModelRegistry,
  TextStreamer,
  env,
} from '@huggingface/transformers'
import type { InitializationTrace } from './initializationTrace'
import { observeGpu } from './gpuTrace'
import { externalWeightPaths, openExternalWeights } from './externalWeights'
import { cachedFile, modelFilePrefix } from './storage'
import { dtype, generationLimit, modelId, promptLimit, type LoadMode, type LoadStage, type Manifest, type Update, type WasmRuntime, type WeightProgress } from './protocol'

import { trackWeights, type WeightReader } from './weightProgress'

const device = 'webgpu'
export const wasm = env.backends.onnx.wasm

export function reuseInitializedWasm() {
  // The JSPI probe has already instantiated this runtime using the same-origin URLs.
  env.useWasmCache = false
}
// The SDK's local-only option requires allowLocalModels. Its resource lookup
// uses the OPFS cache and receives a local 404 if a file is missing.
env.allowLocalModels = true
env.fetch = async () => new Response(null, { status: 404 })
env.allowRemoteModels = false
env.useBrowserCache = false
env.useCustomCache = true
let tokenizerFiles: { revision: string; files: Map<string, File>; reused: number } | undefined
let initializationTrace: InitializationTrace | undefined
let observeWholeFile: { revision: string; paths: Set<string>; read: WeightReader } | undefined
env.customCache = {
  async match(key) {
    if (!key.startsWith(modelFilePrefix)) return undefined
    const [revision, ...segments] = key.slice(modelFilePrefix.length).split('/')
    const path = segments.join('/')
    // Transformers.js 4.3.2 probes tokenizer_config.json without passing revision.
    const pinned = revision === 'main' && path === 'tokenizer_config.json' ? tokenizerFiles?.revision : revision
    if (!pinned || pinned === 'main') return undefined
    const observer = observeWholeFile
    const graph = path.endsWith('.onnx')
    const weight = observer?.revision === pinned && observer.paths.has(path)
    const trace = initializationTrace
    const snapshot = tokenizerFiles?.revision === pinned ? tokenizerFiles.files.get(path) : undefined
    if (snapshot) tokenizerFiles!.reused++
    const file = snapshot ?? (trace && (graph || weight)
      ? await trace.measure(graph ? 'graph-reference' : 'external-reference', () => cachedFile(pinned, path), { path },
        (value) => ({ found: Boolean(value), ...(value && { bytes: value.size }) }))
      : await cachedFile(pinned, path))
    if (!file) return undefined
    const response = new Response(file, { headers: { 'Content-Length': String(file.size) } })
    if (weight || (trace && graph)) {
      const readBody = response.arrayBuffer.bind(response)
      response.arrayBuffer = async () => {
        const buffer = trace
          ? await trace.measure(graph ? 'graph-read' : 'external-read', readBody, { path }, (value) => ({ bytes: value.byteLength }))
          : await readBody()
        if (weight) observer.read(path, 0, buffer.byteLength, buffer.byteLength, true, buffer.byteLength)
        return buffer
      }
    }
    return response
  },
  async put() {
    // Only the explicit download action writes model files.
  },
}

const localOptions = (revision: string) => ({ revision, local_files_only: true } as const)

export async function modelConfig(revision: string) {
  const config = await AutoConfig.from_pretrained(modelId, localOptions(revision))
  if (config.model_type !== 'qwen3_5' && config.model_type !== 'qwen3_5_text') {
    throw new Error(`Qwen3.5 のテキスト構成を確認できませんでした (${config.model_type})。`)
  }
  return config
}

async function textModelFiles(config: Awaited<ReturnType<typeof modelConfig>>) {
  const files = await ModelRegistry.get_model_files(modelId, { config, dtype, device })
  return files.filter((file) => !/vision_encoder|image_encoder/.test(file))
}

export async function planFiles(revision: string, available: Map<string, number | undefined>) {
  const config = await modelConfig(revision)
  const files = await textModelFiles(config)
  if (!files.some((file) => /^onnx\/.*_q4f16\.onnx$/.test(file))) {
    throw new Error('Transformers.js で q4f16 のテキストグラフを特定できませんでした。')
  }
  const optional = ['generation_config.json', 'chat_template.jinja']
  const needed = [...new Set([...files, 'tokenizer.json', 'tokenizer_config.json', ...optional])]
  const missing = needed.filter((file) => !available.has(file) && !optional.includes(file))
  if (missing.length) throw new Error(`q4f16 に必要なファイルがこの配布版にありません: ${missing.join(', ')}`)
  return needed.filter((file) => file !== 'config.json' && available.has(file))
}

export async function loadTokenizer(revision: string, allowTemplateFile = true, report?: (values: { requiredFileSnapshots: number; reusedFileSnapshots: number }) => void) {
  const files = new Map<string, File>()
  for (const path of ['tokenizer_config.json', 'tokenizer.json']) {
    const file = await cachedFile(revision, path)
    if (!file?.size) throw new Error(`${path} がありません。キャッシュを検査・修復してください。`)
    files.set(path, file)
  }
  if (tokenizerFiles) throw new Error('この Worker では Tokenizer を読み込み中です。')
  const lookup = tokenizerFiles = { revision, files, reused: 0 }
  let tokenizer
  try {
    tokenizer = await AutoTokenizer.from_pretrained(modelId, localOptions(revision))
  } finally {
    tokenizerFiles = undefined
    report?.({ requiredFileSnapshots: lookup.files.size, reusedFileSnapshots: lookup.reused })
  }
  if (!tokenizer.chat_template) {
    if (!allowTemplateFile) throw new Error('固定キャッシュのチャットテンプレートに公式ハッシュの記録がありません。')
    tokenizer.chat_template = await (await cachedFile(revision, 'chat_template.jinja'))?.text() ?? null
  }
  if (!tokenizer.chat_template) throw new Error('配布版にチャットテンプレートがありません。')
  return tokenizer
}

export async function loadModel(manifest: Manifest, mode: LoadMode, backend: WasmRuntime['backend'], stage: (name: LoadStage) => void, lost: (detail: string) => void, reportWeights?: (progress: WeightProgress) => void, trace?: InitializationTrace) {
  const { revision } = manifest
  const options = localOptions(revision)
  stage('config')
  const config = await modelConfig(revision)
  stage('tokenizer')
  const tokenizer = await loadTokenizer(revision)
  const webgpu = env.backends.onnx.webgpu
  stage('adapter')
  const requestAdapter = async () => navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  const adapter = await (trace ? trace.measure('gpu-adapter', requestAdapter) : requestAdapter())
  if (!webgpu || !adapter?.features.has('shader-f16')) throw new Error('shader-f16 のアダプターを取得できません。')
  stage('device')
  const requestDevice = () => adapter.requestDevice({
    requiredFeatures: ['shader-f16'],
    requiredLimits: {
      maxBufferSize: adapter.limits.maxBufferSize,
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
    },
  })
  const gpuDevice = await (trace ? trace.measure('gpu-device', requestDevice) : requestDevice())
  webgpu.device = gpuDevice
  void gpuDevice.lost.then((info) => {
    if (info.reason !== 'destroyed') {
      trace?.mark('gpu-lost', 'api', { reason: info.reason, message: info.message.slice(0, 300) })
      trace?.flush()
      lost(info.message || info.reason)
    }
  })
  const stopGpu = trace && observeGpu(gpuDevice, trace)
  initializationTrace = trace
  try {
    const ultra = mode === 'ultra-low-memory'
    const method = externalWeightMethod(mode, backend)
    const useRanges = method !== 'whole'
    if (useRanges) stage('external')
    let paths = externalWeightPaths(Object.keys(manifest.files))
    if (ultra) {
      const files = await textModelFiles(config)
      const graphs = files.filter((path) => path.endsWith('.onnx'))
      if (!graphs.some((path) => /^onnx\/.*_q4f16\.onnx$/.test(path))) {
        throw new Error('超低メモリで使用する q4f16 テキストグラフを特定できません。')
      }
      const missingGraph = graphs.find((path) => !Object.hasOwn(manifest.files, path))
      if (missingGraph) throw new Error(`${missingGraph}: テキストグラフがマニフェストにありません。`)
      paths = files.filter((path) => {
        const shard = /^(.*\.onnx)_data(?:_\d+)?$/.exec(path)
        return shard && graphs.includes(shard[1])
      })
    }
    const total = paths.reduce((sum, path) => sum + (manifest.files[path] ?? 0), 0)
    const tracker = reportWeights ? trackWeights(method, total, reportWeights) : undefined
    const weights = useRanges ? await openExternalWeights(manifest, method, paths, tracker?.read, trace) : undefined
    try {
      stage('onnx')
      tracker?.flush()
      if (!useRanges && tracker) observeWholeFile = { revision, paths: new Set(paths), read: tracker.read }
      const extra = optimizationOptions(mode)
      const model = await AutoModelForCausalLM.from_pretrained(modelId, {
        ...options, config, dtype, device,
        ...(weights && { use_external_data_format: false }),
        session_options: {
          // The native EP reads the device from the per-session provider options.
          executionProviders: [{ name: device, device: gpuDevice }],
          ...(weights && { externalData: weights.externalData }),
          ...(extra && { extra }),
        },
      })
      return { tokenizer, model, gpuDevice }
    } finally {
      observeWholeFile = undefined
      tracker?.flush()
      if (weights) {
        const end = trace?.start('initialization-release', 'measured', { boundary: 'AxForge external weights' })
        try {
          weights.close()
          end?.()
        } catch (error) {
          end?.({ error: String(error).slice(0, 300) }, true)
          throw error
        }
      }
    }
  } catch (error) {
    gpuDevice.destroy()
    throw error
  } finally {
    initializationTrace = undefined
    stopGpu?.()
  }
}

export function createGeneration(
  { model, tokenizer }: Awaited<ReturnType<typeof loadModel>>,
  prompt: string,
  emit: (message: Update) => void,
) {
  const stop = new InterruptableStoppingCriteria()
  return {
    stop: () => stop.interrupt(),
    async run() {
      const start = performance.now()
      const templateOptions = { tokenize: false, add_generation_prompt: true, enable_thinking: false } as const
      const formatted = tokenizer.apply_chat_template(
        [{ role: 'user', content: prompt }],
        templateOptions,
      )
      const input = tokenizer(formatted, { add_special_tokens: false })
      let tokens = 0
      let firstAt: number | undefined
      function publishMetrics() {
        const elapsed = firstAt === undefined ? 0 : performance.now() - firstAt
        emit({
          type: 'metrics',
          metrics: {
            firstTokenMs: firstAt === undefined ? undefined : firstAt - start,
            tokens,
            tokensPerSecond: tokens > 1 && elapsed > 0 ? (tokens - 1) * 1000 / elapsed : undefined,
          },
        })
      }
      try {
        if ((input.input_ids.dims.at(-1) ?? 0) > promptLimit) {
          throw new Error(`チャット形式に変換した入力が ${promptLimit} トークンを超えました。文章を短くしてください。`)
        }
        const streamer = new TextStreamer(tokenizer, {
          skip_prompt: true,
          skip_special_tokens: true,
          callback_function: (text) => emit({ type: 'text', text }),
          token_callback_function: (ids) => {
            if (!ids.length) return
            firstAt ??= performance.now()
            tokens += ids.length
            publishMetrics()
          },
        })
        const output = await model.generate({
          ...input,
          max_new_tokens: generationLimit,
          do_sample: false,
          return_dict_in_generate: false,
          streamer,
          stopping_criteria: stop,
        })
        if ('dispose' in output && typeof output.dispose === 'function') output.dispose()
      } finally {
        input.input_ids.dispose()
        input.attention_mask?.dispose()
        input.token_type_ids?.dispose()
      }
    },
  }
}
