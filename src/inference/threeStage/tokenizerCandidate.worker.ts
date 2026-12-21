/// <reference lib="webworker" />
import type { Request, WorkerMessage } from './protocol'

const { buildIdentity, run } = await import('./tokenizerCandidateJob')
const worker = self as unknown as DedicatedWorkerGlobalScope
let started = false

worker.onmessage = async ({ data }: MessageEvent<Request>) => {
  if (started) return
  started = true
  const { id, job } = data
  try {
    if (job.kind !== 'tokenizer-candidate') throw new Error('Tokenizer 比較要求が不正です。')
    const result = await run(job.governor, (phase, values) =>
      worker.postMessage({ id, event: { phase, values, at: Date.now() } } satisfies WorkerMessage))
    worker.postMessage({ id, result } satisfies WorkerMessage)
  } catch (error) {
    worker.postMessage({ id, error: String(error) } satisfies WorkerMessage)
  }
}
worker.postMessage({ identity: buildIdentity } satisfies WorkerMessage)
