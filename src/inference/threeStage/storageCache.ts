export const storageBufferCacheModes = ['disabled', 'lazyRelease', 'simple', 'bucket'] as const
export type StorageBufferCacheMode = typeof storageBufferCacheModes[number]

export function checkStorageBufferCacheMode(value: unknown): StorageBufferCacheMode | undefined {
  if (value === undefined) return
  const mode = storageBufferCacheModes.find(mode => mode === value)
  if (!mode) throw new Error('WebGPU ストレージバッファのキャッシュ方式が不正です。')
  return mode
}
