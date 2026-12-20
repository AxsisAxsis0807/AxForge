# iPhone 16e Safari 実4B試験

## 公開構成

親は既存の `https://axsisaxsis0807.github.io/AxForge/`。OPFS はオリジン単位なので、同じ HTTPS ホストを使い、Safari のサイトデータや既存モデルキャッシュを削除しない。

子は親と異なる GitHub Pages 所有者2つの HTTPS サイトを使う。Stage 1・3 に子A、Stage 2 に子B。同じ所有者の別リポジトリは同じ `OWNER.github.io` ホストになるため、この構成の代わりにはならない。カスタムドメインでは Public Suffix List に基づく schemeful site の照合が別途必要。ブラウザーの物理プロセス分離・RAM は未確認。

第一候補は、既存 GitHub アカウントから管理・公開権限を持つ既存 Organization 2つの公開 Pages。GitHub Free の公開リポジトリで Pages を利用でき、この構成ではカード登録・有料プランを必要としない。GitHub の一般年齢条件は13歳以上で、現地法と利用する Organization の権限・規則も適用される。子サイトの所有者・権限・空きパスは未確定。利用者はまず既存の権限がある候補を指定し、提供元の設定や登録状況を確認する。 [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages) · [GitHub 利用規約](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#b-account-terms) · [Public Suffix List](https://publicsuffix.org/list/)

## 承認後の公開

1. 親の試験版公開と、子A・Bの公開リポジトリ／公開先パスを承認する。現在の親を置き換える場合は現行版へ戻せる既存デプロイを控える。候補が無ければ Organization やリポジトリの新規作成は個別承認を要する。
2. AxForge の Actions リポジトリ変数 `AXFORGE_IFRAME_STAGE_A_URL` と `AXFORGE_IFRAME_STAGE_B_URL` に、末尾が `/iframe-stage.html` の完全な HTTPS URL を設定する。両方未設定なら汎用成果物になり、親の画面から3枠を入力できる。1つだけの設定や同じ Pages 所有者はビルドで拒否する。
3. 承認したコミットの **Build Cross-Site Iframe trial artifacts** を実行し、同じ実行の `axforge-parent-pages` と `axforge-iframe-stage` を取得する。子2サイトには後者の同じ内容を Pages の公開ディレクトリへ展開する。ドットファイル `.nojekyll` を含め、HTML、JS、WASM の相対配置を維持する。親には前者を既存 `/AxForge/` の Pages フローで配信する。現在の通常 Pages ワークフローが公開するのは main のみ。ドラフトから出した成果物を親へ公開する操作は別途承認と対象の Pages デプロイ権限を要する。
4. 公開後、成果物をローカルに展開し、2つの公開 URL を `VITE_IFRAME_STAGE_A_URL`・`VITE_IFRAME_STAGE_B_URL`、成果物ディレクトリを `AXFORGE_PARENT_DIST`・`AXFORGE_STAGE_DIST` に指定して `node tools/iframe/pages-targets.mjs --live` を実行する。HTTPS、公開レスポンス、親子のビルド ID／プロトコル、JS と WASM の MIME を確認する。Actions の成果物の存在と公開 URL の到達性は別に記録する。

GitHub Pages では生成した `_headers` がレスポンスに反映される前提を置かない。CSP ヘッダーを設定できる配信先では同梱の `frame-ancestors` を適用する。Pages ではアプリが親の正確な origin、親 Window、専用 MessageChannel、ビルド識別子を検査する。公開確認で CSP・Permissions-Policy の応答を記録し、Safari 側では secure context と iframe 内 Worker の WebGPU／shader-f16、JSPI、Asyncify を実際にプローブする。A は親の File 参照を受け取るため、子の埋め込み OPFS が使えない場合も選べる。B は子側 OPFS と Web Locks を必要とする。C は親側の Sequential。

## iPhone 16e Safari の実機操作

1. Safari の通常タブで親 Pages を開く。既存のサイトデータを保持し、前面表示のまま「推論検証」→「1. 三段階推論実験」→「Output Head 分離とメモリ予算を確認」を選ぶ。この診断ボタンには番号がない。「分離後の事前見積もり: 全工程が 1280 MiB 以内」を確認する。構造照合の失敗や予算超過が出た場合は「三段階診断結果をコピー」を選び、実4Bへ進まない。
2. 「8. Cross-Site Iframe Backend を選択」。Stage 1・3 は `https://axforge-prep.github.io/axforge-stage/iframe-stage.html`、Stage 2 は `https://axforge-runtime.github.io/axforge-stage/iframe-stage.html`。空欄なら入力する。「13. 管理対象メモリ予算 (MiB)」は `1536`、「13b. 安全余裕 (MiB)」は `256`、「13a. 外部重みの供給経路」は「A. JSPI と親 OPFS の Blob 直接供給」。経路 A では「iframe の WASM ランタイム」が JSPI に固定される。
3. 「実機検証の事前準備をまとめて実行」を選ぶ。このボタンには番号がない。個別操作は「9. 3 ステージ接続・再接続」→「9a. iframe 実行環境を確認」→「14. 小型重み供給・分散初期化テスト」→「14a. 固定キャッシュと外部重み範囲を確認」。親・各 Stage のビルド ID とプロトコルを照合する。「実験用のリソース再利用」は `Ultra Low Memory` のまま、固定短文を使う。別サイトの確認欄が表示された場合は3つの HTTPS 配備先を照合してから選択する。
4. 「実4B処理を許可する」を選び、「15. iframe 実 4B 1 トークン」を実行する。成功した場合のみ、「16. iframe 実 4B 2 トークン」→「17. iframe 実 4B 4 トークン」→「18. iframe 実 4B 8 トークン」→「19. iframe 実 4B 16 トークン」の順に進む。
5. 停止時は「11. iframe 停止・解放」。結果とエラーは「12. iframe 診断ログをコピー」で保存する。Safari が終了した場合は、同じ親 URL を開いて前回の記録をコピーし、キャッシュを保持する。iOS／Safari 版、ビルド ID、最後の工程、生成 ID、解放要求の結果を記録する。実機で観測した結果と物理メモリ未計測を区別する。
