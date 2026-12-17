import { comparisonModes, type SmallCheck } from './comparisonModes'
/// <reference lib="webworker" />
/// <reference types="@webgpu/types" />

import { type CheckResult, type LowCheck, type Measurement, type ProbeUpdate } from './autoDiagnosticLog'
import { createInitializationTrace, type InitializationSnapshot } from './initializationTrace'
import { observeGpu } from './gpuTrace'
import { openCachedFile, readManifest, verifyManifest } from './storage'

const worker = self as unknown as DedicatedWorkerGlobalScope
const emit = (message: ProbeUpdate) => worker.postMessage(message)
const stage = (name: string, values?: Measurement) => emit({ sample: { stage: name, values } })
const unavailable = (detail: string, failureKind?: string): CheckResult => ({
  outcome: 'unmeasurable', detail, ...(failureKind && { values: { failureKind } }),
})
const failed = (detail: string, failureKind: string): CheckResult => ({
  outcome: 'failed', detail, values: { failureKind },
})

async function probe(check: LowCheck, reportOrt: (snapshot: InitializationSnapshot) => void): Promise<CheckResult> {
  switch (check) {
    case 'webgpu': {
      if (!navigator.gpu) return unavailable('Worker で WebGPU API を利用できません。', 'webgpu-unavailable')
      stage('WebGPU アダプターの取得')
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
      if (!adapter) throw new Error('WebGPU アダプターを取得できません。')
      const { maxBufferSize, maxStorageBufferBindingSize, maxStorageBuffersPerShaderStage } = adapter.limits
      const shaderF16 = adapter.features.has('shader-f16')
      stage('GPU デバイスの作成', { shaderF16, maxBufferSize, maxStorageBufferBindingSize, maxStorageBuffersPerShaderStage })
      if (!shaderF16) throw new Error('q4f16 に必要な shader-f16 がありません。')
      const device = await adapter.requestDevice({ requiredFeatures: ['shader-f16'] })
      device.destroy()
      return { outcome: 'success' }
    }
    case 'gpu-limits':
    case 'gpu-allocation': {
      if (!navigator.gpu) return unavailable('Worker で WebGPU API を利用できません。', 'webgpu-unavailable')
      const adapter = await navigator.gpu.requestAdapter()
      if (!adapter) return unavailable('GPU アダプターを取得できません。', 'webgpu-unavailable')
      if (check === 'gpu-limits') {
        const { maxBufferSize, maxStorageBufferBindingSize, maxStorageBuffersPerShaderStage } = adapter.limits
        const limits = { maxBufferSize, maxStorageBufferBindingSize, maxStorageBuffersPerShaderStage }
        stage('アダプターの公開上限', { source: 'api', ...limits })
        return maxBufferSize >= 256 * 1024 ** 2 && maxStorageBufferBindingSize >= 128 * 1024 ** 2 && maxStorageBuffersPerShaderStage >= 8
          ? { outcome: 'success', values: limits }
          : failed('アダプターのバッファ上限が AxForge の事前検査基準を下回ります。', 'gpu-buffer-limit')
      }
      stage('小型 GPU バッファの確保・転送', { bytes: 4 })
      const device = await adapter.requestDevice()
      const trace = createInitializationTrace(reportOrt)
      const stop = observeGpu(device, trace)
      let buffer: GPUBuffer | undefined
      let staging: GPUBuffer | undefined
      try {
        device.pushErrorScope('validation')
        device.pushErrorScope('out-of-memory')
        let operationError: unknown
        try {
          buffer = device.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_DST })
          device.queue.writeBuffer(buffer, 0, Uint32Array.of(1))
          staging = device.createBuffer({ size: 4, mappedAtCreation: true, usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC })
          new DataView(staging.getMappedRange()).setUint32(0, 2, true)
          staging.unmap()
          const encoder = device.createCommandEncoder()
          encoder.copyBufferToBuffer(staging, 0, buffer, 0, 4)
          device.queue.submit([encoder.finish()])
        } catch (error) {
          operationError = error
        }
        const oom = device.popErrorScope()
        const validation = device.popErrorScope()
        const symptoms = await Promise.race([
          Promise.all([oom, validation]).then(([memory, api]) => memory
            ? failed(memory.message, 'allocation-failed') : api ? failed(api.message, 'gpu-validation') : undefined),
          device.lost.then((info) => failed(info.message || info.reason, 'gpu-device-lost')),
        ])
        if (symptoms) return symptoms
        if (operationError) throw operationError
        const loss = await Promise.race([
          device.lost,
          device.queue.onSubmittedWorkDone().then(() => undefined),
        ])
        return loss ? failed(loss.message || loss.reason, 'gpu-device-lost') : { outcome: 'success', values: { requestedBytes: 4 } }
      } finally {
        staging?.destroy()
        buffer?.destroy()
        stop()
        device.destroy()
        trace.close()
      }
    }
    case 'wasm': {
      if (typeof WebAssembly === 'undefined') return unavailable('WebAssembly API を利用できません。')
      stage('最小 WASM モジュールの実体化')
      // A valid WASM module with no sections.
      await WebAssembly.instantiate(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))
      const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 })
      const previousBytes = memory.buffer.byteLength
      memory.grow(1)
      return { outcome: 'success', values: { source: 'api', previousBytes, currentBytes: memory.buffer.byteLength } }
    }
    case 'jspi':
    case 'asyncify':
    case 'tensor-range':
    case 'onnx': {
      stage('ONNX Runtime の読み込み')
      const { supportsJspi, probeOnnx } = await import('./ortRuntime')
      if (check === 'jspi' && !supportsJspi()) return unavailable('WebAssembly JSPI API を利用できません。', 'jspi-unavailable')
      if (check === 'onnx' && !navigator.gpu) return unavailable('Worker で WebGPU API を利用できません。')
      const backend = check === 'jspi' ? 'JSPI' : 'Asyncify'
      const provider = check === 'onnx' ? 'webgpu' : 'wasm'
      const trace = createInitializationTrace(reportOrt)
      const values = await probeOnnx(backend, provider, stage, trace, check === 'tensor-range')
      return { outcome: 'success', values: { ...values, backend, requestedProvider: provider } }
    }
    case 'opfs':
    case 'config':
    case 'tokenizer':
      if (!navigator.storage?.getDirectory) return unavailable('OPFS API を利用できません。')
      if (!navigator.locks) return unavailable('キャッシュの保護に必要な Web Locks を利用できません。')
      stage('OPFS キャッシュの確認')
      return navigator.locks.request('axforge-qwen35-4b', { ifAvailable: true }, async (lock) => {
        if (!lock) return unavailable('別の処理がモデルキャッシュを使用しています。')
        await navigator.storage.getDirectory()
        if (check === 'opfs' && navigator.storage.estimate) {
          const estimate = await navigator.storage.estimate().catch(() => undefined)
          if (estimate) stage('オリジンのストレージ計測', { usageBytes: estimate.usage, quotaBytes: estimate.quota })
        }
        const manifest = await readManifest()
        if (!manifest) return unavailable('既存キャッシュのマニフェストがありません。')
        stage('キャッシュのリビジョンを確認', { revision: manifest.revision })
        if (check === 'opfs') {
          await verifyManifest(manifest, (path, checked, total, milliseconds) =>
            stage('ファイルサイズの確認', { path, checked, total, milliseconds }))
          stage('OPFS 同期範囲読み込み')
          const file = await openCachedFile(manifest.revision, 'config.json')
          try {
            const bytesRead = file.read(new Uint8Array(4), { at: 0 })
            if (bytesRead === 0) throw new Error('config.json を範囲読み込みできません。')
            return { outcome: 'success', values: { bytesRead, offset: 0 } }
          } finally {
            file.close()
          }
        }
        stage('Transformers.js の読み込み')
        const { initializeOrt } = await import('./ortRuntime')
        await initializeOrt(false)
        const engine = await import('./engine')
        if (check === 'config') {
          stage('キャッシュ済みモデル設定の解析')
          const config = await engine.modelConfig(manifest.revision)
          return { outcome: 'success', values: { modelType: config.model_type } }
        }
        stage('キャッシュ済みトークナイザーの初期化')
        const tokenizer = await engine.loadTokenizer(manifest.revision)
        const tokenCount = tokenizer.encode('Hello').length
        if (tokenCount === 0) throw new Error('入力をトークン化できません。')
        return { outcome: 'success', values: { tokenCount } }
      })
  }
}

worker.onmessage = async ({ data }: MessageEvent<LowCheck | SmallCheck>) => {
  let observed: InitializationSnapshot | undefined
  function publish(snapshot: InitializationSnapshot) {
    observed = snapshot
    stage('ONNX 初期化の詳細計測', { trace: snapshot })
  }
  try {
    const mode = comparisonModes.find((item) => item.small === data)
    if (mode) {
      const { compareSmallModel } = await import('./smallComparison')
      const trace = createInitializationTrace(publish)
      const result = await compareSmallModel(mode, trace, (sample) => emit({ sample })).finally(() => trace.close())
      emit({ result })
    } else {
      emit({ result: await probe(data as LowCheck, publish) })
    }
  } catch (error) {
    const detail = String(error)
    const wasmError = typeof WebAssembly !== 'undefined' && (error instanceof WebAssembly.CompileError || error instanceof WebAssembly.LinkError)
    const lastInstantiation = observed?.stages['wasm-instantiate']?.lastFinish?.fields
    // These messages describe compatibility failures in the pinned runtime. Other errors retain the probe context.
    const incompatible = /is not a registered function\/op|No Op registered for|Unsupported model IR version/i.test(detail)
    const failureKind = data === 'wasm' || wasmError || lastInstantiation?.error ? 'wasm-initialization'
      : data === 'opfs' ? 'opfs-read'
        : data === 'tensor-range' ? 'tensor-range-probe-failed'
          : incompatible ? 'onnx-incompatible' : `${data}-probe-failed`
    emit({ result: failed(detail, failureKind) })
  }
}
