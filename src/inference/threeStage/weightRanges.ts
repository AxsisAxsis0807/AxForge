export type WeightRange = { name: string; offset: number; length: number; packedOffset: number }
export const chunkLimit = 1024 * 1024
export const scratchDirectory = 'axforge-iframe-stage-temporary-v1'

type Field = { raw: Uint8Array; id: number; number?: number; bytes?: Uint8Array }
export function* fields(bytes: Uint8Array): Generator<Field> {
  let cursor = 0
  function varint() {
    let value = 0
    for (let shift = 0; shift < 70 && cursor < bytes.length; shift += 7) {
      const byte = bytes[cursor++]
      value += (byte & 127) * 2 ** shift
      if (!(byte & 128)) return value
    }
    throw new Error('ONNX protobuf の整数が不正です。')
  }
  while (cursor < bytes.length) {
    const start = cursor
    const tag = varint()
    const id = Math.floor(tag / 8)
    const wire = tag % 8
    if (!Number.isSafeInteger(tag) || id < 1) throw new Error('ONNX protobuf のタグが不正です。')
    if (wire === 0) {
      const number = varint()
      yield { id, number, raw: bytes.subarray(start, cursor) }
      continue
    }
    const length = wire === 2 ? varint() : wire === 1 ? 8 : wire === 5 ? 4 : -1
    if (!Number.isSafeInteger(length) || length < 0 || cursor + length > bytes.length) {
      throw new Error('ONNX protobuf の範囲が不正です。')
    }
    const end = cursor + length
    yield { id, bytes: wire === 2 ? bytes.subarray(cursor, end) : undefined, raw: bytes.subarray(start, end) }
    cursor = end
  }
}

// The pinned recipes have flat graphs. Reject unsupported external-weight containers.
export function weightPlan(graph: Uint8Array, names: readonly string[], allowUnused = false) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const ranges: WeightRange[] = []
  function tensor(bytes: Uint8Array) {
    const entries = new Map<string, string>()
    let external = false
    for (const field of fields(bytes)) {
      if (field.id === 14) external = field.number === 1
      if (field.id !== 13 || !field.bytes) continue
      let key: string | undefined
      let value: string | undefined
      for (const entry of fields(field.bytes)) {
        if (entry.id === 1) key = decoder.decode(entry.bytes)
        if (entry.id === 2) value = decoder.decode(entry.bytes)
      }
      if (!key || value === undefined || entries.has(key)) throw new Error('ONNX 外部データのキーが不正です。')
      entries.set(key, value)
    }
    if (!external && !entries.size) return
    const name = entries.get('location')
    const start = entries.get('offset') ?? '0'
    const size = entries.get('length') ?? ''
    const offset = Number(start)
    const length = Number(size)
    if (!external || !name || !names.includes(name) || !/^\d+$/.test(start) || !/^\d+$/.test(size) ||
        !Number.isSafeInteger(offset + length) || length <= 0) throw new Error('ONNX 外部データ範囲が不正です。')
    ranges.push({ name, offset, length, packedOffset: 0 })
  }
  let found = false
  for (const model of fields(graph)) {
    if (model.id === 20 || model.id === 25) throw new Error('ONNX の学習グラフ・ローカル関数は未対応です。')
    if (model.id !== 7 || !model.bytes) continue
    if (found) throw new Error('ONNX のグラフが重複しています。')
    found = true
    for (const field of fields(model.bytes)) {
      if (field.id === 15) throw new Error('ONNX SparseTensor は未対応です。')
      if (field.id === 5 && field.bytes) tensor(field.bytes)
      if (field.id !== 1 || !field.bytes) continue
      for (const node of fields(field.bytes)) {
        if (node.id !== 5 || !node.bytes) continue
        for (const attr of fields(node.bytes)) {
          if ([6, 11, 22, 23].includes(attr.id)) throw new Error('ONNX サブグラフ・SparseTensor は未対応です。')
          if ((attr.id === 5 || attr.id === 10) && attr.bytes) tensor(attr.bytes)
        }
      }
    }
  }
  if (!found || (!allowUnused && (!ranges.length || names.some(name => !ranges.some(range => range.name === name))))) {
    throw new Error('ONNX 外部重みの参照が不足しています。')
  }

  const largestRead = ranges.reduce((largest, range) => Math.max(largest, range.length), 0)
  const merged: WeightRange[] = []
  for (const range of ranges.sort((a, b) => a.name.localeCompare(b.name) || a.offset - b.offset)) {
    const previous = merged.at(-1)
    if (previous?.name === range.name && range.offset <= previous.offset + previous.length) {
      previous.length = Math.max(previous.length, range.offset + range.length - previous.offset)
    } else {
      merged.push({ ...range, packedOffset: previous ? previous.packedOffset + previous.length : 0 })
    }
  }
  return { ranges: merged, initializerRanges: ranges, bytes: merged.length ? merged.at(-1)!.packedOffset + merged.at(-1)!.length : 0,
    largestRead }
}

export function packedPosition(ranges: WeightRange[], name: string, offset: number, length: number) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0) {
    throw new Error('外部重みの読み込み範囲が不正です。')
  }
  const range = ranges.find(range => range.name === name && offset >= range.offset &&
    offset + length <= range.offset + range.length)
  if (!range) throw new Error('供給された外部重みの範囲外です。')
  return range.packedOffset + offset - range.offset
}

// Byte union over sharded addresses. Repeated references in one graph and
// overlap across graphs are computed separately by the caller.
export function uniqueWeightBytes(ranges: readonly WeightRange[]) {
  const ordered = [...ranges].sort((a, b) => a.name.localeCompare(b.name) || a.offset - b.offset)
  let name: string | undefined
  let end = 0
  let bytes = 0
  for (const range of ordered) {
    if (name !== range.name) {
      name = range.name
      end = 0
    }
    const next = range.offset + range.length
    bytes += Math.max(0, next - Math.max(end, range.offset))
    end = Math.max(end, next)
  }
  return bytes
}
