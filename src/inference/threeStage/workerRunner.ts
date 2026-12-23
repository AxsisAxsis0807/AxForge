import { checkBuildIdentity } from './buildIdentity'
import type { Job, Reporter, Request, Result, RetainedRequest, WorkerMessage } from './protocol'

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

// Used only by the opt-in retained session. One request can own the port at a time.
export function retainedWorker(signal: AbortSignal, report: Reporter, label: string) {
  signal.throwIfAborted()
  report(label + ' · Worker 起動要求')
  const worker = new Worker(new URL('./stage.worker.ts', import.meta.url), { type: 'module' })
  const workerId = crypto.randomUUID()
  report(label + ' · Worker 生成', { id: workerId, workersCreated: ++workersCreated })
  let ready = false
  let cleanExit = false
  let ended: Error | undefined
  let pending: { id: string; send: () => void; resolve: (value: Result) => void; reject: (error: Error) => void } | undefined
  let timer: number | undefined

  function terminate(error: Error) {
    if (ended) return
    ended = error
    window.clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    worker.onmessage = null
    worker.onerror = null
    worker.onmessageerror = null
    worker.terminate()
    pending?.reject(error)
    pending = undefined
    report(label + ' · Worker 終了要求完了', { id: workerId, workersTerminated: ++workersTerminated, completed: true, physicalRelease: '未確認' })
  }

  const abort = () => terminate(signal.reason instanceof Error ? signal.reason : new DOMException('利用者による中断', 'AbortError'))
  signal.addEventListener('abort', abort, { once: true })
  worker.onerror = event => { event.preventDefault(); terminate(new Error(event.message || '常駐 Worker エラー')) }
  worker.onmessageerror = () => terminate(new Error('常駐 Worker 応答の読み取りに失敗しました。'))
  worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
    try {
      if ('identity' in data) {
        if (ready) throw new Error('常駐 Worker の識別応答が重複しています。')
        checkBuildIdentity(data.identity)
        ready = true
        pending?.send()
        return
      }
      if (!ready) return
      // A retained Worker exits on any job failure, including device loss while idle.
      // Its terminal error can arrive while the parent is sending the next request.
      if ('error' in data) throw new Error(data.error)
      if (!pending || data.id !== pending.id) return
      if ('event' in data) {
        report(label + ' · ' + data.event.phase, { ...data.event.values, workerId })
        return
      }
      if ('result' in data) {
        const call = pending
        pending = undefined
        window.clearTimeout(timer)
        call.resolve(data.result)
        if (!data.result.retained) {
          cleanExit = true
          terminate(new Error('常駐 Worker の解放完了'))
        }
      }
    } catch (error) {
      terminate(error instanceof Error ? error : new Error(String(error)))
    }
  }

  function request(fields: Omit<Request, 'id'> | Omit<RetainedRequest, 'id'>, transfer: ArrayBuffer[], timeout: number) {
    if (ended) return Promise.reject(ended)
    if (pending) return Promise.reject(new Error('常駐セッションは処理中です。'))
    const id = crypto.randomUUID()
    return new Promise<Result>((resolve, reject) => {
      const send = () => {
        window.clearTimeout(timer)
        timer = window.setTimeout(() => terminate(new Error(label + ' の制限時間を超えました。')), timeout)
        worker.postMessage({ id, ...fields }, transfer)
      }
      pending = { id, send, resolve, reject }
      timer = window.setTimeout(() => terminate(new Error('常駐 Worker のビルド識別応答がありません。')), 15_000)
      if (ready) {
        try { send() } catch (error) { terminate(error instanceof Error ? error : new Error(String(error))) }
      }
    })
  }
  return {
    start: (job: Job, retainBytes: number, transfer: ArrayBuffer[]) => request({ job, retainBytes }, transfer, 30 * 60_000),
    run: (next: NonNullable<RetainedRequest['next']>, transfer: ArrayBuffer[]) => request({ next }, transfer, 30 * 60_000),
    close: async (cancel = false) => {
      if (ended) {
        if (!cancel && !cleanExit) throw ended
        return
      }
      if (pending) {
        terminate(new DOMException('常駐 Worker の実行を停止しました。', 'AbortError'))
        return
      }
      await request({ next: null }, [], cancel ? 3000 : 12_000)
    },
  }
}
