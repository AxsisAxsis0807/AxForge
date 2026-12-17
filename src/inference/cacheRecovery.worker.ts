/// <reference lib="webworker" />
import { recoverCache, type RecoveryRequest, type RecoveryUpdate } from './cacheRecovery'
import type { CachePhase } from './storage'

const worker = self as unknown as DedicatedWorkerGlobalScope
let active: AbortController | undefined
let phase: CachePhase = 'scan'
const report = (update: RecoveryUpdate) => worker.postMessage(update)

worker.onmessage = async ({ data }: MessageEvent<RecoveryRequest | 'stop' | 'ping'>) => {
  if (data === 'ping') {
    report({ type: 'heartbeat', phase })
    return
  }
  if (data === 'stop') {
    active?.abort()
    return
  }
  if (active) return
  const controller = new AbortController()
  active = controller
  const { action, previousFiles, waitForRelease } = data
  const acquisition = new AbortController()
  const cancelAcquisition = () => acquisition.abort()
  controller.signal.addEventListener('abort', cancelAcquisition)
  // Terminating a Worker and releasing its browser-managed locks are separate steps.
  const deadline = waitForRelease ? setTimeout(() => acquisition.abort(
    new DOMException('キャッシュロックの解放を確認できませんでした。', 'TimeoutError')), 3000) : undefined
  try {
    const work = () => {
      clearTimeout(deadline)
      return recoverCache(action, controller.signal, report, async (revision, sizes) =>
        (await import('./engine')).planFiles(revision, sizes), value => { phase = value }, previousFiles)
    }
    const lockOptions: LockOptions = waitForRelease ? { mode: 'shared', signal: acquisition.signal } : { ifAvailable: true }
    const withLock = <T,>(name: string, task: () => Promise<T>) =>
      navigator.locks.request(name, lockOptions, lock => {
        if (!lock) throw new Error('他のタブまたは推論でモデルキャッシュを使用中です。')
        return task()
      })
    if (action !== 'local' && !navigator.locks) throw new Error('モデルキャッシュの排他制御に必要な Web Locks を利用できません。')
    const needsLocks = action !== 'local' || waitForRelease
    const manifest = needsLocks && navigator.locks ? await withLock('axforge-qwen35-4b', () =>
      withLock('axforge-qwen35-4b-session', work)) : await work()
    report(controller.signal.aborted ? { type: 'stopped' } : { type: 'done', manifest })
  } catch (error) {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    report(controller.signal.aborted ? { type: 'stopped' } : { type: 'error', detail })
  } finally {
    clearTimeout(deadline)
    controller.signal.removeEventListener('abort', cancelAcquisition)
    active = undefined
  }
}
