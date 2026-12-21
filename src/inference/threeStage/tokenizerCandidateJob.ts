import { cachedFile, readManifest } from '../storage'
import { matchesDigest } from '../cacheIntegrity'
import { MemoryBudget, type WorkerBudget } from './memoryBudget'
import { buildIdentity } from './buildIdentity'
import type { Reporter } from './protocol'
import { compareCases } from './tokenizerComparison'

export { buildIdentity } from './buildIdentity'

export async function run(governor: WorkerBudget, report: Reporter) {
  const manifest = await readManifest()
  if (!manifest || manifest.revision !== buildIdentity.revision) throw new Error('固定リビジョンのキャッシュを検証してください。')
  const saved = manifest
  const budget = new MemoryBudget(governor.limit, report, governor.reserve)
  const paths = ['tokenizer.json', 'tokenizer_config.json', 'chat_template.jinja']
  const fileBytes = paths.reduce((total, path) => total + (saved.files[path] ?? 0), 0)
  budget.check('トークナイザー JSON 読込', { filePayloadEstimate: fileBytes, decodedTextEstimate: 2 * fileBytes,
    digestScratchEstimate: 1024 * 1024 }, '比較 Worker')
  const fileReads: Record<string, number> = {}
  async function read(path: string) {
    const file = await cachedFile(saved.revision, path)
    const digest = saved.digests?.[path]
    if (!file?.size || file.size !== saved.files[path] || !digest || !await matchesDigest(file, digest)) {
      throw new Error('固定キャッシュの Tokenizer ファイルを照合できません: ' + path)
    }
    fileReads[path] = file.size
    return file.text()
  }
  const { standaloneTokenizer } = await import('./standaloneTokenizer')
  const started = performance.now()
  const config = JSON.parse(await read('tokenizer_config.json'))
  const fallback = config.chat_template ? undefined : await read('chat_template.jinja')
  const tokenizer = standaloneTokenizer(JSON.parse(await read('tokenizer.json')), config, fallback)
  report('Tokenizer 独立経路計測', { initializationMs: performance.now() - started, fileReads, moduleLoads: 0,
    wasmInstancesObserved: 0, wasmCapacityBytes: 0, gpuDeviceCreations: 0, physicalMemory: '未計測' })
  return { tokenizerCases: compareCases(tokenizer) }
}
