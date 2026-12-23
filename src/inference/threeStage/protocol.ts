import type { TokenizerCases } from './tokenizerComparison'
import type { RuntimeDiagnostic } from './runtimeDiagnostic'
import type { SplitGraph } from './outputHead'
import type { WorkerBudget } from './memoryBudget'
import type { Packet, Packets } from './tensors'
import type { StorageBufferCacheMode } from './storageCache'
export const diagnosticTokenCounts = [1, 2, 4, 8, 16] as const
export type TokenCount = typeof diagnosticTokenCounts[number]
export type Backend = 'Asyncify' | 'JSPI'
type Prepared = { graph: ArrayBuffer; maxRead: number; files?: File[] }
type GpuOptions = { storageBufferCacheMode?: StorageBufferCacheMode }
export type Job =
  | { kind: 'tokenizer-reference'; governor: WorkerBudget }
  | { kind: 'tokenizer-candidate'; governor: WorkerBudget }
  | { kind: 'tokenize'; prompt: string; governor?: WorkerBudget }
  | { kind: 'decode'; ids: number[]; governor?: WorkerBudget }
  | ({ kind: 'embedding'; inputs: Packets; backend: Backend; runtimeDiagnostic?: RuntimeDiagnostic; prepared?: Prepared; governor?: WorkerBudget } & GpuOptions)
  | ({ kind: 'decoder'; stage: number; inputs: Packets; backend: Backend; runtimeDiagnostic?: RuntimeDiagnostic; split?: SplitGraph; sequenceTokens?: number; discardFinalState?: boolean; contextTokens?: number; prepared?: Prepared; governor?: WorkerBudget } & GpuOptions)
  | ({ kind: 'fixture'; graph: string; weights: string; inputs: Packets; backend: Backend; prepared?: Prepared; governor?: WorkerBudget } & GpuOptions)
  | { kind: 'probe' }
  | { kind: 'runtime-probe'; backend: Backend }
  | { kind: 'verify'; exactRanges?: boolean; strict?: boolean; splitHead?: boolean }
export type StageGpuCounts = {
  bindGroupsCreated: number; commandEncodersCreated: number; commandBuffersFinished: number; queueSubmissions: number;
  bufferBytesCreated: number; bufferBytesDestroyed: number; sessionsCreated: number; sessionsReleased: number
}
export type Result = { tokenizerCases?: TokenizerCases; packets?: Packets; gpuCounts?: StageGpuCounts; retained?: boolean; runtimeDiagnostic?: RuntimeDiagnostic; split?: SplitGraph[]; embeddingLoad?: { logicalBytes: number; largestRead: number; graphBytes: number }; ids?: number[]; text?: string; hashes?: string[]; stageBytes?: number[]; environment?: Record<string, unknown> }
export type JournalEvent = { phase: string; at: number; values?: Record<string, unknown> }
export type WorkerMessage = { identity: unknown } | { id: string; event: JournalEvent } | { id: string; result: Result } | { id: string; error: string }
export type Request = { id: string; job: Job; retainBytes?: number }
export type RetainedRequest = { id: string; next: { inputs: Packets; governor: WorkerBudget } | null }
export type Reporter = (phase: string, values?: Record<string, unknown>) => void
export function getPacket(result: Result, name: string): Packet {
  const packet = result.packets?.[name]
  if (!packet) throw new Error(`出力がありません: ${name}`)
  return packet
}
