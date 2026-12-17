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
    if (!/^[a-f0-9]{40}$/.test(manifest.revision)) return null
    return manifest
  } catch (error) {
    if (isMissing(error) || error instanceof SyntaxError) return null
    throw error
  }
}

export async function verifyManifest(
  manifest: Manifest,
  progress: (path: string, checked: number, total: number, milliseconds?: number) => void,
) {
  const folder = await directory()
  const entries = Object.entries(manifest.files)
  let checked = 0
  for (const [path, size] of entries) {
    progress(path, checked, entries.length)
    const started = performance.now()
    const handle = await folder.getFileHandle(filename(manifest.revision, path)).catch((error) => {
      if (isMissing(error)) throw new Error(`${path}: ファイルがありません。キャッシュを検査・修復してください。`, { cause: error })
      throw error
    })
    if (!Number.isSafeInteger(size) || size <= 0 || (await handle.getFile()).size !== size) {
      throw new Error(`${path}: キャッシュのファイルサイズが一致しません。キャッシュを検査・修復してください。`)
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

export async function writeManifest(manifest: Manifest) {
  const handle = await (await directory(true)).getFileHandle(manifestName, { create: true })
  const writer = await handle.createSyncAccessHandle()
  try {
    const data = new TextEncoder().encode(JSON.stringify(manifest))
    writer.truncate(0)
    if (writer.write(data, { at: 0 }) !== data.byteLength) throw new Error('キャッシュ情報を書き込めませんでした。')
    writer.flush()
  } finally {
    writer.close()
  }
}

export async function discoverRevision(signal: AbortSignal, revision?: string) {
  const response = await fetch(`${hub}/api/models/${modelId}${revision ? `/revision/${revision}` : ''}?blobs=true`, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`Hugging Face のモデル情報を取得できませんでした (HTTP ${response.status})。`)
  const data = await response.json() as {
    sha?: string
    cardData?: { license?: unknown }
    siblings?: { rfilename: string; size?: number }[]
  }
  if ((revision && data.sha !== revision) || !data.sha || !/^[a-f0-9]{40}$/.test(data.sha) || !Array.isArray(data.siblings)) {
    throw new Error('配布元のリビジョンまたはファイル一覧を確認できませんでした。')
  }
  return {
    revision: data.sha,
    license: typeof data.cardData?.license === 'string' ? data.cardData.license : undefined,
    sizes: new Map(data.siblings.map(({ rfilename, size }) => [rfilename, size])),
  }
}

export async function downloadFile(
  revision: string,
  path: string,
  expected: number | undefined,
  signal: AbortSignal,
  report: (loaded: number, total?: number) => void,
) {
  signal.throwIfAborted()
  const existing = await cachedFile(revision, path)
  if (existing?.size && expected === undefined) {
    throw new Error(`${path}: 配布サイズを確認できないため、取得済みファイルを保持しました。`)
  }
  if (expected && existing?.size === expected) {
    if (!path.endsWith('.json')) return expected
    try {
      const value = JSON.parse(await existing.text())
      if (value && typeof value === 'object' && !Array.isArray(value)) return expected
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
  }

  const response = await fetch(modelUrl(revision, path), { signal, cache: 'no-store' })
  if (!response.ok || !response.body) throw new Error(`${path} の取得に失敗しました (HTTP ${response.status})。`)
  const total = expected
  const folder = await directory(true)
  const name = filename(revision, path)
  const handle = await folder.getFileHandle(name, { create: true })
  const writer = await handle.createSyncAccessHandle()
  const reader = response.body.getReader()
  let loaded = 0
  let lastReport = 0
  try {
    writer.truncate(0)
    report(0, total)
    while (true) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      if (chunk.done) break
      if (writer.write(chunk.value, { at: loaded }) !== chunk.value.byteLength) {
        throw new Error(`${path} の保存中に書き込みが途切れました。`)
      }
      loaded += chunk.value.byteLength
      if (performance.now() - lastReport > 200) {
        report(loaded, total)
        lastReport = performance.now()
      }
    }
    signal.throwIfAborted()
    if (!loaded || (total && loaded !== total)) throw new Error(`${path} の取得サイズが一致しません。`)
    writer.flush()
    report(loaded, total)
    return loaded
  } catch (error) {
    writer.truncate(0)
    throw error
  } finally {
    writer.close()
    await reader.cancel().catch(() => {})
  }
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
