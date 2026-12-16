// The sync reader is adapted from tanstack-ai-browser. See THIRD_PARTY_NOTICES.md.
import { cachedFile, openCachedFile } from './storage'
import type { Manifest } from './protocol'
import { observeBlobReads, type WeightReader } from './weightProgress'

type TransferableBuffer = ArrayBuffer & { transfer?: (length: number) => ArrayBuffer }
type ExternalWeight = { path: string; data: File | Uint8Array<ArrayBuffer> }

export const externalWeightPaths = (paths: string[]) => paths.filter((path) => /\.onnx_data(?:_\d+)?$/.test(path))

export async function openExternalWeights(
  manifest: Manifest,
  source: 'sync' | 'blob' = 'sync',
  paths = externalWeightPaths(Object.keys(manifest.files)),
  observe?: WeightReader,
) {
  if (!paths.length) throw new Error('この配布版の外部重みファイルを特定できませんでした。')
  const handles: FileSystemSyncAccessHandle[] = []
  const externalData: ExternalWeight[] = []
  const names = new Set<string>()
  let scratch: TransferableBuffer | undefined
  let closed = false

  function close() {
    if (closed) return
    closed = true
    externalData.length = 0
    scratch?.transfer?.(0)
    scratch = undefined
    for (const handle of handles) handle.close()
    handles.length = 0
  }

  function reader(handle: FileSystemSyncAccessHandle, size: number, path: string) {
    return new class extends Uint8Array {
      override get byteLength() { return size }
      override get length() { return size }
      override get buffer(): ArrayBuffer { throw new Error(`${path}: ONNX Runtime がファイル全体を要求しました。`) }
      override subarray(begin = 0, end = size): Uint8Array<ArrayBuffer> {
        if (closed) throw new Error(`${path}: 外部重みは解放済みです。`)
        if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || begin > end || end > size) {
          throw new RangeError(`${path}: 読み込み範囲が不正です。`)
        }
        const length = end - begin
        if (!scratch || scratch.byteLength < length) {
          scratch?.transfer?.(0)
          scratch = new ArrayBuffer(length)
        }
        // The pinned ORT CPU/GPU consumers copy these bytes synchronously before requesting another range.
        const bytes = new Uint8Array(scratch, 0, length)
        if (handle.read(bytes, { at: begin }) !== length) throw new Error(`${path}: 外部重みの読み込みが途切れました。`)
        observe?.(path, begin, length, length, true, scratch.byteLength)
        return bytes
      }
    }(0)
  }

  try {
    for (const path of paths) {
      const name = path.split('/').at(-1)!
      const size = manifest.files[path]
      if (names.has(name) || !Object.hasOwn(manifest.files, path) || !Number.isSafeInteger(size) || size <= 0) {
        throw new Error(`${path}: 外部重みのファイル名またはマニフェストが不正です。`)
      }
      names.add(name)
      if (source === 'blob') {
        const file = await cachedFile(manifest.revision, path)
        if (!file || file.size !== size) throw new Error(`${path}: キャッシュのファイルがないか、サイズが一致しません。`)
        if (observe) observeBlobReads(file, path, observe)
        externalData.push({ path: name, data: file })
      } else {
        const handle = await openCachedFile(manifest.revision, path)
        handles.push(handle)
        if (handle.getSize() !== size) throw new Error(`${path}: キャッシュサイズが一致しません。`)
        externalData.push({ path: name, data: reader(handle, size, path) })
      }
    }
    return { externalData, close }
  } catch (error) {
    close()
    throw error
  }
}
