/// <reference lib="webworker" />
/// <reference types="@webgpu/types" />

import { type Command, type Gpu, type Phase, type Update } from './protocol'
import { clearCache, discoverRevision, downloadFile, findCachedRevision, readManifest, writeManifest } from './storage'

const worker = self as unknown as DedicatedWorkerGlobalScope
const emit = (message: Update) => worker.postMessage(message)
type Engine = typeof import('./engine')
let loaded: Awaited<ReturnType<Engine['loadModel']>> | undefined
let generation: ReturnType<Engine['createGeneration']> | undefined
let controller: AbortController | undefined
let gpu: Gpu | undefined
let releaseSessionLock: (() => void) | undefined
let loadStage = ''
let phase: Phase = 'checking'
let inspecting = false
let restarting = false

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
    if (shaderF16 && sufficient) {
      // Exercise device creation and the required feature in the same worker as inference.
      const device = await adapter.requestDevice({ requiredFeatures: ['shader-f16'] })
      device.destroy()
    }
    return {
      status: shaderF16 && sufficient ? 'available' : 'unavailable',
      detail: !shaderF16 ? 'q4f16 に必要な shader-f16 がありません。'
        : sufficient ? 'shader-f16 の GPU デバイスを作成できました。モデルの互換性と空き RAM は読み込み時に確認します。'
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
  await navigator.locks.request('axforge-qwen35-4b', { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error('別のタブでモデルキャッシュを操作しています。')
    await task()
  })
}

function reserveModelSession() {
  return new Promise<() => void>((resolve, reject) => {
    void navigator.locks.request('axforge-qwen35-4b-session', { ifAvailable: true }, (lock) => {
      if (!lock) throw new Error('別のタブでモデルを読み込み済みです。')
      return new Promise<void>((release) => resolve(release))
    }).catch(reject)
  })
}

async function download(signal: AbortSignal) {
  const existing = await readManifest(false)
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
  const { planFiles } = await import('./engine')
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

async function execute(command: Command) {
  switch (command.action) {
    case 'inspect':
      setPhase('checking')
      await checkGpu()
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
      loadStage = 'キャッシュ検査'
      setPhase('loading')
      await withCacheLock(async () => {
        const manifest = await readManifest()
        if (!manifest) throw new Error('先にモデルをダウンロードしてください。')
        releaseSessionLock = await reserveModelSession()
        const start = performance.now()
        try {
          const { loadModel } = await import('./engine')
          loaded = await loadModel(manifest, command.mode, (stage) => {
            loadStage = stage
            emit({ type: 'stage', stage })
          }, (detail) => {
            if (restarting) return
            emit({ type: 'error', error: `WebGPU デバイス喪失: ${detail}` })
            restart()
          })
          emit({ type: 'loaded', milliseconds: performance.now() - start })
        } catch (error) {
          releaseSessionLock()
          releaseSessionLock = undefined
          throw error
        }
      })
      break
    case 'generate':
      if (!loaded) throw new Error('先にモデルを読み込んでください。')
      setPhase('generating')
      generation = (await import('./engine')).createGeneration(loaded, command.prompt, emit)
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
        loaded = undefined
        releaseSessionLock?.()
        releaseSessionLock = undefined
      }
      restart()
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
  restarting = true
  emit({ type: 'restart' })
}

worker.onmessage = async ({ data }: MessageEvent<Command>) => {
  if (restarting) return
  if (data.action === 'cancelDownload') {
    controller?.abort()
    return
  }
  if (data.action === 'stop') {
    if (generation && phase === 'generating') {
      setPhase('stopping')
      generation.stop()
    }
    return
  }
  if (data.action === 'inspect') {
    if (inspecting || phase !== 'checking') return
    inspecting = true
  } else if (phase !== 'idle' && phase !== 'ready') return
  try {
    await execute(data)
  } catch (error) {
    emit({ type: 'error', error: (data.action === 'load' ? `${loadStage}: ` : '') + (error instanceof Error ? error.message : String(error)) })
    if (data.action === 'load' || data.action === 'release') restart()
  } finally {
    if (!restarting) setPhase(loaded ? 'ready' : 'idle')
  }
}
