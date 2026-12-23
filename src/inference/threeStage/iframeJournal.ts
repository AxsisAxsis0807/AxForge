import type { JournalEvent } from './protocol'

const key = 'axforge-cross-site-diagnostics-v3'
export type IframeCheckpoint = {
  build: string
  operation: string
  started: number
  outcome: 'running' | 'passed' | 'failed' | 'stopped'
  checkpoints: JournalEvent[]
  gpuTokens?: JournalEvent[]
  fixtureObservations?: JournalEvent[]
  storageBufferCacheMode?: string
  error?: string
}

export function readIframeCheckpoint(): IframeCheckpoint | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (value && typeof value.started === 'number' && Array.isArray(value.checkpoints)) return value
  } catch { /* Storage can be unavailable. */ }
}

export function saveIframeCheckpoint(value: IframeCheckpoint) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch { return false }
}
