/// <reference lib="webworker" />
/// <reference types="@webgpu/types" />

import { type Command, type Gpu, type LoadStage, type Phase, type Request, type Update, type WasmRuntime, buildId, stages } from './protocol'
import { createInitializationTrace } from './initializationTrace'
import { clearCache, discoverRevision, downloadFile, findCachedRevision, readManifest, verifyManifest, writeManifest } from './storage'

const worker = self as unknown as DedicatedWorkerGlobalScope
const emit = (message: Update) => worker.postMessage(message)
type Engine = typeof import('./engine')
let loaded: Awaited<ReturnType<Engine['loadModel']>> | undefined
let generation: ReturnType<Engine['createGeneration']> | undefined
let controller: AbortController | undefined
let gpu: Gpu | undefined
let releaseSessionLock: (() => void) | undefined
let loadStage: LoadStage = 'cacheLock'
let phase: Phase = 'checking'
let inspecting = false
let requestJspi = false
let strictJspi = false
let engine: Promise<Engine & { runtime: WasmRuntime }> | undefined
let restarting = false

async function openEngine() {
  return engine ??= (async () => {
    const ort = await import('./ortRuntime')
    const runtime = await ort.initializeOrt(requestJspi, strictJspi)
    const engine = await import('./engine')
    if (engine.wasm !== ort.env.wasm) throw new Error('Transformers.js の WASM ランタイム選択を確認できません。')
    if (runtime.backend === 'JSPI') engine.reuseInitializedWasm()
    emit({ type: 'runtime', runtime })
    return { ...engine, runtime }
  })()
}

function setPhase(next: Phase) {
  phase = next
  emit({ type: 'status', phase })
}

async function inspectGpu(): Promise<Gpu> {
  const estimate = await navigator.storage?.estimate().catch(() => undefined)
  const storage = { storageQuota: estimate?.quota, storageUsage: estimate?.usage }
  if (!worker.isSecureContext || !navigator.gpu) {
    return { status: 'unavailable', detail: 'Worker で WebGPU を利用できません。HTTPS と WebGPU 対応の Safari が必要です。', ...storage }
  }
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) return { status: 'unavailable', detail: 'WebGPU アダプターを取得できませんでした。', ...storage }
    const { maxBufferSize, maxStorageBufferBindingSize, maxStorageBuffersPerShaderStage } = adapter.limits
    const shaderF16 = adapter.features.has('shader-f16')
    const sufficient = maxBufferSize >= 256 * 1024 ** 2
      && maxStorageBufferBindingSize >= 128 * 1024 ** 2
      && maxStorageBuffersPerShaderStage >= 8
    return {
      status: shaderF16 && sufficient ? 'available' : 'unavailable',
      detail: !shaderF16 ? 'q4f16 に必要な shader-f16 がありません。'
        : sufficient ? 'アダプターは shader-f16 に対応しています。GPU デバイスはモデル読み込み時に作成します。'
          : 'WebGPU のバッファ制限が基準値を下回っています。',
      shaderF16, maxBufferSize, maxStorageBufferBindingSize, maxStorageBuffersPerShaderStage, ...storage,
    }
  } catch (error) {
    return { status: 'unavailable', detail: `WebGPU を初期化できませんでした: ${String(error)}`, ...storage }
  }
}

async function checkGpu() {
  gpu = await inspectGpu()
  emit({ type: 'gpu', gpu })
}

async function updateCache() {
  emit({ type: 'cache', manifest: await readManifest() })
  const estimate = await navigator.storage?.estimate().catch(() => undefined)
  if (gpu && estimate) {
    gpu = { ...gpu, storageQuota: estimate.quota, storageUsage: estimate.usage }
    emit({ type: 'gpu', gpu })
  }
}

async function withCacheLock(task: () => Promise<void>) {
  if (!navigator.locks) throw new Error('モデルキャッシュの排他制御に必要な Web Locks を利用できません。')
  emit({ type: 'lock', name: 'cache', state: 'waiting' })
  let acquired = false
  try {
    await navigator.locks.request('axforge-qwen35-4b', { ifAvailable: true }, async (lock) => {
      emit({ type: 'lock', name: 'cache', state: lock ? 'held' : 'busy' })
      if (!lock) throw new Error('別のタブでモデルキャッシュを操作しています。')
      acquired = true
      await task()
    })
  } finally {
    if (acquired) emit({ type: 'lock', name: 'cache', state: 'released' })
  }
}

function reserveModelSession() {
  emit({ type: 'lock', name: 'session', state: 'waiting' })
  return new Promise<() => void>((resolve, reject) => {
    let held = false
    void navigator.locks.request('axforge-qwen35-4b-session', { ifAvailable: true }, (lock) => {
      emit({ type: 'lock', name: 'session', state: lock ? 'held' : 'busy' })
      if (!lock) throw new Error('別のタブでモデルを読み込み済みです。')
      held = true
      return new Promise<void>((release) => resolve(() => {
        held = false
        release()
      }))
    }).then(() => {
      emit({ type: 'lock', name: 'session', state: 'released' })
    }).catch((error: unknown) => {
      if (!held) {
        reject(error)
        return
      }
      emit({ type: 'error', error: `モデルセッションロックを失いました: ${String(error)}` })
      restart()
    })
  })
}

async function download(signal: AbortSignal) {
  const existing = await readManifest()
  const metadata = existing
    ? { ...existing, sizes: new Map(Object.entries(existing.files)) }
    : await discoverRevision(signal, await findCachedRevision())
  const { revision, license } = metadata
  const sizes = new Map<string, number | undefined>(metadata.sizes)
  const files: Record<string, number> = {}
  const config = 'config.json'
  files[config] = await downloadFile(revision, config, sizes.get(config), signal, (received, total) => {
    emit({ type: 'progress', file: config, received, total })
  })
  const { planFiles } = await openEngine()
  let paths: string[]
  try {
    paths = await planFiles(revision, sizes)
  } catch (error) {
    if (!existing) throw error
    const pinned = await discoverRevision(signal, revision)
    for (const [path, size] of pinned.sizes) if (!sizes.has(path)) sizes.set(path, size)
    paths = await planFiles(revision, sizes)
  }
  const expected = paths.map((path) => sizes.get(path))
  const total = expected.every((size) => typeof size === 'number')
    ? expected.reduce<number>((sum, size) => sum + (size ?? 0), files[config])
    : undefined
  let completed = files[config]
  for (const path of paths) {
    files[path] = await downloadFile(revision, path, sizes.get(path), signal, (received) => {
      emit({ type: 'progress', file: path, received: completed + received, total })
    })
    completed += files[path]
  }
  signal.throwIfAborted()
  await writeManifest({ revision, files, license })
  emit({ type: 'progress', file: '完了', received: completed, total: completed })
}

async function execute(command: Command, id: string) {
  switch (command.action) {
    case 'inspect':
      requestJspi = command.requestJspi
      strictJspi = command.strictJspi ?? false
      setPhase('checking')
      emit({ type: 'stage', id, stage: 'probe', at: Date.now() })
      await checkGpu()
      emit({ type: 'stage', id, stage: 'manifest', at: Date.now() })
      await updateCache()
      break
    case 'download':
      if (gpu?.status !== 'available') throw new Error('WebGPU の確認が完了していません。')
      setPhase('downloading')
      controller = new AbortController()
      try {
        const signal = controller.signal
        await withCacheLock(() => download(signal))
      } catch (error) {
        if (!controller.signal.aborted) throw error
      } finally {
        controller.abort()
        controller = undefined
      }
      await updateCache()
      break
    case 'load':
      if (gpu?.status !== 'available') throw new Error('WebGPU を利用できません。')
      if (loaded) return
      const stage = (next: LoadStage) => {
        loadStage = next
        emit({ type: 'stage', id, stage: next, at: Date.now() })
      }
      const start = performance.now()
      setPhase('loading')
      stage('cacheLock')
      await withCacheLock(async () => {
        stage('manifest')
        const manifest = await readManifest()
        if (!manifest) throw new Error('マニフェストがありません。キャッシュを検査・修復してください。')
        stage('files')
        await verifyManifest(manifest, (path, checked, total, milliseconds) =>
          emit({ type: 'file', id, path, checked, total, milliseconds }))
        stage('sessionLock')
        releaseSessionLock = await reserveModelSession()
        const trace = command.trace ? createInitializationTrace((snapshot) => emit({ type: 'initialization-trace', id, trace: snapshot })) : undefined
        let stopTracing: (() => void) | undefined
        let pulse: ReturnType<typeof setInterval> | undefined
        try {
          stage('engine')
          if (trace) {
            const ort = await import('./ortRuntime')
            ort.setOrtTrace(trace)
            stopTracing = () => ort.setOrtTrace()
            pulse = setInterval(() => {
              trace.observeMemory()
              trace.flush()
            }, 1_000)
          }
          const { loadModel, runtime } = await openEngine()
          loaded = await loadModel(manifest, command.mode, runtime.backend, stage, (detail) => {
            if (restarting) return
            emit({ type: 'error', error: `WebGPU デバイス喪失: ${detail}` })
            restart()
          }, (progress) => emit({ type: 'weights', id, progress }), trace)
          stage('cacheRelease')
        } catch (error) {
          releaseSessionLock()
          releaseSessionLock = undefined
          throw error
        } finally {
          clearInterval(pulse)
          stopTracing?.()
          trace?.close()
        }
      })
      stage('complete')
      emit({ type: 'loaded', milliseconds: performance.now() - start })
      break
    case 'generate':
      if (!loaded) throw new Error('先にモデルを読み込んでください。')
      setPhase('generating')
      generation = (await openEngine()).createGeneration(loaded, command.prompt, emit)
      try {
        await generation.run()
      } finally {
        generation = undefined
      }
      break
    case 'release':
      setPhase('releasing')
      try {
        await loaded?.model.dispose()
      } finally {
        loaded?.gpuDevice.destroy()
        loaded = undefined
        releaseSessionLock?.()
        releaseSessionLock = undefined
      }
      break
    case 'clear':
      if (loaded) throw new Error('先にモデルを解放してください。')
      setPhase('clearing')
      await withCacheLock(clearCache)
      await updateCache()
      break
  }
}

function restart() {
  if (restarting) return
  restarting = true
  emit({ type: 'restart' })
}

worker.onmessage = async ({ data }: MessageEvent<Request>) => {
  if ('ping' in data) {
    emit({ type: 'pong' })
    return
  }
  const { id, command } = data
  const reject = (reason: string) => emit({ type: 'rejected', id, phase, reason })
  const accept = () => emit({ type: 'accepted', id })
  const finish = (success: boolean) => emit({ type: 'finished', id, success })
  if (restarting) return reject('Worker を再起動しています。')
  if (command.action === 'cancelDownload') {
    if (!controller) return reject('取得処理は実行されていません。')
    accept()
    controller.abort()
    finish(true)
    return
  }
  if (command.action === 'stop') {
    if (!generation || phase !== 'generating') return reject('生成処理は実行されていません。')
    accept()
    setPhase('stopping')
    generation.stop()
    finish(true)
    return
  }
  if (command.action === 'inspect') {
    if (inspecting || phase !== 'checking') return reject('環境確認は既に開始されています。')
    inspecting = true
  } else if (phase !== 'idle' && phase !== 'ready') {
    return reject(`処理中です (${phase})。`)
  } else if (command.action === 'load' && (loaded || gpu?.status !== 'available')) {
    return reject(loaded ? 'モデルは読み込み済みです。' : 'WebGPU の確認が完了していません。')
  }
  accept()
  let succeeded = false
  try {
    await execute(command, id)
    succeeded = true
  } catch (error) {
    const step = command.action === 'load' ? `${stages[loadStage][0]}: ` : ''
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    emit({ type: 'error', error: step + detail })
  } finally {
    if (!restarting) setPhase(loaded ? 'ready' : 'idle')
    finish(succeeded)
    if (!restarting && ((!succeeded && command.action === 'load') || command.action === 'release')) restart()
  }
}

emit({ type: 'hello', build: buildId })
