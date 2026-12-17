import { type Check, type CheckResult, type ProbeUpdate, type Sample, type Outcome } from './autoDiagnosticLog'
import { comparisonModes, type ComparisonMode } from './comparisonModes'
import { stages, type Command, type Request, type Update } from './protocol'

type Result = Omit<CheckResult, 'outcome'> & { outcome: Outcome }
type Report = (sample: Omit<Sample, 'at'>) => void

const diagnosticPrompt = '1 + 1 の答えを数字だけで答えてください。'

function startFullCheck(worker: Worker, mode: ComparisonMode, report: Report, finish: (result: Result) => void) {
  const jspi = mode.backend === 'JSPI'
  let operation: 'inspect' | 'load' | 'generate' | 'release' = 'inspect'
  let detail: string | undefined
  let generationSucceeded = false
  const send = (command: Command) => worker.postMessage({ id: operation, command } satisfies Request)
  worker.onmessage = ({ data }: MessageEvent<Update>) => {
    switch (data.type) {
      case 'stage':
        report({ stage: stages[data.stage][0], values: { workerAt: data.at, phase: data.stage } })
        break
      case 'gpu':
        report({ stage: 'WebGPU の検査結果', values: data.gpu })
        break
      case 'cache':
        if (data.manifest) report({ stage: 'キャッシュの確認', values: { revision: data.manifest.revision } })
        break
      case 'file':
        report({ stage: 'OPFS ファイルの検査', values: { path: data.path, checked: data.checked, total: data.total, milliseconds: data.milliseconds } })
        break
      case 'runtime':
        report({ stage: 'WASM ランタイムの選択', values: data.runtime })
        break
      case 'initialization-trace':
        report({ stage: 'ONNX 初期化の詳細計測', values: { trace: data.trace } })
        break
      case 'weights':
        report({ stage: '外部重みの読み込み', values: data.progress })
        break
      case 'loaded':
        report({ stage: '実 4B 初期化完了', values: { initializationMs: data.milliseconds } })
        break
      case 'metrics':
        report({ stage: '生成の計測値', values: data.metrics })
        break
      case 'error':
        detail = data.error
        break
      case 'rejected':
        finish({ outcome: 'failed', detail: data.reason })
        break
      case 'restart':
        finish({ outcome: 'failed', detail: detail ?? '推論 Worker の再起動要求' })
        break
      case 'finished':
        if (data.id !== operation) break
        if (operation === 'inspect' && data.success) {
          operation = 'load'
          send({ action: 'load', mode: mode.mode, trace: true })
        } else if (operation === 'load' && data.success) {
          operation = 'generate'
          report({ stage: '実 4B の固定入力で生成', values: { phase: 'generate', prompt: diagnosticPrompt } })
          send({ action: 'generate', prompt: diagnosticPrompt })
        } else if (operation === 'generate') {
          generationSucceeded = data.success
          if (data.success) report({ stage: '生成完了', values: { completedPhase: 'generate' } })
          else report({ stage: '生成に失敗', values: { failedPhase: 'generate' } })
          operation = 'release'
          report({ stage: 'モデルセッションの解放', values: { phase: 'release' } })
          send({ action: 'release' })
        } else {
          if (operation === 'release' && data.success) report({ stage: 'モデルセッション解放完了', values: { completedPhase: 'release' } })
          const success = operation === 'release' && data.success && generationSucceeded
          finish({ outcome: success ? 'success' : 'failed', detail })
        }
        break
    }
  }
  send({ action: 'inspect', requestJspi: jspi, ...(jspi && { strictJspi: true }) })
}

export async function runAutoDiagnostic(check: Check, signal: AbortSignal, report: Report, heartbeat: () => void): Promise<Result> {
  const full = comparisonModes.find((mode) => mode.full === check)
  const timeout = full?.mode === 'ultra-low-memory' ? 30 * 60_000 : full ? 15 * 60_000 : 90_000
  let worker: Worker | undefined
  let timer: number | undefined
  let pulse: number | undefined
  let abort: (() => void) | undefined
  let pagehide: ((event: PageTransitionEvent) => void) | undefined
  try {
    signal.throwIfAborted()
    return await new Promise<Result>((resolve, reject) => {
      const publish: Report = (sample) => {
        try {
          report(sample)
        } catch (error) {
          reject(error)
        }
      }
      abort = () => resolve({ outcome: 'interrupted', detail: '利用者が中断しました。' })
      signal.addEventListener('abort', abort, { once: true })
      pagehide = (event) => {
        worker?.terminate()
        // A BFCache page can resume its JavaScript. Stop its queue before then.
        if (event.persisted) resolve({ outcome: 'missing', detail: 'ページ離脱時に完了記録なし（原因不明）' })
      }
      window.addEventListener('pagehide', pagehide)
      try {
        worker = full
          ? new Worker(new URL('./inference.worker.ts', import.meta.url), { type: 'module' })
          : new Worker(new URL('./autoDiagnostic.worker.ts', import.meta.url), { type: 'module' })
      } catch (error) {
        resolve({ outcome: 'failed', detail: String(error) })
        return
      }
      worker.onerror = (event) => {
        event.preventDefault()
        resolve({ outcome: 'failed', detail: event.message || 'Worker エラー' })
      }
      worker.onmessageerror = () => resolve({ outcome: 'failed', detail: 'Worker の応答を読み取れません。' })
      timer = window.setTimeout(() => resolve({ outcome: 'timeout', detail: `制限時間 ${timeout / 1000} 秒` }), timeout)
      pulse = window.setInterval(() => {
        try {
          heartbeat()
        } catch (error) {
          reject(error)
        }
      }, 2_000)
      if (full) {
        startFullCheck(worker, full, publish, resolve)
      } else {
        worker.onmessage = ({ data }: MessageEvent<ProbeUpdate>) => {
          if ('sample' in data) publish(data.sample)
          else resolve(data.result)
        }
        worker.postMessage(check)
      }
    })
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
    if (pagehide) window.removeEventListener('pagehide', pagehide)
    window.clearTimeout(timer)
    window.clearInterval(pulse)
    worker?.terminate()
  }
}
