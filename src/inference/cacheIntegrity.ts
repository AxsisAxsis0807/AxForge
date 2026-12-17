import { sha1 } from '@noble/hashes/legacy.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

export type CacheDigest = { kind: 'git-blob-sha1' | 'lfs-sha256'; hex: string }

export function isCacheDigest(value: unknown): value is CacheDigest {
  if (!value || typeof value !== 'object') return false
  const { kind, hex } = value as Partial<CacheDigest>
  return typeof hex === 'string' && (kind === 'git-blob-sha1' ? /^[a-f0-9]{40}$/.test(hex) :
    kind === 'lfs-sha256' && /^[a-f0-9]{64}$/.test(hex))
}

export function hubDigest(entry: { blobId?: unknown; lfs?: { sha256?: unknown } | null }) {
  // For LFS, blobId identifies the Git pointer, not the downloaded payload.
  const digest = entry.lfs != null ? { kind: 'lfs-sha256', hex: entry.lfs.sha256 } :
    { kind: 'git-blob-sha1', hex: entry.blobId }
  return isCacheDigest(digest) ? digest : undefined
}

export async function matchesDigest(file: Blob, expected: CacheDigest, signal?: AbortSignal, progress?: () => void) {
  const hash = expected.kind === 'git-blob-sha1' ? sha1.create() : sha256.create()
  if (expected.kind === 'git-blob-sha1') hash.update(new TextEncoder().encode('blob ' + file.size + '\0'))
  const chunkSize = 1024 * 1024
  let lastProgress = performance.now()
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    signal?.throwIfAborted()
    hash.update(new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer()))
    if (progress && performance.now() - lastProgress >= 1000) {
      progress()
      lastProgress = performance.now()
    }
  }
  signal?.throwIfAborted()
  return bytesToHex(hash.digest()) === expected.hex
}
