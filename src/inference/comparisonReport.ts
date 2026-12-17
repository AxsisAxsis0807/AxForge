import { comparisonModes } from './comparisonModes'
import { currentEntry, lowChecks, type Check, type Entry, type Journal } from './autoDiagnosticLog'
import type { InitializationSnapshot } from './initializationTrace'

const value = (entry: Entry, stage: string) => entry.samples.findLast((sample) => sample.stage === stage)?.values
const number = (input: unknown) => typeof input === 'number' && Number.isFinite(input) ? input : undefined
const string = (input: unknown) => typeof input === 'string' ? input : undefined

function describe(entry: Entry) {
  const trace = value(entry, 'ONNX 初期化の詳細計測')?.trace as InitializationSnapshot | undefined
  const failurePhase = entry.samples.findLast((sample) => sample.values?.failedPhase)?.values?.failedPhase
  const phase = entry.samples.findLast((sample) => sample.values?.phase)
  const weights = value(entry, '外部重みの読み込み')
  const generation = value(entry, '生成の計測値')
  const runtime = value(entry, 'WASM ランタイムの選択')
  const lastWork = entry.samples.findLast(({ stage }) => ![
    '結果', 'ONNX 初期化の詳細計測', '外部重みの読み込み', '生成の計測値',
  ].includes(stage))
  const completed = entry.samples.findLast((sample) => sample.stage !== '結果' &&
    (sample.values?.completedPhase || sample.values?.initializationMs !== undefined))
  const temporary = [number(weights?.maxBuffer), trace?.gpu?.maxStagingBytes || undefined, trace?.stages['scratch-allocation']?.maxBytes]
    .filter((n): n is number => n !== undefined)
  return {
    round: entry.round ?? null, instrumentation: entry.instrumentation ?? 1, build: entry.build,
    startedAt: entry.startedAt, finishedAt: entry.finishedAt, outcome: entry.outcome, detail: entry.detail,
    backend: string(runtime?.backend), revision: string(value(entry, 'キャッシュの確認')?.revision),
    phase: string(failurePhase) ?? string(phase?.values?.phase) ?? lastWork?.stage,
    lastReached: lastWork?.stage, lastTraceStarted: trace?.lastStarted, lastTraceCompleted: trace?.lastSucceeded,
    lastCompleted: completed?.stage ?? trace?.lastSucceeded?.stage,
    readMethod: string(weights?.method), readBytes: number(weights?.cumulative), uniqueBytes: number(weights?.unique),
    maxTemporaryBytes: temporary.length ? Math.max(...temporary) : undefined,
    initializationMs: number(value(entry, '実 4B 初期化完了')?.initializationMs ?? value(entry, '小型モデル初期化完了')?.initializationMs),
    firstTokenMs: number(generation?.firstTokenMs), tokensPerSecond: number(generation?.tokensPerSecond),
    elapsedMs: entry.elapsedMs, gpuLost: Boolean(trace?.stages['gpu-lost']),
    allocationFailure: Object.values(trace?.stages ?? {}).some((stage) => stage.lastFinish?.fields?.failureKind === 'allocation-failed'),
    unavailable: trace?.unavailable,
  }
}

type Row = { mode: typeof comparisonModes[number]; current?: ReturnType<typeof describe>; previous?: ReturnType<typeof describe> }
type Finding = { candidate: string; evidence: string; confidence: '観測事実' | '示唆' | '不明' }
const bad = (result: Row['current']) => result?.outcome === 'failed' || result?.outcome === 'timeout' || result?.outcome === 'missing'

function findings(rows: Row[], full: boolean): Finding[] {
  const observed: Finding[] = []
  const failed = rows.filter((row) => bad(row.current))
  const phases = new Map<string, string[]>()
  for (const row of failed) {
    const result = row.current!
    if (result.phase) phases.set(result.phase, [...(phases.get(result.phase) ?? []), row.mode.id])
    if (result.outcome === 'missing') observed.push({
      candidate: '終了原因は不明', evidence: `${row.mode.id} は ${result.lastReached ?? 'Worker 起動前'} まで記録され、完了記録がありません。`, confidence: '不明',
    })
    if (result.gpuLost) observed.push({
      candidate: 'GPU デバイス喪失', evidence: `${row.mode.id} で WebGPU API の device.lost を観測しました。`, confidence: '観測事実',
    })
    if (result.allocationFailure) observed.push({
      candidate: '観測対象のバッファ確保に失敗', evidence: `${row.mode.id} の割り当て境界で API エラーを観測しました。`, confidence: '観測事実',
    })
  }
  for (const [phase, modes] of phases) {
    if (modes.length > 1) observed.push({
      candidate: '複数モードの共通到達工程', evidence: `${modes.join('・')} は ${phase} 付近で完了していません。`, confidence: '示唆',
    })
  }
  const allComparable = rows.every((row) => row.current?.outcome === 'success' || bad(row.current))
  if (allComparable && failed.length === 1) observed.push({
    candidate: '今回の比較では単独で失敗', evidence: `${failed[0].mode.id} のみ失敗・タイムアウトまたは完了記録なしでした。`, confidence: '観測事実',
  })
  const comparisons = [
    [0, 1, '外部重みの一括読み込みと範囲読み込みの差'],
    [0, 2, 'Constant Folding 設定の差'],
    [3, 4, 'JSPI Blob と Asyncify 同期 OPFS の経路差'],
  ] as const
  for (const [first, second, candidate] of comparisons) {
    const a = rows[first].current
    const b = rows[second].current
    if (!a || !b || a.build !== b.build || (full && (!a.revision || a.revision !== b.revision))) continue
    if (a.backend !== rows[first].mode.backend || b.backend !== rows[second].mode.backend) continue
    if ((bad(a) && b.outcome === 'success') || (bad(b) && a.outcome === 'success')) {
      observed.push({
        candidate, evidence: `${rows[first].mode.id} は ${a.outcome}、${rows[second].mode.id} は ${b.outcome}。同じ比較回の結果です。`, confidence: '示唆',
      })
    }
  }
  return observed
}

export function comparisonReport(journal: Journal) {
  function rowsFor(scope: 'small' | 'full') {
    return comparisonModes.map((mode) => {
      const check = mode[scope] as Check
      const entry = currentEntry(journal, check)
      const previous = journal.entries.findLast((item) => item.check === check && item !== entry &&
        (item.round ?? 0) < (journal.round ?? 1))
      return { mode, current: entry && describe(entry), previous: previous && describe(previous) }
    })
  }
  const small = rowsFor('small')
  const full = rowsFor('full')
  const preflight: Finding[] = []
  for (const check of lowChecks) {
    const entry = currentEntry(journal, check)
    if (!entry || (entry.outcome !== 'failed' && entry.outcome !== 'unmeasurable')) continue
    const evidence = string(value(entry, '結果')?.failureKind)
    if (evidence || entry.detail) preflight.push({
      candidate: `基礎検査 ${check}`, evidence: [evidence, entry.detail].filter(Boolean).join(' · '), confidence: '観測事実',
    })
  }
  return { small, full, findings: { preflight, small: findings(small, false), full: findings(full, true) } }
}
