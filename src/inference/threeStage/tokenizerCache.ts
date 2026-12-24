import { cachedFile } from '../storage'
import { matchesDigest } from '../cacheIntegrity'
import type { Manifest } from '../protocol'

export async function verifiedTokenizerFile(manifest: Manifest, path: string) {
  const file = await cachedFile(manifest.revision, path)
  const digest = manifest.digests?.[path]
  if (!file?.size || file.size !== manifest.files[path] || !digest || !await matchesDigest(file, digest)) {
    throw new Error('固定キャッシュの Tokenizer ファイルを照合できません: ' + path)
  }
  return file
}

export async function tokenizerStopIds(manifest: Manifest) {
  const readConfig = async (path: string) => {
    if (!Object.hasOwn(manifest.files, path)) {
      if (await cachedFile(manifest.revision, path)) throw new Error('生成設定がマニフェストにありません: ' + path)
      return undefined
    }
    if (manifest.files[path] > 1024 * 1024) throw new Error('生成設定のサイズ上限を超えています: ' + path)
    return JSON.parse(await (await verifiedTokenizerFile(manifest, path)).text()) as Record<string, unknown>
  }
  const config = await readConfig('config.json')
  const generation = await readConfig('generation_config.json')
  let eos: unknown
  // Match the pinned Transformers.js precedence without loading a model.
  for (const value of [config, config?.decoder, config?.generator, config?.text_config, generation]) {
    if (value && typeof value === 'object' && 'eos_token_id' in value) eos = value.eos_token_id
  }
  if (eos === undefined) return undefined
  const ids = eos === null ? [] : Array.isArray(eos) ? eos : [eos]
  if (!ids.every(id => Number.isSafeInteger(id) && id >= 0)) throw new Error('生成設定の EOS ID が不正です。')
  return ids as number[]
}
