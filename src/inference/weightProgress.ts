import type { WeightProgress } from './protocol'

type Interval = [start: number, end: number]

export function trackWeights(method: WeightProgress['method'], total: number, report: (progress: WeightProgress) => void) {
  const progress: WeightProgress = { method, total, cumulative: 0, unique: 0, ranges: 0 }
  const coverage = new Map<string, Interval[]>()
  let intervalCount = 0
  let lastReport = -Infinity
  let dirty = true

  function flush() {
    if (!dirty) return
    dirty = false
    lastReport = performance.now()
    report({ ...progress })
  }

  function read(path: string, start: number, length: number, unit: number, complete: boolean, buffer?: number) {
    if (!length) return
    progress.cumulative += length
    progress.ranges += Number(complete)
    progress.unit = unit
    progress.path = path
    progress.at = Date.now()
    if (buffer !== undefined) progress.maxBuffer = Math.max(progress.maxBuffer ?? 0, buffer)
    if (progress.unique !== undefined) {
      // Maintain a union per shard. Count repeated and overlapping bytes only once.
      const intervals = coverage.get(path) ?? []
      coverage.set(path, intervals)
      let low = 0
      let high = intervals.length
      while (low < high) {
        const middle = (low + high) >>> 1
        if (intervals[middle][1] < start) low = middle + 1
        else high = middle
      }
      let end = start + length
      let next = low
      let alreadyCovered = 0
      while (next < intervals.length && intervals[next][0] <= end) {
        const [left, right] = intervals[next++]
        alreadyCovered += right - left
        start = Math.min(start, left)
        end = Math.max(end, right)
      }
      intervals.splice(low, next - low, [start, end])
      progress.unique += end - start - alreadyCovered
      intervalCount += 1 - (next - low)
      if (intervalCount > 8192) {
        // Keep diagnostic storage bounded even for widely fragmented access patterns.
        coverage.clear()
        progress.unique = undefined
      }
    }
    dirty = true
    if (performance.now() - lastReport >= 1000) flush()
  }

  return { read, flush }
}

export type WeightReader = ReturnType<typeof trackWeights>['read']

export function observeBlobReads(file: File, path: string, read: WeightReader) {
  const slice = file.slice.bind(file)
  file.slice = (start = 0, end = file.size, type?: string) => {
    const blob = slice(start, end, type)
    const stream = blob.stream.bind(blob)
    blob.stream = () => {
      const body = stream()
      const getReader = body.getReader.bind(body)
      // Decorate native readers without changing the stream or copying BYOB buffers.
      const observeReader = (options?: ReadableStreamGetReaderOptions) => {
        const reader: ReadableStreamBYOBReader | ReadableStreamDefaultReader =
          options?.mode === 'byob' ? getReader({ mode: 'byob' }) : getReader()
        let offset = start
        const original = reader.read.bind(reader)
        Object.defineProperty(reader, 'read', { value: async (...args: unknown[]) => {
          const result: ReadableStreamReadResult<Uint8Array> = await Reflect.apply(original, undefined, args)
          const length = result.value?.byteLength ?? 0
          if (length) {
            read(path, offset, length, blob.size, offset + length === end)
            offset += length
          }
          return result
        } })
        return reader
      }
      Object.defineProperty(body, 'getReader', { value: observeReader })
      return body
    }
    return blob
  }
}
