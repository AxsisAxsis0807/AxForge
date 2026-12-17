import { comparisonModes, type SmallCheck, type FullCheck } from './comparisonModes'
export type { FullCheck } from './comparisonModes'

export const lowChecks = ['webgpu', 'gpu-limits', 'gpu-allocation', 'wasm', 'jspi', 'asyncify', 'opfs', 'tensor-range', 'config', 'tokenizer', 'onnx'] as const
export const fullChecks = comparisonModes.map((mode) => mode.full)
export const smallChecks = comparisonModes.map((mode) => mode.small)
export type LowCheck = typeof lowChecks[number]
export type Check = LowCheck | SmallCheck | FullCheck

export type Outcome = 'success' | 'failed' | 'timeout' | 'interrupted' | 'missing' | 'unmeasurable'
export type Measurement = Record<string, unknown>
export type Sample = { at: number; stage: string; values?: Measurement }
export type CheckResult = { outcome: 'success' | 'failed' | 'unmeasurable'; detail?: string; values?: Measurement }
export type ProbeUpdate = { sample: Omit<Sample, 'at'> } | { result: CheckResult }
// Part 1 results stay readable. A new diagnostic revision can be run explicitly once per heavy check.
export const instrumentationRevision = 3

export type Entry = {
  check: Check
  instrumentation?: number
  round?: number
  build: string
  startedAt: number
  samples: Sample[]
  elapsedMs: number
  outcome?: Outcome
  finishedAt?: number
  detail?: string
}
export type Journal = {
  version: 1
  entries: Entry[]
  round?: number
  priorMissing?: FullCheck[]
  selectedSmall?: SmallCheck[]
  archived?: boolean
}

export function currentEntry(journal: Journal, check: Check) {
  return journal.entries.findLast((entry) => entry.check === check && entry.instrumentation === instrumentationRevision && entry.round === (journal.round ?? 1))
}

export const journalKey = 'axforge-auto-diagnostics-v1'
export const journalArchiveKey = 'axforge-auto-diagnostics-history-v1'
export const diagnosticLock = journalKey

function validEntries(entries: unknown): entries is Entry[] {
  return Array.isArray(entries) && entries.every((entry) =>
    entry && [...lowChecks, ...smallChecks, ...fullChecks].includes(entry.check) && Array.isArray(entry.samples) &&
    Number.isFinite(entry.startedAt) && Number.isFinite(entry.elapsedMs))
}

export function readJournal(): Journal {
  const raw = localStorage.getItem(journalKey)
  if (!raw) return { version: 1, entries: [] }
  const saved = JSON.parse(raw) as Journal
  if (saved?.version !== 1 || !validEntries(saved.entries)) throw new Error('診断記録の形式を読み取れません。')
  if (!saved.archived) return saved
  const history: unknown = JSON.parse(localStorage.getItem(journalArchiveKey) ?? '[]')
  if (!validEntries(history)) throw new Error('診断履歴の形式を読み取れません。')
  // During a rotation the archive is written before the active round. Ignore duplicates
  // if the browser terminated between those two writes.
  return { ...saved, entries: [...history.filter((entry) => (entry.round ?? 0) < (saved.round ?? 1)), ...saved.entries] }
}

export function saveJournal(journal: Journal, rotate = false) {
  const round = journal.round ?? 1
  if (rotate) {
    localStorage.setItem(journalArchiveKey, JSON.stringify(journal.entries.filter((entry) => (entry.round ?? 0) < round)))
  }
  const active = journal.archived ? { ...journal, entries: journal.entries.filter((entry) => entry.round === round) } : journal
  localStorage.setItem(journalKey, JSON.stringify(active))
}

export function recoverJournal(journal: Journal): Journal {
  const entries = journal.entries.map((entry) => entry.outcome ? entry : {
      ...entry, outcome: 'missing', detail: '完了記録なし（原因不明）',
    } as Entry)
  const priorMissing = new Set(journal.priorMissing)
  for (const entry of entries) {
    if (entry.outcome !== 'missing' || !fullChecks.includes(entry.check as FullCheck)) continue
    priorMissing.add(entry.check as FullCheck)
    // Part 1/2's ultra check could use either backend.
    if (entry.check === '4b-ultra' && entry.instrumentation !== instrumentationRevision) priorMissing.add('4b-ultra-asyncify')
  }
  return { ...journal, entries, priorMissing: [...priorMissing] }
}

export function nextRound(journal: Journal): Journal {
  const round = (journal.round ?? 1) + 1
  return { ...journal, round, archived: true, entries: journal.entries.filter((entry) => entry.round === undefined || entry.round >= round - 4) }
}
