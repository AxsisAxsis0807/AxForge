import type { TensorSpec } from './recipe'
import { validatePacket, type Packets } from './tensors'

import { iframeVersion } from './buildIdentity'
export { iframeVersion }
export const stageIds = [1, 2, 3] as const
export type StageId = typeof stageIds[number]
export type Envelope = {
  version: typeof iframeVersion
  stage: StageId
  requestId: number
  runId: number
}
export type RequestKind = 'connect' | 'init' | 'run' | 'ping' | 'release' | 'real'
export type ReplyKind = 'connected' | 'ready' | 'result' | 'pong' | 'error' | 'real-result'

export function isEnvelope(value: unknown): value is Envelope & Record<string, unknown> {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  return entry.version === iframeVersion && stageIds.some(stage => stage === entry.stage) &&
    typeof entry.requestId === 'number' && Number.isSafeInteger(entry.requestId) && entry.requestId > 0 &&
    typeof entry.runId === 'number' && Number.isSafeInteger(entry.runId) && entry.runId >= 0
}

export function checkedPackets(value: unknown, specs: TensorSpec[]): Packets {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== specs.length) {
    throw new Error('テンソルの個数が不正です。')
  }
  const packets = value as Packets
  for (const spec of specs) {
    if (!Object.hasOwn(packets, spec.name)) throw new Error('テンソルがありません。')
    validatePacket(packets[spec.name], spec)
  }
  return packets
}

export function stageUrl(value: string): URL {
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password) {
    throw new Error('ステージ URL は HTTPS またはローカル HTTP を指定してください。')
  }
  return url
}
