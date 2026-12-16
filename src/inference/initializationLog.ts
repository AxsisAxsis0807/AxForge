import { stages, type LoadMode, type WasmRuntime, type WeightProgress } from './protocol'

export type Stage = keyof typeof stages
type Step = { stage: Stage; start: number; end?: number }
export type Attempt = {
  id: string
  build: string
  revision?: string
  mode: LoadMode
  runtime?: WasmRuntime
  weights?: WeightProgress
  steps: Step[]
  lastCompleted?: Stage
  recordedAt: number
  error?: string
  outcome?: 'success' | 'failed' | 'cancelled'
}

const key = 'axforge-initialization-attempt-v1'

export function previousAttempt(): Attempt | undefined {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return undefined
    const value = JSON.parse(raw) as Attempt
    if (Array.isArray(value.steps) && value.steps.length && value.steps.every(({ stage }) => Object.hasOwn(stages, stage))) {
      return value
    }
  } catch {
    // Diagnostics also works when browser storage is unavailable.
  }
}

export function persistAttempt(attempt: Attempt): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(attempt))
    return true
  } catch {
    return false
  }
}

export function advance(attempt: Attempt, stage: Stage, at: number): Attempt {
  const steps = [...attempt.steps]
  const previous = steps.at(-1)
  if (previous) steps[steps.length - 1] = { ...previous, end: Math.max(previous.start, at) }
  steps.push({ stage, start: at })
  return { ...attempt, steps, lastCompleted: previous?.stage, recordedAt: at }
}

export function closeAttempt(attempt: Attempt, outcome: NonNullable<Attempt['outcome']>, at: number, error?: string): Attempt {
  const steps = [...attempt.steps]
  const last = steps.at(-1)
  if (last) steps[steps.length - 1] = { ...last, end: Math.max(last.start, at) }
  return {
    ...attempt, steps, outcome, error, recordedAt: at,
    lastCompleted: outcome === 'success' ? last?.stage : attempt.lastCompleted,
  }
}
