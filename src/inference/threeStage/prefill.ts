import { diagnosticTokenCounts } from './protocol'

export const diagnosticInputLimit = 128
export const diagnosticContextLimit = diagnosticInputLimit + Math.max(...diagnosticTokenCounts) - 1

export function checkDiagnosticContext(inputTokens: number, outputTokens: number) {
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 1 || inputTokens > diagnosticInputLimit ||
      !diagnosticTokenCounts.some(count => count === outputTokens) ||
      inputTokens + outputTokens - 1 > diagnosticContextLimit) {
    throw new Error('検証済み診断範囲（入力・生成・全コンテキスト）を超えています。')
  }
}

export type PrefillSize = 64 | 128 | 256

export function* inferenceWindows(inputTokens: number, count: number, chunkSize?: PrefillSize) {
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 1 || !Number.isSafeInteger(count) || count < 1) {
    throw new Error('入力または生成トークン数が不正です。')
  }
  if (chunkSize !== undefined && chunkSize !== 64 && chunkSize !== 128 && chunkSize !== 256) {
    throw new Error('未対応の prefill チャンクサイズです。')
  }
  const size = chunkSize ?? inputTokens
  for (let offset = 0; offset < inputTokens; offset += size) {
    const end = Math.min(inputTokens, offset + size)
    yield { past: offset, sequence: end - offset, total: end, token: 1,
      prefill: true, emitsToken: end === inputTokens }
  }
  for (let token = 2; token <= count; token++) {
    const past = inputTokens + token - 2
    yield { past, sequence: 1, total: past + 1, token, prefill: false, emitsToken: true }
  }
}
