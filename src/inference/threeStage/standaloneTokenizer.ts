import { Tokenizer } from '@huggingface/tokenizers'
import { Template } from '@huggingface/jinja'
import type { TokenizerAdapter } from './tokenizerComparison'

export function standaloneTokenizer(model: object, config: Record<string, unknown>, fallback?: string): TokenizerAdapter {
  let source = config.chat_template
  if (Array.isArray(source)) {
    const templates = new Map<string, string>()
    for (const { name, template } of source) {
      if (typeof name !== 'string' || typeof template !== 'string') throw new Error('チャットテンプレート一覧が不正です。')
      templates.set(name, template)
    }
    source = { default: templates.get('default') }
  }
  if (source && typeof source === 'object') source = Object.hasOwn(source, 'default') ?
    (source as Record<string, unknown>).default : undefined
  if (config.chat_template && !source) throw new Error('既定のチャットテンプレートがありません。')
  if (!source) source = fallback
  if (typeof source !== 'string' || !source) throw new Error('配布版にチャットテンプレートがありません。')
  const special: Record<string, string> = Object.create(null)
  for (const key of ['bos_token', 'eos_token', 'unk_token', 'sep_token', 'pad_token', 'cls_token', 'mask_token']) {
    const value = config[key]
    if (!value) continue
    if (typeof value === 'string') special[key] = value
    else if (typeof value === 'object' && '__type' in value && value.__type === 'AddedToken' &&
      'content' in value && typeof value.content === 'string') special[key] = value.content
    else throw new Error('特殊トークンの形式が不正です: ' + key)
  }
  const tokenizer = new Tokenizer(model, config)
  const template = new Template(source)
  return {
    format: prompt => template.render({ messages: [{ role: 'user', content: prompt }], tools: null, documents: null,
      ...special, add_generation_prompt: true, enable_thinking: false }),
    encode: text => tokenizer.encode(text, { add_special_tokens: false }).ids,
    decode: ids => tokenizer.decode(ids, { skip_special_tokens: true, clean_up_tokenization_spaces: null }),
  }
}
