import type { TensorSpec } from './recipe'
import { transferList, validatePacket, type Packets } from './tensors'

export type Step = { stage: number; inputs: TensorSpec[]; outputs: (TensorSpec & { original_output: boolean })[] }
export type StageMeasurement = { stage: number; feedBytes: number; transferBytes: number; retainedBytes: number; outputBytes: number }
const bufferBytes = (buffers: Iterable<ArrayBuffer>) => [...new Set(buffers)].reduce((sum, buffer) => sum + buffer.byteLength, 0)
type StageRun = (step: Step, inputs: Packets, transfer: ArrayBuffer[]) => Promise<Packets>

// Each part must finish its run/release and its worker must be terminated before
// the next one is constructed. The input map is consumed; only still-live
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
    const feedBytes = bufferBytes(transferList(feeds))
    const transferBytes = bufferBytes(transfers)
    const retainedBytes = bufferBytes(retained)
    const outputs = await run(step, feeds, transfers)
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

