import identity from './identityData.json'
import raw from './qwenRecipe.json'

export type TensorSpec = { name: string; elem_type: number; shape: (number | string | null)[] }
export type Stage = {
  stage: number
  node_start: number
  node_count: number
  inputs: (TensorSpec & { source: number | 'original' })[]
  outputs: (TensorSpec & { needed_by: number[]; original_output: boolean })[]
  external_locations: string[]
  external_reference_bytes: number
  graph_bytes: number
  max_external_tensor_bytes: number
  layers: number[]
  sha256: string
  recipe: (string | number[])[]
}
export const plan = raw as {
  revision: string; source_graph: string; source_sha256: string;
  original_outputs: string[]; stages: Stage[]
}
export const embedding = {
  graph: 'onnx/embed_tokens_q4f16.onnx',
  hash: identity.embeddingGraphHash,
  weight: 'onnx/embed_tokens_q4f16.onnx_data',
  output: 'inputs_embeds',
}
export const pinnedCacheFiles = [...new Set(['config.json', plan.source_graph, embedding.graph, embedding.weight,
  ...plan.stages.flatMap(stage => stage.external_locations.map(path => 'onnx/' + path)),
  'tokenizer.json', 'tokenizer_config.json'])]
export async function hash(bytes: Uint8Array<ArrayBuffer>) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('')
}
export async function reconstruct(source: Uint8Array<ArrayBuffer>, stage: Stage) {
  if (await hash(source) !== plan.source_sha256) throw new Error('固定デコーダーグラフの SHA-256 が一致しません。')
  // The recipe only copies verified graph bytes and small protobuf metadata.
  // Weight shards are never included in this reconstruction.
  const result = new Uint8Array(stage.graph_bytes)
  let offset = 0
  for (const segment of stage.recipe) {
    let chunk: Uint8Array
    if (typeof segment === 'string') {
      chunk = Uint8Array.from(atob(segment), c => c.charCodeAt(0))
    } else {
      const [start, length] = segment
      if (segment.length !== 2 || !Number.isSafeInteger(start) || !Number.isSafeInteger(length) ||
        start < 0 || length < 0 || start + length > source.byteLength) throw new Error('グラフ再構築範囲が不正です。')
      chunk = source.subarray(start, start + length)
    }
    if (offset + chunk.byteLength > result.byteLength) throw new Error('再構築グラフが予定サイズを超えました。')
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  if (offset !== result.byteLength || await hash(result) !== stage.sha256) throw new Error('分割グラフの SHA-256 が一致しません。')
  return result
}
