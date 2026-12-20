import type { Stage, TensorSpec } from './recipe'
import { validatePacket, type Packets } from './tensors'
import { fields } from './weightRanges'

const names = new TextDecoder('utf-8', { fatal: true })
const equalBytes = (left: Uint8Array, right: Uint8Array | undefined) =>
  left.byteLength === right?.byteLength && left.every((byte, index) => byte === right[index])

export function graphFields(model: Uint8Array, tag: number) {
  const graphs = [...fields(model)].filter(field => field.id === 7 && field.bytes)
  if (graphs.length !== 1) throw new Error('ONNX のグラフ構造が不正です。')
  return [...fields(graphs[0].bytes!)].flatMap(field => field.id === tag && field.bytes ? [field.bytes] : [])
}

export function messageField(message: Uint8Array, tag: number) {
  const field = [...fields(message)].find(field => field.id === tag)?.bytes
  if (!field) throw new Error('ONNX に必要な型または名前がありません。')
  return field
}

export function tensorDescriptor(value: Uint8Array): TensorSpec {
  const name = names.decode(messageField(value, 1))
  const type = messageField(messageField(value, 2), 1)
  const elem_type = [...fields(type)].find(field => field.id === 1)?.number
  if (!elem_type) throw new Error('ONNX dtype が不正です: ' + name)
  const shape = [...fields(messageField(type, 2))].map(dimension => {
    if (dimension.id !== 1 || !dimension.bytes) throw new Error('ONNX shape が不正です。')
    const declared = [...fields(dimension.bytes)].find(field => field.id === 1 || field.id === 2)
    return declared?.id === 2 ? names.decode(declared.bytes) : declared?.number ?? null
  })
  return { name, elem_type, shape }
}

function checkBoundary(model: Uint8Array, tag: number, specs: TensorSpec[]) {
  const values = graphFields(model, tag)
  if (values.length !== specs.length) throw new Error('分割グラフの境界 Tensor 数が不一致です。')
  for (const [index, value] of values.entries()) {
    const spec = specs[index]
    const { name, elem_type: elem, shape } = tensorDescriptor(value)
    if (name !== spec.name || elem !== spec.elem_type || shape.length !== spec.shape.length ||
        shape.some((axis, i) => axis !== spec.shape[i])) throw new Error('固定境界 Tensor が不一致です: ' + spec.name)
  }
}

/** Checks one reconstructed part at a time, with only graph-sized views. */
export function graphIntegrity(source: Uint8Array, staged: readonly Stage[], originalOutputs: readonly string[]) {
  const nodes = graphFields(source, 1)
  const weights = new Map(graphFields(source, 5).map(value => [names.decode(messageField(value, 8)), value]))
  const inputNames = new Set(graphFields(source, 11).map(value => names.decode(messageField(value, 1))))
  const outputNames = graphFields(source, 12).map(value => names.decode(messageField(value, 1)))
  if (outputNames.length !== originalOutputs.length || outputNames.some(name => !originalOutputs.includes(name))) {
    throw new Error('元グラフの出力一覧が不一致です。')
  }
  const available = new Set(inputNames)
  const outputs = new Set<string>()
  let cursor = 0
  return {
    part(graph: Uint8Array, stage: Stage) {
      if (stage !== staged.find(part => part.stage === stage.stage)) throw new Error('未登録の分割グラフです。')
      const partNodes = graphFields(graph, 1)
      if (stage.node_start !== cursor || partNodes.length !== stage.node_count ||
          partNodes.some((node, index) => !equalBytes(node, nodes[cursor + index]))) {
        throw new Error('分割グラフの演算または接続が不一致です。')
      }
      checkBoundary(graph, 11, stage.inputs)
      checkBoundary(graph, 12, stage.outputs)
      const provided = new Set<string>()
      const produced = new Set<string>()
      for (const input of stage.inputs) {
        if (!available.has(input.name) || provided.has(input.name)) throw new Error('分割グラフの入力元が不正です。')
        provided.add(input.name)
      }
      for (const value of graphFields(graph, 5)) {
        const name = names.decode(messageField(value, 8))
        if (provided.has(name) || !equalBytes(value, weights.get(name))) throw new Error('分割グラフの初期化子が不一致です: ' + name)
        provided.add(name)
      }
      for (const node of partNodes) {
        const links = [...fields(node)].filter(field => field.id === 1 || field.id === 2)
        for (const link of links.filter(field => field.id === 1)) {
          const name = names.decode(link.bytes)
          if (name !== '' && !provided.has(name)) throw new Error('分割グラフのノード入力が欠落しています: ' + name)
        }
        for (const link of links.filter(field => field.id === 2)) {
          const name = names.decode(link.bytes)
          if (name === '') continue
          if (provided.has(name)) throw new Error('分割グラフのノード出力が重複しています: ' + name)
          provided.add(name)
          produced.add(name)
        }
      }
      for (const output of stage.outputs) {
        if (!produced.has(output.name)) throw new Error('分割グラフの出力が生成されません: ' + output.name)
        available.add(output.name)
        if (output.original_output) outputs.add(output.name)
      }
      cursor += partNodes.length
    },
    finish() {
      if (cursor !== nodes.length || outputs.size !== outputNames.length || outputNames.some(name => !outputs.has(name))) {
        throw new Error('分割グラフの演算または最終出力が不足しています。')
      }
      return { nodes: cursor, originalOutputs: outputs.size }
    },
  }
}

export function checkedModelTensors(packets: Packets, specs: TensorSpec[], sequence: number, total: number, checkFinite = false) {
  const symbols: Record<string, number> = {
    batch_size: 1, sequence_length: sequence, total_token_count: sequence,
    total_sequence_length: total, past_sequence_length: total - sequence, num_logits_to_keep: 1,
  }
  if (Object.keys(packets).length !== specs.length) throw new Error('固定モデルの Tensor 数が不一致です。')
  for (const spec of specs) {
    const packet = validatePacket(packets[spec.name], spec)
    if (spec.shape.some((axis, index) => packet.dims[index] !== (typeof axis === 'number' ? axis : symbols[axis ?? '']))) {
      throw new Error('固定 Tensor の実行時 shape が不一致です: ' + spec.name)
    }
    if (checkFinite) {
      // The pinned decoder can use negative infinity in blocked causal bias cells.
      const causalBias = spec.name === '/model/gqa_attention_bias/Expand/output_0'
      const masked = (index: number) => causalBias && index % total > total - sequence + Math.floor(index / total)
      const invalid = packet.type === 'float16'
        ? new Uint16Array(packet.buffer).some((bits, index) => (bits & 0x7c00) === 0x7c00 && !(bits === 0xfc00 && masked(index)))
        : packet.type === 'float32' && new Float32Array(packet.buffer).some((value, index) => !Number.isFinite(value) && !(value === -Infinity && masked(index)))
      if (invalid) throw new Error('Tensor に NaN または Infinity が含まれます: ' + spec.name)
    }
  }
}
