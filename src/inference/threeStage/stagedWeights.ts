import { createSyncWeightReader } from '../externalWeights'
import { packedPosition, scratchDirectory, type WeightRange } from './weightRanges'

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
    }, size, path) : new class extends Blob {
      override get size() { return size }
      override slice(start = 0, end = size, type?: string) {
        const offset = position(path, start, end - start)
        return file.slice(offset, offset + end - start, type)
      }
    }()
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
