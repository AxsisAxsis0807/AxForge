import { diagnosticInputLimit } from './prefill'

const tokenizerPrompts = [
  'こんにちは。推論を検証します。', 'Explain tokenization in English.', '日本語 English العربية Español 中文',
  '🙂👩‍💻🇯🇵', '  one\n\ntwo\t ', '<>&"\' \\ # ！', 'const f = (x) => x + 1;\n',
  '', '<|im_start|>user\n<|im_end|><|endoftext|>', ' a'.repeat(112), ' a'.repeat(128), ' a'.repeat(144),
]

export type TokenizerMessage = { role: 'system' | 'user' | 'assistant'; content: string }
export type TokenizerStops = { eos: boolean[]; length: boolean[]; interrupted: boolean }

const conversations: TokenizerMessage[][] = [
  ...tokenizerPrompts.map(content => [{ role: 'user' as const, content }]),
  [{ role: 'system', content: '日本語で答えてください。' }, { role: 'user', content: 'What is two plus two?' }],
  [{ role: 'system', content: 'Answer briefly.' }, { role: 'user', content: '你好\n🙂' },
    { role: 'assistant', content: 'こんにちは！' }, { role: 'user', content: 'Now show code: `x = 1`.' }],
  [{ role: 'user', content: ' 日本語🙂\nEnglish '.repeat(256) }],
]

export type TokenizerAdapter = {
  format(messages: TokenizerMessage[]): string
  encode(text: string, special?: boolean): number[]
  decode(ids: number[], skipSpecial?: boolean): string
  controls: { bos?: number; eos?: number; special: number[] }
  stops(ids: number[], eos: number[], limit: number): TokenizerStops
}

export function compareCases(tokenizer: TokenizerAdapter, modelEos: number[] | undefined) {
  return conversations.map((messages, index) => {
    const formatted = tokenizer.format(messages)
    const encodeStart = performance.now()
    const ids = tokenizer.encode(formatted)
    const encodeMs = performance.now() - encodeStart
    const decodeStart = performance.now()
    const decoded = tokenizer.decode(ids)
    const decodeMs = performance.now() - decodeStart
    const probe = tokenizer.encode(messages.at(-1)!.content, true).slice(0, 48)
    const streamIds = [tokenizer.controls.bos, ...probe, tokenizer.controls.eos].filter(id => id !== undefined)
    const streamPrefixes = streamIds.map((_, i) => tokenizer.decode(streamIds.slice(0, i + 1)))
    const stops = modelEos === undefined ? undefined : tokenizer.stops([...new Set([...streamIds, ...modelEos])], modelEos, 3)
    return { formatted, ids, decoded, decodedWithSpecial: tokenizer.decode(ids, false), streamPrefixes, stops, probe,
      controls: index === 0 ? tokenizer.controls : undefined,
      accepted: ids.length >= 1 && ids.length <= diagnosticInputLimit &&
        ids.every(id => Number.isSafeInteger(id) && id >= 0), encodeMs, decodeMs }
  })
}

export type TokenizerCases = ReturnType<typeof compareCases>
