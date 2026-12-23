import data from './fixture.json'
import type { Reporter } from './protocol'
import type { Step } from './sequential'
import { float32, type Packets } from './tensors'

export const fixture = data as { full: string; weights: string; stages: (Step & { graph: string })[] }

export function fixtureInputs() {
  return { x: float32([0, 1, 2, 3], [4]), state: float32([1, 1, 1, 1], [4]) }
}

export function compareFixture(reference: Packets, output: Packets, report: Reporter, initial = true) {
  for (const name of ['y', 's1']) {
    const a = new Uint8Array(reference[name].buffer)
    const b = new Uint8Array(output[name].buffer)
    if (a.length !== b.length || a.some((value, index) => b[index] !== value)) {
      throw new Error('小型の分割前後の数値が一致しません。')
    }
  }
  const values = [...new Float32Array(output.y.buffer)]
  if (initial && values.join(',') !== '8,11,14,17') throw new Error('小型の期待値と一致しません。')
  report('小型比較合格', { output: values, state: [...new Float32Array(output.s1.buffer)] })
  return values
}
