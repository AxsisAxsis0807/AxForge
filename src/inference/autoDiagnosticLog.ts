export const lowChecks = ['webgpu', 'gpu-limits', 'gpu-allocation', 'wasm', 'jspi', 'asyncify', 'opfs', 'tensor-range', 'config', 'tokenizer', 'onnx'] as const
export const fullChecks = ['4b-standard', '4b-ultra'] as const
export type LowCheck = typeof lowChecks[number]
export type FullCheck = typeof fullChecks[number]
export type Check = LowCheck | FullCheck

export type Outcome = 'success' | 'failed' | 'timeout' | 'interrupted' | 'missing' | 'unmeasurable'
export type Measurement = Record<string, unknown>
export type Sample = { at: number; stage: string; values?: Measurement }
export type CheckResult = { outcome: 'success' | 'failed' | 'unmeasurable'; detail?: string; values?: Measurement }
export type ProbeUpdate = { sample: Omit<Sample, 'at'> } | { result: CheckResult }
// Part 1 results stay readable. A new diagnostic revision can be run explicitly once per heavy check.
export const instrumentationRevision = 2

export type Entry = {
  check: Check
  instrumentation?: number
  build: string
  startedAt: number
  samples: Sample[]
  elapsedMs: number
  outcome?: Outcome
  finishedAt?: number
  detail?: string
}
export type Journal = { version: 1; entries: Entry[] }

export function currentEntry(journal: Journal, check: Check) {
  return journal.entries.findLast((entry) => entry.check === check && entry.instrumentation === instrumentationRevision)
}

export const journalKey = 'axforge-auto-diagnostics-v1'
export const diagnosticLock = journalKey

export function readJournal(): Journal {
  const raw = localStorage.getItem(journalKey)
  if (!raw) return { version: 1, entries: [] }
  const saved = JSON.parse(raw) as Journal
  if (saved?.version !== 1 || !Array.isArray(saved.entries) || !saved.entries.every((entry) =>
    entry && [...lowChecks, ...fullChecks].includes(entry.check) && Array.isArray(entry.samples) &&
    Number.isFinite(entry.startedAt) && Number.isFinite(entry.elapsedMs))) {
    throw new Error('診断記録の形式を読み取れません。')
  }
  return saved
}

export function saveJournal(journal: Journal) {
  localStorage.setItem(journalKey, JSON.stringify(journal))
}

export function recoverJournal(journal: Journal): Journal {
  return {
    ...journal,
    entries: journal.entries.map((entry) => entry.outcome ? entry : {
      ...entry, outcome: 'missing', detail: '完了記録なし（原因不明）',
    }),
  }
}
