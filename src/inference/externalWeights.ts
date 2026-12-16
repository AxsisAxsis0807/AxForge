// Adapted from tanstack-ai-browser's OPFS weight reader. See THIRD_PARTY_NOTICES.md.
import { openCachedFile } from './storage'
import type { Manifest } from './protocol'

type TransferableBuffer = ArrayBuffer & { transfer?: (length: number) => ArrayBuffer }

export async function openExternalWeights(manifest: Manifest) {
  const paths = Object.keys(manifest.files).filter((path) => /\.onnx_data(?:_\d+)?$/.test(path))
  if (!paths.length) throw new Error('この配布版の外部重みファイルを特定できませんでした。')
  const handles: FileSystemSyncAccessHandle[] = []
  let scratch: TransferableBuffer = new ArrayBuffer(0)

  function close() {
    handles.forEach((handle) => handle.close())
    scratch.transfer?.(0)
    scratch = new ArrayBuffer(0)
  }

  function reader(handle: FileSystemSyncAccessHandle, size: number, path: string) {
    return new class extends Uint8Array {
      override get byteLength() { return size }
      override get length() { return size }
      override get buffer(): ArrayBuffer { throw new Error(`${path}: ONNX Runtime がファイル全体を要求しました。`) }
      override subarray(begin = 0, end = size): Uint8Array<ArrayBuffer> {
        if (begin < 0 || begin > end || end > size) throw new RangeError(`${path}: 読み込み範囲が不正です。`)
        const length = end - begin
        if (scratch.byteLength < length) {
          scratch.transfer?.(0)
          scratch = new ArrayBuffer(length)
        }
        const bytes = new Uint8Array(scratch, 0, length)
        if (handle.read(bytes, { at: begin }) !== length) throw new Error(`${path}: 外部重みの読み込みが途切れました。`)
        return bytes
      }
    }(0)
  }

  try {
    const externalData = []
    for (const path of paths) {
      const handle = await openCachedFile(manifest.revision, path)
      handles.push(handle)
      const size = handle.getSize()
      if (size !== manifest.files[path]) throw new Error(`${path}: キャッシュサイズが一致しません。`)
      externalData.push({ path: path.split('/').at(-1)!, data: reader(handle, size, path) })
    }
    return { externalData, close }
  } catch (error) {
    close()
    throw error
  }
}
