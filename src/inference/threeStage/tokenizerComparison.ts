import { diagnosticInputLimit } from './prefill'

export const tokenizerPrompts = [
  'こんにちは。推論を検証します。', 'Explain tokenization in English.', '日本語 English العربية Español 中文',
  '🙂👩‍💻🇯🇵', '  one\n\ntwo\t ', '<>&"\' \\ # ！', 'const f = (x) => x + 1;\n',
  '', '<|im_start|>user\n<|im_end|><|endoftext|>', ' a'.repeat(112), ' a'.repeat(128), ' a'.repeat(144),
]

export type TokenizerAdapter = {
  format(prompt: string): string
  encode(formatted: string): number[]
  decode(ids: number[]): string
}

export function compareCases(tokenizer: TokenizerAdapter) {
  return tokenizerPrompts.map(prompt => {
    const formatted = tokenizer.format(prompt)
    const encodeStart = performance.now()
    const ids = tokenizer.encode(formatted)
    const encodeMs = performance.now() - encodeStart
    const decodeStart = performance.now()
    const decoded = tokenizer.decode(ids)
    return { formatted, ids, decoded, accepted: ids.length >= 1 && ids.length <= diagnosticInputLimit &&
      ids.every(id => Number.isSafeInteger(id) && id >= 0), encodeMs, decodeMs: performance.now() - decodeStart }
  })
}

export type TokenizerCases = ReturnType<typeof compareCases>
