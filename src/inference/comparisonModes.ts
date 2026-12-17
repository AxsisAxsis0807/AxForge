import type { LoadMode, WasmRuntime } from './protocol'

export const comparisonModes = [
  { id: 'A', label: '標準', mode: 'standard', backend: 'Asyncify', small: 'small-a', full: '4b-standard' },
  { id: 'B', label: 'OPFS 範囲読み込み', mode: 'opfs', backend: 'Asyncify', small: 'small-b', full: '4b-opfs' },
  { id: 'C', label: 'Constant Folding 無効', mode: 'no-folding', backend: 'Asyncify', small: 'small-c', full: '4b-no-folding' },
  { id: 'D', label: '超低メモリ・JSPI', mode: 'ultra-low-memory', backend: 'JSPI', small: 'small-d', full: '4b-ultra' },
  { id: 'E', label: '超低メモリ・Asyncify', mode: 'ultra-low-memory', backend: 'Asyncify', small: 'small-e', full: '4b-ultra-asyncify' },
] as const

export type ComparisonMode = typeof comparisonModes[number]
export type SmallCheck = ComparisonMode['small']
export type FullCheck = ComparisonMode['full']

export function externalWeightMethod(mode: LoadMode, backend: WasmRuntime['backend']) {
  if (mode === 'ultra-low-memory') return backend === 'JSPI' ? 'blob' : 'sync'
  return mode === 'opfs' ? 'sync' : 'whole'
}

const noConstantFolding = { 'optimization.disable_specified_optimizers': 'ConstantFolding' }
export function optimizationOptions(mode: LoadMode) {
  return mode === 'ultra-low-memory' || mode === 'no-folding' ? noConstantFolding : undefined
}
