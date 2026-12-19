import { checkDiagnosticContext, inferenceWindows, type PrefillSize } from './prefill'
import { graphSpec, maxGraphBytes } from './realStage'
import { initialWasmBytes, memoryBytes, type MemoryBudget } from './memoryBudget'
import type { Backend, TokenCount } from './protocol'
import { plan, type TensorSpec } from './recipe'
import { elementTypes } from './tensors'
import { chunkLimit } from './weightRanges'

export function stageMemory(backend: Backend, size: {
  retained: number; feeds: number; clones: number; outputs: number; graph: number; weights: number; largest: number
}) {
  const host = {
    retainedTensorBuffers: size.retained,
    inputTensorBuffers: size.feeds,
    receiverTensorCopies: size.clones,
    outputTensorAndCopyEstimate: 2 * size.outputs,
    graphAndCopyEstimate: 2 * size.graph,
    initializerScratchEstimate: 2 * size.largest,
    streamScratchEstimate: backend === 'JSPI' ? chunkLimit : 0,
  }
  return { hostBytes: memoryBytes(host), parts: { ...host, wasmInitialCapacity: initialWasmBytes,
    modelWeightPayloadEstimate: size.weights } }
}

export function tensorBytes(specs: TensorSpec[], sequence: number, total: number) {
  const symbols: Record<string, number> = { batch_size: 1, sequence_length: sequence, total_token_count: sequence,
    total_sequence_length: total, past_sequence_length: total - sequence, num_logits_to_keep: 1 }
  const widths = { float32: 4, float16: 2, int64: 8, int32: 4, bool: 1 }
  return specs.reduce((bytes, spec) => {
    const size = spec.shape.reduce<number>((product, axis) => {
      const dimension = typeof axis === 'number' ? axis : symbols[axis ?? '']
      if (!Number.isSafeInteger(dimension)) throw new Error('テンソル予算の次元が不明です: ' + spec.name)
      return product * dimension
    }, widths[elementTypes[spec.elem_type]])
    return bytes + size
  }, 0)
}

export function modelSequence(target: number, inputs: import('./tensors').Packets) {
  for (const spec of graphSpec(target).inputs) {
    const axis = spec.shape.indexOf('sequence_length')
    if (axis < 0) continue
    const length = inputs[spec.name]?.dims[axis]
    if (Number.isSafeInteger(length) && length > 0) return length
  }
  throw new Error('推論入力の系列長を特定できません。')
}

export function preflightModel(budget: MemoryBudget, tokens: number, count: TokenCount, backend: Backend = 'Asyncify', chunkSize?: PrefillSize) {
  checkDiagnosticContext(tokens, count)
  const pastSpecs = plan.stages.flatMap(stage => stage.inputs.filter(spec => spec.name.startsWith('past_')))
  budget.check('初期推論状態の確保', tensorBytes(pastSpecs, 1, 1), '親ページ')
  for (const { sequence, total } of inferenceWindows(tokens, count, chunkSize)) {
    // Previous state can coexist with the next state from already completed stages.
    const previousState = tensorBytes(pastSpecs, sequence, total)
    const boundarySpecs = new Map(plan.stages.flatMap(stage => stage.inputs
      .filter(input => !input.name.startsWith('past_')).map(input => [input.name, input] as const)))
    const boundaryBytes = tensorBytes([...boundarySpecs.values()], sequence, total)
    let completedState = 0
    for (const target of [0, 1, 2, 3]) {
      const spec = graphSpec(target)
      const feeds = tensorBytes(spec.inputs.filter(input => !input.name.startsWith('past_')), sequence, total)
      const outputs = tensorBytes(spec.outputs, sequence, total)
      budget.check('推論工程の事前見積もり',
        stageMemory(backend, { retained: previousState + completedState + boundaryBytes,
          feeds, clones: feeds, outputs, graph: maxGraphBytes,
          weights: spec.referenceBytes, largest: spec.part?.max_external_tensor_bytes ?? spec.referenceBytes }).parts,
        '親ページ・実行側 Worker', target)
      completedState += tensorBytes(spec.outputs.filter(output => output.name.startsWith('present')), sequence, total)
    }
  }
}


export function partitionLoad(sequence: number, total: number) {
  return plan.stages.map(stage => {
    const isKv = (name: string) => /^(past_key_values|present)\.\d+\.(key|value)$/.test(name)
    const isLinear = (name: string) => /^(past|present)_(conv|recurrent)\./.test(name)
    const bytesWhere = (specs: TensorSpec[], predicate: (name: string) => boolean) =>
      tensorBytes(specs.filter(spec => predicate(spec.name)), sequence, total)
    return {
      stage: stage.stage, layers: stage.layers,
      fullAttentionLayers: stage.inputs.filter(input => input.name.startsWith('past_key_values.') && input.name.endsWith('.key')).length,
      linearAttentionLayers: stage.inputs.filter(input => input.name.startsWith('past_conv.')).length,
      weightReferenceBytes: stage.external_reference_bytes,
      largestWeightReadBytes: stage.max_external_tensor_bytes,
      graphBytes: stage.graph_bytes,
      inputBytes: tensorBytes(stage.inputs, sequence, total),
      outputBytes: tensorBytes(stage.outputs, sequence, total),
      intermediateTransferBytes: bytesWhere(stage.outputs, name =>
        stage.outputs.some(output => output.name === name && output.needed_by.length > 0)),
      kvInputBytes: bytesWhere(stage.inputs, isKv), kvOutputBytes: bytesWhere(stage.outputs, isKv),
      linearInputBytes: bytesWhere(stage.inputs, isLinear), linearOutputBytes: bytesWhere(stage.outputs, isLinear),
      logitsBytes: bytesWhere(stage.outputs, name => name === 'logits'),
    }
  })
}
