import type { Reporter } from './protocol'

export const modelBudgetBytes = 1536 * 1024 * 1024
export const modelReserveBytes = 256 * 1024 * 1024

// Both pinned single-threaded ORT builds declare 256 initial 64 KiB WASM pages.
export const initialWasmBytes = 256 * 65536
export type MemoryParts = Record<string, number>
export type WorkerBudget = {
  limit: number
  reserve: number
  baseHostBytes: number
  maxInitializerBytes: number
}

export function runtimeGpuBudgetParts(
  governor: WorkerBudget,
  wasmBytes: number,
  outstandingGpuBytes: number,
  nextGpuBytes: number,
  initializerScratchBytes: number,
): MemoryParts {
  return {
    persistentHost: governor.baseHostBytes,
    cpuInitializerScratch: initializerScratchBytes,
    wasmCapacity: wasmBytes,
    outstandingGPUBufferRequests: outstandingGpuBytes,
    nextGPUBufferRequest: nextGpuBytes,
  }
}

export function nextInitializerScratchHighWater(
  currentBytes: number,
  nextGpuBytes: number,
  staging: boolean,
) {
  return staging ? Math.max(currentBytes, nextGpuBytes) : currentBytes
}

export function resetInitializerScratchHighWater() {
  return 0
}

export function bufferBytes(buffers: Iterable<ArrayBuffer>) {
  return [...new Set(buffers)].reduce((sum, buffer) => sum + buffer.byteLength, 0)
}

export function memoryBytes(parts: MemoryParts) {
  return Object.values(parts).reduce((sum, bytes) => sum + bytes, 0)
}

export class MemoryBudgetExceeded extends Error {}

export class MemoryBudget {
  readonly limit: number
  readonly reserve: number
  private active = false
  private report: Reporter

  constructor(limit: number, report: Reporter, reserve = 0) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('メモリ予算を指定してください。')
    if (!Number.isSafeInteger(reserve) || reserve < 0 || reserve >= limit) throw new Error('安全余裕はメモリ予算未満にしてください。')
    this.limit = limit
    this.reserve = reserve
    this.report = report
  }

  available(bytes: number) {
    return this.limit - this.reserve - bytes
  }

  check(phase: string, request: number | MemoryParts, context: string, stage?: number) {
    const parts = typeof request === 'number' ? { estimatedBytes: request } : request
    const bytes = memoryBytes(parts)
    const rejected = Object.values(parts).some(value => !Number.isSafeInteger(value) || value < 0) ||
      !Number.isSafeInteger(bytes) || this.available(bytes) < 0
    this.report(rejected ? 'メモリ予算超過・開始拒否' : 'メモリ予算・開始許可', {
      phase, context, stage, managedBytes: bytes, budgetBytes: this.limit, reserveBytes: this.reserve,
      remainingBytes: this.available(bytes), parts, physicalMemory: '未計測',
    })
    if (rejected) throw new MemoryBudgetExceeded(phase + ' の管理対象メモリが予算を超えます。')
    return bytes
  }

  async phase<T>(phase: string, context: string, request: number | MemoryParts, task: () => Promise<T>, stage?: number) {
    if (this.active) throw new Error('重い工程が実行中です。')
    const bytes = this.check(phase, request, context, stage)
    this.active = true
    const started = Date.now()
    let completed = false
    try {
      this.report(phase + ' 開始', { context, stage, started, managedBytes: bytes, budgetBytes: this.limit, reserveBytes: this.reserve })
      const result = await task()
      completed = true
      return result
    } finally {
      this.active = false
      this.report(phase + (completed ? ' 完了' : ' 中断'), { context, stage, started, ended: Date.now(), completed })
    }
  }
}

export async function streamWeights(
  ranges: import('./weightRanges').WeightRange[], chunkSize: number, signal: AbortSignal,
  read: (name: string, offset: number, bytes: number) => Promise<ArrayBuffer>,
  send: (name: string, offset: number, buffer: ArrayBuffer) => Promise<unknown>,
) {
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw new Error('転送用のメモリ予算が不足しています。')
  let bytes = 0
  for (const range of ranges) {
    const end = range.offset + range.length
    for (let offset = range.offset; offset < end; offset += chunkSize) {
      signal.throwIfAborted()
      const length = Math.min(chunkSize, end - offset)
      const buffer = await read(range.name, offset, length)
      signal.throwIfAborted()
      if (buffer.byteLength !== length) throw new Error('OPFS の読み込みサイズが不一致です。')
      await send(range.name, offset, buffer)
      bytes += length
    }
  }
  return bytes
}
