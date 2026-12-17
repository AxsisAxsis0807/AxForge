import { externalWeightMethod, optimizationOptions, type ComparisonMode } from './comparisonModes'
import { createSyncWeightReader } from './externalWeights'
import type { InitializationTrace } from './initializationTrace'
import { smallOnnxFixture, supportsJspi, withProbeRuntime } from './ortRuntime'
import { observeBlobReads, trackWeights } from './weightProgress'
import type { CheckResult, Sample } from './autoDiagnosticLog'

export async function compareSmallModel(mode: ComparisonMode, trace: InitializationTrace,
  report: (sample: Omit<Sample, 'at'>) => void): Promise<CheckResult> {
  if (mode.backend === 'JSPI' && !supportsJspi()) return {
    outcome: 'unmeasurable', detail: 'WebAssembly JSPI を利用できません。', values: { failureKind: 'jspi-unavailable' },
  }
  if (!navigator.gpu) return {
    outcome: 'unmeasurable', detail: 'Worker で WebGPU を利用できません。', values: { failureKind: 'webgpu-unavailable' },
  }
  const method = externalWeightMethod(mode.mode, mode.backend)
  if (method !== 'whole' && !navigator.storage?.getDirectory) return {
    outcome: 'unmeasurable', detail: 'OPFS を利用できません。', values: { failureKind: 'opfs-unavailable' },
  }

  const start = performance.now()
  const { graph, bytes } = smallOnnxFixture(true)
  const path = 'weights.bin'
  const tracker = trackWeights(method, bytes.byteLength, (progress) => report({ stage: '外部重みの読み込み', values: progress }))
  const reader = createSyncWeightReader(tracker.read, trace)
  let directory: FileSystemDirectoryHandle | undefined
  let handle: FileSystemSyncAccessHandle | undefined
  try {
    let data: Uint8Array<ArrayBuffer> | File
    if (method === 'whole') {
      report({ stage: '小型モデルの外部重みを全体読み込み' })
      const buffer = await new Blob([bytes]).arrayBuffer()
      data = new Uint8Array(buffer)
      tracker.read(path, 0, buffer.byteLength, buffer.byteLength, true, buffer.byteLength)
    } else {
      report({ stage: '小型モデルの OPFS 範囲読み込みを準備' })
      directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('axforge-diagnostic-fixture-v1', { create: true })
      const file = await directory.getFileHandle(path, { create: true })
      handle = await file.createSyncAccessHandle()
      handle.truncate(0)
      if (handle.write(new Uint8Array(bytes), { at: 0 }) !== bytes.byteLength) throw new Error('小型 OPFS フィクスチャの書き込みが途中で終了しました。')
      if (method === 'sync') {
        data = reader.open(handle, bytes.byteLength, path)
      } else {
        handle.close()
        handle = undefined
        data = await file.getFile()
        observeBlobReads(data, path, tracker.read, trace)
      }
    }
    trace.mark('external-reference', 'api', { path, bytes: bytes.byteLength, method })
    return await withProbeRuntime(mode.backend, 'webgpu', trace, async (runtime) => {
      report({ stage: 'WASM ランタイムの選択', values: { backend: mode.backend } })
      report({ stage: '小型 ONNX セッションの作成' })
      const session = await runtime.InferenceSession.create(graph, {
        executionProviders: ['webgpu'],
        externalData: [{ path, data }],
        extra: optimizationOptions(mode.mode),
      })
      const initializationMs = performance.now() - start
      report({ stage: '小型モデル初期化完了', values: { initializationMs } })
      let input: InstanceType<typeof runtime.Tensor> | undefined
      try {
        input = new runtime.Tensor('float32', [3], [1])
        report({ stage: '小型 Add の出力を検証' })
        const outputs = await session.run({ x: input })
        try {
          const output = (await outputs.y.getData())[0]
          if (output !== 5) throw new Error('小型 Add モデルの期待値は 5 です。')
          report({ stage: '小型 Add の出力を確認', values: { completedPhase: 'add' } })
          return { outcome: 'success', values: { output, initializationMs } }
        } finally {
          outputs.y.dispose()
        }
      } finally {
        input?.dispose()
        await trace.measure('initialization-release', () => session.release(), { boundary: 'small comparison session.release' })
      }
    })
  } finally {
    tracker.flush()
    try {
      reader.close()
    } finally {
      handle?.close()
    }
    if (directory) {
      try {
        await directory.removeEntry(path)
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
      }
    }
  }
}
