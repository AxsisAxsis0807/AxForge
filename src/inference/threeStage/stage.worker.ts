/// <reference lib="webworker" />
import type { Reporter, Request, WorkerMessage } from './protocol'

// A static dependency can be folded into the entry and imported back by
// another chunk. Keep this bootstrap outside the job's entire module graph.
const { buildIdentity, run, transferList } = await import('./stageWorkerJob')
const worker = self as unknown as DedicatedWorkerGlobalScope
let started = false

worker.onmessage = async ({ data }: MessageEvent<Request>) => {
  if (started) return
  started = true
  const { id, job } = data
  const report: Reporter = (phase, values) => worker.postMessage({ id, event: { phase, values, at: Date.now() } } satisfies WorkerMessage)
  try {
    const result = await run(job, report)
    worker.postMessage({ id, result } satisfies WorkerMessage, [...(result.packets ? transferList(result.packets) : []), ...(result.split?.map(value => value.graph) ?? [])])
  } catch (error) {
    worker.postMessage({ id, error: String(error) } satisfies WorkerMessage)
  }
}

worker.postMessage({ identity: buildIdentity } satisfies WorkerMessage)
