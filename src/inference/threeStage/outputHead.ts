import { graphFields, graphIntegrity, messageField, tensorDescriptor } from './integrity'
import { hash, plan, reconstruct, type Stage } from './recipe'
import { fields, weightPlan } from './weightRanges'

export type SplitGraph = { part: Stage; graph: ArrayBuffer }
const text = new TextDecoder('utf-8', { fatal: true })

function concat(chunks: Uint8Array[]) {
  const result = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

function message(tag: number, payload: Uint8Array) {
  const header = [tag * 8 + 2]
  let size = payload.byteLength
  while (size >= 128) {
    header.push((size % 128) + 128)
    size = Math.floor(size / 128)
  }
  header.push(size)
  return concat([Uint8Array.from(header), payload])
}

export async function splitOutputHead(source: Uint8Array<ArrayBuffer>, oldGraph: Uint8Array,
  old: Stage, layerPrefix: string, logits = 'logits'): Promise<SplitGraph[]> {
  const nodes = graphFields(oldGraph, 1).map(raw => {
    const links = [...fields(raw)]
    const names = (id: number) => links.filter(field => field.id === id).map(field => text.decode(field.bytes)).filter(Boolean)
    return { raw, name: text.decode(links.find(field => field.id === 3)?.bytes), inputs: names(1), outputs: names(2) }
  })
  const cut = nodes.findLastIndex(node => node.name.startsWith(layerPrefix)) + 1
  if (cut <= 0 || cut >= nodes.length) throw new Error('最終層と Output Head の分離境界がありません。')
  const head = nodes.slice(cut)
  const produced = new Set(head.flatMap(node => node.outputs))
  const oldOutputs = new Map(old.outputs.map(value => [value.name, value]))
  if (!oldOutputs.has(logits) || !produced.has(logits) ||
      old.outputs.some(value => value.name !== logits && produced.has(value.name))) {
    throw new Error('Output Head は logits のみを出力する必要があります。')
  }
  const needed = new Set([logits])
  for (const node of [...head].reverse()) {
    if (!node.outputs.some(name => needed.has(name))) throw new Error('Output Head に logits と無関係な演算があります: ' + node.name)
    node.inputs.forEach(name => needed.add(name))
  }

  const weights = new Map(graphFields(oldGraph, 5).map(raw => [text.decode(messageField(raw, 8)), raw]))
  const values = new Map<string, Uint8Array>()
  for (const tag of [13, 11, 12]) {
    for (const raw of [...graphFields(source, tag), ...graphFields(oldGraph, tag)]) {
      values.set(text.decode(messageField(raw, 1)), raw)
    }
  }
  const oldInputs = new Map(old.inputs.map(value => [value.name, value]))
  const headInputs = new Set(head.flatMap(node => node.inputs).filter(name => !weights.has(name) && !produced.has(name)))
  const envelope = [...fields(oldGraph)]
  const metadata = [...fields(messageField(oldGraph, 7))].filter(field => ![1, 5, 11, 12, 13].includes(field.id))
  if (metadata.some(field => field.id === 14 || field.id === 15)) throw new Error('ONNX SparseTensor または量子化注釈は未対応です。')

  const make = async (isHead: boolean) => {
    const stage = old.stage + Number(isHead)
    const slice = isHead ? head : nodes.slice(0, cut)
    const used = [...new Set(slice.flatMap(node => node.inputs))]
    const declared = [...new Set(slice.flatMap(node => node.outputs))]
    const inputs = used.filter(name => oldInputs.has(name) || (isHead && headInputs.has(name)))
    const outputs = declared.filter(name => oldOutputs.has(name) || (!isHead && headInputs.has(name)))
    const value = (name: string) => {
      const raw = values.get(name)
      if (!raw) throw new Error('分離境界の dtype・shape がありません: ' + name)
      return raw
    }
    const spec = (name: string) => {
      const result = tensorDescriptor(value(name))
      if (result.shape.some(axis => axis === null)) throw new Error('分離境界の shape が未確定です: ' + name)
      return result
    }
    const internal = declared.filter(name => values.has(name) && !outputs.includes(name))
    const graph = concat(envelope.map(field => field.id !== 7 ? field.raw : message(7, concat([
      ...slice.map(node => message(1, node.raw)),
      ...metadata.map(item => item.raw),
      ...used.filter(name => weights.has(name)).map(name => message(5, weights.get(name)!)),
      ...inputs.map(name => message(11, value(name))),
      ...outputs.map(name => message(12, value(name))),
      ...internal.map(name => message(13, value(name))),
    ]))))
    const refs = weightPlan(graph, old.external_locations, true)
    const part: Stage = {
      stage, node_start: old.node_start + (isHead ? cut : 0), node_count: slice.length,
      inputs: inputs.map(name => ({ ...spec(name), source: oldInputs.get(name)?.source ?? old.stage })),
      outputs: outputs.map(name => ({ ...spec(name), needed_by: !isHead && headInputs.has(name) ? [stage + 1] : [],
        original_output: oldOutputs.get(name)?.original_output ?? false })),
      external_locations: [...new Set(refs.ranges.map(range => range.name))],
      external_reference_bytes: refs.initializerRanges.reduce((sum, range) => sum + range.length, 0),
      max_external_tensor_bytes: refs.largestRead, graph_bytes: graph.byteLength,
      sha256: await hash(graph), layers: isHead ? [] : old.layers, recipe: [],
    }
    return { part, graph: graph.buffer }
  }
  return [await make(false), await make(true)]
}

export async function splitPinnedHead(source: Uint8Array<ArrayBuffer>) {
  const old = plan.stages[2]
  const graph = await reconstruct(source, old)
  const split = await splitOutputHead(source, graph, old, '/model/layers.31/')
  const [body, head] = split
  const ranges = (value: SplitGraph) => weightPlan(new Uint8Array(value.graph), value.part.external_locations).initializerRanges
  const largest = weightPlan(graph, old.external_locations).initializerRanges.find(range => range.length === old.max_external_tensor_bytes)
  const sameRange = (range: { name: string; offset: number; length: number }) =>
    range.name === largest?.name && range.offset === largest.offset && range.length === largest.length
  if (!largest || !body.part.external_locations.length || !head.part.external_locations.length ||
      !ranges(head).some(sameRange) || ranges(body).some(sameRange)) {
    throw new Error('Stage 3 の最大外部初期化子を分離できません。')
  }
  const stages = [...plan.stages.slice(0, 2), body.part, head.part]
  const integrity = graphIntegrity(source, stages, plan.original_outputs)
  for (const part of stages.slice(0, 2)) integrity.part(await reconstruct(source, part), part)
  for (const { part, graph } of split) integrity.part(new Uint8Array(graph), part)
  return { split, checked: integrity.finish() }
}
