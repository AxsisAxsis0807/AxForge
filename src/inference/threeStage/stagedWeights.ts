import { cacheFilename } from '../storage'
import { createSyncWeightReader } from '../externalWeights'
import { packedPosition, scratchDirectory, type WeightRange } from './weightRanges'

export type BlobWeights = {
  revision: string
  files: { name: string; size: number; file: File }[]
  ranges: WeightRange[]
}

export function checkBlobWeights(value: unknown, revision: string, names: readonly string[], ranges: WeightRange[], fixture: boolean) {
  const supply = value as Partial<BlobWeights> | undefined
  if (supply?.revision !== revision || !Array.isArray(supply.files) || supply.files.length !== names.length ||
      !Array.isArray(supply.ranges) || supply.ranges.length !== ranges.length) {
    throw new Error('Blob 供給のリビジョンまたはファイル・範囲一覧が不正です。')
  }
  for (const [index, range] of ranges.entries()) {
    const sent = supply.ranges[index]
    if (!sent || sent.name !== range.name || sent.offset !== range.offset ||
        sent.length !== range.length || sent.packedOffset !== range.packedOffset) {
      throw new Error('Blob 供給の外部重み範囲が一致しません。')
    }
  }
  return names.map((name, index) => {
    const entry = supply.files![index]
    const expected = fixture ? name : cacheFilename(revision, 'onnx/' + name)
    if (!entry || entry.name !== name || !(entry.file instanceof File) || entry.file.name !== expected ||
        entry.size !== entry.file.size || !Number.isSafeInteger(entry.size) ||
        ranges.some(range => range.name === name && range.offset + range.length > entry.size)) {
      throw new Error('Blob 供給のファイル名または容量が不正です: ' + name)
    }
    return entry.file
  })
}

function rangeBlob(size: number, sliceRange: (start: number, end: number, type?: string) => Blob) {
  function unsupported(): never { throw new Error('外部重みは検証済みの slice() 経由でのみ読み込めます。') }
  return new class extends Blob {
    override get size() { return size }
    override slice(start = 0, end = size, type?: string) { return sliceRange(start, end, type) }
    override arrayBuffer(): Promise<ArrayBuffer> { return Promise.reject(new Error('外部重みの全量展開は禁止されています。')) }
    override bytes() { return unsupported() }
    override text() { return unsupported() }
    override stream() { return unsupported() }
  }()
}

export function openDirectWeights(files: File[], names: string[], ranges: WeightRange[], maxRead: number,
  onRead: (name: string, offset: number, length: number) => void) {
  const allowed = new Map(names.map(name => [name, new Set(ranges
    .filter(range => range.name === name).map(range => range.offset + ':' + range.length))]))
  const externalData = files.map((file, index) => ({
    path: names[index],
    data: rangeBlob(file.size, (start, end, type) => {
      const length = end - start
      if (!Number.isSafeInteger(length) || length <= 0 || length > maxRead || end > file.size) {
        throw new Error('Blob 重みの要求サイズが不正です。')
      }
      if (!Number.isSafeInteger(start) || !allowed.get(names[index])?.has(start + ':' + length)) {
        throw new Error('Blob 重みの要求が検証済みテンソル範囲と一致しません。')
      }
      const slice = file.slice(start, end, type)
      if (slice.size !== length) throw new Error('Blob 重みの読み込みサイズが不一致です。')
      onRead(names[index], start, length)
      return slice
    }),
  }))
  return { externalData, close() { externalData.length = 0; files.length = 0 } }
}

export async function openStagedWeights(ranges: WeightRange[], source: 'sync' | 'blob', maxRead: number) {
  const root = await navigator.storage.getDirectory()
  const directory = await root.getDirectoryHandle(scratchDirectory)
  const handle = await directory.getFileHandle('weights')
  const reader = createSyncWeightReader()
  const file = await handle.getFile()
  const last = ranges.at(-1)
  if (!last || file.size !== last.packedOffset + last.length) throw new Error('一時重みの総サイズが不一致です。')
  const sync = source === 'sync' ? await handle.createSyncAccessHandle() : undefined
  function position(name: string, offset: number, length: number) {
    if (!Number.isSafeInteger(length) || length < 0 || length > maxRead) throw new Error('重み読み込みが予算を超えます。')
    return packedPosition(ranges, name, offset, length)
  }
  const externalData = [...new Set(ranges.map(range => range.name))].map(path => {
    const size = Math.max(...ranges.filter(range => range.name === path).map(range => range.offset + range.length))
    const data = sync ? reader.open({
      read(bytes, options) {
        const at = position(path, options?.at ?? 0, bytes.byteLength)
        return sync.read(bytes, { at })
      },
    }, size, path) : rangeBlob(size, (start, end, type) => {
      const offset = position(path, start, end - start)
      return file.slice(offset, offset + end - start, type)
    })
    return { path, data }
  })
  return {
    externalData,
    close() {
      externalData.length = 0
      try { reader.close() } finally { sync?.close() }
    },
  }
}
