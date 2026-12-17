import type { InitializationTrace } from './initializationTrace'

// Only installed while an explicit diagnostic owns its Dedicated Worker.
export function observeWasm(trace: InitializationTrace, paths: { wasm: string; mjs: string }) {
  const originalFetch = globalThis.fetch
  const instantiate = WebAssembly.instantiate
  const streaming = WebAssembly.instantiateStreaming

  function observeInstance(result: WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource, imports?: WebAssembly.Imports) {
    const instance = result instanceof WebAssembly.Instance ? result : result.instance
    const exported = Object.values(instance.exports).find((value) => value instanceof WebAssembly.Memory)
    const imported = exported ? undefined : Object.values(imports ?? {}).flatMap(Object.values)
      .find((value) => value instanceof WebAssembly.Memory)
    trace.observeMemory(exported ?? imported)
  }

  const wrap = (method: typeof instantiate | typeof streaming, mode: string) => async (...args: unknown[]) => {
    return trace.measure('wasm-instantiate', async () => {
      const result = await Reflect.apply(method, WebAssembly, args)
      observeInstance(result, args[1] as WebAssembly.Imports | undefined)
      return result
    }, { mode })
  }

  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url !== paths.wasm && url !== paths.mjs) return originalFetch(input, init)
    return trace.measure('wasm-acquire', () => originalFetch(input, init),
      { asset: url.endsWith('.wasm') ? 'wasm' : 'mjs', boundary: 'fetch → Response' },
      (response) => ({ status: response.status }))
  }
  WebAssembly.instantiate = wrap(instantiate, 'buffer') as typeof instantiate
  if (streaming) WebAssembly.instantiateStreaming = wrap(streaming, 'streaming')
  return () => {
    globalThis.fetch = originalFetch
    WebAssembly.instantiate = instantiate
    if (streaming) WebAssembly.instantiateStreaming = streaming
    for (const url of [paths.wasm, paths.mjs]) {
      const timing = performance.getEntriesByName(url, 'resource').at(-1) as PerformanceResourceTiming | undefined
      if (timing) trace.mark('wasm-acquire', 'api', {
        asset: url.endsWith('.wasm') ? 'wasm' : 'mjs', resourceStart: performance.timeOrigin + timing.startTime,
        responseEnd: performance.timeOrigin + timing.responseEnd, encodedBodyBytes: timing.encodedBodySize,
      })
    }
  }
}
