import type { JournalEvent } from './protocol'

const key = 'axforge-cross-site-diagnostics-v3'
const interruptedKey = key + '-interrupted'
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

function readCheckpoint(storageKey: string): IframeCheckpoint | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (value && typeof value.started === 'number' && Array.isArray(value.checkpoints)) return value
  } catch { /* Storage can be unavailable. */ }
}

export function readIframeCheckpoint() {
  return readCheckpoint(key)
}

export function readInterruptedIframeCheckpoint() {
  return readCheckpoint(interruptedKey)
}

export function saveIframeCheckpoint(value: IframeCheckpoint) {
  try {
    const previous = readIframeCheckpoint()
    if (previous && previous.started !== value.started &&
        (previous.outcome === 'running' || previous.outcome === 'failed')) {
      localStorage.setItem(interruptedKey, JSON.stringify(previous))
    }
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch { return false }
}
