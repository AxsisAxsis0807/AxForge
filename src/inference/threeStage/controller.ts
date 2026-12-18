import type { TokenCount } from './protocol'
import { fixture, compareFixture, fixtureInputs } from './fixture'
import { workerRunner } from './workerRunner'
import { plan } from './recipe'
import { sequential, halfToNumber, type StageRun } from './sequential'
import { getPacket, type Backend, type Job, type Reporter, type Result } from './protocol'
import { int64, transferList, validatePacket, zero, type Packets } from './tensors'

export async function withDiagnosticLock<T>(real: boolean, task: () => Promise<T>) {
  if (!navigator.locks) throw new Error('Web Locks に対応していません。')
  const exclusive = <U>(name: string, run: () => Promise<U>) =>
    navigator.locks.request(name, { ifAvailable: true }, async lock => {
      if (!lock) throw new Error('他の推論または診断処理が実行中です。')
      return run()
    })
  return exclusive('axforge-auto-diagnostics-v1', () => real
    ? exclusive('axforge-qwen35-4b', () => exclusive('axforge-qwen35-4b-session', task))
    : task())
}

export async function runFixture(backend: Backend, signal: AbortSignal, report: Reporter, runStage?: StageRun) {
  return withDiagnosticLock(false, async () => {
    const run = workerRunner(signal, report)
    const inputs = fixtureInputs()
    const reference = (await run({ kind: 'fixture', graph: fixture.full, weights: fixture.weights, inputs, backend },
      transferList(inputs), '小型・分割前')).packets!
    const output = await sequential(fixture.stages, fixtureInputs(), runStage ?? (async (step, feeds, transfer) => {
      const stage = fixture.stages.find(s => s.stage === step.stage)!
      return (await run({ kind: 'fixture', graph: stage.graph, weights: fixture.weights, inputs: feeds, backend },
        transfer, '小型 Stage ' + step.stage)).packets!
    }))
    return compareFixture(reference, output, report)
  })
}

export async function verifyCachedGraphs(signal: AbortSignal, report: Reporter) {
  return withDiagnosticLock(true, async () => {
    const result = await workerRunner(signal, report)({ kind: 'verify' }, [], '固定キャッシュ')
    if (result.hashes?.length !== 3) throw new Error('3 グラフ検証が完了していません。')
    return result.hashes
  })
}

export async function verifyIframeCache(signal: AbortSignal, report: Reporter) {
  return withDiagnosticLock(true, async () => {
    const start = performance.now()
    const result = await workerRunner(signal, report)({ kind: 'verify', exactRanges: true }, [], '固定キャッシュ')
    if (result.hashes?.length !== 3 || result.stageBytes?.length !== 4) throw new Error('固定キャッシュの範囲検証が未完了です。')
    report('固定キャッシュ・外部重み範囲確認', { completed: true, milliseconds: performance.now() - start,
      revision: plan.revision, stageBytes: result.stageBytes })
    return result.stageBytes
  })
}

function startState() {
  const state: Packets = {}
  for (const stage of plan.stages) for (const spec of stage.inputs) {
    if (!spec.name.startsWith('past_')) continue
    const dims = spec.shape.map(d => d === 'batch_size' ? 1 : d === 'past_sequence_length' ? 0 : d)
    if (dims.some(d => typeof d !== 'number')) throw new Error(`未知の初期状態形状: ${spec.name}`)
    state[spec.name] = zero(spec, dims as number[])
  }
  if (Object.keys(state).length !== 64) throw new Error('初期状態の個数が一致しません。')
  return state
}

function nextState(outputs: Packets, total: number) {
  const state: Packets = {}
  for (const stage of plan.stages) for (const spec of stage.inputs) {
    if (!spec.name.startsWith('past_')) continue
    const outputName = spec.name.startsWith('past_key_values.')
      ? spec.name.replace(/^past_key_values\./, 'present.')
      : spec.name.replace(/^past_/, 'present_')
    const packet = validatePacket(outputs[outputName], spec)
    if (packet.dims[0] !== 1 || (spec.shape.includes('past_sequence_length') &&
        packet.dims[spec.shape.indexOf('past_sequence_length')] !== total)) {
      throw new Error(`状態のコンテキスト長が不一致: ${spec.name}`)
    }
    state[spec.name] = packet
  }
  if (Object.keys(state).length !== 64) throw new Error('モデル状態の出力が不足しています。')
  return state
}

// First-token diagnostic only by default. Two-token continuation can be selected
// after a successful real one-token run. No sampling or production chat path.
type ModelJob = Extract<Job, { kind: 'embedding' | 'decoder' }>
export type ModelExecution = {
  run: (job: ModelJob, transfer: ArrayBuffer[], retainedBytes: number) => Promise<Result>
  preflight: (inputTokens: number, count: TokenCount) => void
}

export async function generateDiagnostic(prompt: string, count: TokenCount, backend: Backend, signal: AbortSignal, report: Reporter, execution?: ModelExecution) {
  return withDiagnosticLock(true, async () => {
    const run = workerRunner(signal, report)
    const preparationStart = performance.now()
    const checked = await run({ kind: 'verify', exactRanges: !!execution }, [], '固定キャッシュ')
    if (checked.hashes?.length !== 3) throw new Error('分割グラフを検証できませんでした。')
    const tokenized = await run({ kind: 'tokenize', prompt }, [], 'トークナイザー')
    if (!tokenized.ids?.length) throw new Error('入力トークンを生成できませんでした。')
    report('入力トークン計測', { inputTokens: tokenized.ids.length, requestedOutputTokens: count })
    report('モデル準備完了', { completed: true, milliseconds: performance.now() - preparationStart })
    execution?.preflight(tokenized.ids.length, count)
    const runModel = (job: ModelJob, transfer: ArrayBuffer[], label: string, retainedBytes: number) =>
      execution ? execution.run(job, transfer, retainedBytes) : run(job, transfer, label)
    const { generated, started } = await generateTokens(tokenized.ids, count, backend, signal, (phase, values) => {
      if (phase === '実 4B トークン計算完了' && values?.token === 1) {
        report('初回トークン TTFT', { completed: true, milliseconds: performance.now() - preparationStart })
      }
      report(phase, values)
    }, runModel)
    const decoded = await run({ kind: 'decode', ids: generated }, [], 'デコード')
    return { ids: generated, text: decoded.text ?? '', milliseconds: performance.now() - started }
  })
}

type TokenStageRunner = (job: ModelJob, transfer: ArrayBuffer[], label: string, retainedBytes: number) => Promise<Result>

export async function generateTokens(initialIds: number[], count: TokenCount, backend: Backend, signal: AbortSignal,
  report: Reporter, runModel: TokenStageRunner) {
  let ids = initialIds
  let state = startState()
  let past = 0
  const generated: number[] = []
  const started = performance.now()
  let firstTokenAt = started
  for (let step = 0; step < count; step++) {
    signal.throwIfAborted()
    const length = ids.length
    const input = { input_ids: int64(ids.map(BigInt), [1, length]) }
    const result = await runModel({ kind: 'embedding', inputs: input, backend }, transferList(input), `Token ${step + 1} · 埋め込み`, transferList(state).reduce((size, buffer) => size + buffer.byteLength, 0))
    const positions = Array.from({ length: 3 * length }, (_, i) => BigInt(past + i % length))
    const initial: Packets = {
      ...state, inputs_embeds: getPacket(result, 'inputs_embeds'),
      attention_mask: int64(Array.from({ length: past + length }, () => 1n), [1, past + length]),
      position_ids: int64(positions, [3, 1, length]),
      num_logits_to_keep: int64([1n], []),
    }
    // After transfer, the previous token/state buffers must not be reused.
    state = {}
    const output = await sequential(plan.stages, initial, async (part, inputs, transfer, retainedBytes) =>
      (await runModel({ kind: 'decoder', stage: part.stage, inputs, backend, discardFinalState: step + 1 === count, contextTokens: past + length }, transfer, `Token ${step + 1} · Stage ${part.stage}`, retainedBytes)).packets!, measurement => report('Stage テンソル容量計測', { token: step + 1, ...measurement }),
      name => step + 1 < count || !name.startsWith('present'), step + 1 === count)
    const logits = output.logits
    if (!logits || !['float16', 'float32'].includes(logits.type) || logits.dims.length !== 3 || logits.dims[0] !== 1 || logits.dims[1] !== 1) {
      throw new Error('最終 logits の型または形状が不正です。')
    }
    const values = logits.type === 'float16' ? new Uint16Array(logits.buffer) : new Float32Array(logits.buffer)
    let best = -Infinity
    let id = -1
    for (let i = 0; i < values.length; i++) {
      const value = logits.type === 'float16' ? halfToNumber(values[i]) : values[i]
      if (Number.isNaN(value) || value === Infinity) throw new Error('logits に無効な値が含まれます。')
      if (value > best) { best = value; id = i }
    }
    if (id < 0) throw new Error('生成トークンがありません。')
    past += length
    state = step + 1 < count ? nextState(output, past) : {}
    if (step + 1 < count) report('継続状態サイズ計測', {
      token: step + 1,
      contextTokens: past,
      stateTensors: Object.keys(state).length,
      stateBytes: Object.values(state).reduce((sum, packet) => sum + packet.buffer.byteLength, 0),
      logitsBytes: logits.buffer.byteLength,
    })
    generated.push(id)
    ids = [id]
    if (step === 0) firstTokenAt = performance.now()
    report('実 4B トークン計算完了', { completed: true, token: step + 1, id, contextTokens: past, milliseconds: performance.now() - started })
    // This is a fixed-count diagnostic, not normal chat. The second step uses
    // exactly the previous output state; no context reset or EOS suppression.
  }
  state = {}
  const continuationMilliseconds = performance.now() - firstTokenAt
  if (count > 1 && continuationMilliseconds > 0) {
    report('連続生成速度', { completed: true, tokens: count - 1, milliseconds: continuationMilliseconds,
      tokensPerSecond: (count - 1) * 1000 / continuationMilliseconds })
  }
  return { generated, started }
}
