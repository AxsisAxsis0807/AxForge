import { checkBuildIdentity } from './buildIdentity'
import type { Job, Reporter, Request, Result, WorkerMessage } from './protocol'

type Runner = (job: Job, transfer: ArrayBuffer[], label: string) => Promise<Result>

let workersCreated = 0
let workersTerminated = 0

export function workerRunner(signal: AbortSignal, report: Reporter): Runner {
  return async (job, transfer, label) => {
    signal.throwIfAborted()
    const id = crypto.randomUUID()
    report(label + ' · Worker 起動要求', { id })
    const worker = job.kind === 'tokenizer-candidate'
      ? new Worker(new URL('./tokenizerCandidate.worker.ts', import.meta.url), { type: 'module' })
      : new Worker(new URL('./stage.worker.ts', import.meta.url), { type: 'module' })
    workersCreated++
    let timeout: number | undefined
    let onAbort: (() => void) | undefined
    let onPageHide: (() => void) | undefined
    let succeeded = false
    try {
      report(label + ' · Worker 生成', { id, workersCreated })
      const result = await new Promise<Result>((resolve, reject) => {
        onAbort = () => reject(new DOMException('利用者による中断', 'AbortError'))
        onPageHide = () => reject(new DOMException('ページ離脱', 'AbortError'))
        signal.addEventListener('abort', onAbort, { once: true })
        window.addEventListener('pagehide', onPageHide, { once: true })
        if (signal.aborted) { onAbort(); return }
        const armTimeout = () => {
          window.clearTimeout(timeout)
          timeout = window.setTimeout(() => reject(new Error(label + ' の制限時間を超えました。')),
            job.kind === 'decoder' || job.kind === 'embedding' ? 30 * 60_000 : 120_000)
        }
        timeout = window.setTimeout(() => reject(new Error(label + ' のビルド識別応答がありません。')), 15_000)
        worker.onerror = event => { event.preventDefault(); reject(new Error(event.message || 'Worker エラー')) }
        worker.onmessageerror = () => reject(new Error('Worker 応答の読み取りに失敗しました。'))
        let dispatched = false
        worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
          try {
            if ('identity' in data) {
              if (dispatched) throw new Error('Worker の識別応答が重複しています。')
              checkBuildIdentity(data.identity)
              report(label + ' · Worker 成果物照合完了', { completed: true, identity: data.identity })
              signal.throwIfAborted()
              armTimeout()
              worker.postMessage({ id, job } satisfies Request, transfer)
              dispatched = true
              return
            }
            if (!dispatched || data.id !== id) return
            if ('event' in data) {
              if (job.kind === 'verify' && data.event.phase === 'キャッシュ検査') armTimeout()
              report(label + ' · ' + data.event.phase, { ...data.event.values, workerId: id })
            }
            else if ('error' in data) reject(new Error(data.error))
            else resolve(data.result)
          } catch (error) { reject(error) }
        }
      })
      succeeded = true
      return result
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
      if (onPageHide) window.removeEventListener('pagehide', onPageHide)
      window.clearTimeout(timeout)
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      worker.terminate()
      report(label + ' · Worker 終了要求完了', { id, completed: true, workersCreated, workersTerminated: ++workersTerminated, physicalRelease: '未確認' })
      if (succeeded) report(label + ' · 検査完了')
    }
  }
}
