import { buildIdentity } from './buildIdentity'
import type { Backend } from './protocol'
import type { WeightRoute } from './stagedInference'
import type { weightPlan } from './weightRanges'

type Preparation = { graph: ArrayBuffer; weights: ReturnType<typeof weightPlan> }

export function pipelineKey(revision: string, digest: string, backend: Backend, route: WeightRoute, target: number) {
  return JSON.stringify([buildIdentity.build, revision, digest, backend, route, target])
}

// A trial owns this cache. Its buffers are not included in transfer lists.
export class PipelineCache {
  private readonly entries = new Map<string, Preparation>()
  private bytes = 0

  private readonly capacity: number

  constructor(capacity: number) { this.capacity = capacity }

  read(key: string): Preparation | undefined {
    const hit = this.entries.get(key)
    return hit && { graph: hit.graph.slice(0), weights: hit.weights }
  }

  remember(key: string, preparation: Preparation) {
    if (this.entries.has(key) || this.bytes + preparation.graph.byteLength > this.capacity) return
    this.entries.set(key, { graph: preparation.graph.slice(0), weights: preparation.weights })
    this.bytes += preparation.graph.byteLength
  }

  clear() {
    this.entries.clear()
    this.bytes = 0
  }
}
