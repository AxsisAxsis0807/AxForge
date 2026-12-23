import type { JournalEvent } from './protocol'

const key = 'axforge-cross-site-diagnostics-v3'
export type IframeCheckpoint = {
  build: string
  operation: string
  started: number
  outcome: 'running' | 'passed' | 'failed' | 'stopped'
  checkpoints: JournalEvent[]
  error?: string
}

export function readIframeCheckpoint(): IframeCheckpoint | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (value && typeof value.started === 'number' && Array.isArray(value.checkpoints)) return value
  } catch { /* Storage can be unavailable. */ }
}

const interruptedKey = key + '-interrupted'
export function readInterruptedIframeCheckpoint(): IframeCheckpoint | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(interruptedKey) ?? 'null')
    if (value && typeof value.started === 'number' && Array.isArray(value.checkpoints)) return value
  } catch { /* Storage can be unavailable. */ }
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
