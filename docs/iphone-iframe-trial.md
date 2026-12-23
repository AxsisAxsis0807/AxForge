# iPhone 16e Safari 実4B試験

## 公開構成

親は既存の `https://axsisaxsis0807.github.io/AxForge/`。OPFS はオリジン単位なので、同じ HTTPS ホストを使い、Safari のサイトデータや既存モデルキャッシュを削除しない。

子は親と異なる GitHub Pages 所有者2つの HTTPS サイトを使う。Stage 1・3 に子A、Stage 2 に子B。同じ所有者の別リポジトリは同じ `OWNER.github.io` ホストになるため、この構成の代わりにはならない。カスタムドメインでは Public Suffix List に基づく schemeful site の照合が別途必要。ブラウザーの物理プロセス分離・RAM は未確認。

準備側は `https://axforge-prep.github.io/axforge-stage/`、実行側は `https://axforge-runtime.github.io/axforge-stage/`。

## 既存3サイトの更新順序

1. `main` で **Build Cross-Site Iframe trial artifacts** を手動実行する。親と子の成果物を同じソースコミットから生成し、ビルド ID と通信プロトコルを照合する。
2. 構成済みの各子に同じ実行の `axforge-iframe-stage` を追加する。HTML・識別子を更新し、同梱の `.nojekyll`・相対パスと既存のハッシュ付きファイルを保持する。各子の Pages 配備完了を確認する。
3. `main` で **Deploy AxForge to GitHub Pages** を手動実行する。`candidate_run` に手順1の実行 ID、`previous_pages_run` に現在の親の配備実行 ID を指定する。ワークフローは候補成果物が記録した URL と公開中の各子を照合し、現在の公開親に対応する成果物から旧ハッシュ付きファイルを引き継いでから、同じ候補の親成果物を公開する。

Stage 3 専用の子Cを公開構成に追加する場合は、親・子A・子Bと異なる GitHub Pages 所有者の配備先を用意し、候補ビルドの前に `AXFORGE_IFRAME_STAGE_C_URL` をその `iframe-stage.html` の HTTPS URL に設定する。手順2で子Cにも同じ可搬成果物を配備する。親を公開する前に候補ビルドの URL 一覧と各子の入口・識別子・アセットを照合する。変数を空欄にすると既存の子A／子B構成になる。診断画面では個別試行で Stage 3 URL を入力でき、空欄なら子Aを使う。
4. 同じ Actions 実行の `verify` で公開3サイトの配信情報と Chromium の公開スモークを確認する。公開ブラウザーの小型試験と、固定4Bの状態を保持する端末上の検証は記録を分ける。

GitHub Pages では生成した `_headers` がレスポンスに反映される前提を置かない。CSP ヘッダーを設定できる配信先では同梱の `frame-ancestors` を適用する。Pages ではアプリが親の正確な origin、親 Window、専用 MessageChannel、ビルド識別子を検査する。公開確認で CSP・Permissions-Policy の応答を記録し、Safari 側では secure context と iframe 内 Worker の WebGPU／shader-f16、JSPI、Asyncify を実際にプローブする。A は親の File 参照を受け取るため、子の埋め込み OPFS が使えない場合も選べる。B は子側 OPFS と Web Locks を必要とする。C は親側の Sequential。

## iPhone 16e Safari の実機操作

1. Safari の通常タブで親 Pages を開く。既存のサイトデータを保持し、前面表示のまま「推論検証」→「1. 三段階推論実験」→「Output Head 分離とメモリ予算を確認」を選ぶ。この診断ボタンには番号がない。「分離後の事前見積もり: 全工程が 1280 MiB 以内」を確認する。構造照合の失敗や予算超過が出た場合は「三段階診断結果をコピー」を選び、実4Bへ進まない。
2. 「8. Cross-Site Iframe Backend を選択」。Stage 1・3 は `https://axforge-prep.github.io/axforge-stage/iframe-stage.html`、Stage 2 は `https://axforge-runtime.github.io/axforge-stage/iframe-stage.html`。空欄なら入力する。「13. 管理対象メモリ予算 (MiB)」は `1536`、「13b. 安全余裕 (MiB)」は `256`、「13a. 外部重みの供給経路」は「A. JSPI と親 OPFS の Blob 直接供給」。経路 A では「iframe の WASM ランタイム」が JSPI に固定される。
3. 「実機検証の事前準備をまとめて実行」を選ぶ。このボタンには番号がない。個別操作は「9. 3 ステージ接続・再接続」→「9a. iframe 実行環境を確認」→「14. 小型重み供給・分散初期化テスト」→「14a. 固定キャッシュと外部重み範囲を確認」。親・各 Stage のビルド ID とプロトコルを照合する。「実験用のリソース再利用」は `Ultra Low Memory` のまま、固定短文を使う。別サイトの確認欄が表示された場合は3つの HTTPS 配備先を照合してから選択する。
4. 「実4B処理を許可する」を選び、「15. iframe 実 4B 1 トークン」を実行する。成功した場合のみ、「16. iframe 実 4B 2 トークン」→「17. iframe 実 4B 4 トークン」→「18. iframe 実 4B 8 トークン」→「19. iframe 実 4B 16 トークン」の順に進む。
5. 停止時は「11. iframe 停止・解放」。結果とエラーは「12. iframe 診断ログをコピー」で保存する。Safari が終了した場合は、同じ親 URL を開いて前回の記録をコピーし、キャッシュを保持する。iOS／Safari 版、ビルド ID、最後の工程、生成 ID、解放要求の結果を記録する。実機で観測した結果と物理メモリ未計測を区別する。
