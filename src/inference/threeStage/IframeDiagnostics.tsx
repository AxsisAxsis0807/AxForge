import { useEffect, useRef, useState } from 'react'
import { buildId } from '../protocol'
import { CrossSiteIframeBackend, type StageStatus } from './iframeBackend'
import { stageIds } from './iframeProtocol'
import type { JournalEvent } from './protocol'

export default function IframeDiagnostics({ disabled, onRunning }: {
  disabled: boolean
  onRunning: (value: boolean) => void
}) {
  const [urls, setUrls] = useState(() => stageIds.map(stage =>
    (import.meta.env['VITE_IFRAME_STAGE_' + stage + '_URL'] as string | undefined) ?? ''))
  const [stages, setStages] = useState<StageStatus[]>([])
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState('未接続')
  const [output, setOutput] = useState<number[]>()
  const [error, setError] = useState('')
  const [log, setLog] = useState<JournalEvent[]>([])
  const [copyStatus, setCopyStatus] = useState('')
  const [copyText, setCopyText] = useState('')
  const operation = useRef(false)
  const stopping = useRef(false)
  const mounted = useRef(false)
  const latestStatus = useRef(new Map<number, StageStatus>())
  const [backend] = useState(() => new CrossSiteIframeBackend(status => {
    if (!mounted.current) return
    setStages(current => [...current.filter(item => item.stage !== status.stage), status])
    if (status.error) setPhase('異常終了・解放済み')
    const previous = latestStatus.current.get(status.stage)
    latestStatus.current.set(status.stage, status)
    if (status.state !== previous?.state || status.milliseconds !== previous.milliseconds) {
      report('Stage ' + status.stage + ' · ' + status.state, status)
    }
  }))
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      backend.stop()
    }
  }, [backend])
  const connected = stages.length === 3 && stages.every(stage => stage.state === '待機中')
  const live = stages.some(stage => !stage.state.endsWith('解放済み'))

  function report(phase: string, values?: Record<string, unknown>) {
    setLog(current => [...current.slice(-199), { at: Date.now(), phase, values }])
  }

  async function start(kind: 'connect' | 'run') {
    if (operation.current) return
    operation.current = true
    stopping.current = false
    setError('')
    setOutput(undefined)
    setBusy(true)
    onRunning(true)
    setPhase(kind === 'connect' ? '接続・初期化中' : '小型モデル比較中')
    try {
      if (kind === 'connect') {
        await backend.connect(urls)
        setPhase('3 ステージ接続済み')
      } else {
        const result = await backend.run(report)
        setOutput(result)
        setPhase('小型比較合格')
      }
    } catch (cause) {
      if (mounted.current && !stopping.current) {
        setError(String(cause))
        setPhase('失敗')
        report('失敗', { error: String(cause) })
      }
    } finally {
      operation.current = false
      if (mounted.current) {
        setBusy(false)
        onRunning(false)
      }
    }
  }

  function stop() {
    stopping.current = true
    backend.stop()
    setPhase('停止・解放済み')
    report('停止・解放済み')
  }

  async function copy() {
    const text = JSON.stringify({ build: buildId, userAgent: navigator.userAgent, phase, stages, output, error, log }, null, 2)
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus('iframe 診断ログをコピーしました。')
    } catch {
      setCopyText(text)
      setCopyStatus('診断ログを選択してコピーしてください。')
    }
  }

  return <section className="grid gap-2" aria-label="別サイト iframe 診断">
    <p>各ステージの iframe URL を設定し、小型モデルで出力を比較します。ブラウザーのプロセス分離や物理 RAM の解放時刻はこの診断では計測できません。</p>
    {stageIds.map(stage => {
      const status = stages.find(item => item.stage === stage)
      return <div key={stage} className="grid gap-1">
        <label className="grid gap-1">Stage {stage} URL
          <input type="url" value={urls[stage - 1]} disabled={disabled || busy || live}
            onChange={event => setUrls(current => current.map((value, index) => index === stage - 1 ? event.target.value : value))} />
        </label>
        <p className="break-all">Stage {stage} · {status?.state ?? '未接続'} · {status?.origin ?? 'origin 未確定'}
          {status?.milliseconds !== undefined && <> · {status.timing} {status.milliseconds.toFixed(1)} ms</>}
          {status?.heartbeatMs !== undefined && <> · ハートビート {status.heartbeatMs.toFixed(1)} ms</>}
        </p>
        {status?.error && <p role="alert">{status.error}</p>}
      </div>
    })}
    <div className="diagnostic-actions">
      <button disabled={disabled || busy || live || urls.some(url => !url.trim())} onClick={() => void start('connect')}>9. 3 ステージ接続・再接続</button>
      <button disabled={disabled || busy || !connected} onClick={() => void start('run')}>10. iframe 小型三分割テスト</button>
      <button disabled={!live && !busy} onClick={stop}>11. iframe 停止・解放</button>
      <button disabled={!log.length} onClick={() => void copy()}>12. iframe 診断ログをコピー</button>
    </div>
    <p role="status">{phase}{output && <> · 出力 {output.join(', ')}</>}</p>
    {error && <p role="alert">{error}</p>}
    {copyStatus && <p role="status">{copyStatus}</p>}
    {copyText && <textarea aria-label="iframe 診断ログ" rows={6} readOnly value={copyText} />}
  </section>
}
