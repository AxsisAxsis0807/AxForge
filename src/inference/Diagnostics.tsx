import { useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import { dtype, engine, generationLimit, modelId, promptLimit, type Command, type Gpu,
  type LoadMode, type Manifest, type Metrics, type Phase, type Update } from './protocol'

const labels: Record<Phase, string> = {
  checking: '環境確認中',
  idle: '待機中',
  downloading: '取得中',
  loading: '読み込み中',
  ready: '読み込み済み',
  generating: '生成中',
  stopping: '停止処理中',
  releasing: '解放中',
  clearing: 'キャッシュ削除中',
}

const loadModes: Record<LoadMode, string> = {
  standard: '標準',
  opfs: 'OPFS から範囲読み込み（実験）',
  'no-folding': 'Constant Folding 無効（実験）',
}

function bytes(value?: number) {
  if (value === undefined) return '未取得'
  return value >= 1024 ** 3
    ? `${(value / 1024 ** 3).toFixed(2)} GiB`
    : `${(value / 1024 ** 2).toFixed(2)} MiB`
}

function time(value?: number) {
  return value === undefined ? '未計測' : `${value.toFixed(0)} ms`
}

export default function Diagnostics() {
  const worker = useRef<Worker | null>(null)
  const pending = useRef(true)
  const [epoch, setEpoch] = useState(0)
  const [phase, setPhase] = useState<Phase>('checking')
  const [mode, setMode] = useState<LoadMode>('standard')
  const [stage, setStage] = useState('')
  const [gpu, setGpu] = useState<Gpu>()
  const [manifest, setManifest] = useState<Manifest | null>(null)
  const [progress, setProgress] = useState<Extract<Update, { type: 'progress' }>>()
  const [initializeMs, setInitializeMs] = useState<number>()
  const [metrics, setMetrics] = useState<Metrics>()
  const [error, setError] = useState('')
  const [output, setOutput] = useState('')
  const [prompt, setPrompt] = useState('')
  const [copyStatus, setCopyStatus] = useState('')

  useEffect(() => {
    let instance: Worker
    try {
      instance = new Worker(new URL('./inference.worker.ts', import.meta.url), { type: 'module' })
    } catch (cause) {
      setError(`推論 Worker を起動できませんでした: ${String(cause)}`)
      setPhase('idle')
      return
    }
    worker.current = instance
    instance.onmessage = ({ data }: MessageEvent<Update>) => {
      if (worker.current !== instance) return
      switch (data.type) {
        case 'status':
          pending.current = data.phase !== 'idle' && data.phase !== 'ready'
          setPhase(data.phase)
          break
        case 'stage': setStage(data.stage); break
        case 'gpu': setGpu(data.gpu); break
        case 'cache': setManifest(data.manifest); break
        case 'progress': setProgress(data); break
        case 'loaded': setInitializeMs(data.milliseconds); break
        case 'restart':
          instance.terminate()
          worker.current = null
          pending.current = true
          setGpu(undefined)
          setManifest(null)
          setInitializeMs(undefined)
          setPhase('checking')
          setEpoch((value) => value + 1)
          break
        case 'text': setOutput((previous) => previous + data.text); break
        case 'metrics': setMetrics(data.metrics); break
        case 'error': setError(data.error); break
      }
    }
    instance.onerror = (event) => {
      if (worker.current !== instance) return
      setGpu(undefined)
      setManifest(null)
      setError(event.message || '推論 Worker が異常終了しました。')
      setPhase('idle')
      instance.terminate()
      worker.current = null
    }
    instance.postMessage({ action: 'inspect' } satisfies Command)
    return () => {
      instance.terminate()
      worker.current = null
    }
  }, [epoch])

  function send(command: Command, next?: Phase) {
    if (!worker.current) {
      setError('推論 Worker を再起動してください。')
      return
    }
    if (next) {
      if (pending.current) return
      pending.current = true
      setPhase(next)
      setError('')
    }
    worker.current.postMessage(command)
  }

  function reset() {
    worker.current?.terminate()
    worker.current = null
    pending.current = true
    setGpu(undefined)
    setManifest(null)
    setInitializeMs(undefined)
    setStage('')
    setError('')
    setPhase('checking')
    setProgress(undefined)
    setEpoch((current) => current + 1)
  }

  const rows = [
    ['モデル', modelId],
    ['量子化', `${dtype}（4-bit 重み / FP16）`],
    ['推論エンジン', engine],
    ['状態', labels[phase]],
    ['初期化設定', loadModes[mode]],
    ['初期化工程', stage || '未開始'],
    ['WebGPU', gpu ? gpu.detail : '確認中'],
    ['shader-f16', gpu?.shaderF16 === undefined ? '未取得' : gpu.shaderF16 ? '対応' : '非対応'],
    ['GPU バッファ上限', bytes(gpu?.maxBufferSize)],
    ['GPU ストレージバッファ割り当て上限', bytes(gpu?.maxStorageBufferBindingSize)],
    ['シェーダーステージあたりのストレージバッファ上限', gpu?.maxStorageBuffersPerShaderStage ?? '未取得'],
    ['キャッシュ容量（実測）', manifest ? bytes(Object.values(manifest.files).reduce((sum, size) => sum + size, 0)) : '取得未完了'],
    ['配布リビジョン', manifest?.revision ?? '取得未完了'],
    ['配布元のモデルライセンス表記', manifest?.license ?? '未取得'],
    ['オリジンのストレージ使用量（概算）', bytes(gpu?.storageUsage)],
    ['オリジンのストレージ上限（概算）', bytes(gpu?.storageQuota)],
    ['RAM / GPU メモリ使用量', 'ブラウザから取得不可'],
    ['初期化時間', time(initializeMs)],
    ['最初の生成トークンまで', time(metrics?.firstTokenMs)],
    ['生成トークン数', metrics?.tokens ?? '未計測'],
    ['生成速度', metrics?.tokensPerSecond === undefined ? '未計測' : `${metrics.tokensPerSecond.toFixed(2)} tokens/sec`],
    ['エラー', error || 'なし'],
  ] as const

  async function copy() {
    try {
      await navigator.clipboard.writeText(rows.map(([label, value]) => `${label}\t${value}`).join('\n'))
      setCopyStatus('診断結果をコピーしました。')
    } catch {
      setCopyStatus('コピーできませんでした。診断結果を選択してコピーしてください。')
    }
  }

  const supported = gpu?.status === 'available'
  return (
    <div className="diagnostics-content">
      <p>Qwen3.5 4B をこの端末で検証します。モデル取得には数 GB の通信とストレージが必要です。画面を閉じても実行中の処理は続きます。</p>
      <dl className="diagnostic-values">
        {rows.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {error && <p role="alert" className="diagnostic-error">{error}</p>}
      {progress && (
        <div className="download-progress">
          <span>{progress.file} · {bytes(progress.received)}{progress.total ? ` / ${bytes(progress.total)}` : ''}</span>
          {phase === 'downloading' && <progress aria-label="モデル取得進捗" max={progress.total || 1} value={progress.total ? progress.received : undefined} />}
        </div>
      )}
      <div className="diagnostic-actions">
        <button disabled={!supported || phase !== 'idle'} onClick={() => {
          setProgress(undefined)
          send({ action: 'download' }, 'downloading')
        }}>{manifest ? 'キャッシュを検査・修復' : 'モデルをダウンロード / 修復'}</button>
        {phase === 'downloading' && <button onClick={() => send({ action: 'cancelDownload' })}>取得を中断</button>}
        <label className="diagnostic-input">
          初期化設定
          <select value={mode} disabled={phase !== 'idle'} onChange={(event) => setMode(event.target.value as LoadMode)}>
            {Object.entries(loadModes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <button disabled={!supported || !manifest || phase !== 'idle'} onClick={() => {
          setStage('キャッシュ検査')
          setInitializeMs(undefined)
          send({ action: 'load', mode }, 'loading')
        }}>モデルを読み込む</button>
        <button disabled={phase !== 'ready'} onClick={() => send({ action: 'release' }, 'releasing')}>モデルを解放</button>
        <button disabled={phase !== 'idle'} onClick={() => {
          setProgress(undefined)
          send({ action: 'clear' }, 'clearing')
        }}>キャッシュを削除</button>
        <button disabled={phase === 'downloading' || phase === 'clearing'} onClick={reset}>推論 Worker を再起動</button>
      </div>
      <label className="diagnostic-input">
        テスト文章（入力上限 {promptLimit} トークン、生成上限 {generationLimit} トークン）
        <textarea value={prompt} rows={3} maxLength={2048} onChange={(event) => setPrompt(event.target.value)} />
      </label>
      <div className="diagnostic-actions">
        <button disabled={phase !== 'ready' || !prompt.trim()} onClick={() => {
          setOutput('')
          setMetrics(undefined)
          send({ action: 'generate', prompt: prompt.trim() }, 'generating')
        }}>推論を開始</button>
        <button disabled={phase !== 'generating'} onClick={() => send({ action: 'stop' })}>推論を停止</button>
        <button onClick={copy}><Copy size={16} aria-hidden="true" /> 診断結果をコピー</button>
      </div>
      {copyStatus && <p role="status">{copyStatus}</p>}
      {output && <section aria-label="生成結果" className="diagnostic-output">{output}</section>}
    </div>
  )
}
