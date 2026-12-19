// A scope owns only allocations local to its Worker. Transferred packets belong
// to the caller, and are never registered for disposal here.
export class ResourceScope {
  private readonly pending = new Map<object, { label: string; release: () => void | Promise<void> }>()
  private readonly released = new WeakSet<object>()
  private closed = false

  own(resource: object, label: string, release: () => void | Promise<void>) {
    if (this.closed || this.released.has(resource)) throw new Error('解放済みリソースを再登録できません。')
    if (!this.pending.has(resource)) this.pending.set(resource, { label, release })
  }

  async release(resource: object) {
    const entry = this.pending.get(resource)
    if (!entry) return
    this.pending.delete(resource)
    this.released.add(resource)
    await entry.release()
  }

  async close() {
    this.closed = true
    const results: { resource: string; outcome: 'confirmed' | 'failed'; error?: string }[] = []
    // Reverse acquisition order closes Tensor handles before session and device.
    for (const [resource, { label }] of [...this.pending].reverse()) {
      try {
        await this.release(resource)
        results.push({ resource: label, outcome: 'confirmed' })
      } catch (error) {
        results.push({ resource: label, outcome: 'failed', error: String(error) })
      }
    }
    return results
  }
}
