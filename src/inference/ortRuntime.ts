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

export function supportsJspi() {
  const wasm: JspiWebAssembly = WebAssembly
  return typeof wasm.Suspending === 'function' && typeof wasm.promising === 'function'
}

async function initialize(requestJspi: boolean): Promise<WasmRuntime> {
  if (requestJspi && supportsJspi()) {
    try {
      const runtime = configure(await import('onnxruntime-web/jspi'), jspiModule, jspiBinary)
      await verifySmallOnnx(runtime, 'wasm', true)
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

export async function probeOnnx(backend: WasmRuntime['backend'], provider: 'wasm' | 'webgpu', stage: (name: string) => void) {
  const jspi = backend === 'JSPI'
  const runtime = jspi
    ? configure(await import('onnxruntime-web/jspi'), jspiModule, jspiBinary)
    : configure(await import('onnxruntime-web/webgpu'), asyncifyModule, asyncifyBinary)
  stage('小型 ONNX セッションの作成・実行')
  return verifySmallOnnx(runtime, provider, jspi)
}

async function verifySmallOnnx(runtime: Runtime, provider: 'wasm' | 'webgpu', jspi: boolean) {
  // ONNX IR 8 / opset 13. Add(x, w) -> y, with one float32 in each tensor.
  // The external initializer w is 4 bytes at offset 4 of weights.bin.
  const graph = Uint8Array.from(atob('CAg6hAEKDgoBeAoBdxIBeSIDQWRkEhJheGZvcmdlLWpzcGktc21va2UqPAgBEAFCAXdqFwoIbG9jYXRpb24SC3dlaWdodHMuYmluagsKBm9mZnNldBIBNGoLCgZsZW5ndGgSATRwAVoPCgF4EgoKCAgBEgQKAggBYg8KAXkSCgoICAESBAoCCAFCAhAN'), (character) => character.charCodeAt(0))
  const bytes = new ArrayBuffer(8)
  new DataView(bytes).setFloat32(4, 2, true)
  const session = await runtime.InferenceSession.create(graph, {
    executionProviders: [provider],
    externalData: [{ path: 'weights.bin', data: jspi ? new Blob([bytes]) : new Uint8Array(bytes) }],
  })
  try {
    const input = new runtime.Tensor('float32', [3], [1])
    try {
      const result = await session.run({ x: input })
      try {
        const output = (await result.y.getData())[0]
        if (output !== 5) throw new Error('小型 Add モデルの出力が一致しません。')
        return { output, externalBytes: bytes.byteLength }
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
