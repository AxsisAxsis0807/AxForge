/// <reference lib="webworker" />
import { recoverCache, type RecoveryAction, type RecoveryUpdate } from './cacheRecovery'

const worker = self as unknown as DedicatedWorkerGlobalScope
let active: AbortController | undefined
const report = (update: RecoveryUpdate) => worker.postMessage(update)

worker.onmessage = async ({ data }: MessageEvent<RecoveryAction | 'stop'>) => {
  if (data === 'stop') {
    active?.abort()
    return
  }
  if (active) return
  const controller = new AbortController()
  active = controller
  try {
    const work = () => recoverCache(data, controller.signal, report, async (revision, sizes) =>
      (await import('./engine')).planFiles(revision, sizes))
    const exclusive = <T,>(name: string, task: () => Promise<T>) => navigator.locks.request(name, { ifAvailable: true }, lock => {
      if (!lock) throw new Error('他のタブまたは推論でモデルキャッシュを使用中です。')
      return task()
    })
    if (data !== 'local' && !navigator.locks) throw new Error('モデルキャッシュの排他制御に必要な Web Locks を利用できません。')
    const manifest = data === 'local' ? await work() : await exclusive('axforge-qwen35-4b', () =>
      exclusive('axforge-qwen35-4b-session', work))
    report(controller.signal.aborted ? { type: 'stopped' } : { type: 'done', manifest })
  } catch (error) {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    report(controller.signal.aborted ? { type: 'stopped' } : { type: 'error', detail })
  } finally {
    active = undefined
  }
}
