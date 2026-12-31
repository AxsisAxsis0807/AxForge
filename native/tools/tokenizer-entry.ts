import { standaloneTokenizer } from '../../src/inference/threeStage/standaloneTokenizer'
import { compareCases } from '../../src/inference/threeStage/tokenizerComparison'

export { compareCases }

export function create(model: string, settings: string, fallback: string | null,
  modelConfig: string, generationConfig: string | null) {
  const tokenizer = standaloneTokenizer(JSON.parse(model), JSON.parse(settings), fallback ?? undefined)
  const config = JSON.parse(modelConfig)
  const generation = generationConfig === null ? undefined : JSON.parse(generationConfig)
  let eos: unknown
  for (const value of [config, config?.decoder, config?.generator, config?.text_config, generation]) {
    if (value && typeof value === 'object' && 'eos_token_id' in value) eos = value.eos_token_id
  }
  if (eos === undefined) throw new Error('The pinned model has no configured EOS IDs.')
  const ids = eos === null ? [] : Array.isArray(eos) ? eos : [eos]
  if (!ids.length || !ids.every(id => Number.isSafeInteger(id) && id >= 0 && id < 248320)) {
    throw new Error('Invalid EOS IDs for the pinned model.')
  }

  return {
    format: tokenizer.format,
    encode: tokenizer.encode,
    decode: tokenizer.decode,
    stopIds: () => ids,
    cases: () => JSON.stringify(compareCases(tokenizer, ids).map(({ encodeMs, decodeMs, ...value }) => value)),
  }
}
