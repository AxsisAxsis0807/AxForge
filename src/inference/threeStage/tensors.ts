import type { TensorSpec } from './recipe'

export type PacketType = 'float32' | 'float16' | 'int64' | 'int32' | 'bool'
export type Packet = { type: PacketType; dims: number[]; buffer: ArrayBuffer }
export type Packets = Record<string, Packet>
export const elementTypes: Record<number, PacketType> = { 1: 'float32', 6: 'int32', 7: 'int64', 9: 'bool', 10: 'float16' }
const bytes = { float32: 4, float16: 2, int64: 8, int32: 4, bool: 1 } as const

export function validatePacket(packet: Packet, spec?: TensorSpec) {
  if (!packet || !Object.hasOwn(bytes, packet.type) || !(packet.buffer instanceof ArrayBuffer) ||
      !Array.isArray(packet.dims) || packet.dims.some(d => !Number.isSafeInteger(d) || d < 0)) throw new Error('テンソル形式が不正です。')
  const size = packet.dims.reduce((a, b) => a * b, 1) * bytes[packet.type]
  if (!Number.isSafeInteger(size) || size !== packet.buffer.byteLength) throw new Error('テンソルのサイズが不正です。')
  if (spec && (elementTypes[spec.elem_type] !== packet.type || spec.shape.length !== packet.dims.length ||
      spec.shape.some((d, i) => typeof d === 'number' && d !== packet.dims[i]))) throw new Error(`テンソル仕様不一致: ${spec.name}`)
  return packet
}
export function int64(values: bigint[], dims: number[]): Packet {
  return validatePacket({ type: 'int64', dims, buffer: BigInt64Array.from(values).buffer })
}
export function float32(values: number[], dims: number[]): Packet {
  return validatePacket({ type: 'float32', dims, buffer: Float32Array.from(values).buffer })
}
export function zero(spec: TensorSpec, dims: number[]): Packet {
  const type = elementTypes[spec.elem_type]
  if (!type) throw new Error(`未対応テンソル型: ${spec.elem_type}`)
  const length = dims.reduce((a, b) => a * b, 1) * bytes[type]
  if (!Number.isSafeInteger(length) || length < 0 || length > 64 * 1024 * 1024) throw new Error('状態確保サイズが不正です。')
  return validatePacket({ type, dims, buffer: new ArrayBuffer(length) }, spec)
}
export function view(packet: Packet) {
  validatePacket(packet)
  switch (packet.type) {
    case 'float32': return new Float32Array(packet.buffer)
    case 'float16': return new Uint16Array(packet.buffer)
    case 'int64': return new BigInt64Array(packet.buffer)
    case 'int32': return new Int32Array(packet.buffer)
    case 'bool': return new Uint8Array(packet.buffer)
  }
}
export function transferList(packets: Packets) {
  return [...new Set(Object.values(packets).map(p => p.buffer))]
}
