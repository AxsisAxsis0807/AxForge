import type { RuntimeDiagnostic } from './runtimeDiagnostic'
import MemoryDiagnostics from './MemoryDiagnostics'
import { MemoryBudget, modelBudgetBytes, modelReserveBytes } from './memoryBudget'
import { checkTrialPrefix, fixedTrialPrompt } from './trial'
import { partitionLoad } from './partitionLoad'
import IframeDiagnostics from './IframeDiagnostics'
import CacheRecoveryPanel from '../CacheRecoveryPanel'
import { useEffect, useRef, useState } from 'react'
import { buildId } from '../protocol'
import { diagnoseTokenizer, diagnoseOutputHead, generateDiagnostic, runFixture, verifyCachedGraphs } from './controller'
import { plan } from './recipe'
import type { Backend, JournalEvent } from './protocol'

const journalKey = 'axforge-three-stage-v1'
type Outcome = 'running' | 'success' | 'failed' | 'cancelled'
type Check = 'fixture' | 'verify' | 'tokenizer' | 'head' | 'real-one' | 'real-two'
type Journal = {
  id: string; build: string; revision: string; check: Check; backend: Backend; started: number;
  events: JournalEvent[]; outcome: Outcome; finished?: number; error?: string; result?: unknown
}
const names: Record<Check, string> = {
  fixture: '小型モデルの比較', verify: '既存キャッシュの検証', head: 'Output Head 分離診断', tokenizer: 'Tokenizer 互換性比較', 'real-one': '実 4B 1 トークン', 'real-two': '実 4B 2 トークン',
}
function load(): Journal | undefined {
  try {
    const raw = localStorage.getItem(journalKey)
    if (!raw) return undefined
    const value = JSON.parse(raw) as Journal
    return value && Array.isArray(value.events) && typeof value.started === 'number' ? value : undefined
  } catch { return undefined }
}

export default function ThreeStageDiagnostics({ onRunning }: { onRunning: (value: boolean) => void }) {
  const [budgetMiB, setBudgetMiB] = useState('')
  const [reserveMiB, setReserveMiB] = useState('0')
  const [backend, setBackend] = useState<Backend>('Asyncify')
  const [previous] = useState(load)
  const [journal, setJournal] = useState<Journal>()
  const [fixturePass, setFixturePass] = useState<RuntimeDiagnostic>()
  const [verified, setVerified] = useState(false)
  const [onePass, setOnePass] = useState<{ backend: Backend; prompt: string; ids: number[] }>()
  const [prompt, setPrompt] = useState(fixedTrialPrompt)
  const [firstTrial, setFirstTrial] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [copyText, setCopyText] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const controller = useRef<AbortController | null>(null)
  const [running, setRunning] = useState(false)
  const [repairing, setRepairing] = useState(false)
  const [iframeSelected, setIframeSelected] = useState(false)
  const [headBudgetPassed, setHeadBudgetPassed] = useState(false)
  const [iframeRunning, setIframeRunning] = useState(false)
  const [presetRequest, setPresetRequest] = useState(0)
  const blocked = running || repairing || iframeRunning
  function recoveryRunning(value: boolean) {
    setRepairing(value)
    if (value) {
      setHeadBudgetPassed(false)
      setVerified(false)
      setOnePass(undefined)
      setConfirmed(false)
    }
    onRunning(value)
  }
  useEffect(() => () => controller.current?.abort(), [])
  const totalSteps = journal ? ({ fixture: 5, verify: 1, head: 1, tokenizer: 2, 'real-one': 8, 'real-two': 13 } as const)[journal.check] : 0
  const finishedSteps = journal?.events.filter(e => e.phase.endsWith(' · 検査完了')).length ?? 0
  const budgetBytes = Math.floor(Number(budgetMiB) * 1048576)
  const reserveBytes = Math.floor(Number(reserveMiB) * 1048576)
  const budgetSet = Number.isSafeInteger(budgetBytes) && Number.isSafeInteger(reserveBytes) &&
    reserveBytes >= 0 && budgetBytes > reserveBytes
  const realAllowed = headBudgetPassed && budgetSet && fixturePass?.backend === backend && verified && confirmed && prompt.trim() !== ''
  async function start(check: Check, preparePreset = false) {
    if (controller.current) return
    if (check === 'fixture') setFixturePass(undefined)
    if (check === 'verify') setVerified(false)
    if (check === 'head') setHeadBudgetPassed(false)
    if (check === 'real-one') setOnePass(undefined)
    setConfirmed(false)
    setCopyText('')
    setCopyStatus('')
    const abort = new AbortController()
    controller.current = abort
    setRunning(true)
    onRunning(true)
    let value: Journal = { id: crypto.randomUUID(), build: buildId, revision: plan.revision,
      check, backend, started: Date.now(), events: [], outcome: 'running' }
    let persisted = false
    function save(required = false) {
      // First event is inside the exclusive diagnostic lock. A rejected lock
      // request must not overwrite another tab's active journal.
      try {
        localStorage.setItem(journalKey, JSON.stringify(value))
        persisted = true
      } catch {
        setCopyStatus('永続診断ログの保存に失敗しました。現在の結果はコピーできます。')
        if ((required || !persisted) && (check === 'real-one' || check === 'real-two') && value.outcome === 'running') {
          throw new Error('開始前の診断記録を保存できません。実4Bを保留します。')
        }
      }
      setJournal(value)
    }
    function report(phase: string, values?: Record<string, unknown>) {
      const replaceable = phase.endsWith(' · 詳細計測') || phase.endsWith(' · 重み範囲読み込み')
      const events = replaceable ? value.events.filter(e => e.phase !== phase) : value.events
      const updated = [...events, { phase, at: Date.now(), values }]
      if (updated.length > 220) {
        const discard = updated.findIndex(e => !e.phase.endsWith(' · 検査完了'))
        if (discard >= 0) updated.splice(discard, 1)
      }
      value = { ...value, events: updated }
      save(phase.endsWith(' 開始') || phase.endsWith('Worker 起動要求'))
    }
    setJournal(value)
    try {
      let result: unknown
      const budget = budgetSet ? new MemoryBudget(budgetBytes, report, reserveBytes) : undefined
      if (check === 'fixture') result = await runFixture(backend, abort.signal, report, undefined, budget, setFixturePass)
      else if (check === 'verify') result = await verifyCachedGraphs(abort.signal, report)
      else if (check === 'tokenizer') result = await diagnoseTokenizer(abort.signal, report)
      else if (check === 'head') {
        const diagnosis = await diagnoseOutputHead(abort.signal, report,
          new MemoryBudget(modelBudgetBytes, report, modelReserveBytes))
        abort.signal.throwIfAborted()
        setHeadBudgetPassed(diagnosis.withinBudget)
        result = diagnosis
      }
      else {
        const generated = await generateDiagnostic(prompt, check === 'real-one' ? 1 : 2, backend, abort.signal, report, undefined, budget,
          check === 'real-two' ? onePass?.ids : undefined, undefined, fixturePass)
        if (check === 'real-two') checkTrialPrefix(generated.ids, onePass?.ids)
        else { setOnePass({ backend, prompt, ids: generated.ids }); setFirstTrial(true) }
        result = generated
      }
      value = { ...value, outcome: 'success', result, finished: Date.now() }
      save()
      if (check === 'verify') setVerified(true)
      if (preparePreset && check === 'head' && result && typeof result === 'object' && 'withinBudget' in result && result.withinBudget) {
        setIframeSelected(true)
        setPresetRequest(value => value + 1)
      }
    } catch (error) {
      value = { ...value, outcome: abort.signal.aborted ? 'cancelled' : 'failed', error: String(error), finished: Date.now() }
      if (persisted) save()
      else setJournal(value)
    } finally {
      controller.current = null
      setRunning(false)
      onRunning(false)
    }
  }

  function exportJournal() {
    const text = JSON.stringify({ current: journal, previous, ram: '計測不能', userAgent: navigator.userAgent }, null, 2)
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'axforge-three-stage-' + (journal?.id ?? previous?.id ?? 'diagnostic') + '.json'
    document.body.appendChild(link)
    try { link.click() } finally {
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    }
  }

  async function copy() {
    const text = JSON.stringify({ current: journal, previous, ram: '計測不能', userAgent: navigator.userAgent }, null, 2)
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus('三段階診断結果をコピーしました。')
    } catch {
      setCopyText(text)
      setCopyStatus('診断結果を選択してコピーしてください。')
    }
  }
  return <section className="grid min-w-0 gap-3" aria-label="三段階推論実験">
    <strong>三段階推論実験（12 / 12 / 8 層）</strong>
    <p>既存キャッシュの固定グラフを端末内で再構築し、1 ステージずつ実行・解放します。Safari を前面に保ち、端末をロックしないでください。実 4B は未検証で、処理が長時間かかったりページが終了したりする可能性があります。</p>
    <CacheRecoveryPanel disabled={running || iframeRunning} onRunning={recoveryRunning} onRepaired={() => void start('verify')} />
    <label className="grid gap-1">WASM ランタイム
      <select value={backend} disabled={blocked} onChange={e => { setBackend(e.target.value as Backend); setConfirmed(false); setOnePass(undefined) }}>
        <option value="Asyncify">Asyncify（同期 OPFS 範囲読み込み）</option>
        <option value="JSPI">JSPI（Blob 範囲読み込み）</option>
      </select>
    </label>
    <div className="diagnostic-actions">
      <button disabled={blocked || iframeSelected || (!!budgetMiB && !budgetSet)} onClick={() => void start('fixture')}>4. 小型三分割テスト</button>
      <button disabled={blocked} onClick={() => void start('verify')}>5. 既存キャッシュ・3 グラフ検証</button>
      <button disabled={blocked} onClick={() => void start('head')}>Output Head 分離とメモリ予算を確認</button>
      <button disabled={blocked} onClick={() => void start('tokenizer')}>Tokenizer の互換性を比較</button>
    </div>
    <p>小型比較: {fixturePass?.backend === backend ? '合格' : '未確認'} · グラフ検証: {verified ? '合格' : '未確認'}</p>
    <details>
      <summary>5a. 現行分割の負荷見積もり</summary>
      <p>固定グラフの定義から、128 トークンの初回入力を想定した容量を計算します。</p>
      {partitionLoad(128, 128).map(stage => <p key={stage.stage}>Stage {stage.stage} · Linear {stage.linearAttentionLayers} 層 ·
        Full {stage.fullAttentionLayers} 層 · 重み参照 {(stage.weightReferenceBytes / 1048576).toFixed(1)} MiB ·
        最大単一重み {(stage.largestWeightReadBytes / 1048576).toFixed(1)} MiB ·
        段間 Tensor {(stage.intermediateTransferBytes / 1048576).toFixed(1)} MiB</p>)}
    </details>
    <label>5b. Sequential の管理対象メモリ予算 (MiB)
      <input type="number" min="0.001" step="any" disabled={blocked} value={budgetMiB} onChange={e => {
        setBudgetMiB(e.target.value); setConfirmed(false); setOnePass(undefined)
      }} />
    </label>
    <label>5c. Sequential の安全余裕 (MiB)
      <input type="number" min="0" step="any" disabled={blocked} value={reserveMiB} onChange={e => {
        setReserveMiB(e.target.value); setConfirmed(false); setOnePass(undefined)
      }} />
    </label>
    <label className="grid gap-1">実 4B テスト文章
      <textarea rows={3} readOnly={!firstTrial} disabled={blocked} value={prompt} onChange={e => { setPrompt(e.target.value); setConfirmed(false); setOnePass(undefined) }} />
    </label>
    <label className="flex gap-2 items-center">
      <input type="checkbox" disabled={blocked} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
      ページが終了する可能性を確認し、実 4B を実行する
    </label>
    <div className="diagnostic-actions">
      <button disabled={blocked || iframeSelected || !realAllowed} onClick={() => void start('real-one')}>6. 実 4B 1 トークン</button>
      <button disabled={blocked || iframeSelected || !realAllowed || onePass?.backend !== backend || onePass.prompt !== prompt}
        onClick={() => void start('real-two')}>7. 実 4B 2 トークン（状態継続）</button>
      {running && <button onClick={() => controller.current?.abort()}>三段階推論を中断</button>}
      <button disabled={!journal && !previous} onClick={() => void copy()}>三段階診断結果をコピー</button>
      <button disabled={!journal && !previous} onClick={exportJournal}>診断結果を JSON ファイルで保存</button>
    </div>
    {journal && <div role="status" className="grid gap-1">
      <strong>{names[journal.check]} · {journal.outcome === 'running' ? '実行中' : journal.outcome === 'success' ? '成功' : journal.outcome === 'cancelled' ? '中断' : '失敗'}</strong>
      <span>{journal.events.at(-1)?.phase ?? 'ロック取得待ち'}</span>
      <progress aria-label="三段階工程完了率" max={totalSteps} value={finishedSteps} />
      <span>{Math.floor(100 * finishedSteps / Math.max(1, totalSteps))}% · {finishedSteps} / {totalSteps} Worker 検査完了（時間・メモリの割合ではありません）</span>
      {journal.error && <p role="alert">{journal.error}</p>}
      {journal.check === 'head' && journal.result && typeof journal.result === 'object' && 'withinBudget' in journal.result
        ? <p>分離後の事前見積もり: {journal.result.withinBudget ? '全工程が 1280 MiB 以内' : '1280 MiB を超える工程があります'}</p>
        : journal.result !== undefined && <code className="break-all">{JSON.stringify(journal.result)}</code>}
    </div>}
    {previous && <details>
      <summary>前回の記録: {previous.outcome === 'running' ? '完了記録なし（原因不明・別タブ実行中の可能性あり）' : previous.outcome}</summary>
      <p>{names[previous.check]} · {previous.events.at(-1)?.phase}</p>
      <code className="break-all">{JSON.stringify(previous)}</code>
    </details>}
    {journal && previous && journal.check === previous.check && journal.backend === previous.backend &&
      journal.revision === previous.revision && journal.outcome === 'success' && previous.outcome === 'success' &&
      journal.finished !== undefined && previous.finished !== undefined && <details>
      <summary>前回との所要時間比較</summary>
      <p>同じ検査種類・ランタイム・モデルリビジョンの記録です。入力文章、端末状態、ビルドの違いは統制されていません。</p>
      <p>前回: {((previous.finished - previous.started) / 1000).toFixed(2)} 秒</p>
      <p>今回: {((journal.finished - journal.started) / 1000).toFixed(2)} 秒</p>
      <p>差（今回 − 前回）: {((journal.finished - journal.started - previous.finished + previous.started) / 1000).toFixed(2)} 秒</p>
      <p>ビルド: {previous.build} → {journal.build}</p>
    </details>}
    {journal && journal.events.some(event => event.phase === '継続状態サイズ計測') && <details>
      <summary>トークン別の継続状態容量</summary>
      <p>論理バッファ容量のみ。端末全体の RAM 使用量ではありません。</p>
      {journal.events.filter(event => event.phase === '継続状態サイズ計測').map((event, index) => {
        const v = event.values
        const bytes = v?.stateBytes
        const logits = v?.logitsBytes
        return <p key={index}>Token {String(v?.token ?? '?')} · Context {String(v?.contextTokens ?? '?')} · 状態 {String(v?.stateTensors ?? '?')} 個 · {typeof bytes === 'number' ? (bytes / 1048576).toFixed(2) + ' MiB' : '不明'} · logits {typeof logits === 'number' ? (logits / 1048576).toFixed(2) + ' MiB' : '不明'}</p>
      })}
    </details>}
    {journal && <MemoryDiagnostics events={journal.events} route="C" />}
    {journal && <details>
      <summary>Worker 工程別の実測時間</summary>
      <p>起動要求から終了要求完了までの経過時間です。物理メモリの解放時間ではありません。</p>
      {journal.events.filter(event => event.phase.endsWith(' · Worker 起動要求')).map(event => {
        const label = event.phase.slice(0, -' · Worker 起動要求'.length)
        const end = journal.events.find(candidate => candidate.at >= event.at && candidate.phase === label + ' · Worker 終了要求完了')
        return <p key={label}>{label}: {end ? ((end.at - event.at) / 1000).toFixed(2) + ' 秒' : '終了記録なし'}</p>
      })}
    </details>}
    {journal && <details>
      <summary>詳細工程ログ（{journal.events.length}件）</summary>
      {journal.events.map((event, index) => <p key={index}>{new Date(event.at).toISOString()} · {event.phase}
        {event.values && <> <code className="break-all">{JSON.stringify(event.values)}</code></>}</p>)}
    </details>}
    {copyStatus && <p role="status">{copyStatus}</p>}
    {copyText && <textarea aria-label="三段階診断コピー用" rows={6} readOnly value={copyText} />}
    <button disabled={blocked || iframeSelected} onClick={() => void start('head', true)}>iPhone 16e プリセット適用・事前検査開始</button>
    <button disabled={blocked} onClick={() => { setPresetRequest(0); setIframeSelected(value => !value) }}>
      {iframeSelected ? '8. Sequential Worker Backend に戻す' : '8. Cross-Site Iframe Backend を選択'}
    </button>
    {iframeSelected && <IframeDiagnostics presetRequest={presetRequest} disabled={running || repairing} headBudgetPassed={headBudgetPassed} onRunning={value => {
      setIframeRunning(value)
      onRunning(value)
    }} />}
    <p>RAM / GPU 物理使用量・物理解放時刻は計測不能です。キャッシュの取得は復旧操作を選んだ場合に実行します。</p>
  </section>
}
