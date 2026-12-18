import type { InitializationSnapshot } from '../initializationTrace'
import type { JournalEvent } from './protocol'

const mib = (bytes: unknown) => typeof bytes === 'number' ? (bytes / 1048576).toFixed(2) + ' MiB' : '未観測'

export default function MemoryDiagnostics({ events, route }: { events: JournalEvent[]; route: string }) {
  const budget = events.filter(event => event.phase.includes('メモリ予算')).at(-1)
  const sweep = events.filter(event => event.phase.endsWith('解放処理結果')).at(-1)
  const traces = events.flatMap(event => {
    const trace = event.values?.trace as InitializationSnapshot | undefined
    return trace ? [trace] : []
  })
  const gpu = traces.flatMap(trace => trace.gpu ? [trace.gpu] : [])
  const wasm = traces.flatMap(trace => trace.memory ? [trace.memory.maxBytes] : [])
  return <details>
    <summary>メモリ管理 · 経路 {route}</summary>
    {budget && <p>{budget.phase} · {String(budget.values?.phase)} · Stage {String(budget.values?.stage ?? '—')} ·
      要求見積もり {mib(budget.values?.managedBytes)} / 予算 {mib(budget.values?.budgetBytes)} · 安全余裕 {mib(budget.values?.reserveBytes)}</p>}
    <p>WASM 容量ピーク {mib(wasm.length ? Math.max(...wasm) : undefined)} ·
      未破棄 GPUBuffer 要求の観測ピーク {mib(gpu.length ? Math.max(...gpu.map(v => v.peakBytesWithoutObservedDestroy)) : undefined)} ·
      最大単一 GPUBuffer 要求 {mib(gpu.length ? Math.max(...gpu.map(v => v.maxRequestedBytes)) : undefined)}</p>
    {sweep && <p>最終解放処理 {sweep.values?.completed === true ? '応答確認済み' : '失敗あり'} · {sweep.phase}</p>}
    <p>物理 RAM、GPU の物理メモリ使用量と回収時刻は未計測です。</p>
  </details>
}
