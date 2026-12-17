import type { comparisonReport } from './comparisonReport'
import type { Outcome } from './autoDiagnosticLog'

type Report = ReturnType<typeof comparisonReport>

const states: Record<Outcome, string> = {
  success: '成功', failed: '失敗', timeout: 'タイムアウト', interrupted: '中断',
  missing: '完了記録なし', unmeasurable: '計測不能',
}
const format = (value: number | undefined, unit: string) => value === undefined ? '未計測' : `${Math.round(value * 100) / 100} ${unit}`
const bytes = (value: number | undefined) => value === undefined || value < 1024 ** 2
  ? format(value, 'B') : format(value / 1024 ** 2, 'MiB')

function ComparisonTable({ title, rows, scope }: { title: string; rows: Report['small']; scope: 'small' | 'full' }) {
  return (
    <div className="max-w-full overflow-x-auto" role="region" aria-label={title} tabIndex={0}>
      <table className="w-full text-left text-sm [&_td]:p-2 [&_th]:p-2">
        <caption className="text-left font-semibold">{title}</caption>
        <thead>
          <tr>
            <th scope="col">設定</th><th scope="col">結果</th><th scope="col">到達 / 完了した処理</th>
            <th scope="col">累積 / 重複除外</th><th scope="col">最大観測一時バッファ</th>
            <th scope="col">初期化</th>{scope === 'full' && <><th scope="col">初回トークン</th><th scope="col">生成速度</th></>}
          </tr>
        </thead>
        <tbody>
          {rows.flatMap(({ mode, current, previous }) => [
            { kind: '今回', value: current }, ...(previous ? [{ kind: '前回', value: previous }] : []),
          ].map(({ kind, value }) => <tr key={`${mode.id}-${kind}`}>
            <th scope="row" className="min-w-28">{mode.id} · {mode.label}<br />{kind}{value?.round ? `（${value.round}）` : ''}</th>
            <td className="min-w-24">{value?.outcome ? states[value.outcome] : value ? '実行中' : '未実行'}{value?.backend && <><br />{value.backend}</>}</td>
            <td className="min-w-44">{value?.lastReached ?? '未記録'} / {value?.lastCompleted ?? '未記録'}</td>
            <td className="min-w-28">{bytes(value?.readBytes)} / {bytes(value?.uniqueBytes)}</td><td>{bytes(value?.maxTemporaryBytes)}</td>
            <td>{format(value?.initializationMs, 'ms')}</td>
            {scope === 'full' && <><td>{format(value?.firstTokenMs, 'ms')}</td><td>{format(value?.tokensPerSecond, 'tok/s')}</td></>}
          </tr>))}
        </tbody>
      </table>
    </div>
  )
}

export function ComparisonResults({ report }: { report: Report }) {
  return (
    <section className="grid min-w-0 gap-3" aria-label="モード別比較と原因候補">
      <ComparisonTable title="小型モデルの比較" rows={report.small} scope="small" />
      <ComparisonTable title="実 4B モデルの比較" rows={report.full} scope="full" />
      <p className="text-sm">小型 Add はトークンを生成しません。端末 RAM、GPU の物理使用量、WASM 内部の最適化・割り当ては計測不能です。</p>
      <details open>
        <summary>原因候補と根拠</summary>
        {(['preflight', 'small', 'full'] as const).map((scope) => (
          <div key={scope}>
            <h3>{scope === 'preflight' ? '基礎検査' : scope === 'small' ? '小型モデル' : '実 4B'}</h3>
            {report.findings[scope].length ? <ul>{report.findings[scope].map((item, index) => (
              <li key={index}>{item.candidate}（{item.confidence}） · {item.evidence}</li>
            ))}</ul> : <p>現時点の結果から原因候補を特定できません。</p>}
          </div>
        ))}
      </details>
    </section>
  )
}
