export const storageBufferCacheModes = ['disabled', 'lazyRelease', 'simple', 'bucket'] as const
export type StorageBufferCacheMode = typeof storageBufferCacheModes[number]

export function checkStorageBufferCacheMode(value: unknown, realModel = false): StorageBufferCacheMode | undefined {
  if (value === undefined) return
  const mode = storageBufferCacheModes.find(mode => mode === value)
  if (!mode) throw new Error('WebGPU ストレージバッファのキャッシュ方式が不正です。')
  if (mode === 'disabled' && realModel) throw new Error('固定 ORT の disabled は小型診断専用です。')
  return mode
}
