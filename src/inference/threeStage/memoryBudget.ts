import type { Reporter } from './protocol'

export class MemoryBudget {
  readonly limit: number
  private active = false
  private report: Reporter

  constructor(limit: number, report: Reporter) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('メモリ予算を指定してください。')
    this.limit = limit
    this.report = report
  }

  available(bytes: number) {
    return this.limit - bytes
  }

  check(phase: string, bytes: number, context: string, stage?: number) {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.limit) {
      this.report('メモリ予算超過・開始拒否', { phase, context, stage, managedBytes: bytes, budgetBytes: this.limit })
      throw new Error(phase + ' の管理対象メモリが予算を超えます。')
    }
  }

  async phase<T>(phase: string, context: string, bytes: number, task: () => Promise<T>, stage?: number) {
    if (this.active) throw new Error('重い工程が実行中です。')
    this.check(phase, bytes, context, stage)
    this.active = true
    const started = Date.now()
    let completed = false
    try {
      this.report(phase + ' 開始', { context, stage, started, managedBytes: bytes, budgetBytes: this.limit })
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
