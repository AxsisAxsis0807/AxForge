/// <reference lib="webworker" />
/// <reference types="@webgpu/types" />

import { type CheckResult, type LowCheck, type Measurement, type ProbeUpdate } from './autoDiagnosticLog'
import { openCachedFile, readManifest, verifyManifest } from './storage'

const worker = self as unknown as DedicatedWorkerGlobalScope
const emit = (message: ProbeUpdate) => worker.postMessage(message)
const stage = (name: string, values?: Measurement) => emit({ sample: { stage: name, values } })
const unavailable = (detail: string): CheckResult => ({ outcome: 'unmeasurable', detail })

async function probe(check: LowCheck): Promise<CheckResult> {
  switch (check) {
    case 'webgpu': {
      if (!navigator.gpu) return unavailable('Worker で WebGPU API を利用できません。')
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
    case 'wasm': {
      if (typeof WebAssembly === 'undefined') return unavailable('WebAssembly API を利用できません。')
      stage('最小 WASM モジュールの実体化')
      // A valid WASM module with no sections.
      await WebAssembly.instantiate(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))
      return { outcome: 'success' }
    }
    case 'jspi':
    case 'asyncify':
    case 'onnx': {
      stage('ONNX Runtime の読み込み')
      const { supportsJspi, probeOnnx } = await import('./ortRuntime')
      if (check === 'jspi' && !supportsJspi()) return unavailable('WebAssembly JSPI API を利用できません。')
      if (check === 'onnx' && !navigator.gpu) return unavailable('Worker で WebGPU API を利用できません。')
      const backend = check === 'jspi' ? 'JSPI' : 'Asyncify'
      const provider = check === 'onnx' ? 'webgpu' : 'wasm'
      const values = await probeOnnx(backend, provider, stage)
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

worker.onmessage = async ({ data }: MessageEvent<LowCheck>) => {
  try {
    emit({ result: await probe(data) })
  } catch (error) {
    emit({ result: { outcome: 'failed', detail: String(error) } })
  }
}
