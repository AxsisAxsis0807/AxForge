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

## 実機での順序

1. 親を Safari の通常タブで開く。推論検証 → 三段階推論実験 → Cross-Site Iframe Backend。接続状態と同一ビルドを確認する。
2. 管理対象予算と安全余裕を入力し、まず A／JSPI を選ぶ。「実機検証の事前準備をまとめて実行」で接続、実行環境、小型重み供給、固定キャッシュを順に確認する。失敗時は後続へ進まず診断ログをコピーする。
3. 確認欄を使い、Ultra Low Memory と固定短文の1トークンを明示的に実行する。この操作で入力と全ステージの事前予算も検査される。成功後に2 → 4 → 8 → 16をそれぞれ明示的に選ぶ。
4. チャットテンプレート込み65〜128トークンの同じ入力を一括で実行し、次に64分割を選んで1トークンから比較する。ログの比較トークン数、チャンク数、状態、時間と管理対象メモリを記録する。
5. 停止・解放後にログをコピーし、親のキャッシュを保持したまま再接続・再試行する。Safari の実4B、物理 RAM とプロセス分離は実測できた範囲を記録する。
