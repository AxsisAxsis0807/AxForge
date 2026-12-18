import type { Job, Reporter, Request, Result, WorkerMessage } from './protocol'

type Runner = (job: Job, transfer: ArrayBuffer[], label: string) => Promise<Result>

export function workerRunner(signal: AbortSignal, report: Reporter): Runner {
  return async (job, transfer, label) => {
    signal.throwIfAborted()
    const id = crypto.randomUUID()
    report(label + ' · Worker 起動要求', { id })
    const worker = new Worker(new URL('./stage.worker.ts', import.meta.url), { type: 'module' })
    let timeout: number | undefined
    let onAbort: (() => void) | undefined
    let onPageHide: (() => void) | undefined
    let succeeded = false
    try {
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
        armTimeout()
        worker.onerror = event => { event.preventDefault(); reject(new Error(event.message || 'Worker エラー')) }
        worker.onmessageerror = () => reject(new Error('Worker 応答の読み取りに失敗しました。'))
        worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
          if (data.id !== id) return
          try {
            if ('event' in data) {
              if (job.kind === 'verify' && data.event.phase === 'キャッシュ検査') armTimeout()
              report(label + ' · ' + data.event.phase, data.event.values)
            }
            else if ('error' in data) reject(new Error(data.error))
            else resolve(data.result)
          } catch (error) { reject(error) }
        }
        worker.postMessage({ id, job } satisfies Request, transfer)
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
      report(label + ' · Worker 終了要求完了', { completed: true, physicalRelease: '未確認' })
      if (succeeded) report(label + ' · 検査完了')
    }
  }
}
