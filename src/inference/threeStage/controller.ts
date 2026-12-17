import fixtureData from './fixture.json'
import { plan } from './recipe'
import { sequential, halfToNumber, type Step } from './sequential'
import { getPacket, type Backend, type Job, type Reporter, type Request, type Result, type WorkerMessage } from './protocol'
import { float32, int64, transferList, validatePacket, zero, type Packets } from './tensors'

type Runner = (job: Job, transfer: ArrayBuffer[], label: string) => Promise<Result>
const fixture = fixtureData as { full: string; weights: string; stages: (Step & { graph: string })[] }

export function workerRunner(signal: AbortSignal, report: Reporter): Runner {
  return async (job, transfer, label) => {
    signal.throwIfAborted()
    const id = crypto.randomUUID()
    report(label + ' · Worker 起動要求', { id })
    const worker = new Worker(new URL('./stage.worker.ts', import.meta.url), { type: 'module' })
    let timeout: number | undefined
    let onAbort: (() => void) | undefined
    let onPageHide: (() => void) | undefined
    let succeeded = false
    try {
      const result = await new Promise<Result>((resolve, reject) => {
        onAbort = () => reject(new DOMException('利用者による中断', 'AbortError'))
        onPageHide = () => reject(new DOMException('ページ離脱', 'AbortError'))
        signal.addEventListener('abort', onAbort, { once: true })
        window.addEventListener('pagehide', onPageHide, { once: true })
        if (signal.aborted) { onAbort(); return }
        const armTimeout = () => {
          window.clearTimeout(timeout)
          timeout = window.setTimeout(() => reject(new Error(label + ' の制限時間を超えました。')),
            job.kind === 'decoder' || job.kind === 'embedding' ? 30 * 60_000 : 120_000)
        }
        armTimeout()
        worker.onerror = event => { event.preventDefault(); reject(new Error(event.message || 'Worker エラー')) }
        worker.onmessageerror = () => reject(new Error('Worker 応答の読み取りに失敗しました。'))
        worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
          if (data.id !== id) return
          try {
            if ('event' in data) {
              if (job.kind === 'verify' && data.event.phase === 'キャッシュ検査') armTimeout()
              report(label + ' · ' + data.event.phase, data.event.values)
            }
            else if ('error' in data) reject(new Error(data.error))
            else resolve(data.result)
          } catch (error) { reject(error) }
        }
        worker.postMessage({ id, job } satisfies Request, transfer)
      })
      succeeded = true
      return result
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
      if (onPageHide) window.removeEventListener('pagehide', onPageHide)
      window.clearTimeout(timeout)
      worker.terminate()
      report(label + ' · Worker 終了要求完了')
      if (succeeded) report(label + ' · 検査完了')
    }
  }
}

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

export async function runFixture(backend: Backend, signal: AbortSignal, report: Reporter) {
  return withDiagnosticLock(false, async () => {
    const run = workerRunner(signal, report)
    const initial = () => ({ x: float32([0,1,2,3], [4]), state: float32([1,1,1,1], [4]) })
    const inputs = initial()
    const reference = (await run({ kind: 'fixture', graph: fixture.full, weights: fixture.weights, inputs, backend },
      transferList(inputs), '小型・分割前')).packets!
    const output = await sequential(fixture.stages, initial(), async (step, feeds, transfer) => {
      const stage = fixture.stages.find(s => s.stage === step.stage)!
      return (await run({ kind: 'fixture', graph: stage.graph, weights: fixture.weights, inputs: feeds, backend },
        transfer, '小型 Stage ' + step.stage)).packets!
    })
    for (const name of ['y', 's1']) {
      const a = new Uint8Array(reference[name].buffer)
      const b = new Uint8Array(output[name].buffer)
      if (a.length !== b.length || a.some((v, i) => b[i] !== v)) throw new Error('小型の分割前後の数値が一致しません。')
    }
    const values = [...new Float32Array(output.y.buffer)]
    if (values.join(',') !== '8,11,14,17') throw new Error('小型の期待値と一致しません。')
    report('小型比較合格', { output: values, state: [...new Float32Array(output.s1.buffer)] })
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
  for (const [name, packet] of Object.entries(outputs)) {
    if (name.startsWith('present')) state[name.replace(/^present/, 'past')] = packet
  }
  if (Object.keys(state).length !== 64) throw new Error('モデル状態の出力が不足しています。')
  for (const stage of plan.stages) for (const spec of stage.inputs) {
    if (spec.name.startsWith('past_')) {
      const packet = validatePacket(state[spec.name], spec)
      if (packet.dims[0] !== 1 || (spec.shape.includes('past_sequence_length') && packet.dims[spec.shape.indexOf('past_sequence_length')] !== total)) {
        throw new Error(`状態のコンテキスト長が不一致: ${spec.name}`)
      }
    }
  }
  return state
}

// First-token diagnostic only by default. Two-token continuation can be selected
// after a successful real one-token run. No sampling or production chat path.
export async function generateDiagnostic(prompt: string, count: 1 | 2, backend: Backend, signal: AbortSignal, report: Reporter) {
  return withDiagnosticLock(true, async () => {
    const run = workerRunner(signal, report)
    const checked = await run({ kind: 'verify' }, [], '固定キャッシュ')
    if (checked.hashes?.length !== 3) throw new Error('分割グラフを検証できませんでした。')
    const tokenized = await run({ kind: 'tokenize', prompt }, [], 'トークナイザー')
    if (!tokenized.ids?.length) throw new Error('入力トークンを生成できませんでした。')
    report('入力トークン計測', { inputTokens: tokenized.ids.length, requestedOutputTokens: count })
    let ids = tokenized.ids
    let state = startState()
    let past = 0
    const generated: number[] = []
    const started = performance.now()
    for (let step = 0; step < count; step++) {
      signal.throwIfAborted()
      const length = ids.length
      const input = { input_ids: int64(ids.map(BigInt), [1, length]) }
      const result = await run({ kind: 'embedding', inputs: input, backend }, transferList(input), `Token ${step + 1} · 埋め込み`)
      const positions = Array.from({ length: 3 * length }, (_, i) => BigInt(past + i % length))
      const initial: Packets = {
        ...state, inputs_embeds: getPacket(result, 'inputs_embeds'),
        attention_mask: int64(Array.from({ length: past + length }, () => 1n), [1, past + length]),
        position_ids: int64(positions, [3, 1, length]),
        num_logits_to_keep: int64([1n], []),
      }
      // After transfer, the previous token/state buffers must not be reused.
      state = {}
      const output = await sequential(plan.stages, initial, async (part, inputs, transfer) =>
        (await run({ kind: 'decoder', stage: part.stage, inputs, backend, discardFinalState: step + 1 === count, contextTokens: past + length }, transfer, `Token ${step + 1} · Stage ${part.stage}`)).packets!, measurement => report('Stage テンソル容量計測', { token: step + 1, ...measurement }),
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
      report('実 4B トークン計算完了', { token: step + 1, id, contextTokens: past, milliseconds: performance.now() - started })
      // This is a fixed-count diagnostic, not normal chat. The second step uses
      // exactly the previous output state; no context reset or EOS suppression.
    }
    state = {}
    const decoded = await run({ kind: 'decode', ids: generated }, [], 'デコード')
    return { ids: generated, text: decoded.text ?? '', milliseconds: performance.now() - started }
  })
}
