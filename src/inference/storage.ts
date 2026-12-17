import { hubDigest, isCacheDigest, matchesDigest, type CacheDigest } from './cacheIntegrity'
import { modelId, type Manifest } from './protocol'

const cacheDirectory = 'axforge-qwen35-4b-onnx-v1'
const hub = 'https://huggingface.co'
const manifestName = 'manifest.json'
const safePath = /^(?:onnx\/)?[\w.-]+$/

export const modelFilePrefix = `${hub}/${modelId}/resolve/`
export const modelUrl = (revision: string, path: string) => `${modelFilePrefix}${revision}/${path}`

async function directory(create = false) {
  if (!navigator.storage?.getDirectory) throw new Error('このブラウザでは OPFS を利用できません。')
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(cacheDirectory, { create })
}

function filename(revision: string, path: string) {
  if (!/^[a-f0-9]{40}$/.test(revision) || !safePath.test(path)) throw new Error('モデルのファイル名またはリビジョンが不正です。')
  return `${revision}-${path.replace('/', '~')}`
}

export const partialFilename = (revision: string, path: string) => '@partial-' + filename(revision, path)
export const cacheFilename = filename

function isMissing(error: unknown) {
  return error instanceof DOMException && error.name === 'NotFoundError'
}

export async function openCachedFile(revision: string, path: string) {
  const handle = await (await directory()).getFileHandle(filename(revision, path))
  return handle.createSyncAccessHandle()
}

export async function cachedFile(revision: string, path: string) {
  try {
    const handle = await (await directory()).getFileHandle(filename(revision, path))
    return await handle.getFile()
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

export async function readManifest(): Promise<Manifest | null> {
  try {
    const handle = await (await directory()).getFileHandle(manifestName)
    const manifest = JSON.parse(await (await handle.getFile()).text()) as Manifest
    if (!manifest?.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files) ||
        !Object.keys(manifest.files).length) return null
    if (!/^[a-f0-9]{40}$/.test(manifest.revision) ||
        Object.entries(manifest.files).some(([path, size]) => !safePath.test(path) || !Number.isSafeInteger(size) || size <= 0)) return null
    if (manifest.digests !== undefined &&
        (!manifest.digests || typeof manifest.digests !== 'object' || Array.isArray(manifest.digests) ||
          Object.entries(manifest.digests).some(([path, digest]) => !Object.hasOwn(manifest.files, path) || !isCacheDigest(digest)))) return null
    return manifest
  } catch (error) {
    if (isMissing(error) || error instanceof SyntaxError) return null
    throw error
  }
}

export async function verifyManifest(
  manifest: Manifest,
  progress: (path: string, checked: number, total: number, milliseconds?: number) => void,
  signal?: AbortSignal,
) {
  const folder = await directory()
  const entries = Object.entries(manifest.files)
  let checked = 0
  for (const [path, size] of entries) {
    signal?.throwIfAborted()
    progress(path, checked, entries.length)
    const started = performance.now()
    const handle = await folder.getFileHandle(filename(manifest.revision, path)).catch((error) => {
      if (isMissing(error)) throw new Error(`${path}: ファイルがありません。キャッシュを検査・修復してください。`, { cause: error })
      throw error
    })
    const file = await handle.getFile()
    if (!Number.isSafeInteger(size) || size <= 0 || file.size !== size) {
      throw new Error(`${path}: キャッシュのファイルサイズが一致しません。キャッシュを検査・修復してください。`)
    }
    const digest = manifest.digests && Object.hasOwn(manifest.digests, path) ? manifest.digests[path] : undefined
    if (digest && !await matchesDigest(file, digest, signal, () => progress(path, checked, entries.length))) {
      throw new Error(`${path}: 公式ハッシュと一致しません。キャッシュを修復してください。`)
    }
    progress(path, ++checked, entries.length, performance.now() - started)
  }
}

export async function findCachedRevision() {
  const revisions = new Set<string>()
  try {
    const folder = await directory()
    for await (const [name] of folder.entries()) {
      const match = /^([a-f0-9]{40})-/.exec(name)
      if (match) revisions.add(match[1])
    }
  } catch (error) {
    if (!isMissing(error)) throw error
  }
  if (revisions.size > 1) throw new Error('複数のキャッシュリビジョンがあり、修復対象を特定できません。既存ファイルは保持されています。')
  return revisions.values().next().value
}

export async function clearCache() {
  const root = await navigator.storage.getDirectory()
  try {
    await root.removeEntry(cacheDirectory, { recursive: true })
  } catch (error) {
    if (!isMissing(error)) throw error
  }
}

export async function writeManifest(manifest: Manifest, signal: AbortSignal) {
  await verifyManifest(manifest, () => {}, signal)
  signal.throwIfAborted()
  const handle = await (await directory(true)).getFileHandle(manifestName, { create: true })
  const writer = await handle.createWritable()
  try {
    await writer.write(JSON.stringify(manifest))
    signal.throwIfAborted()
    await writer.close()
  } catch (error) {
    await writer.abort().catch(() => {})
    throw error
  }
}

export async function discoverRevision(signal: AbortSignal, revision?: string) {
  const response = await fetch(`${hub}/api/models/${modelId}${revision ? `/revision/${revision}` : ''}?blobs=true`, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`Hugging Face のモデル情報を取得できませんでした (HTTP ${response.status})。`)
  const data = await response.json() as {
    sha?: string
    cardData?: { license?: unknown }
    siblings?: { rfilename: string; size?: number; blobId?: unknown; lfs?: { sha256?: unknown } | null }[]
  }
  if ((revision && data.sha !== revision) || !data.sha || !/^[a-f0-9]{40}$/.test(data.sha) || !Array.isArray(data.siblings)) {
    throw new Error('配布元のリビジョンまたはファイル一覧を確認できませんでした。')
  }
  const digests = new Map<string, CacheDigest>()
  const names = new Set<string>()
  for (const sibling of data.siblings) {
    if (!sibling || typeof sibling.rfilename !== 'string' || names.has(sibling.rfilename)) {
      throw new Error('配布元のファイル一覧が不正です。')
    }
    names.add(sibling.rfilename)
    const digest = hubDigest(sibling)
    if (digest) digests.set(sibling.rfilename, digest)
  }
  return {
    digests,
    revision: data.sha,
    license: typeof data.cardData?.license === 'string' ? data.cardData.license : undefined,
    sizes: new Map(data.siblings.map(({ rfilename, size }) => [rfilename, size])),
  }
}

export async function validFile(file: File | undefined, path: string, expected: number, digest?: CacheDigest, signal?: AbortSignal) {
  if (!file || file.size !== expected) return false
  if (digest && !await matchesDigest(file, digest, signal)) return false
  if (!path.endsWith('.json')) return true
  try {
    const value = JSON.parse(await file.text())
    return value !== null && typeof value === 'object' && !Array.isArray(value)
  } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  }
}

function writeAt(writer: FileSystemSyncAccessHandle, bytes: Uint8Array<ArrayBuffer>, at: number) {
  if (writer.write(bytes, { at }) !== bytes.byteLength) throw new Error('モデルファイルの書き込みが途切れました。')
}

export type CachePhase = 'scan' | 'network' | 'hash' | 'write'
export type ReportCachePhase = (phase: CachePhase) => void

async function receive(
  revision: string, path: string, expected: number, partial: FileSystemFileHandle,
  offset: number, signal: AbortSignal, report: (loaded: number, total?: number, resumeAt?: number) => void,
  phase?: ReportCachePhase,
) {
  const request = (start: number) => fetch(modelUrl(revision, path), {
    signal, cache: 'no-store', redirect: 'follow', headers: start ? { Range: `bytes=${start}-` } : undefined,
  })
  const checkpoint = offset
  phase?.('network')
  let response = await request(offset)
  try {
    // A missing header may be a CORS filter. A 416 may reject an otherwise
    // valid local checkpoint. Neither response can contribute bytes.
    if (offset > 0 && (response.status === 416 ||
        (response.status === 206 && !response.headers.has('content-range')))) {
      await response.body?.cancel().catch(() => {})
      response = await request(0)
      offset = 0
    }
    if (response.url && new URL(response.url).protocol !== 'https:') {
      throw new Error(`${path}: 配布先のリダイレクトが HTTPS ではありません。`)
    }
    const range = response.headers.get('content-range')
    if (response.status === 206 && offset > 0) {
      const encoding = response.headers.get('content-encoding')
      const length = response.headers.get('content-length')
      if (range !== `bytes ${offset}-${expected - 1}/${expected}` ||
          (encoding && encoding !== 'identity') || (length !== null && length !== String(expected - offset))) {
        throw new Error(`${path}: Content-Range または応答サイズが一致しません。`)
      }
    } else if (response.status === 200 && range === null) {
      offset = 0
    } else {
      throw new Error(`${path} の取得に失敗しました (HTTP ${response.status})。`)
    }
    if (!response.body) throw new Error(`${path}: 応答本文がありません。`)

    const reader = response.body.getReader()
    try {
      phase?.('write')
      const writer = await partial.createSyncAccessHandle()
      try {
        signal.throwIfAborted()
        if (checkpoint === 0) {
          writer.truncate(0)
          writer.flush()
        } else if (writer.getSize() !== checkpoint) {
          throw new Error(`${path}: 再開位置が変更されました。`)
        }
        let loaded = offset
        let lastReport = performance.now()
        let finalByte: number | undefined
        report(loaded, expected, offset)
        while (true) {
          phase?.('network')
          const chunk = await reader.read()
          signal.throwIfAborted()
          if (chunk.done) break
          if (!chunk.value.byteLength) continue
          phase?.('write')
          const end = loaded + chunk.value.byteLength
          if (end > expected) {
            writer.truncate(checkpoint)
            writer.flush()
            throw new Error(`${path}: 取得サイズが配布サイズを超えています。`)
          }
          // Keep the file shorter than expected until EOF validates the response.
          const isLast = end === expected
          const prefixLength = Math.max(0, Math.min(checkpoint - loaded, chunk.value.byteLength))
          if (prefixLength) {
            const prefix = new Uint8Array(prefixLength)
            if (writer.read(prefix, { at: loaded }) !== prefixLength) {
              throw new Error(`${path}: 保存済みの途中データを読み込めませんでした。`)
            }
            const mismatch = prefix.findIndex((byte, index) => byte !== chunk.value[index])
            if (mismatch >= 0) {
              writer.truncate(loaded + mismatch)
              writer.flush()
              throw new Error(`${path}: 保存済みの途中データが配布ファイルと一致しません。再取得してください。`)
            }
          }
          const bytes = chunk.value.subarray(prefixLength, chunk.value.byteLength - Number(isLast))
          if (bytes.byteLength) {
            writeAt(writer, bytes, loaded + prefixLength)
            writer.flush()
          }
          loaded = end
          if (isLast) finalByte = chunk.value[chunk.value.byteLength - 1]
          if (!isLast && performance.now() - lastReport > 200) {
            report(loaded, expected, offset)
            lastReport = performance.now()
          }
        }
        if (loaded !== expected || finalByte === undefined) throw new Error(`${path}: 取得サイズが一致しません。`)
        phase?.('write')
        writeAt(writer, Uint8Array.of(finalByte), expected - 1)
        writer.flush()
      } finally {
        writer.close()
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  } finally {
    if (response.body && !response.body.locked) await response.body.cancel().catch(() => {})
  }
}

export async function downloadFile(
  revision: string,
  path: string,
  expected: number | undefined,
  signal: AbortSignal,
  report: (loaded: number, total?: number, resumeAt?: number) => void,
  digest?: CacheDigest,
  phase?: ReportCachePhase,
) {
  signal.throwIfAborted()
  if (expected === undefined || !Number.isSafeInteger(expected) || expected <= 0) {
    throw new Error(`${path}: 配布サイズを確認できませんでした。`)
  }
  phase?.('hash')
  const name = filename(revision, path)
  if (await validFile(await cachedFile(revision, path), path, expected, digest, signal)) return expected

  phase?.('write')
  const folder = await directory(true)
  // The prefix keeps partial files out of the legacy cache and manifest inventory.
  const partialName = partialFilename(revision, path)
  const partial = await folder.getFileHandle(partialName, { create: true })
  let file = await partial.getFile()
  phase?.('hash')
  if (!await validFile(file, path, expected, digest, signal)) {
    await receive(revision, path, expected, partial, file.size < expected ? file.size : 0, signal, report, phase)
    phase?.('hash')
    file = await partial.getFile()
    if (!await validFile(file, path, expected, digest, signal)) throw new Error(`${path}: 保存したモデルファイルが不正です（公式ハッシュまたは JSON の検証失敗）。`)
  }

  signal.throwIfAborted()
  // Use the directory-and-name overload exposed by WebKit and Chromium.
  const movable = partial as FileSystemFileHandle & { move?: (destination: FileSystemDirectoryHandle, name: string) => Promise<void> }
  const existing = await cachedFile(revision, path)
  if (await validFile(existing, path, expected, digest, signal)) return expected
  phase?.('write')
  signal.throwIfAborted()
  let moved = false
  if (!existing && typeof movable.move === 'function') {
    try {
      await movable.move(folder, name)
      moved = true
    } catch (error) {
      if (!(error instanceof TypeError || (error instanceof DOMException && error.name === 'NotSupportedError'))) throw error
    }
  }
  if (!moved) {
    const destination = await folder.getFileHandle(name, { create: true })
    const writer = await destination.createWritable()
    try {
      const chunkSize = 1024 * 1024
      for (let at = 0; at < file.size; at += chunkSize) {
        signal.throwIfAborted()
        await writer.write(await file.slice(at, at + chunkSize).arrayBuffer())
      }
      signal.throwIfAborted()
      await writer.close()
    } catch (error) {
      await writer.abort().catch(() => {})
      throw error
    }
    await folder.removeEntry(partialName)
  }
  report(expected, expected)
  return expected
}

/** Read-only inventory for the pinned revision; never writes a manifest. */
export async function inventoryCachedRevision(revision: string): Promise<Manifest | null> {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('不正なリビジョン')
  const files: Record<string, number> = Object.create(null)
  try {
    const folder = await directory()
    for await (const [name, handle] of folder.entries()) {
      if (handle.kind !== 'file' || !name.startsWith(revision + '-')) continue
      const path = name.slice(41).replace('~', '/')
      if (!safePath.test(path)) continue
      const size = (await (handle as FileSystemFileHandle).getFile()).size
      if (Number.isSafeInteger(size) && size > 0) files[path] = size
    }
  } catch (error) {
    if (!isMissing(error)) throw error
  }
  return Object.keys(files).length ? { revision, files } : null
}

/** Enumerate metadata only; no model bytes are loaded or changed. */
export async function listCachedRevisions() {
  const revisions = new Set<string>()
  try {
    const folder = await directory()
    for await (const [name, handle] of folder.entries()) {
      const match = /^([a-f0-9]{40})-/.exec(name)
      if (match && handle.kind === 'file') revisions.add(match[1])
    }
  } catch (error) {
    if (!isMissing(error)) throw error
  }
  return [...revisions].sort()
}

/** Inventory the entire model-cache folder, including legacy and partial names. */
export async function inventoryCacheFiles(signal?: AbortSignal) {
  const files: { name: string; size: number }[] = []
  async function visit(folder: FileSystemDirectoryHandle, prefix: string) {
    for await (const [name, handle] of folder.entries()) {
      signal?.throwIfAborted()
      if (handle.kind === 'directory') await visit(handle as FileSystemDirectoryHandle, prefix + name + '/')
      else files.push({ name: prefix + name, size: (await (handle as FileSystemFileHandle).getFile()).size })
    }
  }
  const folder = await directory().catch(error => {
    if (!isMissing(error)) throw error
  })
  if (folder) await visit(folder, '')
  signal?.throwIfAborted()
  return files.sort((left, right) => left.name.localeCompare(right.name))
}
