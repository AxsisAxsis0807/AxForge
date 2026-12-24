export type TraceStage = 'runtime-js' | 'wasm-acquire' | 'wasm-instantiate' | 'wasm-capacity' |
  'graph-reference' | 'graph-read' | 'external-reference' | 'external-read' | 'tensor-range' |
  'probe-session-create' | 'model-session-create' | 'fixture-session-create' |
  'scratch-allocation' | 'session-create' | 'initialization-release' | 'gpu-adapter' | 'gpu-device' | 'gpu-buffer' | 'gpu-staging' | 'gpu-map' | 'gpu-copy' |
  'gpu-write' | 'gpu-submit' | 'gpu-release' | 'gpu-error' | 'gpu-lost'
type Source = 'measured' | 'api' | 'estimate'
type Value = string | number | boolean
type Fields = Record<string, Value>
type Mark = { stage: TraceStage; at: number; source: Source; fields?: Fields; startedAt?: number; durationMs?: number }
type Summary = {
  count: number; failures: number; firstAt: number; lastAt: number; totalMs: number; maxBytes?: number
  lastStart?: Mark; lastFinish?: Mark
}
export type InitializationSnapshot = {
  lastStarted?: Mark; lastFinished?: Mark; lastSucceeded?: Mark
  stages: Partial<Record<TraceStage, Summary>>
  memory?: { firstBytes: number; previousBytes: number; currentBytes: number; maxBytes: number; observedGrowths: number }
  gpu?: { createRequests: number; maxRequestedBytes: number; maxStagingBytes: number; buffersWithoutObservedDestroy: number;
    bytesWithoutObservedDestroy: number; peakBytesWithoutObservedDestroy: number; submittedStagingCopyBytes: number; queueWriteBytes: number;
    buffersCreated: number; buffersDestroyed: number; bufferBytesCreated: number; bufferBytesDestroyed: number;
    bindGroupsCreated: number; commandEncodersCreated: number; commandBuffersFinished: number; queueSubmissions: number }
  ort: { moduleLoads: number; wasmInstantiationAttemptsObserved: number; wasmInstancesObserved: number;
    smallProbeSessionCreates: number; fixtureSessionCreates: number; modelSessionCreates: number }
  unavailable: string[]
}

const unavailable = [
  'WASM 内部のグラフコピー・解析・解放、最適化・Constant Folding、CPU 初期化子の割り当て、個別の演算名・テンソル名',
  'WASM の境界観測間に生じた個々の拡張、内部 scratch の総量、端末 RAM',
  'GPU の物理割り当て・転送完了・解放時刻、内部バッファおよび全バッファの同時使用量',
]
const timestamp = () => performance.timeOrigin + performance.now()

export function createInitializationTrace(report: (snapshot: InitializationSnapshot) => void) {
  const state: InitializationSnapshot = { stages: {}, unavailable: [...unavailable], ort: {
    moduleLoads: 0, wasmInstantiationAttemptsObserved: 0, wasmInstancesObserved: 0,
    smallProbeSessionCreates: 0, fixtureSessionCreates: 0, modelSessionCreates: 0,
  } }
  const seen = new Set<string>()
  let dirty = false
  let active = true
  let memory: WebAssembly.Memory | undefined

  function flush() {
    if (!dirty || !active) return
    dirty = false
    report(state)
  }

  function observeMemory(candidate = memory) {
    if (!active || !candidate) return
    const changedMemory = memory !== candidate
    memory = candidate
    const currentBytes = candidate.buffer.byteLength
    if (!state.memory || changedMemory) {
      state.memory = { firstBytes: currentBytes, previousBytes: currentBytes, currentBytes, maxBytes: currentBytes, observedGrowths: 0 }
      mark('wasm-capacity', 'api', { currentBytes, firstObservation: true })
    } else if (state.memory.currentBytes !== currentBytes) {
      const before = state.memory.currentBytes
      Object.assign(state.memory, { previousBytes: before, currentBytes, maxBytes: Math.max(state.memory.maxBytes, currentBytes) })
      if (currentBytes > before) state.memory.observedGrowths++
      mark('wasm-capacity', 'api', { previousBytes: before, currentBytes })
    }
  }

  function start(stage: TraceStage, source: Source, fields?: Fields) {
    if (!active) return () => {}
    if (stage === 'runtime-js') state.ort.moduleLoads++
    if (stage === 'wasm-instantiate') state.ort.wasmInstantiationAttemptsObserved++
    if (stage === 'probe-session-create') state.ort.smallProbeSessionCreates++
    if (stage === 'fixture-session-create') state.ort.fixtureSessionCreates++
    if (stage === 'model-session-create') state.ort.modelSessionCreates++
    const at = timestamp()
    const summary = state.stages[stage] ??= { count: 0, failures: 0, firstAt: at, lastAt: at, totalMs: 0 }
    const started = { stage, at, source, fields }
    summary.lastStart = state.lastStarted = started
    dirty = true
    const first = !seen.has(stage)
    seen.add(stage)
    if (first) flush()
    return (endFields?: Fields, failed = false) => {
      const end = timestamp()
      const values = endFields ? { ...fields, ...endFields } : fields
      const durationMs = end - at
      summary.lastFinish = state.lastFinished = { stage, at: end, source, fields: values, startedAt: at, durationMs }
      summary.lastAt = end
      summary.count++
      summary.totalMs += durationMs
      if (failed) summary.failures++
      else {
        if (stage === 'wasm-instantiate') state.ort.wasmInstancesObserved++
        state.lastSucceeded = summary.lastFinish
      }
      if (typeof values?.bytes === 'number') summary.maxBytes = Math.max(summary.maxBytes ?? 0, values.bytes)
      dirty = true
      if (first || failed) flush()
    }
  }

  function mark(stage: TraceStage, source: Source, fields?: Fields) {
    start(stage, source, fields)()
  }

  async function measure<T>(stage: TraceStage, task: () => Promise<T>, fields?: Fields, result?: (value: T) => Fields) {
    const end = start(stage, 'measured', fields)
    try {
      const value = await task()
      end(result?.(value))
      return value
    } catch (error) {
      end({ error: String(error).slice(0, 300) }, true)
      throw error
    }
  }

  function noteUnavailable(reason: string) {
    if (state.unavailable.includes(reason)) return
    state.unavailable.push(reason)
    dirty = true
  }

  return {
    start, mark, measure, observeMemory, noteUnavailable, flush,
    currentWasmBuffer: () => memory?.buffer,
    currentWasmBytes() {
      observeMemory()
      return state.memory?.currentBytes
    },
    ortMeasurements() {
      observeMemory()
      return {
        ...state.ort,
        moduleLoadMilliseconds: state.stages['runtime-js']?.totalMs ?? 0,
        wasmInstantiationMillisecondsObserved: state.stages['wasm-instantiate']?.totalMs ?? 0,
        observedWasmBytes: state.memory?.currentBytes ?? '未確認',
      }
    },
    currentGpuBytes: () => state.gpu?.bytesWithoutObservedDestroy ?? 0,
    gpuMeasurements: () => state.gpu && { ...state.gpu },
    sampleGpu(gpu: NonNullable<InitializationSnapshot['gpu']>) {
      if (!active) return
      state.gpu = gpu
      dirty = true
    },
    close() {
      observeMemory()
      if (!state.memory) noteUnavailable('この試行では WASM.Memory を取得できませんでした。')
      flush()
      active = false
      memory = undefined
    },
  }
}

export type InitializationTrace = ReturnType<typeof createInitializationTrace>
