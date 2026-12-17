import { cachedFile, cacheFilename, discoverRevision, downloadFile, inventoryCacheFiles, partialFilename, readManifest, validFile, writeManifest } from './storage'
import type { Manifest } from './protocol'

export type CacheEntry = { path: string; saved: number; partial: number; expected?: number; verified: boolean }
export type CacheInventory = { revision: string; files: CacheEntry[]; manifest: 'missing' | 'invalid' | 'other' | 'present' }
export type CacheTransfer = { path: string; loaded: number; total: number; resumeAt: number; completed: number; required: number }
export type RecoveryAction = 'local' | 'inspect' | 'repair'
export type RecoveryUpdate =
  | { type: 'inventory'; value: CacheInventory }
  | { type: 'transfer'; value: CacheTransfer }
  | { type: 'done'; manifest?: Manifest }
  | { type: 'stopped' }
  | { type: 'error'; detail: string }

type Report = (update: RecoveryUpdate) => void
type Planner = (revision: string, sizes: Map<string, number | undefined>) => Promise<string[]>

function knownSize(size: number | undefined) {
  return size !== undefined && Number.isSafeInteger(size) && size > 0 ? size : undefined
}

async function inventory(revision: string, paths: string[], sizes?: Map<string, number | undefined>): Promise<CacheInventory> {
  const stored = new Map((await inventoryCacheFiles()).map(({name, size}) => [name, size]))
  const manifest = await readManifest()
  const files = await Promise.all(paths.map(async path => {
    const expected = knownSize(sizes?.get(path))
    const saved = stored.get(cacheFilename(revision, path)) ?? 0
    const partial = stored.get(partialFilename(revision, path)) ?? 0
    const verified = expected !== undefined && saved === expected && await validFile(await cachedFile(revision, path), path, expected)
    return { path, expected, saved, partial, verified }
  }))
  return { revision, files, manifest: !manifest ? (stored.has('manifest.json') ? 'invalid' : 'missing') : manifest.revision === revision ? 'present' : 'other' }
}

export async function recoverCache(action: RecoveryAction, signal: AbortSignal, report: Report, planFiles?: Planner) {
  const { plan, pinnedCacheFiles } = await import('./threeStage/recipe')
  const { revision } = plan
  let paths = pinnedCacheFiles
  let sizes: Map<string, number | undefined> | undefined
  const scan = async () => {
    const value = await inventory(revision, paths, sizes)
    report({ type: 'inventory', value })
    return value
  }
  await scan()
  if (action === 'local') return
  try {
    const metadata = await discoverRevision(signal, revision)
    sizes = metadata.sizes
    const initial = await scan()
    if (action === 'inspect') return
    const requiredSize = (path: string) => {
      const size = knownSize(sizes?.get(path))
      if (size === undefined) throw new Error(`${path}: 固定リビジョンの公式サイズが未確認です。`)
      return size
    }
    paths.forEach(requiredSize)
    const files: Record<string, number> = {}
    const fetchFiles = async (snapshot: CacheInventory) => {
      const required = snapshot.files.reduce((sum, entry) => sum + requiredSize(entry.path), 0)
      let completed = snapshot.files.reduce((sum, entry) => sum + (entry.verified ? requiredSize(entry.path) : 0), 0)
      for (const entry of snapshot.files) {
        signal.throwIfAborted()
        const { path } = entry
        const total = requiredSize(path)
        if (entry.verified) {
          files[path] = total
          continue
        }
        if (files[path]) continue
        const resumeAt = entry.partial < total ? entry.partial : 0
        report({ type: 'transfer', value: { path, loaded: resumeAt, total, resumeAt, completed, required } })
        files[path] = await downloadFile(revision, path, total, signal, (loaded, _, position) => {
          report({ type: 'transfer', value: { path, loaded, total, resumeAt: position ?? resumeAt, completed, required } })
        })
        completed += files[path]
        entry.verified = true
        entry.saved = files[path]
        entry.partial = 0
        report({ type: 'inventory', value: snapshot })
      }
    }
    // The existing model planner reads the committed config when discovering its extra files.
    if (planFiles) {
      const config = initial.files.find(entry => entry.path === 'config.json')!
      const total = requiredSize(config.path)
      const required = initial.files.reduce((sum, entry) => sum + requiredSize(entry.path), 0)
      const completed = initial.files.reduce((sum, entry) => sum + (entry.verified ? requiredSize(entry.path) : 0), 0)
      if (!config.verified) {
        await downloadFile(revision, config.path, total, signal, (loaded, _, resumeAt) => {
          report({ type: 'transfer', value: { path: config.path, loaded, total, resumeAt: resumeAt ?? 0, completed, required } })
        })
      }
      paths = [...new Set([...paths, ...await planFiles(revision, sizes)])]
    }
    await fetchFiles(await scan())
    const manifest = { revision, files, license: metadata.license }
    await writeManifest(manifest, signal)
    await scan()
    return manifest
  } catch (error) {
    await scan().catch(() => {})
    throw error
  }
}
