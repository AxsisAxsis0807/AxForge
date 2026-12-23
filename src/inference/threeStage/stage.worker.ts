/// <reference lib="webworker" />
import type { Reporter, Request, Result, RetainedRequest, WorkerMessage } from './protocol'

// A static dependency can be folded into the entry and imported back by
// another chunk. Keep this bootstrap outside the job's entire module graph.
const { buildIdentity, run, transferList } = await import('./stageWorkerJob')
const worker = self as unknown as DedicatedWorkerGlobalScope
let started = false

worker.onmessage = async ({ data }: MessageEvent<Request | RetainedRequest>) => {
  if (started || !('job' in data)) return
  started = true
  let { id } = data
  const { job, retainBytes } = data
  const post = (result: Result) => worker.postMessage({ id, result } satisfies WorkerMessage,
    [...(result.packets ? transferList(result.packets) : []), ...(result.split?.map(value => value.graph) ?? [])])
  const report: Reporter = (phase, values) => worker.postMessage({ id, event: { phase, values, at: Date.now() } } satisfies WorkerMessage)
  try {
    const failed = new AbortController()
    const usedIds = new Set([id])
    const result = await run(job, report, retainBytes === undefined ? undefined : {
      budget: retainBytes,
      failed,
      hold: async (value, step) => {
        while (value.retained) {
          failed.signal.throwIfAborted()
          const next = await new Promise<RetainedRequest['next']>((resolve, reject) => {
            const abort = () => {
              worker.onmessage = null
              reject(failed.signal.reason)
            }
            failed.signal.addEventListener('abort', abort, { once: true })
            worker.onmessage = ({ data }: MessageEvent<Request | RetainedRequest>) => {
              if (!('next' in data) || usedIds.has(data.id)) return
              usedIds.add(data.id)
              id = data.id
              worker.onmessage = null
              failed.signal.removeEventListener('abort', abort)
              resolve(data.next)
            }
            post(value)
          })
          if (!next) return {}
          value = await step(next)
        }
        return value
      },
    })
    post(result)
  } catch (error) {
    worker.postMessage({ id, error: String(error) } satisfies WorkerMessage)
  }
}

worker.postMessage({ identity: buildIdentity } satisfies WorkerMessage)
