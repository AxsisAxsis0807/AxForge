import { bufferBytes } from './memoryBudget'
import type { TensorSpec } from './recipe'
import { transferList, validatePacket, type Packets } from './tensors'

export type Step = { stage: number; inputs: TensorSpec[]; outputs: (TensorSpec & { original_output: boolean })[] }
export type StageMeasurement = { stage: number; feedBytes: number; transferBytes: number; retainedBytes: number; outputBytes: number }
export type StageRun = (step: Step, inputs: Packets, transfer: ArrayBuffer[], retainedBytes: number) => Promise<Packets>

// Each part must return its outputs before the next one runs. The input map is consumed; only still-live
// packets are retained. A failed run returns no partially updated model state.
export async function sequential(steps: Step[], initial: Packets, run: StageRun, measure?: (value: StageMeasurement) => void, retainOutput: (name: string) => boolean = () => true, omitDiscarded = false) {
  const live = new Map(Object.entries(initial))
  for (const name of Object.keys(initial)) delete initial[name]
  const result: Packets = {}
  const future = new Map<string, number>()
  for (const step of steps) for (const input of step.inputs) future.set(input.name, step.stage)
  for (const step of steps) {
    const feeds: Packets = {}
    for (const spec of step.inputs) {
      const packet = live.get(spec.name)
      if (!packet) throw new Error(`Stage ${step.stage}: 入力がありません: ${spec.name}`)
      feeds[spec.name] = validatePacket(packet, spec)
      if (future.get(spec.name) === step.stage) live.delete(spec.name)
    }
    // Shared stage-1 mask/RoPE tensors are still needed by stage 3. Retain those
    // (and any original output) and transfer ownership of all last-use buffers.
    const retained = new Set([...live.values(), ...Object.values(result)].map(p => p.buffer))
    const transfers = transferList(feeds).filter(buffer => !retained.has(buffer))
    const feedBuffers = new Set(transferList(feeds))
    const feedBytes = bufferBytes(feedBuffers)
    const transferBytes = bufferBytes(transfers)
    const retainedBytes = bufferBytes(retained)
    // Shared backing stores count once in the parent. If structured clone
    // copies a retained feed, the receiver copy is budgeted independently.
    const retainedOnlyBytes = bufferBytes([...retained].filter(buffer => !feedBuffers.has(buffer)))
    const outputs = await run(step, feeds, transfers, retainedOnlyBytes)
    const expected = step.outputs.filter(spec => !omitDiscarded || !spec.original_output || retainOutput(spec.name) || (future.get(spec.name) ?? 0) > step.stage)
    if (Object.keys(outputs).length !== expected.length) throw new Error(`Stage ${step.stage}: 出力の個数が不一致です。`)
    for (const spec of expected) {
      const packet = validatePacket(outputs[spec.name], spec)
      if (spec.original_output && retainOutput(spec.name)) result[spec.name] = packet
      if ((future.get(spec.name) ?? 0) > step.stage) live.set(spec.name, packet)
    }
    measure?.({ stage: step.stage, feedBytes, transferBytes, retainedBytes, outputBytes: bufferBytes(transferList(outputs)) })
  }
  return result
}

export function halfToNumber(bits: number) {
  const sign = bits & 0x8000 ? -1 : 1
  const exponent = (bits >>> 10) & 31
  const fraction = bits & 1023
  return exponent === 31 ? (fraction ? NaN : sign * Infinity) : exponent === 0
    ? sign * 2 ** -14 * fraction / 1024 : sign * 2 ** (exponent - 15) * (1 + fraction / 1024)
}

