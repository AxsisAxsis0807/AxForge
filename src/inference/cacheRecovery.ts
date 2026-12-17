import { cachedFile, cacheFilename, discoverRevision, downloadFile, inventoryCacheFiles, partialFilename, readManifest, validFile, writeManifest, type CachePhase, type ReportCachePhase } from './storage'
import type { CacheDigest } from './cacheIntegrity'
import type { Manifest } from './protocol'

export type CacheEntry = { path: string; saved: number; partial: number; expected?: number; verified: boolean; integrity: 'unknown' | 'verified' | 'mismatch' }
export type CacheInventory = { storageOnly?: boolean; revision: string; files: CacheEntry[]; manifest: 'missing' | 'invalid' | 'other' | 'present' | 'inconsistent' }
export type CacheTransfer = { path: string; loaded: number; total: number; resumeAt: number; completed: number; required: number }
export type RecoveryAction = 'local' | 'inspect' | 'repair'
export type RecoveryRequest = { action: RecoveryAction; waitForRelease?: boolean; previousFiles?: Pick<CacheEntry, 'path' | 'expected'>[] }
export type RecoveryUpdate =
  | { type: 'heartbeat'; phase: CachePhase }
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

async function inventory(
  revision: string, paths: string[], signal: AbortSignal,
  sizes?: Map<string, number | undefined>, digests?: Map<string, CacheDigest>,
  checked: CacheEntry[] = [], checkContent = true, phase?: ReportCachePhase,
): Promise<CacheInventory> {
  phase?.('scan')
  const stored = new Map((await inventoryCacheFiles(signal)).map(({name, size}) => [name, size]))
  const manifest = await readManifest()
  const previous = new Map(checked.map(entry => [entry.path, entry]))
  const files: CacheEntry[] = []
  for (const path of paths) {
    signal.throwIfAborted()
    const expected = knownSize(sizes?.get(path))
    const saved = stored.get(cacheFilename(revision, path)) ?? 0
    const partial = stored.get(partialFilename(revision, path)) ?? 0
    const digest = digests?.get(path)
    const prior = previous.get(path)
    const canCheck = checkContent || prior?.verified === true
    if (canCheck && expected !== undefined && saved === expected) phase?.('hash')
    const verified = canCheck && expected !== undefined && saved === expected &&
      (prior?.verified === true || await validFile(await cachedFile(revision, path), path, expected, digest, signal))
    const integrity = canCheck && digest && saved === expected ? (verified ? 'verified' : 'mismatch') : 'unknown'
    files.push({ path, expected, saved, partial, verified, integrity })
  }
  let status: CacheInventory['manifest'] = 'present'
  if (!manifest) status = stored.has('manifest.json') ? 'invalid' : 'missing'
  else if (manifest.revision !== revision) status = 'other'
  else if (Object.entries(manifest.files).some(([path, size]) => stored.get(cacheFilename(revision, path)) !== size) ||
      files.some(entry => !Object.hasOwn(manifest.files, entry.path) || entry.integrity === 'mismatch' ||
        (entry.expected !== undefined && manifest.files[entry.path] !== entry.expected))) status = 'inconsistent'
  signal.throwIfAborted()
  return { revision, files, manifest: status, storageOnly: !checkContent }
}

export async function recoverCache(action: RecoveryAction, signal: AbortSignal, report: Report, planFiles?: Planner, phase?: ReportCachePhase, previousFiles?: RecoveryRequest['previousFiles']) {
  const { plan, pinnedCacheFiles } = await import('./threeStage/recipe')
  const { revision } = plan
  let paths = previousFiles ? [...new Set([...pinnedCacheFiles, ...previousFiles.map(entry => entry.path)])] : pinnedCacheFiles
  let sizes = previousFiles ? new Map(previousFiles.map(entry => [entry.path, entry.expected])) : undefined
  let digests: Map<string, CacheDigest> | undefined
  let checked: CacheEntry[] = []
  const scan = async () => {
    const value = await inventory(revision, paths, signal, sizes, digests, checked, action !== 'local', phase)
    report({ type: 'inventory', value })
    return value
  }
  await scan()
  if (action === 'local') return
  phase?.('network')
  const metadata = await discoverRevision(signal, revision)
  sizes = metadata.sizes
  digests = metadata.digests
  const initial = await scan()
  checked = initial.files
  if (action === 'inspect') return
  const requiredSize = (path: string) => {
    const size = knownSize(sizes?.get(path))
    if (size === undefined) throw new Error(`${path}: 固定リビジョンの公式サイズが未確認です。`)
    return size
  }
  paths.forEach(requiredSize)
  const files: Record<string, number> = Object.create(null)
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
      const resumeAt = entry.partial < total ? entry.partial : 0
      report({ type: 'transfer', value: { path, loaded: resumeAt, total, resumeAt, completed, required } })
      files[path] = await downloadFile(revision, path, total, signal, (loaded, _, position) => {
        report({ type: 'transfer', value: { path, loaded, total, resumeAt: position ?? resumeAt, completed, required } })
      }, digests?.get(path), phase)
      completed += files[path]
      entry.verified = true
      entry.integrity = digests?.has(path) ? 'verified' : 'unknown'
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
      }, digests.get(config.path), phase)
      config.verified = true
    }
    paths = [...new Set([...paths, ...await planFiles(revision, sizes)])]
  }
  const snapshot = await scan()
  checked = snapshot.files
  await fetchFiles(snapshot)
  const manifest = { revision, files, license: metadata.license,
    digests: Object.fromEntries([...digests].filter(([path]) => Object.hasOwn(files, path))) }
  phase?.('write')
  await writeManifest(manifest, signal)
  await scan()
  return manifest
}
