// The Vite resolver redirects only Transformers.js's browser ORT import here.
import type * as Ort from 'onnxruntime-web/webgpu'
import asyncifyModule from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import asyncifyBinary from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import jspiModule from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.mjs?url'
import jspiBinary from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.wasm?url'
import { ortVersion, type WasmRuntime } from './protocol'

type Runtime = typeof Ort
export let env: Runtime['env']
export let InferenceSession: Runtime['InferenceSession']
export let Tensor: Runtime['Tensor']

function configure(runtime: Runtime, mjs: string, wasm: string) {
  if (runtime.env.versions.web !== ortVersion) {
    throw new Error(`ONNX Runtime Web のバージョンが一致しません (${runtime.env.versions.web})。`)
  }
  runtime.env.wasm.numThreads = 1
  runtime.env.wasm.proxy = false
  runtime.env.wasm.wasmPaths = {
    mjs: new URL(mjs, self.location.href).href,
    wasm: new URL(wasm, self.location.href).href,
  }
  return runtime
}

type JspiWebAssembly = typeof WebAssembly & { Suspending?: unknown; promising?: unknown }

function supportsJspi() {
  const wasm: JspiWebAssembly = WebAssembly
  return typeof wasm.Suspending === 'function' && typeof wasm.promising === 'function'
}

async function initialize(requestJspi: boolean): Promise<WasmRuntime> {
  if (requestJspi && supportsJspi()) {
    try {
      const runtime = configure(await import('onnxruntime-web/jspi'), jspiModule, jspiBinary)
      await verifyJspi(runtime)
      install(runtime)
      return { backend: 'JSPI' }
    } catch (error) {
      return useAsyncify(`JSPI の小型モデル検査に失敗: ${String(error)}`)
    }
  }
  return useAsyncify(requestJspi ? 'この Worker は WebAssembly JSPI 非対応です。' : undefined)
}

function install(runtime: Runtime) {
  env = runtime.env
  InferenceSession = runtime.InferenceSession
  Tensor = runtime.Tensor
}

async function useAsyncify(fallback?: string): Promise<WasmRuntime> {
  install(configure(await import('onnxruntime-web/webgpu'), asyncifyModule, asyncifyBinary))
  return { backend: 'Asyncify', fallback }
}

let initialization: Promise<WasmRuntime> | undefined
export function initializeOrt(requestJspi: boolean) {
  return initialization ??= initialize(requestJspi)
}

async function verifyJspi(runtime: Runtime) {
  // ONNX IR 8 / opset 13. Add(x, w) -> y, with one float32 in each tensor.
  // The external initializer w is 4 bytes at offset 4 of weights.bin.
  const graph = Uint8Array.from(atob('CAg6hAEKDgoBeAoBdxIBeSIDQWRkEhJheGZvcmdlLWpzcGktc21va2UqPAgBEAFCAXdqFwoIbG9jYXRpb24SC3dlaWdodHMuYmluagsKBm9mZnNldBIBNGoLCgZsZW5ndGgSATRwAVoPCgF4EgoKCAgBEgQKAggBYg8KAXkSCgoICAESBAoCCAFCAhAN'), (character) => character.charCodeAt(0))
  const bytes = new ArrayBuffer(8)
  new DataView(bytes).setFloat32(4, 2, true)
  const session = await runtime.InferenceSession.create(graph, {
    executionProviders: ['wasm'],
    externalData: [{ path: 'weights.bin', data: new Blob([bytes]) }],
  })
  try {
    const input = new runtime.Tensor('float32', [3], [1])
    try {
      const result = await session.run({ x: input })
      try {
        if (result.y.data[0] !== 5) throw new Error('小型 Add モデルの出力が一致しません。')
      } finally {
        result.y.dispose()
      }
    } finally {
      input.dispose()
    }
  } finally {
    await session.release()
  }
}
