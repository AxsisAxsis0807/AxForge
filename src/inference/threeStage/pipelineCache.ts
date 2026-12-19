import { buildIdentity } from './buildIdentity'
import type { Backend } from './protocol'
import type { WeightRoute } from './stagedInference'
import type { weightPlan } from './weightRanges'

type Preparation = { graph: ArrayBuffer; weights: ReturnType<typeof weightPlan> }
type Entry = Preparation & { prepareMilliseconds: number; slowCopies: number }

export function pipelineKey(revision: string, digest: string, backend: Backend, route: WeightRoute, target: number) {
  return JSON.stringify([buildIdentity.build, revision, digest, backend, route, target])
}

// A trial owns this cache. Its buffers are not included in transfer lists.
export class PipelineCache {
  private readonly entries = new Map<string, Entry>()
  private readonly bypassed = new Set<string>()
  private bytes = 0

  private readonly capacity: number

  constructor(capacity: number) { this.capacity = capacity }

  read(key: string) {
    const hit = this.entries.get(key)
    if (!hit) return
    const started = performance.now()
    const graph = hit.graph.slice(0)
    const copyMilliseconds = performance.now() - started
    // Ignore timer quantization and require two consecutive slower copies before evicting.
    if (hit.prepareMilliseconds > 0 && copyMilliseconds > hit.prepareMilliseconds) hit.slowCopies++
    else hit.slowCopies = 0
    const evicted = hit.slowCopies >= 2
    if (evicted) {
      this.entries.delete(key)
      this.bypassed.add(key)
      this.bytes -= graph.byteLength
    }
    return { graph, weights: hit.weights, prepareMilliseconds: hit.prepareMilliseconds, copyMilliseconds, evicted }
  }

  remember(key: string, preparation: Preparation, prepareMilliseconds: number) {
    if (this.bypassed.has(key) || this.entries.has(key) || this.bytes + preparation.graph.byteLength > this.capacity) return
    this.entries.set(key, { graph: preparation.graph.slice(0), weights: preparation.weights, prepareMilliseconds, slowCopies: 0 })
    this.bytes += preparation.graph.byteLength
  }

  clear() {
    this.entries.clear()
    this.bypassed.clear()
    this.bytes = 0
  }
}
