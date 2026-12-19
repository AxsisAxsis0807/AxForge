/// <reference lib="webworker" />
import { buildIdentity } from './buildIdentity'
import { scratchDirectory } from './weightRanges'

const worker = self as unknown as DedicatedWorkerGlobalScope
let handle: FileSystemSyncAccessHandle | undefined
let pending = Promise.resolve()
worker.onmessage = ({ data }) => {
  pending = pending.then(() => write(data))
}
async function write(data: { id: number; kind: string; buffer: ArrayBuffer; offset: number }) {
  try {
    if (data.kind === 'identity') {
      worker.postMessage({ id: data.id, identity: buildIdentity })
      return
    }
    if (data.kind === 'open') {
      const root = await navigator.storage.getDirectory()
      await root.removeEntry(scratchDirectory, { recursive: true }).catch(error => {
        if (error?.name !== 'NotFoundError') throw error
      })
      const dir = await root.getDirectoryHandle(scratchDirectory, { create: true })
      handle = await (await dir.getFileHandle('weights', { create: true })).createSyncAccessHandle()
    } else if (data.kind === 'write') {
      if (!handle || handle.write(data.buffer, { at: data.offset }) !== data.buffer.byteLength) {
        throw new Error('外部重みの一時書き込みが途切れました。')
      }
    } else if (data.kind === 'seal') {
      if (!handle) throw new Error('一時重みファイルがありません。')
      try { handle.flush() } finally { handle.close(); handle = undefined }
    } else if (data.kind === 'close') {
      handle?.close()
      handle = undefined
    }
    worker.postMessage({ id: data.id })
  } catch (error) {
    worker.postMessage({ id: data.id, error: String(error) })
  }
}
