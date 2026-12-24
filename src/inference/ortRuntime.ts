// The Vite resolver redirects only Transformers.js's browser ORT import here.
import type * as Ort from 'onnxruntime-web/webgpu'
import asyncifyModule from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import asyncifyBinary from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import jspiModule from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.mjs?url'
import jspiBinary from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.wasm?url'
import { ortVersion, type WasmRuntime } from './protocol'

import type { InitializationTrace } from './initializationTrace'
import { observeWasm } from './wasmTrace'
import { observeGpu } from './gpuTrace'
import { observeBlobReads } from './weightProgress'

type Runtime = typeof Ort
let activeTrace: InitializationTrace | undefined
let stopObservation: (() => void) | undefined
export function setOrtTrace(trace?: InitializationTrace) {
  stopObservation?.()
  stopObservation = undefined
  activeTrace = trace
}

function observeRuntime(runtime: Runtime, paths: { wasm: string; mjs: string }, trace: InitializationTrace) {
  const stopWasm = observeWasm(trace, paths)
  const factory = runtime.InferenceSession
  const original = factory.create
  factory.create = (async (...args: unknown[]) => {
    const [graph, options] = args as [Uint8Array | string, Ort.InferenceSession.SessionOptions?]
    trace.observeMemory()
    try {
      return await trace.measure('session-create', () => Reflect.apply(original, factory, args), {
        ...(graph instanceof Uint8Array ? { graphInputBytes: graph.byteLength } : { graphInput: typeof graph }),
        externalFiles: options?.externalData?.length ?? 0,
        webGpuDeviceProvided: options?.executionProviders?.some(provider =>
          typeof provider !== 'string' && provider.name === 'webgpu' && 'device' in provider && !!provider.device) ?? false,
        graphOptimizationLevel: options?.graphOptimizationLevel ?? 'all (ORT default)',
        disabledOptimizers: options?.extra?.['optimization.disable_specified_optimizers']?.toString() ?? '',
      })
    } finally {
      trace.observeMemory()
      trace.flush()
    }
  }) as typeof original
  return () => {
    factory.create = original
    stopWasm()
  }
}
export let env: Runtime['env']
export let InferenceSession: Runtime['InferenceSession']
export let Tensor: Runtime['Tensor']

function configure(runtime: Runtime, mjs: string, wasm: string) {
  if (runtime.env.versions.web !== ortVersion) {
    throw new Error(`ONNX Runtime Web のバージョンが一致しません (${runtime.env.versions.web})。`)
  }
  runtime.env.wasm.numThreads = 1
  runtime.env.wasm.proxy = false
  const paths = {
    mjs: new URL(mjs, self.location.href).href,
    wasm: new URL(wasm, self.location.href).href,
  }
  runtime.env.wasm.wasmPaths = paths
  if (activeTrace) {
    stopObservation?.()
    stopObservation = observeRuntime(runtime, paths, activeTrace)
  }
  return runtime
}

function importRuntime(jspi: boolean) {
  const load = () => jspi ? import('onnxruntime-web/jspi') : import('onnxruntime-web/webgpu')
  return activeTrace ? activeTrace.measure('runtime-js', load, { backend: jspi ? 'JSPI' : 'Asyncify' }) : load()
}

type JspiWebAssembly = typeof WebAssembly & { Suspending?: unknown; promising?: unknown }

export function supportsJspi() {
  if (typeof WebAssembly === 'undefined') return false
  const wasm: JspiWebAssembly = WebAssembly
  return typeof wasm.Suspending === 'function' && typeof wasm.promising === 'function'
}

async function initialize(backend: WasmRuntime['backend'], fallback: string | undefined, verify: boolean): Promise<WasmRuntime> {
  if (backend === 'JSPI') {
    const runtime = configure(await importRuntime(true), jspiModule, jspiBinary)
    if (verify) await verifySmallOnnx(runtime, 'wasm', true)
    install(runtime)
    return { backend: 'JSPI' }
  }
  install(configure(await importRuntime(false), asyncifyModule, asyncifyBinary))
  return { backend, fallback }
}

function install(runtime: Runtime) {
  env = runtime.env
  InferenceSession = runtime.InferenceSession
  Tensor = runtime.Tensor
}

type RuntimeState =
  | { status: 'uninitialized' }
  | { status: 'released' }
  | { status: 'initializing'; key: string; pending: Promise<WasmRuntime> }
  | { status: 'configured' | 'ready'; key: string; runtime: WasmRuntime }
  | { status: 'failed'; error: unknown }

let state: RuntimeState = { status: 'uninitialized' }

function prepareOrt(requestJspi: boolean, strictJspi: boolean, verify: boolean): Promise<WasmRuntime> {
  const useJspi = requestJspi && supportsJspi()
  if (strictJspi && !useJspi) return Promise.reject(new Error('WebAssembly JSPI を利用できません。'))
  const backend = useJspi ? 'JSPI' : 'Asyncify'
  const fallback = requestJspi && !useJspi ? 'この Worker は WebAssembly JSPI 非対応です。' : undefined
  const key = JSON.stringify([backend, verify, strictJspi, fallback])
  if (state.status === 'failed') {
    return Promise.reject(new Error('ORT 初期化に失敗したため別の Worker が必要です。', { cause: state.error }))
  }
  if (state.status === 'released') return Promise.reject(new Error('ORT の使用を終了した Worker です。'))
  if (state.status !== 'uninitialized') {
    if (state.key !== key) return Promise.reject(new Error('この Worker には異なる ORT 構成が設定されています。'))
    return state.status === 'initializing' ? state.pending : Promise.resolve({ ...state.runtime, fallback })
  }
  const pending = initialize(backend, fallback, verify).then(runtime => {
    state = { status: verify && useJspi ? 'ready' : 'configured', key, runtime }
    return runtime
  }, error => {
    state = { status: 'failed', error }
    if (verify && useJspi && !strictJspi) {
      const failure = new Error('JSPI の小型モデル検査に失敗: ' + String(error), { cause: error })
      failure.name = 'JspiInitializationError'
      throw failure
    }
    throw error
  })
  state = { status: 'initializing', key, pending }
  return pending
}

export function initializeOrt(requestJspi: boolean, strictJspi = false) {
  return prepareOrt(requestJspi, strictJspi, true)
}

// The stage Worker loads the pinned JS module here. ORT initializes its WASM
// backend lazily when this same Worker creates the first model session.
export function configureStageOrt(backend: WasmRuntime['backend']) {
  return prepareOrt(backend === 'JSPI', backend === 'JSPI', false)
}

let creatingStageSession = false
export async function createStageSession(graph: Uint8Array<ArrayBuffer>, options: Ort.InferenceSession.SessionOptions,
  kind: 'fixture-session-create' | 'model-session-create', trace: InitializationTrace) {
  const configured = state
  if ((configured.status !== 'configured' && configured.status !== 'ready') || creatingStageSession) {
    throw new Error('ORT セッションを作成できる状態ではありません。')
  }
  creatingStageSession = true
  try {
    const session = await trace.measure(kind, () => InferenceSession.create(graph, options))
    state = { ...configured, status: 'ready' }
    return session
  } catch (error) {
    state = { status: 'failed', error }
    throw error
  } finally {
    creatingStageSession = false
  }
}

export function finishStageOrt() {
  // The caller releases owned resources and the runner terminates the Worker.
  // ORT has no public API to destroy the WASM instance itself.
  if (state.status !== 'failed') state = { status: 'released' }
  return state.status
}

export function probeOnnx(backend: WasmRuntime['backend'], provider: 'wasm' | 'webgpu', stage: (name: string) => void,
  trace: InitializationTrace, checkTensorRange = false) {
  return withProbeRuntime(backend, provider, trace, (runtime) => {
    stage('小型 ONNX セッションの作成・実行')
    return verifySmallOnnx(runtime, provider, backend === 'JSPI', checkTensorRange)
  })
}

export async function withProbeRuntime<T>(backend: WasmRuntime['backend'], provider: 'wasm' | 'webgpu',
  trace: InitializationTrace, run: (runtime: Runtime) => Promise<T>) {
  const jspi = backend === 'JSPI'
  setOrtTrace(trace)
  let device: GPUDevice | undefined
  let stopGpu: (() => void) | undefined
  try {
    const runtime = configure(await importRuntime(jspi), jspi ? jspiModule : asyncifyModule, jspi ? jspiBinary : asyncifyBinary)
    if (provider === 'webgpu') {
      const adapter = await navigator.gpu?.requestAdapter()
      if (!adapter) throw new Error('WebGPU アダプターを取得できません。')
      device = await adapter.requestDevice()
      runtime.env.webgpu.device = device
      stopGpu = observeGpu(device, trace)
    }
    return await run(runtime)
  } finally {
    stopGpu?.()
    device?.destroy()
    setOrtTrace()
    trace.close()
  }
}

export function smallOnnxFixture(foldable = false) {
  // ONNX IR 8 / opset 13. Add(x, w) -> y, with one float32 in each tensor.
  // The external initializer w is 4 bytes at offset 4 of weights.bin.
  // The pinned ORT Web JSPI runtime supports Blob even though its exported TS type uses File.
  // The comparison graph adds Add(w, w) -> z, so a constant-only subgraph is present.
  const encoded = foldable
    ? 'CAg6lAEKDgoBdwoBdxIBeiIDQWRkCg4KAXgKAXoSAXkiA0FkZBISYXhmb3JnZS1qc3BpLXNtb2tlKjwIARABQgF3ahcKCGxvY2F0aW9uEgt3ZWlnaHRzLmJpbmoLCgZvZmZzZXQSATRqCwoGbGVuZ3RoEgE0cAFaDwoBeBIKCggIARIECgIIAWIPCgF5EgoKCAgBEgQKAggBQgIQDQ=='
    : 'CAg6hAEKDgoBeAoBdxIBeSIDQWRkEhJheGZvcmdlLWpzcGktc21va2UqPAgBEAFCAXdqFwoIbG9jYXRpb24SC3dlaWdodHMuYmluagsKBm9mZnNldBIBNGoLCgZsZW5ndGgSATRwAVoPCgF4EgoKCAgBEgQKAggBYg8KAXkSCgoICAESBAoCCAFCAhAN'
  const graph = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
  const bytes = new ArrayBuffer(8)
  new DataView(bytes).setFloat32(4, foldable ? 1 : 2, true)
  return { graph, bytes }
}

async function verifySmallOnnx(runtime: Runtime, provider: 'wasm' | 'webgpu', jspi: boolean, checkTensorRange = false) {
  const { graph, bytes } = smallOnnxFixture()
  let rangeSeen = false
  const trace = activeTrace
  const data = jspi ? new Blob([bytes]) : checkTensorRange
    ? new class extends Uint8Array<ArrayBuffer> {
      override subarray(start = 0, end = this.length) {
        const finish = trace?.start('tensor-range', 'measured', { path: 'weights.bin', offset: start, bytes: end - start })
        rangeSeen ||= start === 4 && end === 8
        const view = new Uint8Array(bytes, start, end - start)
        finish?.()
        return view
      }
    }(bytes) : new Uint8Array(bytes)
  if (activeTrace && data instanceof Blob) observeBlobReads(data, 'weights.bin', () => {}, activeTrace)
  activeTrace?.mark('external-reference', 'api', { path: 'weights.bin', bytes: data instanceof Blob ? data.size : data.byteLength })
  const create = () => runtime.InferenceSession.create(graph, {
    executionProviders: [provider],
    externalData: [{ path: 'weights.bin', data: data as File | Uint8Array<ArrayBuffer> }],
  })
  const session = await (trace ? trace.measure('probe-session-create', create) : create())
  try {
    const input = new runtime.Tensor('float32', [3], [1])
    try {
      const result = await session.run({ x: input })
      try {
        const output = (await result.y.getData())[0]
        if (output !== 5) throw new Error('小型 Add モデルの出力が一致しません。')
        if (checkTensorRange && !rangeSeen) throw new Error('ORT が期待された外部テンソル範囲を参照しませんでした。')
        return { output, externalBytes: bytes.byteLength, ...(checkTensorRange && { rangeSeen }) }
      } finally {
        result.y.dispose()
      }
    } finally {
      input.dispose()
    }
  } finally {
    if (activeTrace) await activeTrace.measure('initialization-release', () => session.release(), { boundary: 'small probe session.release' })
    else await session.release()
  }
}
