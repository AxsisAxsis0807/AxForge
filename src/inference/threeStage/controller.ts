import { checkRuntimeDiagnostic, type RuntimeDiagnostic } from './runtimeDiagnostic'
import type { TokenCount } from './protocol'
import { bufferBytes, memoryBytes, MemoryBudget, modelBudgetBytes, modelReserveBytes, type WorkerBudget } from './memoryBudget'
import { modelEstimates, modelSequence, preflightModel, stageMemory, tensorBytes } from './partitionLoad'
import { checkedModelTensors } from './integrity'
import { graphSpec, maxGraphBytes } from './realStage'
import { fixture, compareFixture, fixtureInputs } from './fixture'
import { workerRunner } from './workerRunner'
import { checkDiagnosticContext, inferenceWindows, type PrefillSize } from './prefill'
import type { SplitGraph } from './outputHead'
import { plan } from './recipe'
import { sequential, halfToNumber, type StageRun } from './sequential'
import { getPacket, type Backend, type Job, type Reporter, type Result, type StageGpuCounts } from './protocol'
import { float32, int64, transferList, validatePacket, zero, type Packets } from './tensors'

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

export async function runFixture(backend: Backend, signal: AbortSignal, report: Reporter, runStage?: StageRun, budget?: MemoryBudget, onDiagnostic?: (value: RuntimeDiagnostic) => void, steps: 1 | 2 = 1) {
  return withDiagnosticLock(false, async () => {
    const run = workerRunner(signal, report)
    const runSmall = (graph: string, inputs: Packets, transfer: ArrayBuffer[], retained: number, label: string) => {
      const feeds = bufferBytes(transferList(inputs))
      const estimate = stageMemory(backend, { feeds, retained, clones: feeds - bufferBytes(transfer),
        graph: atob(graph).length, weights: atob(fixture.weights).length, largest: atob(fixture.weights).length,
        outputs: tensorBytes(fixture.stages.at(-1)!.outputs, 1, 1) + 64 })
      const task = () => run({ kind: 'fixture', graph, weights: fixture.weights, inputs, backend,
        governor: budget && { limit: budget.limit, reserve: budget.reserve, baseHostBytes: estimate.baseHostBytes, maxInitializerBytes: estimate.maxInitializerBytes } }, transfer, label)
      return budget ? budget.phase('小型 Worker', label, estimate.parts, task) : task()
    }
    let state: Float32Array | undefined
    let values: number[] = []
    for (let token = 1; token <= steps; token++) {
      signal.throwIfAborted()
      if (steps > 1) report('小型トークン開始', { token })
      const makeInputs = () => ({ ...fixtureInputs(), ...(state ? { state: float32([...state], [4]) } : {}) })
      const inputs = makeInputs()
      const reference = (await runSmall(fixture.full, inputs, transferList(inputs), state?.byteLength ?? 0, '小型・分割前')).packets!
      const referenceBytes = bufferBytes(transferList(reference)) + (state?.byteLength ?? 0)
      const output = await sequential(fixture.stages, makeInputs(), async (step, feeds, transfer, retained) => {
        if (runStage) return runStage(step, feeds, transfer, retained + referenceBytes)
        const stage = fixture.stages.find(s => s.stage === step.stage)!
        return (await runSmall(stage.graph, feeds, transfer, retained + referenceBytes, '小型 Stage ' + step.stage)).packets!
      })
      const compared = compareFixture(reference, output, report, token === 1)
      if (token === 1) values = compared
      if (steps > 1) {
        state = new Float32Array(output.s1.buffer)
        report('小型トークン照合完了', { completed: true, token, output: compared, state: [...state] })
      }
    }
    if (onDiagnostic) {
      const { runtimeDiagnostic } = await run({ kind: 'runtime-probe', backend }, [], '小型ランタイム診断')
      checkRuntimeDiagnostic(runtimeDiagnostic, backend, location.origin)
      signal.throwIfAborted()
      onDiagnostic(runtimeDiagnostic)
    }
    return values
  })
}

export async function verifyCachedGraphs(signal: AbortSignal, report: Reporter) {
  return withDiagnosticLock(true, async () => {
    const result = await workerRunner(signal, report)({ kind: 'verify' }, [], '固定キャッシュ')
    if (result.hashes?.length !== 3) throw new Error('3 グラフ検証が完了していません。')
    return result.hashes
  })
}

export async function verifyIframeCache(signal: AbortSignal, report: Reporter, splitHead = false) {
  return withDiagnosticLock(true, async () => {
    const start = performance.now()
    const result = await workerRunner(signal, report)({ kind: 'verify', exactRanges: true, strict: true, splitHead }, [], '固定キャッシュ')
    if (result.hashes?.length !== 3 || result.stageBytes?.length !== (splitHead ? 5 : 4)) throw new Error('固定キャッシュの範囲検証が未完了です。')
    report('固定キャッシュ・外部重み範囲確認', { completed: true, milliseconds: performance.now() - start,
      revision: plan.revision, stageBytes: result.stageBytes })
    if (splitHead && !result.split) throw new Error('Output Head の分離検証が未完了です。')
    return result.stageBytes
  })
}

export async function diagnoseOutputHead(signal: AbortSignal, report: Reporter, budget: MemoryBudget) {
  return withDiagnosticLock(true, async () => {
    budget.check('Output Head グラフ解析', 8 * maxGraphBytes, '親 Worker')
    const result = await workerRunner(signal, report)({ kind: 'verify', exactRanges: true, splitHead: true }, [], 'Output Head 診断')
    if (!result.split || !result.embeddingLoad) throw new Error('Output Head の分離診断が未完了です。')
    const comparison = []
    for (const backend of ['Asyncify', 'JSPI'] as const) {
      for (const [tokens, count, chunk] of [[128, 16, undefined], [128, 16, 64]] as const) {
        for (const [layout, split] of [['分離前', undefined], ['分離後', result.split]] as const) {
          const peak = new Map<number, { target: number; sequence: number; total: number; parts: Record<string, number>; managedBytes: number }>()
          for (const estimate of modelEstimates(tokens, count, backend, chunk, split, result.embeddingLoad)) {
            if (estimate.target === undefined) continue
            const managedBytes = memoryBytes(estimate.memory)
            if (managedBytes <= (peak.get(estimate.target)?.managedBytes ?? -1)) continue
            peak.set(estimate.target, { target: estimate.target, sequence: estimate.sequence, total: estimate.total,
              parts: estimate.memory, managedBytes })
          }
          for (const estimate of peak.values()) {
            const remainingBytes = budget.available(estimate.managedBytes)
            const row = { ...estimate, backend, layout, chunk, remainingBytes, withinBudget: remainingBytes >= 0 }
            comparison.push(row)
            report('Output Head メモリ診断', row)
          }
        }
      }
    }
    return { comparison, withinBudget: comparison.filter(row => row.layout === '分離後').every(row => row.withinBudget) }
  })
}

export async function diagnoseTokenizer(signal: AbortSignal, report: Reporter) {
  return withDiagnosticLock(true, async () => {
    const run = workerRunner(signal, report)
    const governor = { limit: modelBudgetBytes, reserve: modelReserveBytes, baseHostBytes: 0, maxInitializerBytes: 0 }
    const candidate = (await run({ kind: 'tokenizer-candidate', governor }, [], '独立 Tokenizer')).tokenizerCases
    const reference = (await run({ kind: 'tokenizer-reference', governor }, [], '従来 Tokenizer')).tokenizerCases
    if (!candidate?.length || candidate.length !== reference?.length) throw new Error('Tokenizer 比較結果が不足しています。')
    return candidate.map((entry, index) => {
      const old = reference[index]
      const { encodeMs: _candidateEncode, decodeMs: _candidateDecode, ...candidateOutput } = entry
      const { encodeMs: _referenceEncode, decodeMs: _referenceDecode, ...referenceOutput } = old
      const equal = JSON.stringify(candidateOutput) === JSON.stringify(referenceOutput)
      if (!equal) throw new Error(`Tokenizer 互換性不一致: ケース ${index + 1}`)
      return { case: index + 1, tokens: entry.ids.length, accepted: entry.accepted, streamPrefixes: entry.streamPrefixes.length,
        eosVerified: entry.stops !== undefined,
        referenceEncodeMs: old.encodeMs, referenceDecodeMs: old.decodeMs,
        candidateEncodeMs: entry.encodeMs, candidateDecodeMs: entry.decodeMs }
    })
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
  finish?: () => Promise<void>
  preflight: (inputTokens: number, count: TokenCount, chunkSize?: PrefillSize, split?: SplitGraph[], embeddingLoad?: Result['embeddingLoad']) => void | Promise<void>
}

export async function generateDiagnostic(prompt: string, count: TokenCount, backend: Backend, signal: AbortSignal, report: Reporter, execution?: ModelExecution, budget?: MemoryBudget, expectedPrefix?: readonly number[], chunkSize?: PrefillSize, runtimeDiagnostic?: RuntimeDiagnostic) {
  if (!execution) checkRuntimeDiagnostic(runtimeDiagnostic, backend, location.origin)
  return withDiagnosticLock(true, async () => {
    const run = workerRunner(signal, report)
    const preparationStart = performance.now()
    budget = new MemoryBudget(Math.min(budget?.limit ?? modelBudgetBytes, modelBudgetBytes), report,
      Math.max(budget?.reserve ?? modelReserveBytes, modelReserveBytes))
    budget.check('固定キャッシュ検証', { graphAndDigestCopies: 8 * maxGraphBytes }, '親 Worker')
    const checked = await run({ kind: 'verify', exactRanges: true, strict: true, splitHead: true }, [], '固定キャッシュ')
    if (checked.hashes?.length !== 3 || checked.split?.length !== 2) throw new Error('分割グラフを検証できませんでした。')
    if (!checked.embeddingLoad) throw new Error('埋め込みグラフの重み容量を確認できませんでした。')
    const fixedBudget = new MemoryBudget(modelBudgetBytes, (phase, values) => {
      if (phase === 'メモリ予算超過・開始拒否') report(phase, values)
    }, modelReserveBytes)
    // Check the same windows as the read-only diagnostic before any model work.
    for (const window of [undefined, 64] as const) {
      preflightModel(fixedBudget, 128, 16, backend, window, checked.split, checked.embeddingLoad)
    }
    report('固定上限で全推論工程の事前見積もり完了', { completed: true, backend })
    const governor: WorkerBudget | undefined = budget && { limit: budget.limit, reserve: budget.reserve, baseHostBytes: 0, maxInitializerBytes: 0 }
    const tokenized = await run({ kind: 'tokenize', prompt, governor }, [], 'トークナイザー')
    if (!tokenized.ids?.length) throw new Error('入力トークンを生成できませんでした。')
    checkDiagnosticContext(tokenized.ids.length, count)
    report('入力トークン計測', { inputTokens: tokenized.ids.length, requestedOutputTokens: count })
    report('モデル準備完了', { completed: true, milliseconds: performance.now() - preparationStart })
    await execution?.preflight(tokenized.ids.length, count, chunkSize, checked.split, checked.embeddingLoad)
    if (budget && !execution) preflightModel(budget, tokenized.ids.length, count, backend, chunkSize, checked.split, checked.embeddingLoad)
    const graphBytes = checked.split.reduce((sum, value) => sum + value.graph.byteLength, 0)
    const runModel = (job: ModelJob, transfer: ArrayBuffer[], label: string, retained: number) => {
      retained += graphBytes
      if (execution) return execution.run(job, transfer, retained)
      const split = job.kind === 'decoder' ? job.split : undefined
      if (!budget) throw new Error('モデルのメモリ予算がありません。')
      const target = job.kind === 'embedding' ? 0 : job.stage
      const spec = graphSpec(target, split?.part)
      const sequence = (job.kind === 'decoder' ? job.sequenceTokens : undefined) ?? modelSequence(target, job.inputs)
      const feeds = bufferBytes(transferList(job.inputs))
      const embedding = target === 0 ? checked.embeddingLoad : undefined
      const estimate = stageMemory(backend, { retained, feeds, clones: feeds - bufferBytes(transfer),
        graph: embedding?.graphBytes ?? split?.part.graph_bytes ?? maxGraphBytes, weights: embedding?.logicalBytes ?? spec.referenceBytes,
        largest: embedding?.largestRead ?? spec.part?.max_external_tensor_bytes ?? spec.referenceBytes,
        outputs: tensorBytes(spec.outputs, sequence, job.kind === 'decoder' ? job.contextTokens ?? sequence : sequence) })
      const governor = { limit: budget.limit, reserve: budget.reserve, baseHostBytes: estimate.baseHostBytes, maxInitializerBytes: estimate.maxInitializerBytes }
      return budget.phase('Sequential セッション・GPU・推論', label, estimate.parts, () => {
        if (split && job.kind === 'decoder') {
          const graph = split.graph.slice(0)
          return run({ ...job, split: { part: split.part, graph }, governor, runtimeDiagnostic }, [...transfer, graph], label)
        }
        return run({ ...job, governor, runtimeDiagnostic }, transfer, label)
      })

    }
    const { generated, started } = await generateTokens(tokenized.ids, count, backend, signal, (phase, values) => {
      if (phase === '実 4B トークン計算完了' && values?.token === 1) {
        report('初回トークン TTFT', { completed: true, milliseconds: performance.now() - preparationStart })
      }
      report(phase, values)
    }, runModel, expectedPrefix, chunkSize, checked.split)
    await execution?.finish?.()
    const decoded = await run({ kind: 'decode', ids: generated, governor }, [], 'デコード')
    return { ids: generated, text: decoded.text ?? '', milliseconds: performance.now() - started }
  })
}

type TokenStageRunner = (job: ModelJob, transfer: ArrayBuffer[], label: string, retainedBytes: number) => Promise<Result>

export async function generateTokens(initialIds: number[], count: TokenCount, backend: Backend, signal: AbortSignal,
  report: Reporter, runModel: TokenStageRunner, expectedPrefix?: readonly number[], chunkSize?: PrefillSize, split?: SplitGraph[]) {
  const parts = split ? [...plan.stages.slice(0, 2), ...split.map(value => value.part)] : plan.stages
  const vocabSize = parts.at(-1)!.outputs.find(spec => spec.name === 'logits')!.shape.at(-1)
  if (typeof vocabSize !== 'number' || initialIds.some(id => !Number.isSafeInteger(id) || id < 0 || id >= vocabSize)) {
    throw new Error('入力トークン ID が固定モデルの語彙範囲外です。')
  }
  let state: { position: number; packets: Packets } | undefined = { position: 0, packets: startState() }
  const generated: number[] = []
  const started = performance.now()
  let firstTokenAt = started
  let previousTokenAt = started
  const gpuCounts: StageGpuCounts = { bindGroupsCreated: 0, commandEncodersCreated: 0, commandBuffersFinished: 0,
    queueSubmissions: 0, bufferBytesCreated: 0, bufferBytesDestroyed: 0, sessionsCreated: 0, sessionsReleased: 0 }
  const gpuKeys = Object.keys(gpuCounts) as (keyof StageGpuCounts)[]
  let previousGpuCounts = { ...gpuCounts }
  let measuredStages = 0
  function accumulateGpu(result: Result) {
    const counts = result.gpuCounts
    if (!counts || !gpuKeys.every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0)) return
    for (const key of gpuKeys) gpuCounts[key] += counts[key]
    measuredStages++
  }
  for (const window of inferenceWindows(initialIds.length, count, chunkSize)) {
    signal.throwIfAborted()
    const { past, sequence: length, total, token } = window
    if (state?.position !== past) throw new Error('継続状態の位置が一致しません。')
    const step = token - 1
    const ids = window.prefill ? initialIds.slice(past, total) : [generated[step - 1]]
    const label = window.prefill && chunkSize ? `Prefill ${past}–${total}` : `Token ${token}`
    const input = { input_ids: int64(ids.map(BigInt), [1, length]) }
    const result = await runModel({ kind: 'embedding', inputs: input, backend }, transferList(input), `${label} · 埋め込み`, bufferBytes(transferList(state.packets)))
    accumulateGpu(result)
    signal.throwIfAborted()
    checkedModelTensors(result.packets!, graphSpec(0).outputs, length, total, true)
    const positions = Array.from({ length: 3 * length }, (_, i) => BigInt(past + i % length))
    const initial = state.packets
    initial.inputs_embeds = getPacket(result, 'inputs_embeds')
    initial.attention_mask = int64(Array.from({ length: total }, () => 1n), [1, total])
    initial.position_ids = int64(positions, [3, 1, length])
    initial.num_logits_to_keep = int64([1n], [])
    // sequential consumes the map and transfers each buffer after its last use.
    state = undefined
    const final = window.emitsToken && token === count
    const output = await sequential(parts, initial, async (part, inputs, transfer, retainedBytes) => {
      signal.throwIfAborted()
      checkedModelTensors(inputs, part.inputs, length, past + length)
      const result = await runModel({ kind: 'decoder', stage: part.stage, inputs, backend, discardFinalState: final,
        contextTokens: past + length, sequenceTokens: length, split: split?.find(value => value.part.stage === part.stage) },
        transfer, `${label} · ${part.stage === 4 ? 'Output Head' : 'Stage ' + part.stage}`, retainedBytes)
      accumulateGpu(result)
      const outputs = part.outputs.filter(spec => !final || !spec.name.startsWith('present'))
      checkedModelTensors(result.packets!, outputs, length, total, true)
      report('推論境界 Tensor 照合完了', { completed: true, token: step + 1, stage: part.stage,
        inputs: part.inputs.length, outputs: outputs.length, contextTokens: past + length })
      return result.packets!
    }, measurement => report('Stage テンソル容量計測', { token: step + 1, ...measurement }),
    name => !final || !name.startsWith('present'), final)
    signal.throwIfAborted()
    if (!final) state = { position: total, packets: nextState(output, total) }
    if (window.prefill && chunkSize) report('Prefill チャンク完了', { completed: true, offset: past, length, contextTokens: total })
    if (!window.emitsToken) continue
    const logits = output.logits
    if (!logits || !['float16', 'float32'].includes(logits.type) || logits.dims.length !== 3 || logits.dims[0] !== 1 || logits.dims[1] !== 1) {
      throw new Error('最終 logits の型または形状が不正です。')
    }
    const values = logits.type === 'float16' ? new Uint16Array(logits.buffer) : new Float32Array(logits.buffer)
    let best = -Infinity
    let id = -1
    for (let i = 0; i < values.length; i++) {
      const value = logits.type === 'float16' ? halfToNumber(values[i]) : values[i]
      if (value > best) { best = value; id = i }
    }
    if (id < 0) throw new Error('生成トークンがありません。')
    if (expectedPrefix?.[step] !== undefined && id !== expectedPrefix[step]) {
      throw new Error('同じ設定の前段階と生成トークンの先頭が一致しません。')
    }
    if (state) report('継続状態サイズ計測', {
      token: step + 1,
      contextTokens: total,
      stateTensors: Object.keys(state.packets).length,
      stateBytes: bufferBytes(transferList(state.packets)),
      logitsBytes: logits.buffer.byteLength,
    })
    generated.push(id)
    const generatedAt = performance.now()
    if (measuredStages) {
      const delta = Object.fromEntries(gpuKeys.map(key => [key, gpuCounts[key] - previousGpuCounts[key]]))
      report('WebGPU トークン計測', { completed: true, token, measuredStages, ...delta, milliseconds: generatedAt - previousTokenAt,
        cumulativeBindGroupsCreated: gpuCounts.bindGroupsCreated, cumulativeBufferBytesCreated: gpuCounts.bufferBytesCreated,
        cumulativeBufferBytesDestroyed: gpuCounts.bufferBytesDestroyed, physicalRelease: '未確認' })
      previousGpuCounts = { ...gpuCounts }
      measuredStages = 0
    }
    if (step === 0) firstTokenAt = generatedAt
    report('実 4B トークン計算完了', { completed: true, token: step + 1, id, contextTokens: total, milliseconds: generatedAt - started, intervalMilliseconds: generatedAt - previousTokenAt })
    previousTokenAt = generatedAt
    // This is a fixed-count diagnostic, not normal chat. The second step uses
    // exactly the previous output state; no context reset or EOS suppression.
  }
  const continuationMilliseconds = performance.now() - firstTokenAt
  if (count > 1 && continuationMilliseconds > 0) {
    report('連続生成速度', { completed: true, tokens: count - 1, milliseconds: continuationMilliseconds,
      tokensPerSecond: (count - 1) * 1000 / continuationMilliseconds })
  }
  return { generated, started }
}
