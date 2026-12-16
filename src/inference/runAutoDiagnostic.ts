import { type Check, type CheckResult, type FullCheck, type ProbeUpdate, type Sample, type Outcome } from './autoDiagnosticLog'
import { stages, type Request, type Update } from './protocol'

type Result = Omit<CheckResult, 'outcome'> & { outcome: Outcome }
type Report = (sample: Omit<Sample, 'at'>) => void

function startFullCheck(worker: Worker, check: FullCheck, report: Report, finish: (result: Result) => void) {
  const ultra = check === '4b-ultra'
  const inspectId = 'diagnostic-inspect'
  const loadId = 'diagnostic-load'
  let detail: string | undefined
  let loading = false
  const send = (request: Request) => worker.postMessage(request)
  worker.onmessage = ({ data }: MessageEvent<Update>) => {
    switch (data.type) {
      case 'stage':
        report({ stage: stages[data.stage][0], values: { workerAt: data.at } })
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
        if (!loading && data.id === inspectId && data.success) {
          loading = true
          send({ id: loadId, command: { action: 'load', mode: ultra ? 'ultra-low-memory' : 'standard', trace: true } })
        } else {
          finish({ outcome: data.success ? 'success' : 'failed', detail })
        }
        break
    }
  }
  send({ id: inspectId, command: { action: 'inspect', requestJspi: ultra } })
}

export async function runAutoDiagnostic(check: Check, signal: AbortSignal, report: Report, heartbeat: () => void): Promise<Result> {
  const full = check === '4b-standard' || check === '4b-ultra'
  const timeout = check === '4b-ultra' ? 30 * 60_000 : full ? 15 * 60_000 : 90_000
  let worker: Worker | undefined
  let timer: number | undefined
  let pulse: number | undefined
  let abort: (() => void) | undefined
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
        startFullCheck(worker, check, publish, resolve)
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
    window.clearTimeout(timer)
    window.clearInterval(pulse)
    worker?.terminate()
  }
}
