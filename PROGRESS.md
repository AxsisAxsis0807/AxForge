# Phase 1 第1回（1/10）

## 作業状況

- 初期開発基盤とチャット UI の実装・検証を完了。
- 開始コミット `ce807e9f431c03f9d2ae6fa05d7630473597c539`。開始時の追跡ファイルは `README.md` のみ。
- 作業ブランチ `feat/local-ai-foundation`。比較先は `main`。[Draft PR #1](https://github.com/AxsisAxsis0807/AxForge/pull/1)
- 開始記録 `4fc6ce8`、Vite 基盤 `6e8b09b`、チャット UI `9c584b6` を順次 Push。

## 実装済み

- 公式 React + TypeScript Vite テンプレートをベースにした静的フロントエンド。
- assistant-ui のメッセージ、入力、送信、生成中の停止、会話スクロール、履歴と新規チャット。履歴名に最初のユーザー入力を使用し、履歴の有効範囲は現在のページセッション。
- AI メッセージの Markdown、コードブロック、コードコピー。Markdown レンダラーは最初の AI テキスト表示時に読み込む。
- 推論未接続を常時表示し、送信時はユーザーの入力のみをセッションに追加する。
- 開閉式のモバイル履歴、設定ダイアログ、ライト・ダーク・システム連動。セーフエリアと Visual Viewport に対応し、入力欄は 16px で表示する。

## OSS と互換性

| OSS | バージョン | ライセンス | 採用理由 |
| --- | --- | --- | --- |
| create-vite | 9.4.1 | MIT | React + TypeScript の公式ひな形 |
| React / React DOM | 19.3.1 | MIT | UI とブラウザ描画 |
| Vite / @vitejs/plugin-react | 8.4.4 / 6.3.1 | MIT | 静的ビルドと開発環境 |
| TypeScript | 7.0.2 | Apache-2.0 | アプリとビルド設定の型チェック |
| @assistant-ui/react | 0.15.40 | MIT | 公式チャットコンポーネントとブラウザ内ランタイム |
| @assistant-ui/react-markdown | 0.14.27 | MIT | AI テキストの Markdown とコードの描画 |
| Tailwind CSS / @tailwindcss/vite | 4.3.5 | MIT | レイアウト用ユーティリティとビルド時の CSS 生成 |
| lucide-react | 1.92.0 | ISC | 操作ボタンと製品のアイコン |
| @types/node / @types/react / @types/react-dom | 26.6.12 / 19.3.4 / 19.3.0 | MIT | 設定と JSX の型定義 |

- npm の peer dependencies を確認。assistant-ui は React 18/19、Markdown は assistant-ui 0.15 系と互換。React プラグインは Vite 8、Tailwind プラグインは Vite 8 をサポート。Vite と React プラグインの Node.js 要件は Node.js 20.19 以降の 20 系、または 22.12 以降。
- Vite のビルド既定値と Tailwind CSS v4 は Safari 16.4 以降を対象とする。assistant-ui と Lucide は今回使う Web API と依存関係を確認した。iPhone Safari 実機の項目は下記参照。
- 公式資料 [Vite ビルド互換性](https://vite.dev/guide/build.html) · [Tailwind ブラウザ要件](https://tailwindcss.com/docs/compatibility) · [assistant-ui ソース](https://github.com/assistant-ui/assistant-ui)
- 追加の UI キット、Markdown パーサー、推論・永続化・サーバー用の直接依存は導入していない。

## 変更ファイル

- `.gitignore`、`index.html`、`package.json`、`package-lock.json`、`vite.config.ts`、`tsconfig.json`、`tsconfig.app.json`、`tsconfig.node.json`
- `src/main.tsx`、`src/App.tsx`、`src/index.css`、`src/chat/Thread.tsx`、`src/chat/Markdown.tsx`、`src/chat/runtime.ts`
- `README.md`、`PROGRESS.md`、`THIRD_PARTY_NOTICES.md`

## 検証結果

- Node.js 24.22.3 / npm 11.19.1 で `npm ci`、`npm run typecheck`、`npm run build` が成功。`npm ls` で直接依存と React / React DOM の単一バージョンを確認。
- Chromium 156 のプロダクションプレビューで表示、送信ボタンと Enter、AI 応答なし、履歴、新規チャット、サイドバー、テーマ切り替え、会話スクロール、再読み込み時の履歴リセットを確認。コンソールエラー 0 件。
- 320×568、390×844、390×420、844×390、768×1024、1440×900 で画面幅と入力操作部の収まりを確認。390×420 は表示領域縮小の模擬テスト。
- Chromium の一時フィクスチャで AI メッセージの Markdown、コードブロック、クリップボードの内容、停止時の AbortSignal を確認。フィクスチャは配信物に含めていない。

## 既知の問題と未検証

- 初回 JavaScript は約 821 kB（gzip 約 246 kB）。Vite の 500 kB チャンク警告が出る。Markdown は別チャンクで約 125 kB（gzip 約 38 kB）。
- Clipboard API はセキュアコンテキストが必要。失敗時は画面で手動コピーを案内する。
- iPhone 16e の実機 Safari、実際のソフトウェアキーボード、ノッチやホームインジケーターのセーフエリア、iOS 上のコピー、実機 RAM 使用量は未検証。

## 未実装と次工程への引き継ぎ

- Qwen3.5 4B、ローカル推論エンジン、モデル取得、RAM・推論速度の最適化、履歴の永続化、GitHub 連携、ファイル編集、PDF、アプリ内 UI プレビュー、ツール呼び出し、自律実行・自己修正、複数専門エージェントは後工程。
- 推論の接続点は `src/chat/runtime.ts` の `ChatModelAdapter`。実アダプター接続時は `src/chat/Thread.tsx` の未接続用の送信処理を公式 Composer の送信処理に切り替える。履歴保存時は assistant-ui のランタイムアダプターを検討する。
- 次の指示に従い、同じ作業ブランチと Draft PR に追加する。iPhone 実機が利用できる場合は未検証項目を確認する。

# Phase 1 第2回（2/10）

開始コミット `94ca3ab1f775d042b0581b8a178afa446a96056f`。Draft PR #1 の先頭と一致。チャットは従来のランタイムで維持し、独立した検証画面を追加する。

Transformers.js 4.3.2（Apache-2.0）は Qwen3.5 の causal LM とテキスト専用セッションを提供し、Web 版は ONNX Runtime Web 1.31.0-dev.20260914-8d85527a0（MIT）を使用する。
lofi-agent（現 tanstack-ai-browser、MIT）の Safari 向け OPFS、外部重みの逐次読込、prefill の実装を調査。参考実装が挙げる Qwen3.5 の実績は主に別サイズであり、今回の 4B の実機実績には含めない。

Cloud の Hugging Face モデル・Space は HTTP 403。許可ドメインの追加も公開環境設定により拒否された。モデル配布物と Space の直接確認、実モデルテストは現時点で未実施。次にランタイムと検証画面を実装する。

Worker、q4f16 ファイル構成の事前確認、OPFS キャッシュ、WebGPU 診断、独立した推論検証画面を実装。型チェックとビルドが成功。搭載 RAM と GPU の空き容量は表示せず、ブラウザから取得できるバッファ制限とストレージ概算を表示する。
初回 npm install はブラウザで使わない onnxruntime-node の追加バイナリ取得が NuGet の EAI_AGAIN で失敗。`ONNXRUNTIME_NODE_INSTALL=skip` でインストール成功。

## 第2回の実装結果

- 対象は `onnx-community/Qwen3.5-4B-ONNX-OPT`。モデルは固定し、`q4f16`（4-bit / FP16）の WebGPU テキスト経路を選択。明示操作後に Hub API からリビジョンを取得し、以後はコミット SHA でファイルを特定する。配布版のライセンス欄は Hub のメタデータ取得後に表示する。
- 主要ファイルは `src/inference/protocol.ts`（状態と Worker メッセージ）、`inference.worker.ts`（処理の排他・診断・モデルのライフサイクル）、`storage.ts`（ダウンロードと OPFS）、`engine.ts`（Transformers.js 接続）、`Diagnostics.tsx`（検証 UI）。Vite の ES Worker を使用。既存チャットは従来のランタイムを使う。
- OPFS へファイルごとに逐次書き込み。既知サイズと一致する取得済みファイルは再利用する。ダウンロードの中断、キャッシュ削除、リビジョンが変わった途中キャッシュの整理、同一オリジンでのタブ間の排他に対応。
- 入力はテンプレート込み 128 トークン、生成は 64 トークン。生成ストリーマーで表示し、停止は SDK の stopping criteria でトークン境界に適用。正常解放時は ONNX セッションを閉じ、Worker を再起動する。
- GPU のバッファ制限やストレージ概算を表示。RAM と空き GPU メモリは取得できない。TTFT は Worker 内でリクエスト処理を開始してから、ストリーマーが最初のトークンを受け取るまで。生成速度は最初のトークンより後の平均。
- npm の直接依存は Transformers.js 4.3.2（Apache-2.0）、ONNX Runtime Web 1.31.0-dev.20260914-8d85527a0（MIT、Transformers.js と同一版）、開発用 WebGPU 型 0.1.69（BSD-3-Clause）。ブラウザ向け ONNX WASM ブートストラップは同一オリジンから取得し、推論 EP は WebGPU を指定する。
- Safari 26 以降の WebGPU 対応を MDN BCD で確認。実際の Worker の利用可否、`shader-f16`、バッファ制限を検査する。ONNX Runtime の WebGPU 演算表には MatMulNBits、GroupQueryAttention、RotaryEmbedding、Conv がある。Qwen3.5 は Gated Delta 系のハイブリッド構成であり、この配布版の ONNX ノード、外部重みの配置、GPU/CPU の配置、演算制約は実ファイルまたは実機で確認が必要。
- オペレータ資料の WebGPU 対応は配布モデルの互換性を保証しない。lofi-agent で確認した Constant Folding 回避、OPFS からのオンデマンド外部重み読み込み、プロンプトの分割 prefill は対象 4B では未検証のため適用していない。GPU バッファの管理は ONNX Runtime の標準動作で、独自プールやモデル重みの統合は未実装。初期化時のロードピークは未測定で、Transformers.js は外部データを大きいバッファで読む場合がある。WASM 推論への切替は未採用。
- 出典 [モデル配布元](https://huggingface.co/onnx-community/Qwen3.5-4B-ONNX-OPT) · [WebGPU 参照 Space](https://huggingface.co/spaces/webml-community/Qwen3.5-WebGPU) · [Transformers.js](https://github.com/huggingface/transformers.js) · [ONNX WebGPU 演算表](https://github.com/microsoft/onnxruntime/blob/main/js/web/docs/webgpu-operators.md) · [lofi-agent](https://github.com/daveycodez/lofi-agent) · [Safari 互換データ](https://github.com/mdn/browser-compat-data/blob/main/api/GPU.json)

## 第2回の検証と既知の制約

- 型チェック、プロダクションビルド、依存解決を確認。Vite の大きいチャンク警告が残る。推論用 WASM は配信物に約 26.9 MB 含まれ、推論 Worker が必要になった時点で取得される。
- Chromium 156 で診断 UI、WebGPU Worker のアダプター取得と制限値、`shader-f16` 非対応時の制御、320 px 幅での表示、診断コピー、既存チャットの送信を確認。ソフトウェア GPU では `shader-f16` 非対応。
- WebGPU と配布元を置き換えた一時ブラウザフィクスチャで、取得中断、HTTP 503 からの再試行、OPFS への保存と再読み込み、キャッシュ削除、未対応構成・不正モデルの拒否と復旧を確認。最初の試行で Transformers.js の local-only オプションとローカルモデル無効化が衝突するエラーを検出し、SDK のキャッシュ経路のみ使用する設定に修正。
- 実モデルの取得、初期化、日本語・英語・コード生成、ストリーミング、停止、連続生成、解放と再ロードの実行検証、実測の TTFT・tokens/sec・RAM は未実施。Cloud で配布元が HTTP 403 のため配布版の個別ライセンス、ONNX グラフ、q4f16 の正確な配布サイズも未確認。モデルの重みは Git に含まない。
- iPhone 検証用に Cloud ポート 4173 で静的ビルドを起動。現在のポータルは SSH のみ。所有者が HTTP Previews を追加すると認証付き HTTPS URL を取得できる。一般公開型ホスティングは今回の対象外。手順は README を参照。

## 第3回への引き継ぎ

最初に認証付き HTTPS プレビューを有効にし、iPhone 16e の Safari で README の手順を実行する。モデルの配布リビジョンと診断結果を残す。q4f16 ファイル構成が合わない場合は同じ 4B の配布形式を調査する。初期化がメモリ不足で失敗する場合は、実際に使われる外部重みのサイズを確認し、既存のオンデマンド読み込み・定数畳み込み設定・prefill の適用可否を個別に検証する。作業は同一ブランチと Draft PR #1 に追加する。

## GitHub Pages 配信準備（Phase 1 第2回後）

- PR #1 のマージコミット `3d087abce5cd82903d02bc80febcc7798626ab15` を起点に `chore/github-pages-deploy` で配信設定を追加。
- `.github/workflows/pages.yml` は main の push または手動実行で Node.js 24 / npm ci / Vite build（base `/AxForge/`）を実行し、dist のみ公式 Pages アクションで配信する。ONNXRUNTIME_NODE_INSTALL=skip を設定し、配信ジョブのみ Pages 書き込み権限を付与。
- 既存の UI・推論コードは変更していない。README に初回の Pages Source 設定、実行手順、公開予定 URL を追加。
- Pages の有効化、CI のビルド・配信結果、公開 URL の HTTP 応答、Safari 実機動作は未検証。実行結果が確認できるまで成功扱いしない。

# Phase 1 第3回（3/10）

開始 `63deb613e650d1c2f56482d73bc739a3c525a2b7`（main、PR #2 マージ）。作業ブランチ `feat/inference-optimization`。報告の実機キャッシュは 2.63 GiB、モデル SHA は `bb072268d0912bdc5cf4f41c8c6f53a03fd68624`。

Transformers.js 4.3.2 の `loadTokenizer` は `get_tokenizer_files(modelId)` を呼ぶ。内部の `get_file_metadata(modelId, 'tokenizer_config.json', {})` にリビジョンが渡らず、既定の main を検索する。AxForge の OPFS は SHA で保存し、SDK のネットワーク読み取りは無効化されているため、ファイル一覧が空になり、分割代入後の `tokenizerConfig.tokenizer_class` で例外になる。トークナイザー初期化に限ってこのメタデータ照会を同じ SHA に解決し、実データ読み込みは従来どおり SHA 固定。Cloud からの配布元アクセスは HTTP 403。
初期化工程を表示し、既存ディレクトリ・ファイル名・マニフェスト形式を維持した。修復は既存マニフェストの SHA とサイズを使い、欠損・サイズ不一致・JSON 構文破損のファイルを対象にする。旧リビジョンの自動削除を廃止。

## 第3回の変更と検証

- `671595d` はトークナイザーの SHA 固定とキャッシュ修復。従来の `axforge-qwen35-4b-onnx-v1` と SHA 付きファイル名を維持。Chromium で旧形式マニフェストを置いたテストでは、モデル取得先に通信せずトークナイザーを初期化。設定ファイルを欠損させて再読み込みした後の修復では `tokenizer_config.json` 1ファイルのみ取得し、別リビジョンのファイルも維持。実機の重みには未アクセス。同サイズの ONNX バイナリ破損は検出できない。
- `ed45193` は Worker の初期確認と連続操作の排他、世代の古い応答の破棄、再起動時の GPU・キャッシュ・初期化計測表示の更新、エラー時の復旧。ONNX Runtime に初期化時の GPU デバイスを渡し、喪失時は通知して Worker を再起動する。GPU 喪失の実機再現は未実施。
- `65ad24b` は iPhone 表示。倍率変更中は固定の計測値を破棄し、ピンチズームをブラウザに委ねる。倍率が戻ると Visual Viewport の高さとオフセットを再計測。フォーカス、回転、ページ復帰にも対応し、通常倍率で入力を離れた後のページスクロールを補正。設定と診断ダイアログを可視領域に収め、入力要素の最小フォントサイズを 16px に統一。
- Chromium で 320・375・390・430 px 幅と横画面、キーボード表示・非表示と倍率の模擬変更、フォーカス復帰、チャットと検証入力、サイドバー、設定・診断ダイアログ、会話スクロール、ライト・ダークを確認。Playwright WebKit は配布 CDN の HTTP 403 で導入できなかった。実機再検証は未実施。
- 初期化設定に **OPFS から範囲読み込み** と **Constant Folding 無効** を独立した実験設定として追加。標準が既定。前者は lofi-agent の方式を参考に、外部重みを一括で読み込まず ORT が要求した範囲を共有バッファへ読み、初期化後に OPFS ハンドルとバッファを解放する。固定 ORT の Asyncify ソースで `subarray` の直後のコピーを確認。外部重み付きの小型 Add ONNX を実 ORT WASM で実行し、非ゼロオフセットの重みを読み込んだ出力を確認。Qwen の WebGPU 経路でのピーク RAM と速度は未計測。
- Constant Folding は公開 ORT セッション設定を使用。今回の配布版で重みの重複を減らすかは未確認。真の zero-copy は ORT 側が範囲バッファをコピーするため未適用。独自の GPU プールと KV/RoPE 変更は未適用で、標準 SDK のメモリ管理を維持。分割 prefill は Qwen3.5 のキャッシュ継続と結果一致の確認が必要。レイヤー単位の部分ロード、先読み、演算との並列化は現在の一体型 ONNX セッションでは個別制御できない。128/64 トークン上限を維持。
- `ONNXRUNTIME_NODE_INSTALL=skip npm ci`、型チェック、`/AxForge/` ベースのプロダクションビルド、`git diff --check` が成功。Pages ワークフローは変更せず。既存の Vite チャンク警告あり。

## 次工程への引き継ぎ

[Draft PR #3](https://github.com/AxsisAxsis0807/AxForge/pull/3)。iPhone 16e の同一オリジンで、既存 SHA と容量が維持されることを確認し、標準設定で初期化する。エラーは初期化工程とともにコピーする。ファイル不足・破損が出た場合は「キャッシュを検査・修復」を使う。初期化時のメモリが問題なら、実験設定を一つずつ比較する。実モデルの生成、TTFT、速度、初期化時間、メモリ削減量は未計測。

追加のキャッシュ保護では、マニフェスト欠損時もキャッシュ内の SHA が一意なら同じ配布版を参照する。複数候補で対象を決められない場合や既存ファイルの照合サイズが不明な場合はファイルを保持する。Chromium でマニフェストを除去した回帰試験では、固定 SHA のメタデータ照会のみで復元し、重みの再取得は発生しなかった。

# Phase 1 第3回・追加修正（3.1/10）

開始 main: `79cb55aa66ed0938ca493e8691b8e9efe4dd50c3`。作業ブランチ `fix/inference-initialization-stall`。報告は iPhone 16e / Safari・既存 2.63 GiB・標準設定。「キャッシュ検査」は UI が送信前に設定し、Worker が拒否を通知しないこと、および複数の await が同じ表示の下にあることを確認。実機の停止地点は未確定。キャッシュを保持したまま要求応答と工程監視を追加する。

Draft PR [#4](https://github.com/AxsisAxsis0807/AxForge/pull/4)。要求 ID と受理・拒否・完了応答を追加し、UI の読み込み表示を Worker の状態に合わせた。ロック、OPFS（ファイル別）、インポート、SDK 初期化を別工程として記録。起動時はマニフェストのみを表示し、排他ロック内で読み込む直前に全ファイルのサイズを検査する。同一ファイルを検査目的で RAM に展開しない。UI の前面時間で工程別に監視し、タイムアウト時は Worker 自体を終了する。試行の要約は端末内に保存する。

## BUG-01〜17 調査結果

| ID | 判定 | 根拠と対応 |
| --- | --- | --- |
| BUG-01 | 修正済み | キャッシュロックの `ifAvailable` 競合を Chromium の別タブで再現。コールバックが返らない注入試験を追加。ロック取得工程と前面15秒の期限を設け、超過時は Worker を終了する。 |
| BUG-02 | 修正済み | セッションロックの別タブ競合と取得停止を再現試験に追加。取得後はロード済みセッションの寿命まで保持し、ロックの Promise が異常終了した場合は Worker を再起動する。 |
| BUG-03 | 実機検証待ち | Chromium ではキャッシュロック保持中の Worker 中断後に別タブからロック解放を確認。Web Locks の agent integration と現行 WebKit ソースは context の終了・一時停止で待機と保持を解放する。対象 iOS での遅延・残留は未再現。BFCache に退避するとき Worker を終了する。 |
| BUG-04 | 実機検証待ち | OPFS メタデータ取得の停止・例外を注入して復旧を検証。実機 OPFS 停止は未再現。検査対象、件数、ファイル別の時間を表示し、1件ごとに前面45秒を監視。 |
| BUG-05 | 修正済み | Pages 用のビルドで Worker が動的インポートし、トークナイザー終了後の GPU 工程に到達。エンジンチャンクの HTTP 404 で工程名付き失敗を確認し、前面90秒の期限を追加。Safari での評価は未検証。 |
| BUG-06 | 原因確定 | 旧コードの `else if (phase !== 'idle' && phase !== 'ready') return` 等が要求を無言で破棄する経路を確認。要求IDつき受理・拒否・完了と、受理応答がない場合の復旧を追加。報告端末でこの経路を通ったかは未確定。 |
| BUG-07 | 原因確定 | 旧 UI の `setPhase(next)` と無言拒否の組み合わせが UI だけ停止する設計だった。Worker の status に追従し、要求待ちは別に保持。古いIDの応答は反映しない。 |
| BUG-08 | 修正済み | 応答停止、例外終了を注入して失敗を可視化。ping は生存の表示用。UI 独自の工程別監視が期限超過で Worker を終了し、初期確認用に一度だけ再起動する。 |
| BUG-09 | 修正済み | 以前は起動とロードで全件検査。起動はマニフェストのみ、ロード時にロック内で同じディレクトリを使って全ファイルのサイズを検査する。 |
| BUG-10 | 問題なし | 検査は `File` のサイズを読むだけで SyncAccessHandle は開かない。既存の取得処理と範囲読み込みは正常・例外時に finally で close する。Worker 強制終了時の Safari 側の解放時間は未計測。 |
| BUG-11 | 修正済み | Worker 参照と要求IDで応答を照合。再起動・中断・期限超過・BFCache 退避で前の Worker を終了する。 |
| BUG-12 | 実機検証待ち | WebKit の一時停止経路を確認。非表示時間と大きく間隔が飛んだタイマーの時間を期限に加えない。表示復帰後に前面監視を再開。模擬切り替えを検証。前面の重い SDK セッションは15分まで許容する。 |
| BUG-13 | 実機検証待ち | 固定 ORT の Worker ビルドが同一オリジンの Asyncify JS/WASM を参照。ローカル配信で URL・MIME を検査。SDK の公開 API で WASM、標準外部重み、ONNX グラフとセッションを分離計測できないため同じ工程に表示する。検証画面で実 Qwen の WASM セッションは未作成。 |
| BUG-14 | 修正済み | マニフェスト欠損はロードを無効化し、ファイル欠損・異常は対象ファイル付きのエラーを表示。OPFS と修復経路の形式を維持。同サイズの ONNX バイナリ破損は判別できない。 |
| BUG-15 | 実機検証待ち | Vite のハッシュ付き資産と `/AxForge/` ベースを確認。UI と Worker がビルドIDを交換して混在を検出する。公開 Pages への Cloud の接続は HTTP 403。 |
| BUG-16 | 問題なし | 旧形式の固定 SHA キャッシュを使い、Hugging Face 通信なしで実 SDK のトークナイザーを通過。対象4Bの実機ファイルは未再検証。 |
| BUG-17 | 再現不能 | モデル未取得時のページ終了と実モデルのピークを Cloud で再現できない。起動時の試験用 GPU デバイスを省き、アダプター確認のみ行う。GPU デバイス作成と重量級の SDK 動的インポートは明示操作後。既存3モードを維持。 |

Web Locks の参照先は [仕様の agent integration](https://wicg.github.io/web-locks/#agent-integration)、[WebKit WebLockManager](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/Modules/web-locks/WebLockManager.cpp)、[WebKit WebLockRegistry](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/Modules/web-locks/WebLockRegistry.cpp)。対象 iOS の Worker 停止後に恒久残留するという報告に一致する WebKit の既知不具合は確認できていない。現行ソースは特定 iOS ビルドの動作を保証しない。

### 実機での次の確認

PR の内容が Pages に配信された後、Safari 前面の [公開ページ](https://axsisaxsis0807.github.io/AxForge/) で既存キャッシュの SHA と 2.63 GiB を確認し、標準設定で読み込む。停止時は工程と最終応答時刻を含む診断結果をコピーする。中断後も同じキャッシュで読み込みを再試行できる。ページが強制終了した場合は開き直して「前回の未完了初期化」をコピーする。通常のページ終了でも未完了になるため、単独では OOM・Jetsam の根拠にしない。

### テストの再実行

`npm run typecheck`、`npm run build -- --base=/AxForge/`、`git diff --check` が成功。既存の Vite 大容量チャンク警告あり。ローカル Pages ベースの Worker・エンジン・WASM モジュールは HTTP 200 / JavaScript MIME、WASM 本体は HTTP 200 / `application/wasm`。

Playwright が解決可能な環境で `npm run preview -- --base=/AxForge/` を起動し、別ターミナルから `node tests/inference-initialization.cjs` を実行する。システム Chromium を使う際は `CHROMIUM_PATH` を設定できる。WebKit は `TEST_BROWSER=webkit`。Cloud の WebKit インストールは HTTP 403。Chromium の試験は実 OPFS・実 Web Locks と小さなトークナイザーを使用し、故障と GPU は注入した。実モデルの取得・推論成功を示すテストではない。

Chromium で起動、マニフェスト欠損、モデルファイル欠損、OPFS 例外と停止、ロック取得と競合・停止、両ロックの保持中に終了したときの解放、404、応答停止・終了、古い応答の無効化、ビルドID不一致、中断とタイムアウト後の再試行、バックグラウンド監視休止、ページ再起動後の未完了ログ、既存キャッシュの維持、ピン留め済みトークナイザー、模擬 Visual Viewport の復元を確認。

期限は受理10秒、ロック取得・解放15秒、マニフェスト30秒、OPFSの1ファイル45秒、設定・アダプター45秒、Worker 環境確認・GPU デバイス60秒、インポート・トークナイザー・外部ハンドル90秒、SDK 内セッション15分。非表示中の時間は計上しない。期限超過や中断は Worker を終了してから別 Worker で環境確認のみ行い、モデル初期化は再度の明示操作で行う。Worker 起動自体が失敗した場合は手動再起動できる。


## Phase 1 第3回・追加修正（3.2/10）

開始 main: `5ca06abaa77729b119485fa57c4f07f05be2a679`。初期化画面に実際の完了工程数 / モード別の総工程数から算出した割合、経過時間、現在工程、OPFS ファイル検査件数、Worker 最終応答からの経過、工程更新なしの注意を追加。ONNX 内部は計測不能と明示し、不定進捗バーを使用。100% は成功応答後のみ。ダウンロード割合は既知の総容量に対する取得量から算出。操作ボタンを詳細診断より先に配置し、詳細診断は開閉できる（既定は開いた状態）。Safari の前面維持と画面ロック・タブ切り替えに関する注意を追記。Worker、モデル、OPFS、タイムアウト、依存関係の変更なし。実機・ビルドは未検証。

# Phase 1（3.3/10）Part 1/3 — 低メモリ初期化の調査・基盤

開始時点の最新 main は `8280773637b4f83be899ad8e5defd8e200ade9c9`。作業ブランチは `feat/ultra-low-memory-inference`。iPhone 16e / Safari の標準モードは第12工程でページが終了した。キャッシュ検査、トークナイザー、WebGPU 初期化は通過したとみられる。終了直前の RAM、WASM ヒープ、GPU 割り当ては未計測で、原因は未確定。

## 公式ソースと固定配布版の照合

- ORT PR #29477 は `010a8f0792cd6a22ee240bb6ef9d56ea492d0f68` でマージ済み。固定ソース `8d85527a0` の `wasm-core-impl.ts` は、JSPI ビルドで `externalData[].data instanceof Blob` をそのままマウントする。C++ 側の `ORT_WASM_JSPI` 経路で非同期に範囲を読み込む。非 JSPI 版の `loadFile` は Blob 全体を展開するため、同じ型を渡しても省メモリ経路にはならない。 [公式 PR](https://github.com/microsoft/onnxruntime/pull/29477) · [固定 JS 実装](https://github.com/microsoft/onnxruntime/blob/8d85527a0/js/web/lib/wasm/wasm-core-impl.ts) · [固定 C++ 実装](https://github.com/microsoft/onnxruntime/blob/8d85527a0/onnxruntime/core/framework/external_data_loader.cc)
- `package-lock.json` から取得した npm 版 `1.31.0-dev.20260914-8d85527a0` に `onnxruntime-web/jspi` がある。外部 WASM 用 export 条件下で、Asyncify は `ort.webgpu.min.mjs` と `ort-wasm-simd-threaded.asyncify.{mjs,wasm}`、JSPI は `ort.jspi.min.mjs` と `ort-wasm-simd-threaded.jspi.{mjs,wasm}` を組み合わせる。両者の配布バイナリはそれぞれ約 26.86 MB と 16.81 MB。ブラウザで実行時バージョンと出力を確認した。配布バイナリのサイズ差から初期化ピーク RAM は推定できない。 [固定ビルド定義](https://github.com/microsoft/onnxruntime/blob/8d85527a0/js/web/script/build.ts) · [npm 配布版](https://www.npmjs.com/package/onnxruntime-web/v/1.31.0-dev.20260914-8d85527a0)
- JSPI は `WebAssembly.Suspending` と `WebAssembly.promising` を通じて、WASM 呼び出し中の非同期 I/O で処理を中断・再開できる。MDN BCD では `Suspending` は Chromium 137、Firefox 153、Safari 27 から対応とされ、iOS Safari は Safari に準拠する。端末名から判断せず、実際の Dedicated Worker 内で両 API と小型モデルを検査する。 [JSPI 仕様](https://webassembly.github.io/js-promise-integration/js-api/) · [ブラウザ互換データ](https://github.com/mdn/browser-compat-data/blob/main/webassembly/api/Suspending.json)
- Transformers.js 4.3.2 の Web 配布物は `onnxruntime-web/webgpu` を外部 import する。SDK のグローバル注入経路は `supportedDevices` の初期化を迂回するため、明示的な `device: 'webgpu'` と組み合わせると拒否される。Vite の対象 import だけを差し替え、選択済みの ORT の `env`、`InferenceSession`、`Tensor` を SDK に渡す。WebGPU デバイスの選択、セッション設定、GPU 上の KV 出力設定には SDK の通常経路を使う。 `getModelDataFiles` は手動の `session_options.externalData` から文字列以外の値をそのまま通すため、JSPI への OPFS File 引き渡しは Part 2 の候補になる。 [Transformers.js 4.3.2](https://github.com/huggingface/transformers.js/tree/4.3.2)

## 初期化時のメモリ経路

| 処理 | 割り当てと寿命 |
| --- | --- |
| 標準の外部重み取得 | AxForge は OPFS の File を `Response` で返す。SDK の `getModelDataFiles` は複数シャードを並行取得し `Promise.all` で保持する。進捗コールバックなしでは `getModelFile` が `response.arrayBuffer()` を呼んで各ファイルの全体を確保し、`new Uint8Array(buffer)` は同じ領域のビューを作る。進捗ありのストリーム経路は既知サイズの配列へコピーし、サイズ見積もりを超えると拡張時にもコピーする。 |
| ORT の入力とマウント | `loadFile(Uint8Array)` は通常同じビューを返す。グラフは別途 `copyFromExternalBuffer` で WASM ヒープへコピーされ、解析・最適化・セッション構築と重なる。マウント中の全シャードは JS 側から参照される。 |
| CPU 初期化子 | `DeserializeTensorProto` が配置先を決め、WebAssembly 外部データローダーが必要範囲を CPU 側の WASM `HEAPU8` にコピーする。CPU に割り当てられた重みはセッション状態に保持される。標準では同じ重みの元シャードも初期化中は JS 側に残る。 |
| GPU 初期化子 | WebGPU 配置の外部初期化子は専用ローダーを使用できる。`webgpuUploadExternalBuffer` は初期化子の範囲を 16 バイト境界に合わせた mapped staging GPUBuffer にコピーし、`copyBufferToBuffer` で最終バッファへ転送する。staging は submit 後に destroy されるが、物理的な解放時点は GPU・ブラウザに依存する。専用ローダー外の経路では CPU 一時テンソルから GPU に転送する場合がある。実モデルの CPU/GPU 配置は未確認。 |
| OPFS 範囲読み込み | 既存の実験モードは Worker の `FileSystemSyncAccessHandle.read(view, { at })` と再利用バッファで、最大要求範囲までの JS バッファに抑える。疑似 `Uint8Array.subarray` に依存し、ORT による即時コピーを前提とする。公式 JSPI の Blob 経路は `File.slice(offset, end).stream()` を使い、最大要求範囲の scratch と BYOB 用 1 MiB バッファを再利用する。BYOB 非対応では既定リーダーのチャンクが加わり、読み取りが重なる場合には別 scratch が確保され得る。どちらも範囲から CPU/GPU へのコピーを伴う。固定 WASM の呼び出し側には 4 GiB の範囲上限がある。 |
| Constant Folding | 固定ソースは CPU カーネルで定数を計算する。入力初期化子、演算出力、別領域へコピーされるエイリアス出力、グラフに追加される初期化子が重なり得る。固定版の既定は 1 ノードの出力あたり 1 GiB の上限で、出力の総量や演算中の一時領域は別。無効時の最適化・数値出力・推論時メモリへの影響は実グラフで比較する。 |
| 解放 | `createSession` の `finally` が WASM グラフ入力とセッションオプションの領域を free し、マウントと Blob scratch の参照を外す。残った JS ビューは参照が消えた後に GC の対象になる。WASM 線形メモリの高水位が直ちに OS へ返るとは限らない。セッションは配置先の初期化子とランタイム状態を保持し、通常の解放でセッションを閉じ、Worker を終了する。 |

出典 [SDK の固定モデルローダー](https://github.com/huggingface/transformers.js/blob/4.3.2/packages/transformers/src/utils/model-loader.js) · [SDK のファイル展開](https://github.com/huggingface/transformers.js/blob/4.3.2/packages/transformers/src/utils/hub.js) · [ORT セッション生成](https://github.com/microsoft/onnxruntime/blob/8d85527a0/js/web/lib/wasm/wasm-core-impl.ts) · [CPU/GPU 初期化子の配置](https://github.com/microsoft/onnxruntime/blob/8d85527a0/onnxruntime/core/framework/session_state_utils.cc) · [GPU 転送実装](https://github.com/microsoft/onnxruntime/blob/8d85527a0/onnxruntime/wasm/post-webgpu.js) · [Constant Folding 実装](https://github.com/microsoft/onnxruntime/blob/8d85527a0/onnxruntime/core/optimizer/constant_folding.cc) · [OPFS 範囲読み込み仕様](https://fs.spec.whatwg.org/#api-filesystemsyncaccesshandle-read)

## Part 1 の実装と検証

- 診断の WASM ランタイムは Asyncify が既定。実験 JSPI を選ぶと新しい Worker を起動し、両 API の存在と、Blob 外部重みの非ゼロオフセットを使う小型 Add のセッション生成・推論・期待値を確認する。機能不足または小型モデル検査の失敗時は Asyncify を選ぶ。4B モデルのセッション生成を開始した後は自動再試行しない。診断に Worker が実際に選んだバックエンドとフォールバック理由を表示し、初期化ログにも保存する。両版とも CPU 上の WASM は 1 スレッド、ORT の proxy は無効。
- JSPI 検査成功時は同じ ORT をモデル初期化に再利用し、SDK からの WASM ファイルの追加プリロードを省く。標準モードで 4B の外部重みは引き続き一括展開される。両 WASM を Pages 成果物に含め、実行時に選んだ組み合わせを取得する。
- Pages と同じ `/AxForge/` 配下の静的サーブ、COOP/COEP ヘッダーなし、Chromium 156 の Dedicated Worker で、JSPI、Asyncify、`Suspending` 非対応を模擬した Asyncify へのフォールバックで検証。小型 Add の外部初期化子は `weights.bin` のオフセット 4 に float32 の 2、入力は 3、出力は全経路で 5。JSPI の組み込み検査は WASM EP。その後、同じ配布ランタイムの WebGPU EP（ソフトウェア GPU）でもセッション生成と推論を実行。SDK が選んだ ORT と検証した ORT の WASM 設定が同一オブジェクトであることを確認した。Pages 相当のビルドと Vite 開発サーバーで OPFS の File と GPU 出力を使い、JSPI の初期化失敗を模擬した場合を含めて出力 5 を確認した。
- 型チェック、Pages 向けビルド、`git diff --check` が成功。Pages 向け MJS・WASM は npm 配布物とバイト一致を確認。既存の Vite チャンクサイズ警告あり。
- iPhone 16e / Safari での JSPI、4B の初期化・推論、実ピーク RAM/GPU メモリ、公開 Pages へのこの変更の配信は未検証。Pages ワークフローは main のみを配信する。

## Part 2 の実装計画

1. Qwen3.5 4B の既存マニフェストと同じリビジョンから、ONNX の外部データ `location`・`offset`・`length` を照合する。テキストグラフの参照だけを対象とし、パス、同名衝突、範囲、ファイルサイズ、最大テンソル範囲を記録する。OPFS ファイルの読み出しには既存キャッシュロックを使う。
2. JSPI が検査に合格した場合に限り、検証済みの OPFS File を `externalData: [{ path, data: File }]` として SDK に渡す低メモリ設定を追加する。`use_external_data_format: false` で SDK の自動一括読み込みを止める。JSPI 非対応時は既存の OPFS 範囲読み込みで検証し、同じ低メモリ設定から標準の一括展開へは暗黙に切り替えない。小型 ONNX の複数外部範囲と CPU/GPU 両方の配置で、境界、欠損、出力一致、失敗時の解放を検証する。
3. 同じ 4B キャッシュと短い固定プロンプトで、標準、既存 OPFS、公式 Blob の各経路を新しい Worker で比較する。Constant Folding の有効/無効は独立変数にする。段階別時間、参照サイズ、最大範囲、初回・再ロード、初回トークン、生成結果、Worker/GPU device loss を記録する。利用できる環境では ORT のログや外部計測も併用し、ブラウザから直接取得できない RAM/GPU メモリは推定値と実測を分ける。
4. JS 全体展開の排除後も終了する場合は、WASM グラフコピー、CPU 初期化子の保持、folding、GPU staging とキュー滞留を個別に計測する。必要な場合に限り、固定 ORT をベースに scratch の上限や転送の分割・直列化を比較する。変更した場合はセッション生成、短文推論、連続生成、解放後の再読み込みで回帰を確認する。

# Phase 1（3.3/10）Part 2/3 — 超低メモリモード

[Draft PR #6](https://github.com/AxsisAxsis0807/AxForge/pull/6) のブランチ `feat/ultra-low-memory-inference` を継続した。開始時のローカル・リモート先頭は Part 1 の `4aa9f1fa5e7aaeab6c459381c8a15a391628030e`。

- 診断の初期化設定に「超低メモリ（Ultra Low Memory Mode）」を追加。固定 Qwen3.5 4B / q4f16、WebGPU、同じリビジョンの OPFS ファイルを使用する。既定の標準モード、OPFS 範囲読み込み、Constant Folding 無効を個別に選べる。
- 超低メモリは Worker で検査済みの JSPI を優先し、既存 OPFS の File を `session_options.externalData` として ORT に渡す。JSPI 非対応・小型検査失敗時は、固定版 Asyncify の同期 OPFS 範囲読み込みを利用する。両方で SDK の外部データ自動展開を停止し、`optimization.disable_specified_optimizers=ConstantFolding` を指定する。一括展開への切り替えや、キャッシュの自動修復・削除・再取得は発生しない。
- SDK が同じ配布設定から列挙するテキスト用 ONNX と対応シャードのみを選び、マニフェスト上のサイズと OPFS のサイズ、マウント名の重複を検査する。必要な埋め込み・デコーダーのセッションは SDK に任せる。シャードの File 取得または同期ハンドル取得は順次。個々の `location`・`offset`・`length` は ORT が ONNX を読み取って解決し、要求時にファイルの境界を検査する。アプリ側で ONNX を別途展開・解析しないため、実 4B の最大要求範囲と配置の計測は後工程に残る。
- 公式 JSPI は要求された範囲を `File.slice` から読み、テンソル単位の scratch と可能なら 1 MiB の BYOB チャンクを再利用する。同期経路でも、同時に保持する読み取り作業領域は最大要求範囲までの共有バッファ。固定 ORT の `loadFile` は `Uint8Array` を素通しし、CPU では `HEAPU8.set`、GPU では mapped staging buffer へのコピーが `subarray` の直後に同期実行される。公式 Blob は公開 API、疑似 `Uint8Array` は固定版の実装に依存する互換経路。同時に複数の非同期読み手へ共有バッファを貸す設計は採用していない。 [固定 ORT の外部データローダー](https://github.com/microsoft/onnxruntime/blob/8d85527a0/onnxruntime/core/framework/external_data_loader.cc) · [固定 ORT の WebGPU 転送](https://github.com/microsoft/onnxruntime/blob/8d85527a0/onnxruntime/wasm/post-webgpu.js)
- 同期ハンドルはセッション生成の完了またはエラーまで保持し、途中失敗で開いたものを含めて閉じる。成功・失敗ともに File と一時バッファへの参照を落とす。ORT はセッション生成中のマウントと scratch を `finally` で解除する。モデルの明示解放や初期化失敗時にはアプリが作った GPU デバイスも破棄する。Worker が強制終了した場合の解放はブラウザに委ね、WASM 線形メモリの縮小や GC の即時実行には依存しない。 [固定 ORT のセッション生成・解放](https://github.com/microsoft/onnxruntime/blob/8d85527a0/js/web/lib/wasm/wasm-core-impl.ts)
- 8/16/32/64 MiB の固定分割は比較対象外。公開 API が受け取る単位はファイルであり、転送コールバックは範囲全体の連続したテンソルを要求する。大きいテンソルは範囲全体を読み取り、固定 WASM の 4 GiB 境界とデバイスのバッファ上限に従う。SDK 内部のグラフ読み込みは並行し得るが、Web 版のセッション生成は SDK が直列化する。GPU キューへの送信、staging 解放の実時刻、非同期 Blob 読み取りが重なった場合の追加 scratch は ORT・ブラウザの管理下にある。
- Constant Folding の抑制後も、他の最適化や初期化子の CPU/GPU 配置・転送で同じ範囲が複数回要求され得る。小型モデルでは標準・範囲読み込み単独・Constant Folding 無効単独・併用で出力が一致した。全グラフ最適化の無効化は適用せず、実 4B で初期化時間・ピーク CPU/GPU メモリ・出力・速度を比較する。初期化工程の既存の前面待機時間上限は維持する。

## Part 2 の検証

- Chromium 156 の Dedicated Worker、Pages 相当の `/AxForge/` ビルドで、Transformers.js の通常のモデル読み込み経路を通した。テスト用に Qwen の埋め込み・デコーダーに FP32 の小型 ONNX を置き、ソフトウェア WebGPU で実セッションを作成した。ソフトウェア GPU は `shader-f16` 非対応のため、テスト側のアダプターで FP16 の事前検査のみを置き換えた。この検証によって q4f16 の実機対応は判断できない。
- 外部データは 256 KiB と 384 KiB の 2 ファイル。3 つの非ゼロオフセットから各 4 バイトを読んで、入力 3 と重み 2・4・8 の和が連続 2 回とも 17 になることを確認。標準と Constant Folding 無効単独ではファイル全体の `Response.arrayBuffer()` が計 640 KiB。超低メモリの JSPI は OPFS File の範囲切り出し、Asyncify は 1 個の共有 scratch で 4 バイトの要求を処理し、両経路でファイル全体の展開は 0 回だった。これは読み取りの計測であり、ピーク RAM や GPU メモリの測定値ではない。
- 両超低メモリ経路で、セッション生成時に Constant Folding 抑制の設定が渡ること、範囲外と欠損を拒否すること、失敗後および推論開始前に同期ハンドルの残数が 0 であることを確認。連続推論中に外部重みの追加読み取りは観測されなかった。別のフィクスチャでは 8 MiB + 4 バイトの単一テンソルを非ゼロオフセットから両経路で切断せずに読み込み、計算結果の先頭・末尾が連続 2 回とも 11 になることを確認。実機での遅延読み込みの有無は未確認。
- 型チェック、Pages 用ビルド、Chromium の初期化回帰テスト（超低メモリ切り替え・非対応時の診断・キャッシュ保持を含む）、`git diff --check` が成功。iPhone 16e / Safari の実キャッシュと 4B 推論、GPU 割り当て、初期化時ピーク、公開 Pages は未検証。JSPI の検査自体が起動後に失敗した場合、失敗したランタイムのメモリの回収時点はブラウザに依存する。

# Phase 1（3.3/10）Part 3/3 — 診断・長時間初期化・総合検証

[Draft PR #6](https://github.com/AxsisAxsis0807/AxForge/pull/6) と同じブランチを継続。開始コミットは Part 2 の `43fb95c911756d31427d5f62ea3c8e8a509188e3`。監査待ち。

## 診断と待機の変更

- 変更前は ONNX 初期化全体が単一の工程で、Worker 応答と工程時刻を表示し、前面 15 分で終了していた。変更後も既存の工程ベース進捗を表示し、重みの読み込み方式、実際の JSPI/Asyncify、対象ファイル総容量、累積バイト数、ファイルごとの範囲和集合による重複除外容量、完了したファイルまたは範囲の件数、最後に観測した単位、観測できた最大一時バッファ、Constant Folding、経過時間、最終更新を追加した。重みの総容量は対象シャードの全容量で、ONNX がその全域を使うとは限らない。
- `src/inference/weightProgress.ts` は、標準と Folding 無効単独では SDK の `Response.arrayBuffer()` が実際に返した外部重み、同期 OPFS では完了した読み取りと再利用バッファ、Blob では固定 ORT が要求した `File.slice().stream()` のネイティブリーダーから実際に受け取ったバイトを数える。Blob の BYOB 互換を維持し、読み取りデータの複製を追加しない。統計用の断片区間が 8,192 件を超えた場合は重複除外量を計測不能にし、累積量を維持する。
- 実装の区分は、公式が ORT PR #29477 の JSPI Blob 読み込みと Constant Folding の抑制設定、独自が固定版 Asyncify 向け同期 OPFS 読み込み、SDK へのランタイム接続、重み読み取り計測、進捗・永続ログ。JSPI は Worker 内で両 API と小型モデルを検査し、同じリリースの JSPI 専用 JavaScript・MJS・WASM を組み合わせる。超低メモリの単位は ORT が要求する連続したテンソル範囲。GPU までの実転送量、WASM/GPU 配置、ORT 内部の Blob scratch の最大サイズ、推論準備全体の進捗率・残時間はアプリから取得できない。
- ONNX 工程に 15 / 30 / 60 分の前面待機を選択できる。既定は標準・従来実験で 15 分、超低メモリで 30 分。実読取量が増えるたびに待機を計り直し、Worker の pong は生存確認だけに使う。前面 30 秒で進捗を観測できなければ警告を表示する。バックグラウンド・長い停止区間は前面待機時間に加算しない。上限に達した場合は Worker を終了し環境確認へ戻る。モデルロードの自動再試行はない。ユーザーは待機中でも手動中断できる。
- `initializationLog.ts` の既存の端末内キーを維持し、試行時のモード、実バックエンド、最後の到達・完了工程、直近の重み測定値、最大観測バッファ、記録時刻、正常完了の有無を復元する。進捗は Worker から最短約 1 秒間隔で送り、端末に保存するのは原則 5 秒間隔。最初の読み取り、工程遷移、終了、ページ離脱・非表示では追加で保存する。強制終了直前の未保存分が失われる場合がある。完了記録がない試行の終了理由は不明。

## 回帰検証と制約

- 本番ビルド `/AxForge/`、型チェック、`git diff --check` を確認。Chromium の初期化回帰テストで旧マニフェスト・旧 OPFS 名、読み込み中断、Worker 再起動、排他ロック解放、タイムアウト、前面/背景時間、異常終了を模擬した再読み込み後のログ復元、トークナイザー初期化、進捗警告と実読取イベントによる解除を確認。モバイル 390 × 844 px と VisualViewport の変動・倍率変更も Chromium で模擬した。
- Cloud の Hugging Face 接続は HTTP 403 で、iPhone 上の 2.63 GiB キャッシュには接続できない。実 Qwen3.5 4B の初期化・生成、端末 RAM、WASM 線形メモリ、GPU メモリのピーク、実機での Jetsam の有無は未計測。Playwright WebKit の配布先も HTTP 403。iPhone 16e / Safari の画面と挙動、公開 GitHub Pages へのこの変更の反映は未検証。Draft PR の状態で、main には反映していない。
- モデルデータの通信を禁止した小型フィクスチャで OPFS 経路を確認した。アプリの静的 JS/MJS/WASM は同一オリジンで供給した。アプリ本体を含む完全オフラインの新規起動は検証対象外。

## 小型モデルの A–D 比較

Chromium 156、Dedicated Worker、ソフトウェア WebGPU、Pages 相当の `/AxForge/` で、同じ 2 シャード（計 655,360 B）を使い各 1 回測定した。Qwen 型のテスト用設定で FP32 の埋め込み・デコーダー ONNX を作成。ソフトウェア GPU の FP16 事前検査だけをテスト用に補い、通常の画面と Worker からトークナイザー、モデル初期化、64 トークンのストリーミング生成、解放を実行した。同一の `hello` に対し、全経路で期待値の `answer` 64 トークンを得た。初期化時間は画面の計測値で、端末間やモード間の性能差をこの単発値から判断しない。

| モード | 初期化 | 初回トークン | 生成 tok/s | 累積 / 重複除外 | 完了単位数 | 最大観測一時バッファ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A 標準 / Asyncify | 成功 811 ms | 104 ms | 87.51 | 655,360 / 655,360 B | 2 ファイル | 393,216 B |
| B OPFS 範囲 / Asyncify | 成功 879 ms | 100 ms | 85.90 | 48 / 24 B | 6 範囲 | 16 B |
| C Constant Folding 無効 / Asyncify | 成功 1,080 ms | 189 ms | 76.36 | 655,360 / 655,360 B | 2 ファイル | 393,216 B |
| D 超低メモリ / JSPI | 成功 772 ms | 116 ms | 106.91 | 48 / 24 B | 6 範囲 | 計測不能 |
| D 超低メモリ / Asyncify フォールバック | 成功 1,105 ms | 146 ms | 43.09 | 48 / 24 B | 6 範囲 | 16 B |

A/C の最大値は観測できた単一のシャード応答バッファ、B と D の同期経路は OPFS の再利用 scratch。全体展開は A/C の 2 ファイル計 655,360 B に対し D の両経路で 0 回。5 ケースすべてで JS ヒープ、WASM メモリ、GPU メモリのピークは未計測。Dedicated Worker で Chromium の `performance.memory` は利用できず、固定 SDK の公開 API で WASM/GPU 割り当ては取得できなかった。これらの単一バッファ・読取値は端末 RAM の削減量を示さない。別の Add モデルで 8,388,612 B の一範囲、A–D の数値一致、欠損・範囲外の拒否も再確認した。範囲の重なり、ファイル間の独立性、計測上限も個別チェックを通過した。

## iPhone 16e での再検証

1. 監査後、同じオリジンで新ビルドを開き、診断のビルド ID と Worker ビルド ID、キャッシュの配布リビジョンと容量を記録する。キャッシュの削除やダウンロードは行わない。先に「前回の初期化記録」をコピーする。
2. Safari を前面に保ち、「超低メモリ」を選ぶ。待機は 30 分を基準に必要に応じて 60 分に変更する。「モデルを読み込む」を押し、実バックエンド、読み込み方式、最終進捗時刻、累積と重複除外量、最大観測バッファ、工程を記録する。進捗が確認できず中断する場合は「モデル読み込みを中断」を使う。
3. 初期化に成功したら同一の短いプロンプトで生成し、結果、初期化時間、最初の生成トークンまでの時間、生成速度を診断からコピーする。モデルを解放し、同じキャッシュのまま標準、OPFS 範囲読み込み、Constant Folding 無効と比較する。
4. ページが強制終了した場合は、次の初期化を始める前に同じ URL を開いて前回の診断をコピーする。端末の解析ログを取得できる場合は時刻を突き合わせる。ブラウザの進捗記録だけでメモリ不足や Jetsam と判定しない。

# 自動診断基盤 Part 1/3

起点は PR #6 をマージした `main` の `3aa30d6`。作業ブランチは `feat/automatic-diagnostics`。Part 2・3 は同じ Draft PR に追加する。

## 修正前後の処理

- 修正前は、推論検証画面で利用者がキャッシュ検査・初期化を手動で操作し、実モデルの初期化工程と読み込み計測を既存のログに保存していた。WASM・JSPI・Asyncify などの個別結果をまとめて取得する操作はなかった。
- 修正後は、自動診断モードで WebGPU、WASM、JSPI、Asyncify、OPFS、モデル設定、トークナイザー、ONNX を順に検査する。各項目に新しい Dedicated Worker を使い、完了・中断・タイムアウト時に終了する。JSPI と Asyncify は小型 Add を WASM EP で実行し、ONNX 項目は同じ Add を WebGPU EP 指定で実行する。OPFS は既存キャッシュのファイルサイズと `config.json` の冒頭 4 バイトを確認する。設定とトークナイザーは同じ固定モデル・キャッシュから別々に読み込む。
- 標準・超低メモリの実 4B 初期化は、低負荷検査の結果が揃った後、それぞれのボタンで明示的に開始する。既存 Worker のキャッシュ検査・排他ロック・初期化を使用し、ステージ、選択ランタイム、外部重み計測などを受け取る。終了時は診断用 Worker を破棄する。自動診断の時間上限は項目全体で低負荷 90 秒、標準 15 分、超低メモリ 30 分。手動検証の前面待機と工程別の上限は従来どおり。
- 開始前、実行中の工程・計測イベントと約 2 秒ごとの経過時間、終了時に、オリジンの `localStorage` に自動診断専用の記録を保存する。外部重みの連続更新は最新値を保持する。再表示時は最後に開始した検査、最後に完了を記録した検査、保存済みの時刻と測定値を復元する。成功、失敗、タイムアウト、中断、完了記録なし（原因不明）、計測不能を区別する。RAM 使用量は計測不能と表示する。
- 再表示で診断を実行することはなく、再開ボタンは低負荷の未実行項目だけを実行する。Part 1 の自動診断では実 4B の各モードを一度ずつ開始でき、完了記録のない項目も自動再試行の対象から外れる。低負荷の新規実行は低負荷結果を更新し、実 4B の記録を保持する。Web Locks で複数タブの自動診断を直列化する。結果は一括でコピーできる。
- 診断は既存 OPFS を読み取り、モデルの自動取得・再取得や削除を呼び出さない。ブラウザ終了の直前に Worker から受信できなかったイベントや、ブラウザがディスクへ反映する前の書き込みは失われる場合がある。

## 変更ファイル

| ファイル | 内容 |
| --- | --- |
| `src/inference/Diagnostics.tsx` / `AutoDiagnostics.tsx` | モードの切り替え、進捗・復元結果、明示的な実行と中断、結果のコピー |
| `src/inference/autoDiagnosticLog.ts` | 検査・結果の型、永続記録、完了記録のない項目の復元 |
| `src/inference/runAutoDiagnostic.ts` / `autoDiagnostic.worker.ts` | 項目ごとの Worker と制限時間、低負荷検査、実 4B の既存 Worker との接続 |
| `src/inference/engine.ts` / `ortRuntime.ts` | モデル設定とトークナイザーの既存処理、小型 Add 検査の共用 |
| `tests/inference-initialization.cjs` | 既存回帰と同じ配布ビルドでの自動診断・復元の検証 |

## 検証結果

- `npm run typecheck`、`npm run build -- --base=/AxForge/`、`git diff --check` が成功。Vite の 500 kB 超チャンク警告が出た。Cloud で Node 版 ORT の NuGet 解決が失敗したため、ブラウザ向け検証の依存関係は `npm ci --ignore-scripts` で導入した。
- Chromium 156 の既存回帰テストが成功。手動の初期化設定、キャッシュ保持、Worker の異常応答と再起動、前面待機、進捗と計測、初期化ログ復元、モバイルのビューポートを確認した。
- 同じ Chromium で自動診断の 8 項目の実行順、最小 WASM、Asyncify の小型 Add、OPFS の同期読み取り、モデル設定、トークナイザーを確認した。`TEST_SOFTWARE_WEBGPU=1` で再実行し、JSPI とソフトウェア WebGPU 指定の小型 Add がいずれも期待値 5 を返した。標準 4B 相当の停止をフィクスチャで模擬し、Worker の完了を待たずページを閉じた後、最後の開始・完了項目、外部重みの測定値、完了記録なしの結果と一括コピーを確認した。別タブでの重複開始、再表示時の自動実行、モデルのネットワーク取得が発生しないことと、OPFS フィクスチャの保持を確認した。中断とタイムアウトは別の状態として保存され、明示的な再開では未実行の項目だけを実行した。

## 未検証と Part 2 への引き継ぎ

- iPhone 16e / Safari、実 2.63 GiB キャッシュでの標準・超低メモリの初期化と生成、OS による実際の強制終了、端末 RAM・GPU メモリは未検証。Playwright WebKit は配布先が HTTP 403 を返し、この環境では実行できなかった。
- Part 2 では iPhone の同じオリジンで低負荷結果を採取し、必要に応じて実 4B の各モードを明示実行する。最後の到達工程、最後の読取量、実ランタイム、経過時間を照らし合わせ、取得可能なら端末の解析ログと時刻を突合する。低負荷検査で通った経路と実 4B の SDK 内部工程の差を基に、ONNX グラフ・外部重み・セッション生成のさらに細かい観測点を検討する。Part 1 の保存形式はバージョン 1。

# 自動診断基盤 Part 2/3 — ONNX 初期化の詳細計測

[Draft PR #7](https://github.com/AxsisAxsis0807/AxForge/pull/7) の `feat/automatic-diagnostics` を継続した。起点は Part 1 の `27dc8af`。

## 修正前後と計測境界

修正前は、実 4B の自動診断で ONNX をまとめて一工程とし、既存の外部重み読取量と初期化時間を保存していた。修正後は、自動診断でだけ詳細計測を取り付ける。各観測を、開始・終了時刻、回数、失敗数、最大サイズ、最後の開始と終了で集約し、Part 1 の永続記録と一括コピーに含める。終了側に対応する開始時刻も保存するため、並行するグラフ取得の境界を区別できる。詳細スナップショットは項目ごとに最新の一件を保存する。既存の手動モードは詳細フックを取り付けず、タイムアウトと初期化設定を維持する。

固定 npm 版の `__commit.txt` は `8d85527a010e294a26b274749f74294b2a32cec5`。配布物と同梱 JavaScript/TypeScript、同一コミットの C++ と WASM 用 JavaScript、Transformers.js 4.3.2 の `ensureWasmLoaded`、`createInferenceSession`、`getModelFile` を照合した。

| 区間 | 固定版の処理と記録内容 |
| --- | --- |
| WASM の取得・初期化 | SDK の `ensureWasmLoaded` は MJS・WASM の事前取得を試み、ORT の `wasm-factory` は提供されたバイナリまたは URL で実体化する。ORT JS の import、対象 URL の fetch 応答まで、利用できる Resource Timing、`WebAssembly.instantiate/instantiateStreaming` の実時間を記録。ストリーミングの取得・コンパイルの重なりと `_OrtInit` 単体の時間は計測不能。 |
| WASM 線形メモリ | 実体化時の公開 exports/imports から `WebAssembly.Memory` に到達できた場合、初回、直前、現在、最大の `buffer.byteLength` を記録。セッションとテンソル要求の境界、実 4B では約 1 秒ごとにも観測する。増加回数はサンプル間で確認した変化の数。内部 `memory.grow` の個別時刻・メモリ確保の原因・物理 RAM は計測不能。 |
| ONNX グラフの取得・展開・解析 | OPFS のファイル参照と SDK が既存の `Response.arrayBuffer()` で取得したグラフの時刻・パス・バイト数を記録。ORT の `copyFromExternalBuffer` は必要時に `_malloc` と `HEAPU8.set` を行い、その後のネイティブセッション作成で解析する。WASM 内コピーと解析の時刻、各内部一時バッファは計測不能。 |
| 外部重みとテンソル範囲 | 標準は OPFS 参照と SDK の全体読取、同期 OPFS と JSPI Blob は個々の観測範囲の開始・終了、ファイル、offset、長さ、最大要求範囲を記録。同期経路は scratch の確保サイズ・失敗、再利用時の容量も記録。Blob の内部 scratch とテンソル名は計測不能。標準の全体読取量はテンソル範囲と区別する。 |
| GPU バッファ・一時バッファ・転送 | 固定版 `webgpuUploadExternalBuffer` は要求範囲を 16 バイトに整列し、書込み用 mapped staging にコピーし、`copyBufferToBuffer → submit → destroy` を呼ぶ。公開 API で createBuffer の要求サイズ、mapped range、観測した staging コピーの submit 要求量、`writeBuffer` の要求量、destroy 呼出しを記録。作成要求と明示 destroy の差分で同時バッファ件数・容量とそのピークを推定する。CPU コピー単体、GPU 実転送完了時刻、物理使用量・解放時刻、観測外の割り当ては計測不能。 |
| CPU 初期化子、演算、グラフ最適化、Constant Folding | C++ セッション初期化と `ConstantFolding::ApplyImpl` の処理。公開 API は各処理の開始・終了、テンソル名、最後の演算を露出しないため計測不能。セッション作成へ渡したグラフ最適化設定・無効化指定を記録。設定値と実際に適用された最適化は別。 |
| セッション確立と解放 | `InferenceSession.create` の開始・終了・失敗を実測。内部の `_OrtCreateSession` は C++ の `CreateSessionFromArray` につながり、JS の `finally` はモデル入力・設定の解放と外部データのアンマウントを行う。これら個別の時刻は計測不能。AxForge の同期ハンドル・scratch 参照の解放、小型検査の `session.release`、観測対象 GPU バッファの destroy は別途記録。 |

[SDK の ORT バックエンド](https://github.com/huggingface/transformers.js/blob/4.3.2/packages/transformers/src/backends/onnx.js) · [ORT の WASM ファクトリー](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/js/web/lib/wasm/wasm-factory.ts) · [ORT のセッション実装](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/js/web/lib/wasm/wasm-core-impl.ts) · [外部データローダー](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/onnxruntime/core/framework/external_data_loader.cc) · [GPU 転送](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/onnxruntime/wasm/post-webgpu.js) · [C API ブリッジ](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/onnxruntime/wasm/api.cc) · [Constant Folding](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/onnxruntime/core/optimizer/constant_folding.cc)

## 互換性・追加負荷

- 公開 ORT API は `InferenceSession.create` の境界で観測し、Resource Timing、WebAssembly、WebGPU の公開ブラウザ API を利用する。ブラウザメソッドの一時的なラップは明示操作で起動した Dedicated Worker またはその GPU オブジェクト内に限定する。呼び出しは同じ引数で元 API へ委譲する。ORT 本体へのパッチやエンジン再ビルドは不要。公式 npm の MJS・WASM と Pages ビルドの対応ファイルは SHA-256 が一致した。
- 計測イベントには数値・識別子・時刻だけを入れ、グラフ・重み・GPU マップの複製は行わない。GPU オブジェクトの追跡は弱参照、集約は観測区分ごとの定数領域。各区分の最初の開始・終了と重要な失敗を早期送信し、実 4B の通常更新は約 1 秒単位。試行中の詳細記録の容量はイベント数に比例しない。
- Cloud の Node 24 で、外部範囲の疑似イベント 100,000 件を 4 回集約し、1,000 件ごとに JSON 化した結果、28〜146 ms、最終 JSON は約 1.15 kB だった。これは集約コードの負荷測定。実機 Safari でのひっ迫時の CPU・RAM、モデル初期化全体への影響は未測定。
- 再現手順はロック済み依存関係を導入後、`npm run typecheck`、`npm run build -- --base=/AxForge/`。Chromium と Playwright がある環境で `npm run preview -- --base=/AxForge/` を起動し、`TEST_SOFTWARE_WEBGPU=1 CHROMIUM_PATH=/usr/bin/chromium node tests/inference-initialization.cjs` を実行する。Playwright を別に導入した場合は `NODE_PATH` で参照する。既存キャッシュは読み取り専用の診断対象。

## 変更ファイルと Part 3 への引き継ぎ

- `initializationTrace.ts`、`wasmTrace.ts`、`gpuTrace.ts` は集約器と API 観測。 `ortRuntime.ts`、`engine.ts`、`externalWeights.ts`、`weightProgress.ts` はセッション・ファイル・同期/Blob 範囲の観測点。
- `inference.worker.ts`、`protocol.ts`、`runAutoDiagnostic.ts`、`AutoDiagnostics.tsx`、`autoDiagnosticLog.ts`、`autoDiagnostic.worker.ts` は自動診断への接続、低負荷検査、永続化・表示。既存ログのキーと形式を引き継ぐ。Part 1 の結果を残したまま、Part 2 の計測を明示操作で実行できる。完了記録のない実 4B の自動再実行は行わず、新しい計測版でも各モードは一度ずつ明示実行する。追加検査は GPU 上限、小型 GPU 割り当て・転送、外部テンソル範囲。
- Part 3 では iPhone 16e / Safari で低負荷の結果を採取した後、既存 2.63 GiB キャッシュを使って標準・超低メモリの記録を比較する。最後の開始・完了時刻、外部範囲、WASM 容量サンプル、GPU API エラーと端末解析ログを突き合わせる。完了記録なしだけでは原因を特定できない。ネイティブ内部の確保・最適化が候補として残る場合、必要な観測点を定めてから ORT の計測専用ビルドを検討する。

## Part 2 の検証結果と未検証項目

- 型チェック、`npm run build -- --base=/AxForge/`、`git diff --check` が成功。既存の Vite チャンクサイズ警告あり。
- Chromium 156 の通常設定で既存回帰と診断復元を確認。WebGPU ソフトウェア設定で小型 Add の期待出力 5、外部重みの offset 4 / 長さ 4 B、WASM の公開メモリ容量、GPU の 4 B の staging コピーと 4 B の `writeBuffer`、観測した 2 バッファの同時要求容量 8 B を確認。
- 故障注入で WebGPU 非対応、GPU 上限不足、GPU 割り当てエラー、GPU デバイス喪失、WASM コンパイル失敗、JSPI 非対応、OPFS 読取失敗、外部テンソル範囲不整合、未登録 ONNX 演算を確認。ページを閉じる強制終了の模擬では、最後に開始した `session-create` と外部重み計測を復元し、完了記録なしとして扱った。キャッシュの保持とモデルのネットワーク未取得もテストした。
- OPFS 上の小型 ONNX フィクスチャを同じ SDK / Worker 経路で使用し、手動の標準・OPFS 範囲・Constant Folding 無効・超低メモリ全モードでセッション生成と解放を確認。自動診断の標準・超低メモリでも実際に同じフィクスチャのセッションを生成し、グラフ読取、標準でのシャード全体読取、超低メモリでの範囲読取を確認。ソフトウェア GPU の FP16 事前検査だけをテスト側で補った。テスト用 Add は Qwen の生成動作を模擬していない。
- iPhone 16e / Safari、実 4B 初期化・生成、実機の GPU/CPU 割り当てと強制終了の原因、実機での計測負荷は未検証。WebKit の Playwright 配布は Part 1 で HTTP 403 だった。

# 自動診断基盤 Part 3/3 — A〜E 比較・原因候補・最終監査

[Draft PR #7](https://github.com/AxsisAxsis0807/AxForge/pull/7) の `feat/automatic-diagnostics` を継続。起点は Part 2 の `d5193c5`。

## 修正前後と処理経路

| 項目 | Part 2 まで | Part 3 |
| --- | --- | --- |
| 比較 | 個別の基礎検査と、標準・超低メモリの実 4B 初期化 | 小型 A〜E を選択して直列比較。実 4B も同じ A〜E から一つずつ明示実行。Worker、GPU デバイス、モデルセッションは検査ごとに新規 |
| ランタイム | 超低メモリは JSPI 優先で失敗時に Asyncify | 自動比較の D は JSPI 固定、E は Asyncify 固定。手動のフォールバックは従来どおり |
| 復元 | 項目別の最新記録と独立した工程計測 | 選択と開始前チェックポイントを保存。比較回と履歴を保持し、未実行項目だけを明示操作で再開。実 4B で完了記録がなかった設定は、別の比較回でも個別の再試行確認が必要 |
| 結果 | 項目ごとの計測と一括コピー | 今回・前回の比較表、到達・正常完了工程、読み込み量、最大の観測対象一時バッファ、初期化と生成の実測値、根拠付きの原因候補をまとめてコピー |

| 設定 | 外部重み | WASM | Constant Folding |
| --- | --- | --- | --- |
| A 標準 | 一括 | Asyncify | 既定 |
| B OPFS 範囲読み込み | OPFS 同期範囲 | Asyncify | 既定 |
| C Constant Folding 無効 | 一括 | Asyncify | 無効指定 |
| D 超低メモリ・JSPI | OPFS File / JSPI Blob 範囲 | JSPI | 無効指定 |
| E 超低メモリ・Asyncify | OPFS 同期範囲 | Asyncify | 無効指定 |

- 基礎検査に続けて、選択した小型の FP32 ONNX を WebGPU EP 指定で実行する。入力 3、外部初期化子 1、定数のみの `Add(w,w)` と入力を足す `Add` の期待出力は 5。ファイルは 8 B、外部テンソルは offset 4 / 長さ 4 B。一括と範囲の読取量は別々に計測する。範囲試験のファイルはモデルキャッシュ外の診断専用 OPFS に置き、正常・エラー終了時に閉じて削除する。ページの強制終了で残った場合も、次に使うのはこの診断用ファイルだけ。実 4B の取得・修復・削除は診断から呼ばない。
- 実 4B はキャッシュのリビジョンとファイルを確認し、初期化後に固定入力「1 + 1 の答えを数字だけで答えてください。」で既存の生成経路を実行する。初回トークンは生成要求を Worker が処理し始めてから、入力処理を含む最初のトークンイベントまで。生成速度は最初のトークン後の実測 tok/s。初期化・生成測定後は解放コマンドを送り、その後 Worker を終了する。中断・タイムアウト・ページ離脱では Worker を終了する。OS やドライバが物理メモリを解放する時刻は計測不能。
- 同じ比較回・ビルド内の結果を使い、実 4B のモード差は同じキャッシュリビジョンの場合に候補を提示する。A/B、A/C、D/E の結果が分かれた場合は各設定差が示唆される。D/E はランタイムと読取方法の両方が異なる。共通工程と API の失敗は観測された根拠として表示し、ページに完了記録がない場合の原因は不明のまま。異常終了をメモリ不足として分類しない。
- 現在と前 4 比較回、Part 1・2 の旧記録を保持し、古い完了記録なしの再試行制限は履歴の整理後も保持する。比較回を作り直した時だけ履歴を別キーへ移し、実行中のチェックポイントで履歴全体を毎回書き戻さない。保存形式は従来どおり 1、計測の識別値は 3。ブラウザーのストレージ消去、未保存の最後のイベント、OS 強制終了直前の書込反映は保証できない。
- 主な変更は `comparisonModes.ts`、`smallComparison.ts`、`comparisonReport.ts`、`ComparisonResults.tsx`、既存自動診断 UI・ログ・Worker、共有設定と同期範囲リーダー、`tests/inference-initialization.cjs`。ORT と Transformers.js の固定バージョン、ONNX グラフや本番キャッシュの形式は維持した。

## 最終監査（指定順）

Chromium 156、Pages と同じ `/AxForge/` の本番配布物、Playwright のモバイル設定を用いた。小型の WebGPU 検査は SwiftShader。Qwen 型の生成フィクスチャでは FP16 の事前検査だけをテスト側で補い、生成そのものは既存 SDK / ORT を実行した。

| # | 監査項目 | この環境で確認した結果 | 実機・未検証の範囲 |
| --- | --- | --- | --- |
| 1 | 自動診断の正常動作 | 11 個の基礎検査と小型 A〜E が選択順に直列実行された。小型の全モードで出力 5、項目ごとの専用 Worker、比較結果の保存とコピーを確認 | iPhone 上の一連の操作は未検証 |
| 2 | JSPI・Asyncify 切り替え | D の JSPI Blob、E の Asyncify 同期 OPFS を実行。JSPI 無効の注入で非対応を記録し、D を E の成功として扱わない。手動のフォールバックも回帰確認 | iOS Safari の JSPI 対応と実 4B の両ランタイムは未検証 |
| 3 | 計測値の正確性 | 小型 A/C の全体 8 B、B/D/E の重複除外 4 B、繰返し読取の累積との区別を確認。実際の SDK 経路に FP32 の埋め込みとデコーダーを置き、A〜E それぞれで 64 トークンを生成して初回トークン時間と正の tok/s の記録を確認。故障注入でルールの共通工程・設定差・原因不明の区別を確認 | 実 4B の計測値、Safari の計測精度、物理 RAM と GPU メモリは未計測 |
| 4 | 追加負荷 | Node 24 の集約器で疑似範囲イベント 100,000 件と定期 JSON 化を 4 回計測し 23〜50 ms、最終約 1.45 kB。重みの複製は計測に追加せず、履歴を別保存キーに分けた | Safari のメモリひっ迫時の増分と実 4B の所要時間への影響は未測定 |
| 5 | 異常終了後の復元 | ONNX 初期化中のページ破棄を模擬。最後のチェックポイント、詳細工程、読取量を復元し、完了記録なしと表示。別タブでの重複開始を抑止し、再表示で実 4B を再実行しないことを確認 | iOS の OS 強制終了による直前書込の耐久性と終了理由は未検証 |
| 6 | 中断・再開・タイムアウト | 停止注入と時計操作でタイムアウトと手動中断を別々に記録。選択を復元し、実行済み項目を飛ばして明示再開。過去の完了記録なしの実 4B は新しい比較でも個別確認を要求 | 背景状態に置いた Safari のタイマーとイベントは未検証 |
| 7 | Worker・GPU・OPFS の解放 | 検査別 Worker、GPU API の destroy 観測とセッション解放の完了、次のモードでの Web Locks 解放、完了後に小型検査用 OPFS ファイルが残らないことを確認。GPU デバイス喪失を注入して分類を確認 | iOS/GPU ドライバでの物理資源の解放時刻、OS 強制終了時の解放は未計測 |
| 8 | 既存キャッシュ保護 | Hugging Face を遮断・監視しモデル取得要求は 0。異常終了と故障注入後もモデルキャッシュのテストファイルが読み出せた。比較の一時ファイルは別の OPFS ディレクトリ | iPhone 上の 2.63 GiB キャッシュの実データは未接続・未検証 |
| 9 | iPhone 向け UI | Chromium のモバイル 390 × 844 と VisualViewport 変動で、チェックボックス、開始・中断・再開、比較表の内部横スクロール、一括コピー、初期化画面と入力欄を確認 | iPhone 16e 実機と Safari は未検証。補助の Playwright WebKit も取得先が HTTP 403 |
| 10 | チャット・推論・Pages | 未接続チャットの送信と履歴表示、手動の 4 設定の初期化・解放、Worker 監視と OPFS 回帰を確認。型チェック、Pages 向けビルド、`git diff --check` が成功。既存の Vite チャンクサイズ警告あり | 実モデルでの生成と公開 Pages への配信は未検証。Draft のため配信対象外 |

再現コマンドは `npm run typecheck`、`npm run build -- --base=/AxForge/`、プレビュー起動後に `TEST_SOFTWARE_WEBGPU=1 CHROMIUM_PATH=/usr/bin/chromium node tests/inference-initialization.cjs`。プレビューのポートが異なる場合は `TEST_URL`、リポジトリ外の Playwright は `NODE_PATH` を指定する。

## iPhone 16e / Safari での操作手順

1. 対応ビルドが配信されたら、既存のモデルキャッシュと同じ Safari プロファイル・オリジンで開く。推論検証から「自動診断モード」を開き、Safari を前面に保つ。
2. 小型の A〜E を選択して「低負荷検査を開始」。基礎検査、各モードの結果、詳細計測、今回の比較表を確認し、「自動診断結果をコピー」で保存する。
3. 必要な場合だけ「実 4B の検査を選択」を開き、一つの設定の開始ボタンを押す。以前に完了記録がない設定は、新しい比較回の小型検査を済ませ、再試行の確認を個別に選択してから開始する。
4. ページが終了した場合は同じ URL を再表示し、最後の工程と測定値を先にコピーする。「未実行の低負荷検査を再開」で未実行の設定だけを進める。実 4B は必要に応じて別の未実行設定を選択する。
5. 比較回を増やす場合は「低負荷検査を新規実行」を選び、前回・今回の時刻、同じキャッシュリビジョン、同じ入力、実ランタイムであることを確認する。端末解析ログが取得できる場合は保存時刻と照合する。

経過時間は観測値、進捗バーは基礎検査の記録件数。残り時間は表示しない。HTTP キャッシュの温度や OS の資源回収、WASM 内の最適化はアプリの制御外で、モード間の時間差はこの端末・この試行での観測として扱う。

# Experimental three-stage inference (PR #8)

The isolated branch adds a pinned Qwen graph converter, local graph copy recipe, sequential Worker controller and gated experimental diagnostics for 1–2 tokens. See [tools/three_stage/PROGRESS.md](tools/three_stage/PROGRESS.md) for the exact graph hashes, numerical fixture and browser verification, initial regression retry and final regression pass, and unverified iPhone/real-model inference. No model weight file or derived ONNX binary is committed; old chat and model cache are preserved.

## PR #8 continuation — stage duration display

Commit `36e81fb4e74353ce991ac0e21b791259296b04fe` adds an expandable per-Worker elapsed-time view to the experimental three-stage diagnostics. It pairs existing launch and termination-request journal events; missing termination events are explicitly shown. These are wall-clock journal intervals, not physical memory reclamation times. Existing inference, cache and journal format are unchanged. Typecheck, build, browser and iPhone tests have not been run for this change. No merge performed.

## PR #8 continuation — diagnostic JSON export

Commit `47b71d37a5256aa236adb0be87cdf9860f1762f7` adds a user-triggered JSON file export of the current and previous diagnostic journals, using the same payload as clipboard export. The browser handles saving; no upload, model-cache modification or automatic execution is introduced. Object URL is revoked after 60 seconds. Typecheck, build, browser download behavior and iPhone Safari saving remain unverified. No merge performed.

## PR #8 continuation — diagnostic duration comparison

Commit `67774578276be5177ed01eeb3a3b19ba5d8b5a9f` adds a comparison of successful current and previous journal durations when check type, backend and revision match. Displays both elapsed durations, signed difference and build identifiers. Input, device conditions and builds are not controlled; this is not a benchmark. No cache or inference changes. Build and device validation pending. No merge.

## PR #8 continuation — retained state measurement

Commit `08051a93630f0b65cfdc52c93e812168e81ef716` records input token count and requested output count before embedding, and records validated continuation-state tensor count, summed buffer bytes, logits bytes and context length after each token. These are logical buffer sizes, not total process RAM or GPU memory. No extra tensor copies or cache writes are introduced. Build and real-device validation pending; no merge.

## PR #8 continuation — retained state display

Commit `892cd0521b25e72773cb5c5bbba0fed25b3bda08` exposes per-token retained-state journal measurements in an expandable diagnostic view, including context length, tensor count, state MiB and logits MiB. Missing values are shown as unknown. No inference or cache changes. Build and device validation pending; no merge.

## PR #8 continuation — stage transfer instrumentation batch

Commits `57cc824649535979de865932a23a1eb960d6670b`, `b6ce88642d93e4ca716e568d1c0bb99c6c6f93e2`, `4816af02d6c6e31151abadf0dea5a71e3a3dceb6`: optional sequential stage measurement reports unique logical feed, transferred, retained and output buffer bytes; real decoder records these per token and stage; fixture test asserts stage order and measurement invariants. Transfer sizes are captured before ownership transfer detaches buffers. These measurements overlap and must not be summed as process peak RAM. No cache changes. Local git access failed DNS resolution for github.com; build and tests not executed in this session. No merge.

## PR #8 — final-token state retention optimization

Commits `3b8f5033167cd736a2735042eedec8c0ffcbdea5`, `3e5758a06a1ed44eb19813563aedc6eb9af67f03`, `47d1bb46fe8d2840db1daba4619cb6a76e0ca603`: consume the caller input map, optionally prune original outputs that are not needed by later stages, and avoid retaining final-token present state on the main thread. Intermediate token state remains validated and retained for continuation. Final-token state still undergoes worker/route static tensor validation, but no longer undergoes full nextState dynamic context validation; worker output allocation and transfer remain unchanged. Added fixture test for output parity and consumed map. Build/tests and real-device memory impact not verified. No merge or cache changes.

## PR #8 — worker-side terminal state pruning

Commits d539728, ad87fec, f0eedc8, 1732a03, b7eb0e9 extend decoder jobs with final-state discard and context length, validate terminal state metadata in the worker before skipping packet copies, permit omitted terminal outputs in sequential routing, and enable the path on the last token. Added fixture routing test. ORT still computes all graph outputs and may materialize them on CPU; only explicit packet copies and transfer are avoided. Fixture omission assumptions and actual pinned state metadata need validation. Build/tests not executed; no merge or cache changes.

## PR #8 — pinned shape and cleanup review

Commits 5343453, 1bb57cf, 8d00a5f: inspected actual pinned recipe (64 FP16 present states; KV names present.N.key/value), validate dynamic total_sequence_length by recipe symbol rather than incorrect name prefix, add genuine terminal omission and missing-required-output test, attempt session release even on tensor disposal failure. Build/device verification pending; no merge.

## PR #8 — cleanup and continuation validation

7a9584e: nested cleanup attempts ensure weight close failure does not skip session release and GPU cleanup attempts. 80e707d: validate past sequence length by pinned shape symbol. Source review only; build and tests remain pending. No merge.

## PR #9 — iPhone cache verification failure

User device evidence on build d462ca1: Asyncify small three-stage fixture PASS, 4/4 workers, exact [8,11,14,17]. Cache verify failed after 13 ms before loading model; manifest missing/invalid or revision mismatch not yet distinguished. 57d241f adds read-only revision diagnostics; no cache writes/deletion/download. Compatibility remains unverified; fixed revision gate retained. Build and regression pending.

- b4cc9b6 / 8fa0171: read-only OPFS inventory fallback for exact pinned revision, including graph, shard and tokenizer presence. Existing graph hash and weight range checks remain in verify. No persisted manifest repair, no cross-revision acceptance (weight identity not established), no downloads or deletion. Build and regression not executed.

## PR #10
Device build 65ff55c: manifest null; pinned inventory missing decoder graph, two decoder shards, tokenizer.json and tokenizer_config.json. Embedding files present by inventory, integrity not established. Added all-revision metadata reporting (50dab6b, f3e4ba2). No cross-revision reuse or writes. Need device inventory before deciding repair; build/regression pending.

## 固定モデルキャッシュ復旧 第1回（Draft PR #11）

- 修正前の最新 `main` は `f628af7a699f060a77c52e4045fda08b37ac5f01`。GitHub とローカル取得結果を照合した。
- 修正後のコード・テストは `b995de060406cba705aa84c94757a71918a688e9`。作業ブランチは `fix/pinned-model-cache-recovery-part-1`。
- 固定モデルは `onnx-community/Qwen3.5-4B-ONNX-OPT`、リビジョンは `bb072268d0912bdc5cf4f41c8c6f53a03fd68624`。
- 旧実装と履歴を調査した。OPFS ディレクトリ `axforge-qwen35-4b-onnx-v1` の旧形式は `<revision>-<path>`。ONNX のディレクトリ区切りは `~` で、`manifest.json` は `revision` と `files` を保持する。現端末の OPFS にはアクセスできていない。固定キャッシュ検査で manifest が使えない場合に、当該モデルキャッシュディレクトリの全ファイル名とサイズを読み取り専用で記録できるようにした。
- 報告値は `config.json` 3,198 bytes、`onnx/embed_tokens_q4f16.onnx` 1,064 bytes、`onnx/embed_tokens_q4f16.onnx_data` 83,588,806 bytes。デコーダーグラフとデータ 2 ファイル、`tokenizer.json`、`tokenizer_config.json` は未検出。manifest は未取得または無効。報告値は公式サイズとして扱っていない。旧 `downloadFile()` で取得開始時と失敗時に切り詰めていたことを確認した。今回の実機障害の直接原因は未確定。
- 修復は Hugging Face の固定 SHA のモデル情報 API に `blobs=true` を指定し、応答 SHA と必須ファイルの正の整数サイズを検証する。Cloud のプロキシが Hugging Face への接続を HTTP 403 で拒否したため、この作業環境では公式サイズ一覧を実測できていない。
- 旧形式の同一 SHA のファイルは公式サイズが一致すれば再利用する。JSON はオブジェクトとしての構文も検証する。旧形式の不完全ファイルは書き込み完了位置を証明できないため、専用の途中ファイルからの再開のみを許可する。別 SHA のキャッシュは読み取り専用の診断に限る。
- 途中ファイルへ書き込んだデータを逐次フラッシュする。`206` の開始位置、最終位置、総サイズ、取得バイト数を検証する。`200` が返った場合は先頭から受信し、保存済みの部分と照合して続きを書く。EOF でバイト数が確定するまで最終バイトを保留し、検証後に旧形式のファイル名へ確定する。全必須ファイルを確定・再検証した後に manifest を公開する。
- 未確認事項は iPhone Safari の実キャッシュの全一覧、公式サイズとの実測照合、Hugging Face CDN が Safari に公開する `Content-Range`、実モデルの取得と推論。ファイルサイズが同じ ONNX バイナリの破損検出は、既存の三段階グラフハッシュ検証の対象に限る。Safari のストリームによる確定には最大で 1 ファイル分の追加容量が必要になる場合がある。既存の三段階推論の実行仕様と外部重み範囲の下限は維持した。
- 検証済み。 `npm run typecheck`、`npm run build -- --base=/AxForge/`、`node tests/cache-recovery.cjs`（Chromium の実 OPFS）、`node tests/three-stage-core.cjs`、`node tests/three-stage.cjs`（Chromium の小型 WebGPU・JSPI・中断）、分割ツールの Python unittest 2件。実グラフを指定する `three-stage.cjs` の任意ケースは未実行。ビルドに既存のバンドルサイズ警告あり。
- OPFS テストは正常取得、旧ファイルの保持、AbortSignal、切断、Worker 強制終了、206 再開、200 全文応答、再取得中断時の途中データ保持、不正な Content-Range、応答の長過ぎ・短過ぎ、検証失敗時の旧 manifest 保持と復旧成功を確認した。
- `node tests/inference-initialization.cjs` は基準コミットと最終ビルドの Chromium で合格。中間ビルドでは推論エンジンの 404 を模擬すると読み込みボタンまで到達できないケースがあったため、固定レシピのインポートをキャッシュ修復時まで遅延させ、最終ビルドで一式を再実行した。

## 固定モデルキャッシュ復旧 第2回（Draft PR #11）

- 開始前に GitHub の PR #11 が open / Draft / 未マージで、HEAD が `c5e07f26c9ce5c804fc089558d4a078347ae7f45` と一致することを確認した。同じブランチへ追加。第2回の実装・テストの最終コミットは `4b90537db69da4ee994824f71c35c74d51a46d00`。モデル ID、固定 SHA と三段階の実行方式は第1回と同じ。
- 修正前は手動画面に取得中の全体進捗のみがあり、三段階画面からは読み取り専用のグラフ検証を実行していた。修正後は両画面から固定キャッシュを調査し、不足分を復旧できる。復旧成功時、三段階画面は既存の固定グラフ検証を起動する。実モデルの実行には既存の小型比較、グラフ検証、明示同意が必要で、実行直前に再検証する。
- `src/inference/cacheRecovery.ts` と `cacheRecovery.worker.ts` は、固定ファイルの調査、公式サイズの照合、再開位置、取得進捗、全ファイル検証後の manifest 公開を提供する。既存の推論 Worker のダウンロード要求も同じ復旧処理を使う。復旧は既存のキャッシュ・モデルセッションロックを同じ順番で取得し、完了応答はロック解放後に返す。OPFS ファイル操作と Range 継続の実装を `storage.ts` から再利用する。
- `src/inference/CacheRecoveryPanel.tsx`、`Diagnostics.tsx`、`threeStage/ThreeStageDiagnostics.tsx` に調査・復旧・停止と進捗表示を統合した。公式サイズ取得前は、確認できない容量・検証数を未確認と表示する。復旧中のファイル容量は転送表示、保存済み容量は直近の OPFS 調査結果。プランナーが追加ファイルを特定した場合は必要数と総容量を更新する。
- 復旧のエラーと三段階推論のエラーは別の記録に残す。HTTP、Range、サイズ不一致、OPFS の QuotaExceededError、通信エラー、中断、Worker 応答異常、manifest の欠落・形式不正を画面で識別できる。再読み込み時に進捗記録と OPFS の途中データを確認できる。完了記録がないときは直接観測できた事象のみを表示する。
- 開発時の小型試験は `tests/cache-recovery.cjs`、製品ビルドのUI経路は `tests/cache-recovery-ui.cjs`。後者は Chromium の実 OPFS と模擬 HTTP を使用し、公式メタデータ 403 時の未確認表示、取得 403 後の再試行、停止、再読み込み、Range 再開、正常ファイル保持、進捗の実数、ロック競合、実推論の無効化、manifest 完成後のグラフ検証への引き継ぎを確認する。最後のグラフ検証 Worker の成功応答のみを置換しており、実モデルの検証結果ではない。
- 実行して合格した検証は `npm run typecheck`、`npm run build -- --base=/AxForge/`、`node tests/cache-recovery.cjs`、`node tests/cache-recovery-ui.cjs`、`node tests/three-stage-core.cjs`、`node tests/three-stage.cjs`（Chromium の小型 WebGPU、JSPI、中断）、`node tests/inference-initialization.cjs`（Chromium）、Python 分割ツール unittest 2件。ビルドにチャンクサイズ警告あり。実グラフを指定する任意ケースは実行していない。
- Cloud からの Hugging Face 公式 API は今回も HTTP 403。公式サイズ、CDN の Range / CORS、実モデルの取得・グラフ検証・1 / 2 トークン推論、iPhone Safari での OPFS 実容量と実機キャッシュは未確認。OS による Worker 終了の根因や無応答時のメモリ状態は未確認。Safari の置換に必要な追加容量と、第1回から維持した外部重みの範囲下限との実データ照合が残る。

### ChatGPT 10周監査用の確認順

1. **差分の範囲** — `c5e07f2..4b90537` を比較し、モデル、固定 SHA、推論レシピ、状態継続、終了処理を確認する。
2. **公式メタデータ** — iPhone から固定 SHA の API を開き、全必須ファイルの公式サイズと UI の表示を照合する。
3. **旧 OPFS と manifest** — 実機の同一 SHA の一覧を採取し、正常ファイル保持、欠落・破損・別 SHA の区別を確認する。
4. **Range** — 実 CDN の 206、Safari に公開される Content-Range、開始位置と総サイズ、および 200 フォールバックを確認する。
5. **停止とページ再読み込み** — ファイル途中で停止・再読み込みし、物理保存位置、再開位置、前回ログを照合する。
6. **異常終了と容量不足** — Worker 終了や実機容量不足の後に正常ファイルが保持され、通信・容量・推論初期化の診断が区別できることを確認する。
7. **進捗の整合** — 必須数、不足数、検証数、保存量、ファイル割合と全体割合を既知のサイズと照合する。
8. **排他制御** — 同一タブの二重操作と別タブでの復旧・実推論起動を試し、ロック解放後に再試行する。
9. **実グラフと推論ゲート** — 不完全状態で実推論が始まらず、復旧後に既存のグラフハッシュと外部重み範囲検証を通過するか確認する。
10. **実機の最終確認と PR** — 端末・Safari・ビルドを記録し、小型比較から実 1 / 2 トークンへ進む。結果を模擬試験と区別し、PR #11 の Draft 状態を確認する。

## PR #11 追加修正・完全性監査

開始時の Draft PR #11 は open、未マージ、HEAD `744394f040add60434c04cc1afd6fa659e52b7a2`。全体比較は `f628af7a699f060a77c52e4045fda08b37ac5f01..HEAD`、追加修正は `744394f..HEAD`。監査対象の実装・テストは `2909d971af758ccdbda3a49c1a1041c4531f1075`。モデル `onnx-community/Qwen3.5-4B-ONNX-OPT`、固定 SHA `bb072268d0912bdc5cf4f41c8c6f53a03fd68624`、q4f16 と三段階のレシピ・継続状態は維持。

### 要求と実装・検証の対応

| 要求 | 実装と確認 | 状態・未確認 |
| --- | --- | --- |
| §2 無断省略禁止と作業再開 | `AGENTS.md` で分割読取・状態記録・網羅性照合を正式採用。PR 全体を基準からファイル別に比較。 | 文書化済み。AI エージェント本体への反映は対象外。 |
| §3 同サイズ破損と manifest | Hugging Face の固定 SHA の `?blobs=true` を使用。Git の `blobId` は `blob <size>\0` を付加した SHA-1、LFS は `lfs.sha256` のペイロード SHA-256。LFS ポインタの Git ID は利用しない。取得済みファイル・再開後のファイル・manifest 公開前と読み込み時を照合。 | Mock の両型、同サイズ差し替え、manifest の不整合を実 OPFS で確認。公式 API は今回も HTTP 403 で、固定リビジョンが返す項目と値は未確認。 |
| §3 不正な途中データ・終了直前 | EOF と長さ検証まで末尾1バイトを保留。再開データは最終ハッシュで検証。ハッシュなしはサイズ・JSON の検証と分けて UI に「完全性未確認」と表示。 | 毒入り途中データ、最終バイト直前の Worker 強制終了、再試行を模擬試験。ハッシュ未提供のバイナリの同サイズ破損は判定不能。 |
| §4 OPFS 容量と中断 | 宛先なしで OPFS `move` が利用できる場合はコピーを省く。API 不在・シグネチャ非対応・NotSupportedError の場合は 1 MiB 分割でアトミック書き込みし、close 成功後に途中ファイルを削除。失敗・中断時は書き込みを abort し、旧ファイルと途中ファイルを保持。 | Chromium と注入エラーで確認。Safari の `move` 可否、実クォータ、プロセス RAM は未実測。安全な原子的移動がなければ追加容量を要する。 |
| §5 Range / CORS | 206 の位置・総量・長さを厳密照合。隠れた Content-Range / 416 は本文を破棄し、Range なしで一度だけ 200 を要求。200 はディスク上のプレフィックスと照合し、不一致以降のみ切り詰める。最終 URL は HTTPS に限定。 | 正常・過不足・不正ヘッダー・隠れたヘッダー・416・切断・不一致を模擬試験。リダイレクトは fetch 設定と模擬最終 URL の検査。実 CDN の経路、Range 転送、CORS は未確認。公式 API とモデル配布 URL の通常の HEAD は HTTP 403。制限は回避していない。 |
| §6–7 網羅性・10周監査 | 以下の全ファイル表・10観点結果を参照。既存の欠陥は変更・再検証し記録した。 | ローカルのコード・模擬試験範囲を監査済み。実機項目と独立監査が残る。 |
| §8–10 回帰・制約・管理 | 既存テストを維持し追加。コミット単位で既存 PR に Push。自動マージなし。 | 下記実行結果とマージ判定を参照。 |

公式 Hugging Face SDK は `files_metadata` で `blobs=true` を送信し、`siblings` の `size`、`blobId`、`lfs.sha256` と `pointerSize` を読み取る。その公開実装と照合した。固定モデルの実レスポンスは 403 のため未取得。[Hugging Face SDK](https://github.com/huggingface/huggingface_hub/blob/main/src/huggingface_hub/hf_api.py)

MDN の互換データは Safari 15.2 以降に `move` を掲載している。公開 WebKit IDL の `move(destination, newName)` へ変更し、追加コピーを避ける経路を有効にした。端末上での支持状況とクォータは実機で再確認する。[ブラウザ互換データ](https://github.com/mdn/browser-compat-data/blob/main/api/FileSystemHandle.json) · [WebKit IDL](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/Modules/filesystem/FileSystemHandle.idl)

### PR #11 全変更ファイル

比較で列挙された各パスを個別に確認。長い `storage.ts` の差分を行範囲に分割し、他はファイル単位で確認。WebKit 対応修正後に差分追加分を再確認。第1回・第2回の履歴と今回の差分を同じ基準で追跡した。

| ファイル | 目的・修正前 → 修正後 | 要求とテスト・確認結果 | 未確認 |
| --- | --- | --- | --- |
| `AGENTS.md` | 共通文書なし → 無断省略禁止・チェックポイントの正式仕様 | §2。要求と対照して文書レビュー | エージェント本体は対象外 |
| `PROGRESS.md` | 診断のみの履歴 → 第1・2回、追加監査・再開範囲・試験結果を記録 | §2・6–10。差分とコミットを照合 | 実機記録 |
| `THIRD_PARTY_NOTICES.md` | 既存 OSS 表記 → 新規依存の MIT 表記を追加 | §3・6。依存の LICENSE と照合 | なし |
| `package.json` | 増分ハッシュ依存なし → `@noble/hashes@2.0.1` 固定 | §3。型確認・ビルド | Safari での実負荷 |
| `package-lock.json` | 同依存なし → パッケージ版・解決先・integrity を固定 | §3。インストール・ビルド | なし |
| `src/inference/cacheIntegrity.ts` | 公式ハッシュ照合なし → 型の厳密判定・1 MiB 増分処理 | §3・4。OPFS、UI ハッシュ試験 | 公式応答、iPhone 長時間処理 |
| `src/inference/storage.ts` | 失敗時の切り詰め・サイズ中心 → 途中保持、厳密な Range、公式ハッシュ、原子的確定、全棚卸し | §3–5。OPFS 異常系、UI、初期化 | Safari 容量・CDN |
| `src/inference/protocol.ts` | manifest がサイズのみ → 型付きの任意ハッシュを追加 | §3。型確認、旧 manifest、整合試験 | 実機の保存形式 |
| `src/inference/cacheRecovery.ts` | ダウンロードに閉じた処理 → 固定 SHA の共通調査・進捗・照合・manifest 発行 | §3・5・6。復旧 UI テスト | 実配布ファイル一覧 |
| `src/inference/cacheRecovery.worker.ts` | 復旧専用 Worker なし → 中断、共通ロック、端末調査 | §4・6・7。UI のロック、停止・再読込 | iPhone Worker の終了・ロック解放 |
| `src/inference/CacheRecoveryPanel.tsx` | 手動の全体進捗のみ → 共通復旧 UI、完全性とサイズの区別、診断ログ | §3・6・7。UI テスト | 実機表示・永続性 |
| `src/inference/Diagnostics.tsx` | 手動取得ボタン・全体進捗 → 共通 UI、復旧中の初期化ガード | §6–8。初期化回帰 | 実モデル起動 |
| `src/inference/inference.worker.ts` | manifest 依存の取得 → 固定共通復旧、セッションロック | §3・6–8。初期化回帰 | 実端末の同時利用 |
| `src/inference/threeStage/ThreeStageDiagnostics.tsx` | 読取検証のみ → 復旧からグラフ検証へ、実推論ゲート維持 | §6–8。UI 引き継ぎ、小型三段階 | 実グラフへの引き継ぎ |
| `src/inference/threeStage/controller.ts` | 検証の固定タイムアウト → 実ハッシュ進捗時に検証監視を更新 | §3・7。小型三段階・UI | iPhone の長時間ハッシュ |
| `src/inference/threeStage/recipe.ts` | 必須一覧が個別実装 → 固定レシピから共通一覧を派生 | §6–8。小型三段階、Python | 公式一覧との一致 |
| `src/inference/threeStage/stage.worker.ts` | manifest なしの在庫推定 → 全棚卸しと必須一覧ガード、既存グラフ SHA・外部範囲検証維持 | §3・6–8。小型三段階・UI 引き継ぎ | 実 ONNX・外部範囲 |
| `tests/cache-recovery.cjs` | OPFS 復旧試験なし → 第1回と追加の完全性・Range・容量・中断試験 | §3–5・8。Chromium 実 OPFS で実行 | Safari と実 CDN |
| `tests/cache-recovery-ui.cjs` | 復旧 UI 試験なし → 固定メタデータ、両型ハッシュ、再試行、排他、グラフ検証引き継ぎ | §3・6–8。Chromium で実行 | 実グラフの結果は置換 |

### 10周監査結果

1. **網羅性** — 要求表と全ファイル表を Git で照合。公式データ・実機・独立監査の残範囲を切り出した。
2. **モデル固定** — 配布先、固定 SHA、q4f16、必須リストを確認。別 SHA は診断対象のみ。既存レシピデータは変更なし。
3. **完全性** — サイズのみの同長破損を確認し、2種類のハッシュ検証と manifest 再照合を追加。Node の独立実装で作った照合値に合格。公式値は未取得。
4. **中断・再開** — EOF 前の末尾欠落、AbortSignal、切断、Worker 強制終了、再読込で途中状態を確認。破損後に正常データを再取得する経路を確認。
5. **HTTP・Range・CORS** — 206 の検証、200、隠れた Content-Range、416、長さ違い、プレフィックス不一致を個別に試験。HTTPS 最終 URL を模擬。実 CDN は未確認。
6. **OPFS 容量** — move が使えない場合のコピー、部分書き込み後の容量エラー、abort、次回のネットワークなし確定を確認。途中ファイル S と旧ファイル C があるとき、一時コピーが最大 S 加わり、アプリの論理ピークは C + 2S。実ブラウザ内部オーバーヘッド・RAM は未計測。
7. **Worker・排他** — 復旧と推論初期化の Web Locks 取得順、終了・中断、別処理のロック取得拒否を確認。実機 OS による終了時の理由は未確認。
8. **UI・ログ** — 未確認の公式サイズ・完全性、確定バイト数、Range 位置、再試行、manifest 不整合の表示と記録を確認。
9. **三段階・既存回帰** — グラフハッシュ・外部重み範囲・状態継続に仕様差分なし。模擬ハンドオフと既存小型 WebGPU・JSPI・Python 試験を実施。実 4B は未検証。
10. **最終差分・マージ可否** — コードと模擬試験範囲は検証済み。公式ハッシュ取得、実機 OPFS、実 CDN、実モデル、独立監査が残るため、現時点のマージ判定は保留。Draft を維持。

### 残範囲と iPhone での再開手順

1. Safari と iOS のバージョン、PR のビルド SHA、ストレージ使用量・クォータを記録し、既存キャッシュを保持したまま「公式サイズとキャッシュを調査」を実行する。
2. 固定 SHA の Hugging Face メタデータの公式サイズと、各ファイルの `blobId` または `lfs.sha256` の型を照合する。欠落は完全性未確認として記録する。
3. 不足分の復旧中に Safari の Web インスペクタで 206、最終 HTTPS URL、公開 Content-Range、200 への切替を確認する。途中で中断・再読み込みし、再開位置、ログ、既存ファイルが保持されることを確認する。
4. 取得前、途中、正式ファイル確定直前・直後の OPFS 容量を比較する。容量不足は模擬用同一オリジンで再現し、段階ファイル保持と再開を確認する。実モデルの正常ファイルを削除しない。
5. manifest と三段階グラフ検証を確認してから、小型試験、実 1・2 トークンを順に実施する。公式サイズと外部重み範囲下限も照合する。DevTools で取得経路を観測できない場合も未確認を維持する。
6. 上記の結果と独立監査を PR #11 に追記してからマージ可否を再判定する。

### 今回の回帰テスト実行結果

| 実行 | 結果 |
| --- | --- |
| `npm run typecheck` | 成功 |
| `npm run build -- --base=/AxForge/` | 成功。チャンクサイズの警告あり |
| `node tests/cache-recovery.cjs` | Chromium 実 OPFS、模擬 HTTP、移動・分割コピー、書き込み後の容量エラーと復旧に合格 |
| `node tests/cache-recovery-ui.cjs` | Chromium、模擬 HTTP と模擬グラフ検証ハンドオフに合格 |
| `node tests/inference-initialization.cjs` | Chromium に合格 |
| `node tests/three-stage.cjs` | Chromium の小型 WebGPU・JSPI・中断に合格。実 ONNX を指定する任意ケースは未実行 |
| `node tests/three-stage-core.cjs` | 既存 WASM 小型分割・状態引き継ぎ・異常系に合格 |
| `python3 -m unittest discover -s tools/three_stage -p 'test_*.py'` | 2件合格 |
| Hugging Face 固定リビジョン API および配布 URL HEAD | HTTP 403。実 CDN と公式値は未確認 |

再開位置は「残範囲と iPhone での再開手順」の第1項。ローカル差分、ビルド、小型回帰、模擬配布元の範囲を記録済み。実機・実モデル・独立監査は未実施。

## PR #11 最終優先修正と80%主義

着手前に GitHub 上の PR #11 が open・Draft・未マージで、HEAD が指定の `02a8c597b5169e6e40a23b5088289fb38d52ed1e` と一致することを確認した。作業ブランチは `fix/pinned-model-cache-recovery-part-1`。`71fd222` で `AGENTS.md` に優先順位の方針を追加し、`a3dd0ea` に実装と回帰試験を記録した。[着手前から実装後までの差分](https://github.com/AxsisAxsis0807/AxForge/compare/02a8c597b5169e6e40a23b5088289fb38d52ed1e...a3dd0ea)

| 対象 | 原因と修正前 → 修正後 |
| --- | --- |
| A · AUD-04/08/09 | `CacheRecoveryPanel.tsx` と `cacheRecovery.worker.ts`。異常イベントと手動中断のタイマーだけ → 1秒間隔の生存確認を追加。ページが表示されタイマーが通常どおり動いている間に30秒応答が途絶えた場合、Worker を終了。`cacheRecovery.ts`・`storage.ts` から OPFS 調査・通信待機・ハッシュ／形式検証・書き込みの段階を返す。無応答時は最後の応答で確認した段階を表示する。再取得はユーザー操作で実行する。 |
| B · AUD-05 | `CacheRecoveryPanel.tsx`・`cacheRecovery.worker.ts`・`cacheRecovery.ts`・`storage.ts`。復旧時だけ中断操作を提供 → 公式メタデータ、OPFS 調査、ハッシュ検証中も同じ中断操作を提供。AbortSignal を取得・棚卸し・既存の増分ハッシュに伝え、応答がない場合は3秒で Worker を終了する。 |
| C · AUD-06 | `CacheRecoveryPanel.tsx`・`cacheRecovery.worker.ts`・`cacheRecovery.ts`。終了時に残っていた在庫と受信進捗を表示 → 中断・異常終了後に別の読取専用 Worker で OPFS を一度調査する。2つの共有ロックは解放を最大3秒待つ。最後に受信した進捗、取得開始位置、OPFS で確認した最長の途中位置を個別に表示する。読み取り失敗や再調査の中断では保存位置・全体進捗を未確認とする。再読み込み時も OPFS を読み直し、再取得は各ファイルの実サイズから Range を決める。 |
| A/B/C の試験 | `tests/cache-recovery-ui.cjs`。既存の復旧 UI ケースに、31秒の正常な通信待機、公式メタデータとハッシュ中の中断、両 Web Locks の解放と再調査、無応答終了、終了直後のロック待機、OPFS 読取失敗を追加した。ログ上4 B・実保存9 Bの状態から、再読み込み後に `Range: bytes=9-` で復旧し、既存正常ファイルと途中データを照合する。 |

### 延期項目

| ID | 延期内容と理由 |
| --- | --- |
| AUD-01 | ハッシュ照合の重複削減は、復旧の正しさを維持したうえで後続の性能最適化へ回す。 |
| AUD-02 | 公式ハッシュのない途中データは追加検証を延期し、完全性未確認の表示を維持する。 |
| AUD-03 | OPFS 移動失敗時の追加対応は Safari の移動 API と容量の実測結果で判断する。 |
| AUD-07 | 複数画面間の状態同期は後続修正に回す。今回の操作終了時と再読み込み時は OPFS を再調査する。 |
| AUD-10 | 複数画面間の同期テストは AUD-07 の実装と同時に追加する。 |

### iPhone Safari での確認手順とマージ判定

1. iPhone・iOS・Safari のバージョン、試験ビルドの SHA、OPFS の使用量・クォータを記録する。既存の正常キャッシュを保持した状態で固定モデルの公式メタデータ取得と OPFS 調査を開始し、途中で中断して再調査できることを確認する。
2. 不足分を復旧し、ファイル途中で中断、再読み込みする。直前の受信ログと OPFS の途中ファイル実サイズを比較し、実サイズに応じた Range と公開 Content-Range を Safari Web インスペクタで照合する。HTTP 200 への切替時は保存済みデータと照合して再開することを確認する。
3. テスト用オリジンで Worker を強制終了し、保存位置または未確認表示、両 Web Locks の解放、正常ファイルの保持、手動での再開を確認する。バックグラウンド復帰と長時間のハッシュ処理について、処理中の表示と実際の状態も記録する。
4. 実 CDN、公式ハッシュ、Safari の OPFS 移動・容量、manifest、三段階グラフ検証を照合する。小型比較の後に、固定 Qwen3.5 4B の実1・2トークン推論へ進む。
5. 実機の結果と確認した SHA を PR #11 に追記してマージ可否を判定する。それまでは Draft を維持する。延期項目は優先度が変わる根拠がある場合に再評価する。

### 独立した最終確認

ChatGPT に変更箇所を対象として最終確認を依頼した。レビューで見つかった Worker 終了直後のロック解放競合を `a3dd0ea` の期限付き待機で修正し、同コミットの再確認で残る静的ブロッカーなし。iPhone での動作は上記手順で確認する。

### 回帰テスト結果

| 実行 | 結果と環境 |
| --- | --- |
| `node tests/cache-recovery-ui.cjs` | 合格。製品ビルド、Chromium 156、実 OPFS／Web Locks、模擬 HTTP・Worker 障害・グラフ検証。正常な31秒待機、中断、無応答終了後の再調査、保存済み9 Bからの再開、読取失敗時の未確認表示を確認。 |
| `node tests/cache-recovery.cjs` | 合格。Chromium の実 OPFS と模擬 HTTP。ハッシュ、破損、Range、移動・コピー、容量エラー、終了・再開に対する既存回帰。 |
| `node tests/inference-initialization.cjs` | 合格。Chromium の製品ビルドで、初期化と診断の既存回帰を確認。実4B推論は未実施。 |
| `node tests/three-stage.cjs` | 合格。Chromium で小型グラフの WebGPU、JSPI、中断・ロック解放。任意の実モデルケースは未実行。 |
| `node tests/three-stage-core.cjs` | 合格。WASM の小型分割、出力照合、状態継続、異常系、FP16 変換。 |
| `python3 -m unittest discover -s tools/three_stage -p 'test_*.py'` | 合格。固定の Python 依存を使い2件実行。 |
| `npm run typecheck`、`npm run build -- --base=/AxForge/` | 合格。製品依存はロックファイルどおり。ビルドに既存のチャンクサイズ警告あり。 |

この環境から固定リビジョンの公式 API に接続する試行は Cloud の CONNECT プロキシで403となり、配布元からの応答は未取得。公式メタデータと CDN の Range／CORS、Safari の OPFS と Web Locks の挙動、iPhone での実4B推論は未確認。ブラウザーの実 OPFS／Web Locks を使う回帰試験には模擬データを使用した。

## 別サイト iframe 推論基盤（第1回）

開始点は最新の `main` の `cd4506e96033f95bc462e17463097a6666a1dffa`。作業ブランチは `feat/cross-site-iframe-inference`。第2回以降の変更も同じ Draft PR に追加する。[Draft PR #13](https://github.com/AxsisAxsis0807/AxForge/pull/13)

| 範囲 | 実装・確認対象 |
| --- | --- |
| A | 共通の順次実行処理にステージ実行関数を渡す。既定は Sequential Worker。iframe 選択は小型診断に限定し、分割前の比較も既存 Worker で計算する。 |
| B・C | ステージ別の URL、接続、初期化、実行、再接続、通信診断。親は設定 URL の origin を宛先に指定し、子は `window.parent` と設定済みの親 origin を照合する。以降は専用 MessagePort を使い、プロトコル版、ステージ ID、要求 ID、実行 ID、テンソル仕様を検証する。3秒間隔で応答を確認し、接続・実行・応答に30秒の期限を設ける。 |
| D | 停止・異常終了時は保留要求を拒否し、ポートと iframe を破棄する。子も終了通知・ページ離脱で Worker を中止する。既存の最終出力・後続ステージが参照するバッファは保持し、他は所有権を移転する。キャッシュの削除処理は含まない。GC の実行や物理 RAM の即時解放時刻は未計測。 |
| E | 既存小型モデルで分割前の出力・状態とバイト単位で比較し、期待出力 `8,11,14,17` を照合する。 |
| F | 既存の操作番号 1〜7 を維持し、8〜12 に方式切替、ステージ URL、接続・再接続、軽量テスト、停止、ログのコピーを追加。要求の往復時間には実行時の Worker 起動・処理・解放も含む。 |

### ローカル試験と設定

1. 親画面の origin をステージ側のビルドで `VITE_IFRAME_PARENT_ORIGINS` に指定する。複数の親はカンマ区切りで指定する。スキームとポートを含む origin を使い、パスやワイルドカードは指定しない。未設定時は接続を受け付けない。
2. 親画面の診断 UI に各ステージの `iframe-stage.html` の URL を入力する。既定値は親側のビルド環境変数 `VITE_IFRAME_STAGE_1_URL`、`VITE_IFRAME_STAGE_2_URL`、`VITE_IFRAME_STAGE_3_URL` でも指定できる。子の HTML と同じビルドのアセットを一緒に配信する。親と異なる origin を使い、ローカルループバック以外は HTTPS を使う。
3. 手順 8 で方式を選び、9 で全ステージを初期化、10 でテスト、11 で停止、12 でログをコピーする。停止後に 9 で接続し直せる。
4. 自動テストは `VITE_IFRAME_PARENT_ORIGINS=http://127.0.0.1:4173 npm run build -- --base=/AxForge/` でビルドし、`npm run preview -- --host 127.0.0.1 --port 4173 --base=/AxForge/` を起動して、Playwright と Chromium が使える環境で `node tests/iframe-inference.cjs` を実行する。テストがステージに3つのローカルポートを割り当てる。

### 未確認と第2回への引き継ぎ

- iPhone Safari のフォアグラウンド・復帰時のハートビート、WebGPU、iframe 終了挙動を実機で測定する。ローカル試験の4 origin は同じループバックサイトの別ポートであり、異なる登録可能ドメインでの動作と Safari の独立 WebContent プロセス割り当ては未確認。
- 拡張する際は、固定 Qwen3.5 4B・固定リビジョン・12/12/8 層と既存のグラフ／ハッシュ／重み範囲検証を維持したうえで、ステージジョブ、OPFS の重み供給、状態の所有権と解放単位を設計する。通信相手の origin と配信時の埋め込みポリシーを決めてから実機試験を行う。
- 実4Bの iframe 統合、OPFS からの重み供給、モデルセッション常駐と高速化、Memory Sweeper、通常チャット連携、無料ホスティングへの本番配置は依頼範囲に沿って延期した。第1回のローカルテストに外部ホスティングや課金は不要。

### 検証結果

| 実行 | 結果 |
| --- | --- |
| `npm run typecheck`、`npm run build -- --base=/AxForge/` | 合格。親 origin の設定あり・なしでビルド。既存のチャンクサイズ警告あり。 |
| `node tests/iframe-inference.cjs` | 合格。Chromium 156、親と3ステージの4 origin、ソフトウェア WebGPU。接続、順次実行、転送後のバッファ切り離し、出力・状態比較、繰り返し実行、実行中停止、ロック解放、再接続、iframe 再読み込み検知、接続とハートビートのタイムアウトを確認。不正 origin・送信元・版・ステージ、不正テンソル、要求・実行の再送、古い実行 ID の応答を拒否し、既存 Worker に戻して実行した。 |
| `node tests/three-stage.cjs` | 合格。小型 WebGPU・JSPI、順次解放、明示中断、Web Lock 解放。任意の実 ONNX ケースはモデルファイル未提供のため未実行。 |
| `node tests/three-stage-core.cjs` | 合格。固定 ORT Web WASM、小型分割の数値一致、状態ルーティング、失敗経路、FP16 変換。 |
| `node tests/cache-recovery.cjs` | 合格。実 OPFS・模擬 HTTP。ハッシュ、破損、Range 再開、正常キャッシュ保持、上限を超えた書き込み、部分データの復旧。 |
| `node tests/cache-recovery-ui.cjs` | 合格。実 OPFS／Web Locks、模擬 HTTP・Worker 障害・グラフ検証。最新の操作番号にテストのセレクタを合わせ、ボタンが存在して有効になってからロック解放を確認した。 |
| 差分の自己レビュー | 通信相手の照合、応答の相関、部分接続失敗、停止後の参照・ロック、既存処理が扱うモデルと OPFS の範囲を確認。 `git diff --check` 合格。 |

ブラウザー検証には npm のロックファイルを使用。NuGet に接続できなかったため、ブラウザー試験に不要な ONNX Runtime Node の追加 CUDA バイナリの取得をスキップした。Playwright は作業用ディレクトリにインストールした。

補助の `tests/inference-initialization.cjs` は候補の初回実行で別タブのロック解放後に期待アラートを待ってタイムアウトした。同じ Chromium 156／ソフトウェア WebGPU で開始コミットを別チェックアウトから実行し、候補ビルドを再実行したところ、どちらも合格した。初回タイムアウトの原因は未確定で、初期化の製品コードと試験コードには変更を加えていない。

## 別サイト iframe 推論基盤（第2回）

開始点は `feat/cross-site-iframe-inference` の `743b42d97a44cb849ac5b5c5b9f300bb63f43a74`。既存の Draft PR #13 に追加する。実装チェックポイントは `9dff9c8`。[Draft PR #13](https://github.com/AxsisAxsis0807/AxForge/pull/13)

### 実装と工程境界

1. 親 origin の Worker が既存 manifest・ファイルサイズ・保存されている公式ハッシュ・固定グラフ・外部重み範囲を検証する。既存のトークナイザー、12/12/8 層＋出力、固定リビジョン、q4f16、低メモリ経路を維持する。
2. 親が固定 ONNX グラフのバイト列を準備側 iframe へ転送する。デコーダーはそこで分割グラフを再構築して SHA-256 と外部参照を検証する。埋め込みは固定グラフを検証する。準備済みバイト列を親が受領し、実行側とは異なる origin を使用する。
3. 検証済みグラフの ONNX initializer と tensor attribute から必要範囲を特定する。親の OPFS から順に読み、実行側 Worker の書き込み ACK を受けてから次のチャンクへ進む。実行側の一時 OPFS には参照範囲だけを隙間なく格納し、元の ONNX オフセットを一時ファイルの位置に変換する。開始前に一時保存への同意を取る。既存 OPFS キャッシュの更新・削除は行わない。
4. 実行側 iframe の Worker が ORT セッション、WebGPU デバイス、Tensor を作成して推論する。固定 ORT の Asyncify は同期 `Uint8Array.subarray` を使うため、メッセージ往復を直接リーダーに挟めない。JSPI は `Blob.size`・`slice().stream()` を使う。一時 OPFS を使い、それぞれ同期読み込み・Blob 範囲読み込みとして渡す。ORT の内部状態、GPUBuffer、セッションをコンテキスト間で転送する経路は使用しない。範囲供給と初期化の排他は AxForge が管理できる境界に適用する。ORT 内部の GPU 初期化とセッション作成は同じ Worker で行う。
5. 全ステージを順次実行し、出力と必要な KV／Linear Attention 状態は親へ転送する。最終トークンでは継続状態の返送を省く。第1回の共通生成処理にあった `present.<layer>.key/value` から `past_key_values.<layer>.key/value` への対応付けを修正し、Linear Attention の `present_conv` と `present_recurrent` の対応も固定レシピの入力から検証する。

### 予算、解放、操作

- 手順13で MiB 単位の予算を入力する。端末ごとの既定の安全値は設定しない。親に残る入力・中間・状態バッファ、転送の作業量、グラフ、ORT に渡す最大 Tensor 範囲、出力 Tensor と転送用コピーを見積もる。ステージでロードする論理重み量をセッション／GPU 工程の見積もりに含める。残り予算で 1 MiB 以下の送信チャンクを決める。ORT が要求する単一 Tensor の範囲は送信チャンクとは別で、収まらなければ処理を拒否する。
- 既存の親側 Web Locks と各 origin の一時 OPFS 用ロックで排他する。準備、供給、セッション・GPU・推論、解放の完了を順に待つ。実 RAM、ORT 内部アロケーターやドライバーの未観測量、OS の物理ページ回収は未計測。複数タブの排他は各 origin のロック範囲に限られる。
- Memory Sweeper は転送済み参照・グラフ・読み込みハンドル、Tensor、セッション、GPU デバイス、Writer・推論 Worker、ポートとイベントハンドラーを工程に応じて解放する。停止時は Writer のハンドル終了と一時 OPFS の削除を確認し、応答不能時は強制切断と区別して記録する。プロセスが強制終了して一時領域が残った場合は、同じ実行側 origin の次回使用時に専用ロックの下で削除する。
- 手順8〜12は維持し、13で予算とランタイム、14で小型重み供給／分散初期化、15で実4B 1トークン、16で実4B 2トークンを実行する。実4B は手順14合格と一時保存への同意の後に有効になる。2トークンは同じ設定での1トークン完了後に有効にする。手順11で停止、12で実行コンテキスト、工程・時刻、読み込み・ACK済み転送量、予算、解放、エラーをコピーする。

### 未確認・延期

- Hugging Face 固定リビジョン API は Cloud の CONNECT に対して HTTP 403。実4Bの重みは取得できず、実際のグラフでの外部参照範囲供給、1・2トークン、既存方式との実出力比較は未検証。
- iPhone Safari 実機、異なる登録可能ドメインでの実行、独立 WebContent プロセス割り当て、サードパーティ iframe の OPFS とその容量、クラッシュ予防効果は未確認。Chromium のテストはループバックの別ポートによる4 origin。端末を意図的にクラッシュさせる負荷試験は実施しない。
- 第3回以降に、高度な動的最適化、複数セッションの常駐、複数ドメインの本番配置、速度最適化、チャット完全統合、自律開発、Visual Self-Reviewer、高度なマルチエージェントを延期する。軽微な改善としてログの表示・集計を後続で検討する。サービス登録・課金・サーバー契約なし。

### 検証記録

| 対象 | 結果 |
| --- | --- |
| TypeScript・Production Build | 合格。Pages 用ベース、親 origin 設定あり／なし。既存のチャンクサイズ警告あり。 |
| `tests/iframe-memory.cjs` | 合格。ONNX 範囲・詰め直し境界、予算超過の開始拒否、工程排他、縮小チャンク、ACK を待つ間の読み込み停止、切り離し、中断。固定レシピを使った推論出力の模擬で2トークン、KV／Linear Attention、位置更新、最終状態の返送省略を確認。 |
| `tests/iframe-inference.cjs` | Chromium 156 の4 origin で合格。小型 ONNX の Asyncify／JSPI、分割前後の出力・状態一致、準備と実行の origin 分散、段階的供給、予算拒否、工程およびセッション・GPU・一時 OPFS の解放順を確認。書き込み ACK を停止させたケースでは、一時 OPFS の削除と既存キャッシュの保持を確認。第1回の通信検証・再接続・タイムアウト・従来方式への復帰も合格。 |
| `tests/three-stage-core.cjs`、`tests/three-stage.cjs` | 小型 WASM／WebGPU／JSPI、状態の引き継ぎ、順次解放と中断に合格。任意の実 ONNX ケースは未実行。 |
| `tests/cache-recovery.cjs`、`tests/cache-recovery-ui.cjs` | 実 OPFS と模擬 HTTP を使った既存復旧、ハッシュ、停止、保存済み位置からの再開、ロックと正常ファイル保持に合格。 |

自己レビューで、Worker の強制終了直後は書き込みハンドルが解放されるまで競合することを確認した。Writer の明示的な終了 ACK を待って削除し、解放を確認できない場合は iframe を切断して診断に明記する。次の実機確認では、小型分散試験の後、固定キャッシュを検証し、予算と一時 OPFS 容量を確認して1トークン、次に2トークンを既存 Worker の結果と比較する。

補助の `tests/inference-initialization.cjs` も Chromium 156／ソフトウェア WebGPU で合格。通常チャット統合と公開配信設定の変更は行っていない。

## 別サイト iframe 推論基盤（第3回）

開始点は `cc956049b30580090d1b92683b83ef38fcef18d9`。作業ブランチは `feat/cross-site-iframe-inference`。実装チェックポイントは `3016f1b`。既存の Draft を使い、公開中の main は変更しない。[Draft PR #13](https://github.com/AxsisAxsis0807/AxForge/pull/13)

### 重大箇所の監査と修正

- 以前は iframe の接続成功だけでは、埋め込み内の Worker、WebGPU、同期 OPFS、Web Locks の可用性が分からなかった。手順9aで実行側 Worker を起動し、WebGPU アダプターと `shader-f16`、Secure Context、1バイトの一時 OPFS 読み書き・削除、Web Locks、概算クォータ、JSPI と分離状態を確認する。固定モデルの手順では `shader-f16` が不足するステージを拒否する。
- 正常な小型実行から実4Bの開始までに、固定キャッシュと実行側の容量の独立した確認を追加した。手順14aで従来の manifest・保存済み公式ハッシュ・グラフを検証し、各グラフの外部参照を固定ファイルの実サイズと照合する。ステージ側の必要一時容量は参照範囲の和集合から計算する。ブラウザーの空き領域は概算で、実転送のエラーも従来どおり中断する。
- 既存の同一ポート専用通信、origin／送信元・実行 ID・要求 ID 検証、重い処理の排他、ACK 待ち、予算制限、段階解放を監査した。親とステージ URL が同一 origin の接続は拒否する。グラフの準備側と実行側は異なるステージ origin を使う。OPFS のパーティションをまたいでキャッシュを共有する経路は使わず、従来と同じ範囲転送を維持した。
- 以前の iframe ログはリロードで消えていた。ビルド、現在の操作、最後の進捗を最大32件のメタデータに絞り、工程の開始・終了時にまとめて保存する。保存は開始・終了・ページ離脱と約1秒の間隔で行う。突然終了した場合は最後に保存できた記録を表示し、原因は未確認とする。
- 手順11で停止、12でログをコピー。13・14・15・16は維持し、9a、14a、17〜19を追加した。実4Bの1→2→4→8→16は各前段の成功後に手動で進める。同じ固定レシピの KV・Linear Attention 状態と位置情報を引き継ぎ、最終トークンでは継続状態を返送しない。

### 公開先の構成と設定

| 役割 | 配信先と設定 |
| --- | --- |
| 親 | 現行 GitHub Pages の `https://axsisaxsis0807.github.io/AxForge/` を再利用する構成。親ビルドの `AXFORGE_IFRAME_STAGE_1_URL`〜`AXFORGE_IFRAME_STAGE_3_URL` を GitHub Actions の公開用変数に設定できる。入力欄でも上書き可能。Draft の Push で現行サイトを上書きする処理はない。 |
| ステージ | 親と異なる、相互にも別サイトとなる承認済み HTTPS ホストを2つ用意する。それぞれに同じ版の `axforge-iframe-stage` を置く。例として Stage 1 と3をホストA、Stage 2をホストBに指定すると、各処理で準備と実行を異なる origin に分けられる。公開先は未確定。 |
| 成果物 | `Build Cross-Site Iframe trial artifacts` の Actions から親とステージを取得する。ステージは相対アセット、`.nojekyll`、対応ホスト用の `_headers` を含む。親の許可 origin は `AXFORGE_IFRAME_PARENT_ORIGINS`（既定は現在の Pages origin）で指定する。設定にパスとワイルドカードは使わない。 |

第一候補は、すでに使用を承認された別所有者・別 Organization の GitHub Pages を2つ使う方法。公開リポジトリの GitHub Free、HTTPS、Web UI での管理が利用でき、GitHub 規約の一般最低年齢は13歳（居住地の条件も適用）。同一の `axsisaxsis0807.github.io` の別パスは同一サイト。Public Suffix List 上は `github.io` がサフィックスになり、異なる既定 Pages 所有者ホストは別サイトになる。既存接続で確認できたリポジトリは同じ所有者だった。別ホストの用意には利用者の承認が必要で、アカウント・リポジトリを追加していない。iPhone からの GitHub Web UI 操作と実際の配信継続性は未検証。[GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages) · [GitHub 利用規約](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#b-account-terms) · [Public Suffix List](https://publicsuffix.org/list/public_suffix_list.dat)

Cloudflare Pages は無料枠・HTTPS・`_headers` を提供するが、現行 Asyncify WASM は 26,861,777 B で単一アセット上限 25 MiB を超える。このビルドの配信候補としては採用しない。アカウント条件やカード不要を確認済みとは扱わない。[Cloudflare Pages の上限](https://developers.cloudflare.com/pages/platform/limits/#file-size) · [カスタムヘッダー](https://developers.cloudflare.com/pages/configuration/headers/)

デプロイ時はステージの HTML／Worker／WASM を同じ HTTPS origin から配信する。WASM は `application/wasm`、JS は JavaScript の MIME を使う。HTTP ヘッダーが設定できる場合は生成した CSP の `frame-ancestors` を親 origin に限定する。GitHub Pages はこの `_headers` を適用しないため、ステージのアプリ側の exact-origin/source 照合で信頼境界を維持する。ホストの `X-Frame-Options` や CSP が埋め込みを禁止している場合は、許可されたホスト設定を確認する。親に CSP を追加する場合はステージを `frame-src` に列挙する。WebGPU は Secure Context で実際の Worker アダプターを調べ、未定義の Permission Policy 指定で権限を仮定しない。既存 ORT は単一 WASM スレッドであり、この経路に COOP／COEP や SharedArrayBuffer は必須ではない。親とステージ間で重みを fetch せず MessagePort に渡すため、この通信に CORS の許可は不要。親の Hugging Face キャッシュ取得は既存の CDN CORS 条件に従う。[WebGPU](https://gpuweb.github.io/gpuweb/) · [CSP frame-ancestors](https://developer.mozilla.org/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors) · [WebKit ストレージポリシー](https://webkit.org/blog/14403/updates-to-storage-policy/)

### iPhone での確認手順

1. 承認済みホストにステージ成果物を配置し、各 `https://<host>/<path>/iframe-stage.html` を控える。診断入りの親ビルドを承認済み Pages へ公開する。現行 Pages を置き換える場合は既存の main 用公開手順を使い、代替の承認済み親リポジトリを使う場合は `--base=/<リポジトリ名>/` でビルドし、ステージ側にその親 origin を登録する。初回は Safari を前面に保ち、iOS／Safari、ビルド、3つの URL を控える。
2. 「推論検証」→「1. 三段階推論実験」→8で iframe 方式を選択。各 URL を入力し、9で接続する。9aで Worker、WebGPU、OPFS を確認する。接続直後のタイムアウトは公開 URL、CSP、許可した親 origin を確認し、OPFS の拒否は該当 iframe origin と失敗工程をログに残す。
3. 10で基礎試験、13で見積もりに使う予算とランタイムを指定し、14で小型分散試験を実行する。13の値は実 RAM に換算しない。実4Bの固定キャッシュが足りない場合は親の既存復旧（2・3）を使い、14aで固定キャッシュと一時容量を確認する。公式データが取得できない場合は結果を未確認として止める。
4. 一時保存に同意して15で1トークン、成功後に16で2トークン。出力・段階ログを保存し、同じ入力で既存 Worker の6・7を可能な場合だけ実行して比較する。1と2の実機成功後、必要な場合に限り17→18→19で4・8・16トークンを一段ずつ試す。停止は11、ログは12。ページ終了時は再度診断を開いて直近の記録を読む。

### 計測と常駐案

グラフ再構築、重み供給、Writer の応答（書き込み・flush とメッセージ往復を含む）、WASM、GPU デバイス確保、セッション作成、`session.run`、状態のメッセージ配送、解放を個別に記録する。TTFT はキャッシュ再検証開始から最初のトークン ID 確定まで。後続 tokens/sec は最初の ID 以降の経過で、セッション再初期化も含む。ブラウザーの時計精度は配送時間に影響する。内部の GPU アロケーション、物理 RAM、WebContent プロセス割り当ては未観測。

常駐は未有効。まずログから再初期化・重み供給と `session.run` の比率を確認し、ボトルネックが再初期化にある場合だけ1ステージの部分常駐を検討する。保持中の Tensor／GPU リソースと継続状態を他段の作業セットに加算し、予算に収まらない場合は現行の段階的作成・解放へ戻す。常駐の効果と容量を実機で比較できるまでは有効化しない。

### 第3回の検証結果と残範囲

| 対象 | 結果 |
| --- | --- |
| TypeScript／Production Build | 合格。Pages 用、相対パスのステージ用、親 origin 設定あり／なし。既存のチャンクサイズ警告あり。 |
| `tests/iframe-deployment.cjs` | 合格。ステージ用 CSP、ワイルドカード・パス・HTTP・不正な origin の拒否、相対パスの成果物と WASM を確認。 |
| `tests/iframe-inference.cjs` | Chromium 156、同一サイト内の4 origin で合格。小型 Asyncify／JSPI、重み転送と ACK、メモリ予算拒否、解放順、停止・復帰、通信検証、リロード後の直近記録を確認。 |
| `TEST_CROSS_SITE=1 node tests/iframe-inference.cjs` | Chromium が `Sec-Fetch-Site: cross-site` と判定するローカルホストで、相対パスのステージビルドを親と異なるパスで配信し、CSP 閲覧許可、接続、Worker、WebGPU、小型の直接転送が動作した。埋め込み Worker の OPFS は `SecurityError: Storage directory access is denied` で拒否された。拒否が表示され、段階的重み供給と実4Bが開始できないことを確認。ブラウザー保護設定を変更していない。 |
| `tests/iframe-memory.cjs` | 合格。範囲、ACK待ち、チャンク縮小、予算拒否、排他・中断。固定レシピの出力を模擬し、2／4／8／16トークンで KV・Linear Attention・位置、最終状態の省略、継続時間を確認。 |
| `tests/three-stage.cjs`、`tests/three-stage-core.cjs`、`tests/cache-recovery.cjs`、`tests/cache-recovery-ui.cjs` | 既存の小型 WASM／WebGPU／JSPI、Sequential Worker の順次解放と停止、実 OPFS と模擬 HTTP でのキャッシュ復旧に合格。 |

Hugging Face の固定リビジョン API は Cloud CONNECT の HTTP 403。実4Bの起動・推論、既存方式との実出力・速度比較、物理 RAM、iPhone Safari の OPFS／WebGPU・バックグラウンド挙動、WebContent プロセス割り当て、承認済み公開先でのヘッダー・継続配信は未確認。Chromium で検出した OPFS 拒否を Safari に一般化しない。iPhone でも埋め込み OPFS が利用できない場合は手順9aで停止し、その環境の権限とパーティションを確認してから、固定 ORT の外部データ境界で可能な供給方式を再検討する。セキュリティ設定の無条件解除、意図的な端末クラッシュ試験、新規アカウント、契約、課金は行わない。

実測に基づく高速化・常駐有効化、長文最適化、高度な動的メモリ最適化、チャット完全統合、自律開発、GitHub 自律操作拡張、Visual Self-Reviewer、高度なマルチエージェントを延期した。

# AxForge Inference Core 徹底最適化 第1回（1/6）

開始コミット `7ee9a8369c8c61def3900618247c60989675e4b5`。作業開始時のブランチ先頭と既存 Draft PR #13 の head は一致。作業ツリーはクリーン。修正前のコードはこのコミットに記録されている。

目的は、親 OPFS の固定モデルを維持し、埋め込み OPFS が拒否されても小型 ONNX の外部重みを安全に供給できる JSPI 経路を検証すること。

開始時の修正対象は `src/inference/threeStage/` の `stagedInference.ts`（親の供給）、`realStage.ts`・`iframeStage.ts`・`iframeProtocol.ts`（子の通信とトランザクション）、`stagedWeights.ts`・`stage.worker.ts`・`protocol.ts`（Worker 読込）、`iframeBackend.ts`・`IframeDiagnostics.tsx`（機能検査と診断）、`tests/iframe-inference.cjs`（ブラウザー回帰）、この記録。既存の Sequential と一時 OPFS を維持する。

## 実装チェックポイント

実装コミット `bcc8b12344119da86b813213741c589b4b951e32`。開始記録 `3170f0b` と実装を Draft PR #13 へ Push 済み。検証記録を含む最新 HEAD は `git log -1` で確認できる。[Draft PR #13](https://github.com/AxsisAxsis0807/AxForge/pull/13)

- **A — iframe と JSPI の File 直接供給。** 親が固定リビジョンのマニフェスト・サイズ・既存公式ハッシュと外部参照を検査した後、親 OPFS の `getFile()` で参照を取得する。各段の File を専用 MessagePort で構造化クローンし、実行側 iframe が分割済みグラフの SHA-256 と参照表を再計算して照合する。推論 Worker に File を渡し、元のオフセットで JSPI に検証済みテンソル範囲のみを公開する。確立済みポートと版2、ステージ、要求ID、実行ID、対象グラフ、リビジョン、マウント名、OPFS キャッシュ名、サイズと範囲を照合する。親と実行側の File は転送リストに入れず、グラフとテンソルの ArrayBuffer は所有権を移転する。重みの親側全量バッファも、子の一時 OPFS・Writer も作らない。小型テストだけ、親に作る独立した 48 B の OPFS フィクスチャを処理後に削除する。
- **B — iframe の既存一時 OPFS。** Asyncify の同期範囲リーダーと JSPI の一時 File の範囲リーダーを維持する。実行側 OPFS・Web Locks と選択ランタイムを要し、取得できる場合は空き容量の概算を確認する。**C — Sequential。** 手順8から既存 Worker に戻し、従来どおり親側の範囲読み込みを利用する。既定の B／Asyncify と既存番号を維持。A は手順13aで明示的に選び、厳密な JSPI モードで実行する。実行途中の自動切替や失敗したランタイムの再初期化は行わない。
- 既存の3ステージはグラフと状態を配送する論理ステージ。親がキャッシュと全体の排他・進行を管理し、別の iframe がグラフを作成・解析し、実行側 iframe の Worker が WASM・GPU・推論を担当する。ステージ URL のホスト名が異なる候補を準備側として優先する。設定された origin 数やホスト名の差だけでは登録可能ドメインの差や物理プロセス分離を判定しない。既存の3接続を再利用し、A は一時書き込み Worker を起動しない。
- 手順9aは Worker、Secure Context、WebGPU、shader-f16、JSPI／Asyncify の小型セッション、File の構造化クローン、別 origin からの File 受領、Blob 範囲、OPFS、Web Locks、容量見積もり、専用ポートの状態を個別表示する。埋め込み OPFS の `SecurityError` が他の検査を中断する旧挙動を修正した。手順14の小型モデル成功と手順14aの固定キャッシュ検証で実4Bの操作を段階的に有効化する。
- 読み込み経路、ステージ、要求範囲、ストリームで観測した読込量、処理時間、エラー、解放要求を記録する。正常終了では Tensor・セッション・GPU デバイスを順に解放し Worker を終了する。中断時は Worker 終了要求を待ってトランザクションを閉じ、ポートと iframe を終了する。中断で Worker 内の個別解放 ACK が得られない場合、観測できたのは Worker 終了要求とポート停止の応答まで。物理 RAM・GPU メモリの回収時刻は未計測。キャッシュ原本の更新・削除・再取得を追加していない。
- 変更ファイルは開始時の一覧に加え `weightRanges.ts`（個別テンソル範囲を保持）、`src/inference/weightProgress.ts`（ストリームの観測バッファ容量）、`tests/iframe-memory.cjs`（ガード回帰）。依存関係・固定4Bリビジョン・q4f16・12/12/8 層は維持した。

## 固定 ORT とブラウザーの根拠

- `npm ls` で Transformers.js `4.3.2` と ORT Web `1.31.0-dev.20260914-8d85527a0` の単一解決を確認。対応コミット `8d85527a010e294a26b274749f74294b2a32cec5` は PR #29477 のマージ `010a8f0792cd6a22ee240bb6ef9d56ea492d0f68` より482コミット先で、差分の遅れは0。Issue #29455 のメモリ測定値は別モデル・別バージョンの参考値。[PR #29477](https://github.com/microsoft/onnxruntime/pull/29477) · [Issue #29455](https://github.com/microsoft/onnxruntime/issues/29455)
- npm 配布の `lib/wasm/wasm-core-impl.ts`、`wasm-utils-load-file.ts`、`dist/ort.jspi.mjs`、`dist/ort.webgpu.mjs`、`dist/ort-wasm-simd-threaded.{jspi,asyncify}.mjs` と、対応コミットの `external_data_loader.cc` を照合。JSPI は File を含む Blob を直接マウントし、`slice(offset, offset + length).stream()` を読み、最大要求範囲に合わせた再利用領域へコピーする。BYOB 用チャンクは1 MiB。BYOB が使えなければ通常 reader を使う。WASM 宛ては `HEAPU8.set`、GPU 宛ては external-buffer upload コールバックを使う。配布 WebGPU 実装の upload は `queue.writeBuffer` を呼ぶ。セッション作成の `finally` でマウントを解除し、JSPI の glue はマウント表と読み込み用参照を削除する。ブラウザーテストでは WebGPU の小型数値結果と範囲を観測。ドライバー内の転送量・物理メモリは未計測。[固定コミットのローダー](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/onnxruntime/core/framework/external_data_loader.cc)
- Asyncify の Blob は `loadFile()` → `Blob.arrayBuffer()` で全量展開される。Uint8Array は `loadFile()` が同じ参照を返し、WASM の同期経路が `subarray(offset, end)` を呼ぶ。B・C はこの呼び出しを既存の同期 OPFS 範囲リーダーで処理する。A・B のカスタム Blob は `arrayBuffer()`・`bytes()`・`text()`・全体 `stream()` を明示的に拒否する。既存の `optimization.disable_specified_optimizers=ConstantFolding` を同じ stage Worker のセッションに指定。固定 ORT に渡るオプションを確認し、実4B内部の各最適化パスの不実行は未観測。
- Transformers.js の `src/utils/model-loader.js`／`src/models/session.js` は標準設定で外部重みの取得結果を `Promise.all` し、直接データが与えられた場合は利用する。A の分割セッションは固定 ORT を直接作る。既存トークナイザーと通常実行経路を維持した。
- Chromium 156.0.8078.79 の同タグの `WriteFile`／`AttachBlob` は File のメタデータと BlobDataHandle を格納し、Mojo の読み取り側は Blob ハンドルを復元する。Blob リモートは別の Mojo パイプでクローンされる。観測した JS 経路に重み本体のメッセージ用 ArrayBuffer 化はなかった。OS 内部の複製、別プロセスの物理ページ共有、Safari のクローン実装は未確認。[Chromium serializer](https://github.com/chromium/chromium/blob/156.0.8078.79/third_party/blink/renderer/bindings/core/v8/serialization/v8_script_value_serializer.cc) · [Chromium Blob data](https://github.com/chromium/chromium/blob/156.0.8078.79/third_party/blink/renderer/platform/blob/blob_data.cc)

## 検証と引き継ぎ

| 必須項目 | 結果 |
| --- | --- |
| 1〜6、17〜18 | Chromium 156／SwiftShader で親 `127.0.0.1`、子 `localhost` と `[::1]` の試験。各 iframe リクエストを Chromium が `Sec-Fetch-Site: cross-site` と判定。埋め込み OPFS の拒否を検出した状態で A が動作。48 B の OPFS File のうち各段が要求した16 Bだけを ORT の Blob ストリームで観測し、要求長と読込量が一致。BYOB に渡るバッファを含む観測上限は1 MiB。小型の分割前後で出力 `8,11,14,17` と継続状態がバイト一致。 |
| 7〜12、16 | 不正範囲・異なるリビジョン・異なる容量の拒否、古い／重複の Blob ACK からの隔離、セッション正常終了、Worker 応答停止中の明示停止、iframe／ポート／親の診断ロックと小型一時ファイルの後処理、模擬既存キャッシュファイル保持を検証。単体で範囲外 slice と全量 API の拒否を確認。 |
| 13〜15 | `tests/three-stage-core.cjs` と `tests/three-stage.cjs` で既存 Sequential、WASM／WebGPU／JSPI、小型の解放と中断。 `tests/iframe-inference.cjs` の同一サイト試験で一時 OPFS の Asyncify／JSPI、予算拒否、ACK 背圧、数値・状態、エラーと停止時の一時領域削除を確認。 |
| 18 の追加範囲 | `tests/iframe-memory.cjs` で固定レシピを使う模擬ランナーの KV／Linear Attention 状態、位置、最終状態の省略を 2/4/8/16 ステップで確認。実4Bの状態継続は未検証。 |
| 19〜20 | `npm run typecheck`、Pages 用および相対パス用 Production Build、`tests/iframe-deployment.cjs`、`git diff --check` に合格。既存の Vite チャンク警告あり。 |

- `tests/cache-recovery.cjs` と `tests/cache-recovery-ui.cjs` に合格。小型の模擬 HTTP と実 OPFS を使用し、範囲再開、整合性検査、停止・復旧、既存ファイル保持を確認。
- 同一サイト回帰の並列実行時に末尾の Sequential 復帰待ちで30秒のタイムアウトが1回発生。同じ候補を単独で再実行し、Sequential 復帰とリロード時の記録も合格した。タイムアウト原因は未確定。

次回は承認済みの静的ホストと iPhone Safari 実機で、手順9a・13a・14を先に実行し、同じ小型モデルのログを保存する。実4B 推論、iPhone Safari、公開環境の動作、物理 RAM の分散と回収、Safari のプロセス割り当ては未検証。今回の試験は作業用ブラウザーの小型フィクスチャで行い、実デバイスの既存キャッシュにはアクセスしていない。アカウント・サービス登録・課金・モデルの再取得は行っていない。高度な Memory Governor／Sweeper、長時間4B、Chunked Prefill と長文、状態・セッション常駐、GPU Pipeline Cache、適応制御、最終監査、チャット・自律開発統合は後続回に引き継ぐ。

# AxForge Inference Core 徹底最適化 第2回（2/6）

開始 `3a883760bd2f8edd0daed22d4095a53609c9a607`。リモートブランチと Draft PR #13 の head は一致し、作業ツリーはクリーン。修正前コードは同コミットの Git ツリーに記録済み。

対象は `memoryBudget.ts`、`gpuTrace.ts`、`initializationTrace.ts`、三段階 Worker・親側実行管理・Tensor 転送・診断 UI、`ortRuntime.ts` に至る切替、固定レシピの静的負荷分析とテスト。第1回の直接 File 経路、既存の一時 OPFS、Sequential とモデル原本を維持し、確保前チェック、工程排他、資源回収、ログ、分割の計測根拠を追加する。

## 実装と管理境界

実装 `0cc271173563a3949449139645d2cd6e4ff1ca00`、診断・切替 `4a01e5e622e6a34792bedec7d06996cbd3565298`、試験 `baf21f2db75f2b3a318c2c2a1892383e4f42adf8`、メモリ予算の必須交渉 `3830e8f89f104aecdfb7b3e9fc2792b1d6d5b48b`。検証記録を含む最新コミットは `git log -1`。開始時との差分は `git diff 3a883760bd2f8edd0daed22d4095a53609c9a607..HEAD`。[Draft PR #13](https://github.com/AxsisAxsis0807/AxForge/pull/13)

変更ファイルは `src/inference/` の `Diagnostics.tsx`、`gpuTrace.ts`、`initializationTrace.ts`、`inference.worker.ts`、`ortRuntime.ts`、`protocol.ts`、`threeStage/` の `IframeDiagnostics.tsx`、`MemoryDiagnostics.tsx`、`ThreeStageDiagnostics.tsx`、`controller.ts`、`iframeBackend.ts`、`iframeProtocol.ts`、`memoryBudget.ts`、`partitionLoad.ts`、`protocol.ts`、`realStage.ts`、`recipe.ts`、`resourceScope.ts`、`sequential.ts`、`stage.worker.ts`、`stagedInference.ts`、`weightRanges.ts`、`workerRunner.ts`。テストは `gpu-governor.cjs`、`iframe-memory.cjs`、`iframe-inference.cjs`、`three-stage.cjs`。

親が送る予算を無視する旧ステージとの混在を防ぐため、通信を版3に更新。親と子を同じ版にそろえる必要がある。推論要求に予算が無い場合には Worker を開始しない。

| 境界 | 変更前と今回の変更 |
| --- | --- |
| 予算 | 既存 iframe の合計値に、グラフ・重み・初期化 scratch・Tensor・コピー・WASM 初期容量の内訳とユーザー指定の安全余裕を追加。B のチャンク上限を残余予算で縮小。C の実4B試行も予算を必要とし、小型テストでは既存操作に加え予算指定を試せる。JSPI／Asyncify の配布 glue が宣言する初期値は256ページ・16 MiB。採用値は WASM の初期論理容量で、端末の物理 RAM の上限は設定していない。 |
| バッファ | ArrayBuffer の同一性で重複を除き、親で保持・参照している共通の入力を一回だけ計上し、structured clone の受信側コピーを別に見積もる。前段から残す状態と比較用の参照結果も数える。出力／中間／KV／Linear の静的容量は固定テンソルの型と形状から算出。WASM と GPU の実行中観測値は事前の重み・WASM の見積もりを置き換える用途に用いる。 |
| GPU | 既存 `gpuTrace.ts` の `createBuffer` フックでデバイスの `maxBufferSize` と、予算・余裕から推定ホストと観測 WASM 容量を引いた範囲を確保前に確認する。戻ったバッファの要求量、観測した destroy、転送要求量、ピーク、OOM／Device Lost を記録する。モデルに使うデバイスの作成・割り当てを監視する。小型検証は、ORT の CPU フォールバックに左右されず API フックを検証できるよう、4 B の診断用 GPUBuffer を作成して書き込み・破棄する。 |
| 排他 | 既存の親側 Web Locks・ジョブ状態と、準備→重み供給→実行→解放の待ち合わせを維持。A の Blob 参照供給にも工程予算を設定。環境確認のランタイム試験も同じ親側診断ロックを取り、JSPI と Asyncify は別々の短命 Worker を順次使う。接続・ハートビート・進捗通信は継続。異なる親 origin をまたいだブラウザー全体の排他は未提供。 |
| 生存期間 | Worker 内で所有する外部重み参照、Tensor、セッション、GPUDevice を登録し、同じオブジェクトの二重登録・解放を抑止する。セッション作成後に外部参照を終了し、Tensor を解放してからセッション・デバイスを後始末する。途中の解放エラーでも残りを処理する。中断時は Worker のイベントリスナー・タイマーを除去して終了要求。既存の専用ポート・iframe・一時 OPFS の停止手順を維持。親の将来使用される Tensor、KV、Linear 状態と原本キャッシュは Worker の所有対象に含めない。現段階の Worker 間再利用は0で、警戒域で捨てられる常駐セッションはない。 |
| ランタイム | JSPI API 不在の場合、一般診断は未初期化の Worker 内で従来の Asyncify 選択を許可。JSPI の実初期化失敗後は同じ Worker へ Asyncify を入れない。一般診断では旧 Worker を終了して再起動し、利用者が読み込みを再実行した時に Asyncify を選択する。A は厳密な JSPI、B/C は選択したランタイムの新規 Worker を使う。キャッシュは再取得しない。 |
| 診断 | 番号を維持し 5a〜5c・13bを追加。経路、ステージ、予算と安全余裕、許可・拒否理由、観測ピークと解放結果を表示・記録する。安全余裕の初期値は0 MiBで、利用者が追加できる。保存に失敗した場合は画面とコピー用ログを残す。 |

WASM の grow、V8／JavaScriptCore 内部、ORT ネイティブ側の中間 Tensor や GPU ドライバーの内部確保は事前に完全には制御できない。WebGPU の最大バインディング容量は単一 GPUBuffer の上限とは別に記録する。計測フックが取り付けられない場合や ORT がブラウザー内部・別デバイスで確保する場合には観測が欠ける。OOM や Device Lost は検知結果であり、物理メモリの残容量・解放完了・クラッシュ回避率は未計測。

## Adaptive Model Partition の静的分析

128 トークンの初回入力。全て B 単位。重み参照・グラフ容量は固定レシピ。Tensor は (\text{要素数} \times \text{型幅}) の境界見積もりで、入力と出力に含まれる状態を合算欄に再加算しない。

| 段 | 層 Linear／Full | 重み参照 | 最大単一重み | グラフ | 入力／出力 Tensor | 次段に渡す中間 Tensor | KV 出力 | Linear 入力・出力それぞれ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 9／3 | 774,609,408 | 11,796,480 | 379,126 | 11,194,368／12,828,936 | 1,376,520 | 1,572,864 | 9,879,552 |
| 2 | 9／3 | 774,609,408 | 11,796,480 | 337,278 | 11,256,072／12,763,136 | 1,310,720 | 1,572,864 | 9,879,552 |
| 3 | 6／2 | 883,930,112 | 317,849,600 | 228,791 | 7,962,896／8,131,584 | 0 | 1,048,576 | 6,586,368 |

- Embedding は別工程で、固定外部重み 367,513,600 B、128トークンの入力 1,024 B、出力 Tensor 1,310,720 B。Stage 3 は最終出力ヘッドを含み、1トークンの logits は 496,640 B。最大単一参照は 317,849,600 B で、これが同一サイズの GPUBuffer 一個になるかは実4B未観測。
- 次の1トークン（全長129）で、各段の KV 入力は表の KV 出力と同容量、KV 出力は 1,585,152／1,585,152／1,056,768 B。段間中間は 10,764／10,240／0 B。OPFS 上の固定グラフを使える場合、同じファイルのバイト範囲の和集合を再構成グラフで求め、グラフ内・段間の重複と最大参照を記録する。固定モデルファイル未提供のため、実4Bの範囲重複・段内中間 Tensor・実デバイスの GPU 配置は未計測。和集合の重複除去は小型の模擬データでテストした。
- 代替案の重みは Stage 1・2 の値から1層64,550,784 B と置き、Stage 3 の残差367,523,840 Bを終段に付けた粗い比較。実グラフや予算には使用しない。11・11・10 は Full 2／3／3、終段約1,013 MB で最大段が増える。8・8・8・8 は Full 各2で先頭3段は各約516 MB、終段約884 MB、境界と初期化が1回増える。13・13・6 は Full 3／3／2で約839／839／755 MB、終段負荷を減らせる可能性がある一方で単一最大重みは残り、境界 Tensor の再解析が必要。現行12・12・8を維持した。
- A/B/C は同じ推論 Worker の `InferenceSession.create` に `optimization.disable_specified_optimizers=ConstantFolding` を指定。小型実行で渡される設定と数値一致を確認する。参考 Issue は別バージョンと別モデルのため、掲載削減量は転用しない。[ORT Issue #33793](https://github.com/microsoft/onnxruntime/issues/33793)

## 回帰検証と前回のタイムアウト

| 必須項目 | 結果と根拠 |
| --- | --- |
| 1〜6 | `tests/iframe-memory.cjs` で、余裕込みの予算判定、解放後の再計算、バッファ参照の重複除去、工程の重複開始拒否、チャンク縮小と ACK 待ちを確認。Chromium の C で17 MiB − 2 MiB を Worker 起動前に拒否し、32 MiB − 2 MiB では完走。B ではステージ間の工程が重ならず、一時 OPFS の解放後に次工程が開始。 |
| 7〜11 | `tests/gpu-governor.cjs` の模擬 GPU で、ネイティブ API 呼び出し前の超過拒否、転送要求バイト、ピーク・破棄の観測、OOM・Device Lost の通知を確認。Chromium の4 B 診断 GPUBuffer の要求・破棄と実 WebGPU の小型セッションを確認。取得順を逆にしたスイープ、エラー後の他資源の処理、重複解放防止、所有対象外のバッファ保持を単体検証。固定レシピの模擬継続処理と小型モデルの実行で後続状態を照合。 |
| 12〜16 | 小型テストで Worker 終了順、停止中の待ち合わせ、ポートとロックの解放、一時 OPFS の削除、異常応答時の清掃、模擬既存キャッシュの保持を確認。JSPI WASM を意図的に不正な小型テストデータへ置換したケースで、失敗 Worker の終了を記録し、独立した Asyncify Worker で同じ出力を確認。 |
| 17〜22 | Chromium 156／SwiftShader で A の別サイト・埋め込み OPFS 拒否、B の Asyncify／JSPI、一時 OPFS、C の Asyncify／JSPI が合格。小型出力 `8,11,14,17` と分割前後の状態一致を確認。別サイト A の既存範囲制約・リプレイ対策、予算のない推論要求の拒否、別パス配信の通信版3も合格。 |
| 23 | 前回 HEAD 上の同一サイト iframe と Sequential の並行回帰は合格し、今回の候補でも同一サイトの復帰待ちが合格。旧テストはハートビート用の模擬時計の後にデフォルト RAF ポーリングで localStorage の成功だけを待っていた。テストは終了状態が表示された時に失敗も捕捉し、旧記録と区別する ID・結果、残存ステージ Worker と Web Lock を確認する方式に変更。タイムアウトの延長はしていない。 |
| 24〜25 | TypeScript、Pages 用・相対パス用 Production Build、配布物検証、`git diff --check` に合格。既存の Vite チャンク警告あり。依存バージョンを再確認。 |

調査中、接続・ハートビート・遅延応答の試験で、古い実行 ID の応答は保留要求を解決せず、切断後に iframe と段用 Worker の残存を検出しなかった。SW GPU を共有する並行 Chromium はこの環境の2 CPU相当・8 GiBの cgroup 制限内で実行された。確認時の cgroup OOM／kill カウンターは0。前回の失敗時の詳細なピーク・GPU ドライバー状態・イベント時系列は無く、模擬時計、環境負荷、GPU 競合のどれが原因だったかは未確定。相対パス試験で DOM 削除と Playwright のフレーム切断通知に時間差があったため、DOM の空状態を確認し、ブラウザーの切断イベントを待ってからフレーム数を検査するよう修正した。

追加回帰の `tests/inference-initialization.cjs`（システム Chromium／ソフトウェア WebGPU）と `tests/cache-recovery-ui.cjs`（模擬 HTTP・実 OPFS）も合格。Constant Folding 設定、通常の初期化診断、キャッシュ復旧、再開・保持を確認した。

実 Qwen3.5 4B の推論、iPhone Safari 実機、物理 RAM の分散・回収、GPU の物理メモリ、クラッシュ予防効果は未検証。実4Bキャッシュは取得・変更せず、小型モデルと模擬キャッシュを使用。第3回は指示が届くまで保留。実機検証、分割変更、Chunked Prefill、長文、状態やセッションの常駐、GPU 再利用と Pipeline Cache、適応制御、長時間推論、最終監査、チャット・自律開発統合を後続回に引き継ぐ。

# AxForge Inference Core 徹底最適化 第3回（3/6）

開始 `76150115d3b6680e383f0c28c16e2f163c3f41e6`。追跡ファイルに作業前の差分はなく、既存 Draft PR #13 の HEAD と一致。修正前コードはこのコミットに記録済み。対象は三段階推論の通信・Worker 起動、固定レシピとキャッシュ検証、トークン継続、段階 UI・診断保存、配布ワークフローと回帰テスト。固定モデルと経路 A/B/C を維持し、実4B を起動する前の条件を強化する。固定リビジョンの公開メタデータへの Cloud 接続は CONNECT HTTP 403。iPhone 16e と承認済み子ホストは未提供。

## 実装と安全条件

主要実装 `9a69ffd`（成果物の識別交渉）、`38663b6`（実4Bの段階・整合性）、`534a792`（ノードの依存関係）、`3165ff5`（チャットテンプレートの整合性）。検証記録を含む最新コミットは `git log -1`。開始時からのファイル一覧と修正前後は `git diff --stat 76150115..HEAD` と `git diff 76150115..HEAD`。変更対象は `vite.config.ts`、`.github/workflows/iframe-artifacts.yml`、`tools/iframe/check-artifacts.mjs`、`src/inference/engine.ts`、三段階推論のプロトコルと識別子・Worker・親子実行管理・固定レシピ・新規 `integrity.ts` と `trial.ts`・診断 UI、対応する Chromium と Node テスト。[Draft PR #13](https://github.com/AxsisAxsis0807/AxForge/pull/13)

- 版3の整数だけでは同一版の旧ビルドが混在するため、ビルド ID、固定リビジョン、元・埋め込み・全分割グラフの SHA-256、対応経路の識別子を追加。親 iframe 間は事前接続で、推論 Worker はジョブおよびバッファ送信前に照合する。経路 B の一時保存 Worker も OPFS の open 前に照合する。版3でも識別情報が欠ける旧ビルドは進まない。成果物の `axforge-build.json` は比較用で、OPFS のモデルマニフェストとは別。版0〜2や未知の版は接続を成立させない。
- 親は既存 OPFS の原本・公式ハッシュ確認・File 供給・排他・予算を担当し、2つの子サイトが各論理段のグラフ準備と実行を交代で担う。A は同じく JSPI と File 範囲供給を使い、子 OPFS を要求しない。B の一時 OPFS、C の Sequential は維持。GitHub Pages の所有者ホストと既知のループバックは別サイト判定に使える。任意のカスタムドメインの登録可能ドメインはブラウザー内で断定せず、配備側で公開サフィックス等を確認する。同じホストのパス・ポート違いは実4B開始を保留する。
- 実4B前のキャッシュ検証で、固定リビジョン、必須ファイルと容量、マニフェストの全エントリの公式ハッシュ記録を要求。各ファイルを既存の1 MiB単位のハッシュ処理で読み直す。参照するハッシュ値は従来の配布元メタデータから保存した OPFS マニフェストの値で、ネットワーク上の値の再取得は不要。元・分割・埋め込みグラフのハッシュと、分割ごとのノードの順序・内容、初期化子、前後段のノード接続、境界 Tensor の名前・型・shape、元出力一式を照合。外部データがローカルファイルの範囲内かを再検証する。ハッシュのない旧マニフェストは実4Bを保留し、原本は保持する。別ファイルのチャットテンプレートにフォールバックする場合も、検証済みマニフェストに登録されたものだけを読み込む。
- 分割実行の各境界で、実際の系列長・コンテキスト長を使い、Tensor 名・dtype・shape・バイト数を照合。最終 logits の固定語彙幅・FP16 を含む形状を検証し、無効値を拒否して既存の greedy 選択を行う。Position ID、Attention Mask、前トークンの KV と Linear Attention の継続を既存方式で維持。前段試行のトークン ID と一致しなければ次のトークンへ進まない。これは同じ設定での繰り返し間のチェックで、未分割の実4B基準出力との比較は別途必要。
- A/B は同じ経路・ランタイム・予算・余裕で小型試験と固定キャッシュ検証を済ませ、初回は固定の短文で1トークン。2・4・8・16は前段成功と共通 prefix を条件に、同じ入力から各試行をやり直し、試行中は前トークンの状態を利用する。C 既存の1・2トークンと、GPU/WASM・Tensor 予算、各ステージの順次解放を維持。実4B開始の診断記録を保存できない場合は起動を保留。予算と必要工程開始を同期的に記録し、最後に開始した工程と最後に完了した工程を区別する。
- キャッシュ検証時間、グラフ準備、Blob供給、ORT 構成、実際の WASM インスタンス化のトレース、GPU、セッション作成、推論、状態転送、解放時間を区分。TTFT はキャッシュ検証開始から初回トークン ID 確定まで、継続時間と tokens/sec は初回確定後の段階的な初期化・転送・解放を含む。各トークン間隔を個別に記録する。GPU と WASM の物理メモリ、割り当てプロセス、解放実績は推定しない。

現行参照重みは固定レシピ上 774,609,408／774,609,408／883,930,112 B。最大単一範囲は 11,796,480／11,796,480／317,849,600 B、固定 WASM 初期容量は 16 MiB。Stage 3 は最終出力ヘッドを含む。GPUBuffer の実要求とデバイス上限は別扱いで、実4Bでの各段の割り当ては未観測。実4Bの予算拒否が観測されていないため、11・11・10、8・8・8・8、不均等分割は第2回の静的候補のまま。既定分割は12・12・8のまま。

## 配備と iPhone 16e の検証手順

1. 既存の Pages 親 URL は `https://axsisaxsis0807.github.io/AxForge/`。GitHub API の Actions 変数一覧は HTTP 403 で、既存の子サイト設定は確認できなかった。公開は実施していない。既存の無料・カード不要の GitHub Pages を利用できる場合は、権限のある異なる所有者の HTTPS ホスト2つを使用する。GitHub の一般最低年齢は13歳で、居住地の条件も確認する。新規アカウント・Organization・リポジトリ・契約は未作成。使用する親 URL と子サイト2つ、親の既存ページ更新または試験用の設置場所に利用者の承認が必要。[GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages) · [GitHub 利用規約](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#b-account-terms)
2. 同じコミットの Actions から親とステージ成果物を取得する。親は `/AxForge/`、子は相対パスの成果物を使用。両側の `axforge-build.json` を照合し、子のビルドで親の正確な origin を許可する。例として Stage 1・3にはホストA、Stage 2にはホストBの `iframe-stage.html` を割り当てる。静的ホストが対応していれば `_headers` の CSP `frame-ancestors` を適用する。GitHub Pages では実行時の親 origin・Window・専用ポート確認を使用する。子の JS、Worker、WASM は同じ HTTPS origin で、WASM の MIME 型は `application/wasm`。本番キャッシュを消去せず、まず新しい HTML と識別子の読み込みを確認する。
3. iPhone の Safari を前面にし、「推論検証」→「1. 三段階推論実験」→手順8→各ステージ URL→9→9a。版3とビルド ID、WebGPU・shader-f16・JSPI・File 範囲通信・上限を確認。13で管理予算、13bで安全余裕、13aで A を選び、14で小型出力と解放を確認する。14aで実機に残る固定原本と全ハッシュを再確認する。OPFS 内の元データやブラウザーのサイトデータを消去せず、キャッシュ修復が本当に必要な場合だけ既存復旧手順を選ぶ。
4. 手順15の短い固定入力・1トークンから始め、同じ設定で16→17→18→19（2→4→8→16トークン）を使う。安全条件で保留された場合は手順12のログを保存し、ステージ、最大要求サイズ、予算拒否または初期化・解放の最後の記録を確認する。場合に応じ手順11で停止してから B または C を検証する。端末を意図的にクラッシュさせる試験は行わない。

## 検証記録

| 必須項目 | 実施内容・状態 |
| --- | --- |
| 1〜6 | Chromium / SwiftShader で版3、異なる版とビルド・リビジョン・グラフ・経路識別子の拒否、旧推論 Worker の起動時拒否、別サイト（IPv4親と localhost・IPv6子）の `Sec-Fetch-Site: cross-site`、埋め込み OPFS 拒否下の A を確認。親 OPFS の小型外部データ範囲のみを読み、模擬キャッシュの保持も確認。 |
| 7〜10、19 | 小型 ONNX でノード・初期化子・境界の照合と改変拒否、分割前後の出力 `8,11,14,17` と状態のバイト一致。固定4Bのレシピを使った KV／Linear Attention 状態と2／4／8／16トークンの継続経路は模擬ランナー。実4Bの元グラフ・再構成グラフの新しい照合は端末キャッシュ待ち。 |
| 11〜15、21 | A/B/C 小型回帰、予算超過前の保留、GPU の模擬 OOM・Device Lost、順次実行・解放、JSPI・Asyncify 切替、実行中の停止、ポート・Worker・一時領域の後処理を検証。実行中に次のセッション境界の開始記録が localStorage に残ることとリロード後の表示を確認。物理回収は未計測。 |
| 16〜18、20 | 実 Qwen3.5 4B の生成は0トークン。比較用の未分割基準出力、数値許容差の実測根拠、実4Bの TTFT・tokens/sec・段別の処理時間は未取得。Cloud の Hugging Face 接続は CONNECT 403、参照可能な固定キャッシュ・承認済み子サイト・iPhone 16e 実機が未提供。 |
| 22〜24 | TypeScript 型検査・Production Build、Pages と相対パス用の親子配布物の一致、CSP と参照アセット、`git diff --check`。既存 Vite サイズ警告あり。 |

実行モデルは小型の自作外部重み ONNX、実行環境は Cloud の Chromium 156／SwiftShader と Node.js 上の固定 ORT WASM。過去の利用者実機の10/10ファイル・約2.82 GBは今回の測定に含まない。固定 Qwen3.5 4B、リビジョン、q4f16、12・12・8、依存バージョンは維持した。

最終ビルドでのブラウザー試験はすべて合格。シェルで計測した並行試験の実時間は A 63.303 秒、B 74.969 秒、C 48.512 秒、キャッシュ復旧 UI 82.532 秒。ブラウザー起動・人工の待機・通信異常ケースを含む試験全体の時間で、モデルの速度ではない。親・子を並行して Vite でビルドした際の Vite ロック競合は、ビルドを直列化して解消した。

配備用アーカイブのビルド ID は `3165ff5f50b8769abd2cc319f0fe2987103b9d5c`。親 `axforge-parent-pages.tar.gz` の SHA-256 は `a2d255303bd38ecef3bd7d2da771ab1c943260c4ff19ab3eec4bc1d9567d1d25`、ステージ `axforge-iframe-stage.tar.gz` は `639b9ddd76e53b6919a03c49deda7d3d6f1ae7f5069eec25fbe0bd3468e297ae`。既存公式 Pages 親 origin は組み込み済み。コードコミットに対応する成果物を公開せずに生成し、アーカイブからマニフェストを読み直して一致を確認した。

第4回は指示が届くまで保留。長文・Chunked Prefill、長文向け状態最適化、常駐化、GPU 再利用・Pipeline Cache、適応制御、連続推論、最終監査とチャット・自律開発統合は後続回へ引き継ぐ。

# 推論基盤 Phase 4・5

開始コミット `a130c0275bdb5aa1b0f3add5bc2689a1d8ed7485`。GitHub のブランチと Draft PR #13 の HEAD が一致。作業対象は順に chunked prefill、状態管理、コンテキストと整合性、準備とセッションの再利用、Worker ライフサイクル、GPU・キャッシュ・制御、回帰検査。

## 1. Chunked Prefill

- 64・128・256 の明示指定を推論コントローラーと iframe の API に追加。既定の一括 prefill と tokenizer の128トークン上限を維持。現行上限内で実際に分割する候補は64。256は後続比較用。
- 実行と事前メモリ予算が同じ系列長・累積長を使用。各チャンクで累積 position と全長 mask を生成し、中間チャンクでは KV・畳み込み・再帰状態を引き継ぎ、初回トークンの確定は最終チャンクのみ。終了時の状態省略は従来どおり。
- 固定レシピと模擬ランナーで259トークンを一括・64・128・256で比較し、入力順序、段間順序、mask、position、ハイブリッド状態、生成 ID の一致を確認。既存2・4・8・16トークンの回帰も通過。これは実4Bの数値同値性を示す試験ではない。
- 次工程は状態の所有・失敗時破棄と数値検査。実4Bのチャンク同値性、実機での予算と安全性、長文上限の解放は保留。

## 2. 推論状態の所有と中断

- 親の継続状態に処理済み位置を結び付け、呼び出し単位で管理する。状態マップをそのまま逐次ディスパッチに渡し、各バッファが最後の利用段に到達した時点で所有権を移す。複数段で必要な Tensor は既存の clone と予算計上を継続する。Worker の Sweeper は Worker 所有の Tensor・セッション・GPU を扱い、親の継続状態は対象外。
- 状態の差し替えは全段の成功後のみ。埋め込み、各デコーダー起動前、デコーダー完了直後に中断を確認。途中状態の復元は提供せず、再試行は同じ入力を位置0から再計算する。
- 型検査と固定レシピの模擬回帰に合格。埋め込み応答と同時の停止で、デコーダーが開始されないことを追加確認。次工程は予算と数値整合性。

## 3. コンテキスト上限と整合性

- 診断入口と事前予算で入力128、既存出力段階1／2／4／8／16、処理済みコンテキスト最大143を検査する。以前より長いコンテキストの解放は実4B同値性と端末予算の確認後。各窓の予算に残存する前後の状態と境界 Tensor の保守的な容量を含める。
- 実経路で語彙範囲、既存 Tensor 仕様に加え、埋め込み・段出力の FP16／FP32 を検査する。既知の causal bias の遮断セルのみ負の Infinity を認める。試行の比較キーにチャンク設定を含める。
- iframe 診断は初回の既存試行が成功した後、64トークン分割の比較を明示選択できる。分割設定ごとに生成段階を1トークンから開始する。実機未確認のため既定は一括。
- 型検査、模擬状態試験、上限拒否、FP16 の NaN／±Infinity と causal bias の許可位置に合格。次工程は固定キャッシュの読み出しやグラフ再構成の重複調査と削減。

## 4. 重複処理の調査と File 参照の再利用

- 各窓で embedding と3段を順次実行するため、キャッシュ原本からのグラフ読込・再構成・範囲解析が再発生する。A は File の取得とクローン、B は範囲データの送信と一時 OPFS の作成、C は Worker 内で元グラフ再構成と重み範囲読込を繰り返す。全経路で Worker・ORT セッション・GPUDevice を工程ごとに再生成する。固定キャッシュの全体検証は試行ごとであり、同じ試行中の各窓には含まれない。
- A は単一の実試行のロック内でマニフェストと検証した File 参照を再利用する。重みペイロードの JS バッファを保持せず、必要範囲の検査・子への File 供給・Worker 内のハッシュ検査を維持。B/C は従来どおり。
- 型検査とメモリ・状態の模擬回帰に合格。実4Bの File 参照ヒットは未検証。成功と失敗の両方で試行の終了後に参照を持ち越さない。次工程はライフサイクル方針と準備キャッシュ。

## 5. ライフサイクル方針

- A/B の診断で Ultra Low Memory、Balanced、Performance を選べるようにした。既定は Ultra Low Memory。試行の比較キーに方針を含め、選び直した場合は1トークンから始める。この工程では Balanced／Performance に B の File 参照再利用を解放。切断または試行終了で状態を破棄する。
- すべてのモードで Worker、GPUDevice、ORT セッションを各段で解放する。複数段の常駐によるメモリとブラウザー上の安定性が未検証のため、これらの再利用は保留。グラフの CPU 側再利用は次工程。
- 型検査、模擬回帰、差分検査に合格。

## 6. Pipeline Cache と事前制御

- Balanced は3段の検証済みグラフと範囲表、Performance は埋め込みも試行内で保持。Ultra Low Memory はグラフを保持しない。キーはビルド ID・固定リビジョン・グラフ SHA-256・WASM バックエンド・供給経路・段。後段への転送はキャッシュ原本のコピーを使う。実行側のハッシュと範囲検証は継続。
- 管理対象のグラフ用予算は Balanced 最大6 MiB、Performance 最大8 MiB。事前見積もり内に収まらない場合は、モデルの工程起動前にグラフを保持しない方式を選ぶ。同じ接続・予算・経路・バックエンドでキャッシュ使用中に工程が失敗した場合、後続試行ではキャッシュを保留する。失敗した試行の自動再実行は行わない。処理時間は既存の段別計測とキャッシュヒットに記録し、時間からの自動選択と GPU・セッション常駐は未実装。
- 最終デコーダー窓では ORT へ継続状態を fetch しないよう指定し、CPU 側への出力取得を抑える。グラフに必要な内部計算や GPU 内部の確保削減量は未計測。A/B/C の Worker でセッション作成後のグラフ参照を解放する。WASM と範囲読込は同じ経路。予算は出力省略による削減を見込まず保守的に維持。
- 型検査・ビルド・差分検査と、キャッシュキー分離、転送後の原本保持、容量上限とクリア、ORT WASM の選択出力の一致に合格。実4Bでのキャッシュ効果と GPU の物理割り当ては未計測。次工程はブラウザー回帰と結果整理。

## 7. 比較試験と回帰の追加

- 同じ設定・入力で一括試行の生成 ID がある場合、64分割試行は共通範囲を照合して不一致を停止する。実4Bの元グラフの基準出力や logits 数値差は別検証。基準記録は現行接続に限定し、キャッシュ再検証・小型試験・切断で破棄する。
- キャッシュのコピーが元の準備時間より2回続けて遅いときは、そのグラフを現行試行のキャッシュから外す。これに加え前工程の予算と失敗履歴を適用する。模擬時計で遅いエントリの再投入抑止を確認。
- 259トークンの小型動的 ONNX で、一括／64／128／256 の出力、伸長する状態の全要素と固定形状の累積状態が一致。固定 ORT WASM のテスト。JSPI／Asyncify の固定4B予算計算を128入力＋16出力、一括／64分割で単体実行し、低予算の事前拒否を確認。
- Sequential の JSPI 異常から Asyncify へ戻す回帰では、直前の記録と区別して新しい試行の成否を拾うよう待機を修正。並列実行の初回は旧待機で30秒のタイムアウトが1回発生し、詳細原因は未確定。修正後の回帰結果は次の検証記録へ追記する。

## 検証結果と次回の開始位置

実装のビルド ID は `1fcbaa8c641c56f77028771124b8accbf211f5c2`。TypeScript、Pages パスと相対パスの Production Build、親子の識別子・アセット整合性、GitHub Actions の親子成果物生成、差分検査に合格。既存の Vite バンドルサイズ警告あり。

| 対象 | 結果 |
| --- | --- |
| 小型 ONNX・固定レシピ | Node 24 の ORT WASM で259トークンの一括／64／128／256処理の出力・状態が一致。固定4Bのレシピを使った模擬ランナーは順序・状態転送・中断・異常値・予算拒否に合格。Python ONNX 分割ツールの2回帰も合格。 |
| A・別サイト File | Chromium 156／SwiftShader で埋め込み OPFS 拒否下の JSPI、必要範囲の観測、不正メタデータ拒否、小型出力・継続状態の一致、停止と既存キャッシュ保持に合格。 |
| B・一時 OPFS | Chromium 156／SwiftShader で Asyncify と JSPI、小型出力、予算超過前拒否、受信確認による背圧、Worker・ポート・一時領域の解放、Sequential への復帰、再読込時の診断記録に合格。 |
| C・Sequential | Chromium 156／SwiftShader で Asyncify と JSPI の小型結果、17 MiB から安全余裕2 MiBを引いた予算での事前停止、32 MiB から安全余裕2 MiBを引いた予算での完走、異常 JSPI Worker の終了と独立 Asyncify Worker への復帰に合格。回帰の待機は、新しい試行の `finished` が設定されるまでポーリングし、失敗結果も表示する。 |
| キャッシュと初期化 | Chromium の OPFS 範囲再開・原本保持・中断と UI 回帰、通常推論初期化回帰に合格。これらのブラウザー回帰はコード候補 `04e17ca2fb05ddc25dcd84a42508ce31871ff4b8` で実施。GPU API の事前割り当て拒否、破棄・転送量・OOM／Device Lost の模擬検査は最終コードで合格。 |

- 固定レシピ上の継続状態1セットは128位置で30,539,776 B、143位置で31,031,296 B。Linear の畳み込み・再帰状態は26,345,472 Bで固定、KV は処理済み1トークンにつき32,768 B。これは Tensor の静的容量で、同時に存在し得る前後の状態・中間・重み・GPU・WASM を含む実 RAM とは別。
- 最終コードのブラウザー回帰の実時間は A 82.848秒、B 58.225秒、C 61.605秒。ブラウザーの起動、人工の失敗・停止、複数のセッションを含む試験全体の時間。
- 小型 ONNX の同一 WASM セッションで各方式をウォームアップし11回測定した中央値は、一括0.157 ms、64分割1.449 ms、128分割0.832 ms、256分割0.427 ms。セッション作成を除き、テストの状態取り出しを含む。実4B の TTFT、tokens/sec、RAM、GPU 物理メモリは未計測。
- Hugging Face は Cloud の CONNECT HTTP 403。固定4Bの重み、利用可能な実機キャッシュ、iPhone 実機がこの作業環境に無く、実4B生成は0トークン。Safari のサイト間 File／OPFS、GPU 解放、長文、iOSでの停止・再開、クラッシュ予防は未確認。固定 Qwen3.5 4B、q4f16、リビジョン、12/12/8、既存キャッシュは維持。
- 次回は同一ビルドの親子を使い、iPhone Safari の手順14・14a・15で既存の小型・固定キャッシュ・一括の初回4Bを確認する。その後、65〜128トークンの同一入力を一括と64分割で実行して生成 ID、状態、TTFT、管理対象メモリを比較し、必要な数値許容差を測る。128超の段階解放、Worker／セッション／GPU の常駐・再利用、B の重み本体の再転送削減、C のグラフ再構成削減、端末ごとの方針選択はその後に検証する。

# Phase 6 前半

開始 `e7225df5930a6ee3ab9589b4dae03af848793b3c`。Draft PR #13、リモート ref、クリーンな作業ツリーが一致。

## 第1工程 · Phase 4・5 の監査

前回15ファイルと、関連する `sequential.ts`、`realStage.ts`、`resourceScope.ts`、`stagedWeights.ts`、`weightRanges.ts`、`workerRunner.ts`、`storage.ts` を対象に、窓の順序・最終窓、mask・position、KVと線形状態、バッファ移譲、予算、キャッシュキー、停止・再試行を照合。固定レシピ、経路 A/B/C、キャッシュ原本の仕様を維持。

- 実行時の予算計算が形状ヒューリスティックで系列長を探していたため、レシピの `sequence_length` 軸から A/B/C 共通で取得するよう変更。iframe の重み予算で和集合の読込サイズだけを使っていた箇所は、固定レシピの参照量との大きい方を採用。重複した初期化子範囲の GPU 配置による過小評価を避ける。
- 分割設定を選んでも入力が64以下だと一括相当だったため、実4Bの分割比較では選択したサイズを超える入力を要求する。環境再検査で一括比較基準も破棄する。
- 型検査、固定レシピの模擬回帰、小型 ONNX WASM、一括・分割の状態比較、差分検査に合格。各方式で Worker・セッション・GPU の段ごとの解放を維持。実4Bの数値許容差、物理 RAM、実プロセス分離は未確認。

## 第2工程 · 公開準備

親の既存 Pages と、親とも互いとも異なる2つの GitHub Pages 所有者を候補とした。既存 Organization の権限・子URL・親の更新承認待ち。GitHub の一般年齢条件は13歳以上。無料の公開 Pages を候補とし、アカウント・Organization・リポジトリの新規作成と公開操作は行っていない。Cloud からの親 URL 接続は HTTP 403 だったため現行レスポンスは未確認。

Actions の2つの URL 変数から3枠を事前入力し、未設定時は手入力を維持。設定時は HTTPS・異なる所有者を検査。既存 Actions で同一コミットの親子を生成・識別子照合・保存する。公開後の疎通、識別子、静的資産の HTTP／MIME、ヘッダー確認コマンドを追加。Pages のヘッダーとアプリ側の origin／MessageChannel 確認の違い、および利用者の承認手順は `docs/iphone-iframe-trial.md`。ローカルでは親子のビルド・識別子・相対アセット検査に合格。

## 第3工程 · 診断と回帰

接続 → 実行環境 → 小型の三分割・重み供給 → 固定キャッシュの準備を1回の選択で行い、途中の失敗・停止で後続を止める。実4Bは手順15から各出力段階の明示操作が必要。実4Bの Worker 起動・親の重い工程の前に診断ログの保存が失敗した場合は停止する。C でも実4Bの開始記録を各重い工程で要求し、保存失敗を成功扱いしない。コピー用診断情報に物理プロセス分離の未確認を明示。

接続中の GitHub アカウント `AxsisAxsis0807` の Organization 一覧は空。子2つの確定には利用可能な既存 Pages 先の提示、または新規作成の承認が必要。親の既存 Pages 更新についても対象・経路の承認が必要。実4B重みの配布元と既存 Pages の HTTP は Cloud で403。公開は未実施、実4B生成・iPhone Safari・物理 RAM と物理プロセス分離は未確認。

監査対象の前回15ファイルは `PROGRESS.md`、`src/inference/threeStage/` の `IframeDiagnostics.tsx`、`controller.ts`、`iframeBackend.ts`、`integrity.ts`、`lifecycle.ts`、`memoryBudget.ts`、`partitionLoad.ts`、`pipelineCache.ts`、`prefill.ts`、`stage.worker.ts`、`stagedInference.ts`、および `tests/iframe-memory.cjs`、`tests/three-stage-core.cjs`、`tests/three-stage.cjs`。Worker・セッションの常駐、B の重み本体再転送、実4Bの数値許容差は後続検証。

型検査、親子 Production Build と配布物検査、固定レシピと小型 ONNX の順序・KV/線形状態、一括・分割の比較、模擬 GPU Governor に合格。Chromium／SwiftShader で A（別サイト・埋め込み OPFS 拒否下の JSPI）、B（JSPI・Asyncify と一時 OPFS）、C（JSPI・Asyncify、失敗 Worker からの復帰）を確認。A では永続ログ書き込みを失敗させ、準備が iframe を作る前に停止して実4Bボタンが無効なことも確認。これらはローカル検証。実4Bの成功や Safari 実機確認には含めない。

再開位置は、親の更新と子2先の利用を承認し、同一コミットの親子を HTTPS 配備してライブ検査を実行するところ。次いで iPhone Safari で事前準備を実行し、手順15の固定短文から始める。詳細は `docs/iphone-iframe-trial.md`。

## 実機検証 Pages 配備の承認後チェックポイント

開始 `3000ac727839ab0ac4cc9a13c7776e8b8c4d230e`。親 Pages の API は既存 URL `https://axsisaxsis0807.github.io/AxForge/` と Actions 配備方式を示した。直近配備は main の `cd4506e96033f95bc462e17463097a6666a1dffa`。接続中のアカウントは親リポジトリの管理権限を持つ。Pages 環境の許可ブランチは現在 main のみ。

- 希望の Organization 名 `axforge-prep` と `axforge-runtime` の公開 GitHub ページは HTTP 404。新規登録画面での可用性は未確定。既存のアカウントの Organization 所属は API で空。作成画面はサインインを求め、共有ブラウザーの安全な認証フォームは再試行しても起動できなかった。Organization・子リポジトリ・子 Pages の作成、親 Pages の公開更新は未実施。
- 子リポジトリ名の配備案は両方とも `axforge-stage`。予定 URL は `https://axforge-prep.github.io/axforge-stage/iframe-stage.html`、`https://axforge-runtime.github.io/axforge-stage/iframe-stage.html`。3所有者の HTTPS 設定、親子のビルド識別子と相対アセットの照合にローカルで合格。既存の親 URL の Cloud HTTP 検査は403で、公開ページの親子接続・WASM は未確認。
- Draft PR を維持したまま親を配備できるよう、既存 Pages ワークフローに明示的な `deploy_trial` を追加。子2先が公開済みで、現在のコミットの識別子・HTML・JS・WASM 配信が一致するときに限って親の配備へ進む。通常の main 配備と同じ環境・URLを使用。ドラフトブランチの配備許可は子の公開を確認してから追加する。
- 再開に必要な利用者操作は、既存個人アカウントの [Organization 作成画面](https://github.com/organizations/plan) で Free を選び子2件を作成すること。別名の場合は所有者名を共有する。GitHub 接続から子リポジトリを管理できない場合は、GitHub 接続のリポジトリ対象に子を含める。以降は同じコミットの成果物を子2件へ配備し、疎通確認後に親を更新する。iPhone 試験は `docs/iphone-iframe-trial.md` に従う。

## iPhone 16e Safari 初期化タイムアウト

調査基点は公開ビルド `4a999fc10dce6682df4c126c6a69712aba98c495`（PR #13 の先頭）。利用者の計測は iPhone 16e Safari、A／JSPI、管理対象1536 MiB、安全余裕256 MiB、Ultra Low Memory。Stage 1〜3 が17ms以内に初期化開始、完了記録なし、約66秒後に Stage 2 の init がタイムアウトして全解放。実4Bには未到達。

- 修正前は `Promise.all` で iframe の挿入、load 待ち、ポート移譲、connected 待ち、init/ready 往復が3本同時に進んだ。親の「初期化中」は connected とビルド照合の後、init を送る前の記録。子は connect 時に `realStage` の状態・関数を用意し、init ではフラグを立てて即座に ready を返した。Worker、ORT セッション、実4B重みの読込・予算判定は後続工程。init 受信と ready 送信を観測していないため、停止箇所は未確定。親のタイマーは connect と init にそれぞれ既定30秒で、発火時刻はイベントループの実行状況にも依存する。報告された約66秒の内訳や物理 RAM の状態を示す計測はない。
- 修正後は Stage 1 の ready を受けてから Stage 2 の iframe を挿入し、同様に Stage 3 へ進む。中断・通信エラー・タイムアウトで後続の起動を止め、接続中・接続済みのリソースを解放する。connect と init の制限時間は維持。両端でポートを明示開始し、移譲済みの端点の close は子に任せる。現行 WebKit ソースでは移譲後の旧端点の close は処理なし。旧 iOS 搭載版での挙動は未確認。
- 親で iframe 読み込み、ポート送信・接続確認、init 送信、ready 受信を記録する。子から init 受信、内部初期化の開始と完了、ready 送信直前を返す。親のステージ経過時間と子の init 受信からの経過時間は別時計で記録する。親・子の visibility と iframe のレイアウト寸法を記録し、失敗時は最後の工程と例外を保存する。子の実行ハンドラーを init 中に読み込むことで、そのモジュールの読み込みや評価の例外を専用ポート経由で親へ返す。Worker 起動・通信・実行の例外は既存の runner と子の応答経由で伝える。親は事前準備中の工程と総経過秒数を表示する。
- WebKit の `HTMLIFrameElement` は CSS の `display:none` で描画要素を作らない。遅延読み込みは交差を待ち、`Page` は非表示・アイドル等の状態でタイマーを抑制する。`MessagePort` も実行コンテキストが停止中は配信処理を予約しない。これらは異なる条件であり、元の `hidden` 属性だけで iPhone Safari がポート通信を停止した証拠はない。実装では `hidden` を外し、明示 eager、画面内1px四方、透明、入力・フォーカス対象外にした。端末でのスケジューリング改善は再試験で確認する。 [WebKit iframe](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/html/HTMLIFrameElement.cpp) · [WebKit Page](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/page/Page.cpp) · [WebKit MessagePort](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/dom/MessagePort.cpp)
- 固定モデル、キャッシュ、管理対象メモリ予算と安全余裕、重み供給 A/B、Sequential C、ライフサイクル設定は従来の処理を使う。

### ローカル回帰と配備記録

- 実装ビルド `30da302d7b0b1e0b339464b1e82ba5587e924f8c`。TypeScript、親の Pages ベースパス、子の相対パスビルド、同一識別子・静的アセットの検査に合格。GitHub Actions の成果物生成も成功。既存の Vite バンドルサイズ警告あり。 [成果物生成](https://github.com/AxsisAxsis0807/AxForge/actions/runs/50486500637)
- Chromium 156.0.8078.79／SwiftShader のローカル検査で、同一サイトの別 origin とクロスサイトの両方で Stage 1、2、3 の全10イベントが順に記録された。Stage 2 の内部初期化を保留した間に工程と経過秒数が表示され、例外挿入後に Stage 3 を起動せず全 iframe を解放した。別試験で Worker 起動例外の親への通知、接続タイムアウト、古い pong の無視、再接続、停止、既存チェックポイント復元を確認。
- Chromium の小型モデルで A／JSPI の別サイト File 供給、埋め込み OPFS 拒否時の動作、B／Asyncify・JSPI の一時 OPFS、C／Sequential の独立 Worker、予算超過拒否、停止・解放、キャッシュ保持が合格。OPFS の範囲再開・整合性とキャッシュ復旧 UI、Node の ONNX・メモリ・配布物テストも合格。キャッシュの範囲再開検査は、ソースモジュールを必要とするため Vite 開発サーバーで再実行して合格した。
- 子2サイトの Pages は同じ配布コミット `b9d1450189287feadedea75f68706a3bf8de4453`（アプリ識別子は `30da302d7b0b1e0b339464b1e82ba5587e924f8c`）で成功。移行中にキャッシュされた参照を壊さないよう、子サイトの旧ハッシュ付き静的ファイルも保持。 [準備側](https://github.com/axforge-prep/axforge-stage/actions/runs/50486580158) · [実行側](https://github.com/axforge-runtime/axforge-stage/actions/runs/50486584602)
- 親は同じアプリ識別子で、ドラフト試験版の既存ワークフローから配備成功。親を更新する前に両子の公開 URL と識別子、HTML・JS・WASM を検査した。配備後の公開検証は GitHub Actions で、3サイトの識別子と HTML・JS・WASM MIME の一致を確認した。Cloud の直接確認はネットワークの CONNECT 403 のため Actions を使用。 [親の配備](https://github.com/AxsisAxsis0807/AxForge/actions/runs/50486702202) · [公開検証](https://github.com/AxsisAxsis0807/AxForge/actions/runs/50486806871)
- 通常推論の初期化回帰も Chromium で合格。公開ビルドの iPhone 再試験、実4B、物理 RAM、プロセス分離は未計測。再開時は [公開親ページ](https://axsisaxsis0807.github.io/AxForge/) を iPhone 16e Safari の前面で再読込し、同じ A／JSPI、1536 MiB、安全余裕256 MiB、Ultra Low Memory で事前準備を実行する。停止した場合は、ステージ・最後の工程・経過時間・識別子を含む診断ログを保存する。事前準備が通過した場合に手順15の1トークンを実行する。
- 公開 Chromium スモークは合格。公開親が両子を cross-site として読み込み、ready 受信後に次の iframe を作る順序を診断ログで確認した。小型の出力は `8, 11, 14, 17`。PR #13 はドラフト・未マージを維持し、この検証記録だけを公開ビルドの後続コミットに保存する。

## PR #13 · Safari の Stage Worker 識別応答重複

調査基点 `dd92a88e6a5bfe74d9d20afa936da734b68d4baf`。修正と回帰検査は `8ff076b1bcc020fde6e45d9dd02380c8e985b18a`。対象は生成物、Worker の起動・通信、小型モデルの経路と既存回帰、配備可否。iPhone 16e の報告では Stage 1〜3 が接続し、環境検査も完了した後、JSPI と Asyncify の検査が各ステージで識別応答重複により停止した。実4Bには未到達。 [Draft PR #13](https://github.com/AxsisAxsis0807/AxForge/pull/13)

### 原因の確認範囲

- 修正前の親 Production Build では `stage.worker-dsu-e30d.js` が `ortRuntime-CCiWkIBr.js` を動的 import し、後者が Worker の起動ファイルを静的 import した。トークナイザー側の `engine-Z4dWk_QZ.js` にも同じ逆参照があった。ソースでは共有モジュールを参照していたが、Rolldown が共有コードの一部を起動チャンクに配置したため、生成物で循環が成立した。JSPI と Asyncify は両方ともその `ortRuntime` を通る。通常の環境検査はそこを通らない。
- WebKit の修正コミットによると、影響を受ける実装では起動時にソースを内部キーで登録する。その後、スクリプトURLを import すると同じレコードを取得できず、起動ファイルを再評価する。公式の最小再現は Worker と相互に import する補助モジュールを使い、評価回数とエクスポートの同一性を確認する。指定の Bugzilla、DEV の記事、Rolldown 参照ページは Cloud から HTTP CONNECT 403。WebKit 公式の修正と再現ソース、Rolldown の公式ソースと固定依存の型定義を確認した。 [WebKit 324459 の修正と再現](https://github.com/WebKit/WebKit/commit/47b1bf884eb5adb28e9f3316c4930f5367bac470) · [Rolldown 公式ソース](https://github.com/rolldown/rolldown/blob/main/packages/rolldown/src/options/output-options.ts)
- 修正前の起動ファイルはトップレベルで `started = false`、`onmessage` 登録、`postMessage({ identity: buildIdentity })` を実行する。再評価なら同じ Worker 内で状態とハンドラーが再初期化され、識別応答が再送される。ジョブ結果と進捗は `{ id, result }`、`{ id, event }`、失敗は `{ id, error }` で送る。これらを `workerRunner.ts` が識別応答と誤認する経路は静的に確認できなかった。Chromium 156 の修正前ビルドで同じランタイム検査を実行すると識別応答は各1回。AxForge の生成物が WebKit の既知条件を満たしたことは確認済み。iPhone 上の実際の再評価と推論処理の二重実行は未観測。

### 修正前後

- `stage.worker.ts` の修正前は、`const result = await run(job, report)` が同じファイル内の推論処理を呼び出し、その中で `await import('../ortRuntime')` を実行していた。修正後は、最初に `const { buildIdentity, run, transferList } = await import('./stageWorkerJob')` で処理を読み込む。起動側で1回だけハンドラーを登録して識別応答を送り、最初のリクエストで `started` を立てる。出力の移譲とエラー応答も起動側で処理する。
- `stageWorkerJob.ts` に推論と検査を移した。識別子の生成と Tensor の移譲リストは従来の共通関数を使う。静的な識別情報の import を起動側に残した試作では、共有の `identityData.json` が起動チャンクに残った。採用版は起動ファイルの実行時依存を単一の動的 import に限定した。親子それぞれで起動ファイルから到達可能な10ファイルの静的・動的 import と再エクスポートを検査し、起動元への逆参照がないことを確認した。ランタイムの分割設定や依存は変更していない。
- `vite.config.ts` の Worker ビルドに、生成チャンクが起動ファイルを参照すると失敗する検査を追加した。`tests/stage-worker.cjs` は実 Worker にリクエストを2件送り、識別応答が1回で最初のリクエストだけが完了することを各ランタイムで確認する。別の試験 Worker から重複応答と異なるビルドIDを送信し、既存 `workerRunner` の拒否と、不一致時にジョブが送信されないことを確認する。

### 検査結果

| 対象 | 結果 |
| --- | --- |
| TypeScript、親子 Production Build、相対アセット、配備用識別情報 | 合格。既存のバンドルサイズ警告あり。 [修正コミットの成果物 Actions](https://github.com/AxsisAxsis0807/AxForge/actions/runs/50587725618) |
| `tests/stage-worker.cjs` | Chromium 156.0.8078.79。JSPI・Asyncify の小型 ONNX、識別応答の一意性、2件目の処理防止、重複応答の拒否、ビルド不一致時の送信拒否に合格。 |
| `tests/iframe-inference.cjs` | Chromium／SwiftShader。同一サイトの別 origin とクロスサイトの両試験に合格。3ステージの順次接続、A の File／JSPI、B の一時 OPFS／Asyncify・JSPI、出力 `8, 11, 14, 17` と状態の一致、メタデータ拒否、予算超過停止、タイムアウト、中断時の解放、既存キャッシュ保持、チェックポイント復元を確認。 |
| `tests/three-stage.cjs`、`tests/three-stage-core.cjs`、`tests/iframe-memory.cjs`、`tests/gpu-governor.cjs` | 合格。C の Sequential Worker、出力・状態、予算、解放、JSPI 障害後の独立 Asyncify Worker、経路切替と模擬 GPU 異常を確認。 |
| `tests/cache-recovery.cjs`、`tests/cache-recovery-ui.cjs`、`tests/iframe-deployment.cjs`、Python の分割グラフ2件 | 合格。Chromium の実 OPFS／Web Locks と試験用データで復旧を検査。固定モデルは再ダウンロードせず、利用者の既存キャッシュは操作していない。 |
| `tests/inference-initialization.cjs` 既定モード | 合格。Chromium で通常推論初期化と診断の既存回帰を確認。 |
| デスクトップ WebKit | Playwright の配布先が HTTP 403。実行できなかった。 |
| `tests/inference-initialization.cjs` SwiftShader 追加モード | 初回は ONNX の意図的な故障注入で `onnx-incompatible` が記録されず失敗。修正前ビルドの全体試験、該当ケースだけの修正前後比較、失敗時に診断内容を出力する修正後の全体再実行はいずれも合格。初回失敗の条件は未特定。製品コード・既存試験の変更による回避はしていない。 |

動的 import だけの最小再現でも、Worker が依存モジュールを読み、その依存が起動ファイルを import する構成を Chromium で実行した。識別応答は1件、評価回数は1、エクスポートの同一性は `true`。

### Pages 配備

配備済みビルドIDは3サイトとも `8ff076b1bcc020fde6e45d9dd02380c8e985b18a`。子2サイトには同じ配備コミット `83f218942aa5d625da2890e037655c46d3cf1c30` を適用し、旧ハッシュ付き資産を保持した。子2件の Pages 配備成功後に親の既存試験用ワークフローを起動し、公開された両子の識別情報、HTML、JS、WASM 配信を照合してから親を更新した。 [子A](https://github.com/axforge-prep/axforge-stage/actions/runs/50588174406) · [子B](https://github.com/axforge-runtime/axforge-stage/actions/runs/50588174670) · [親](https://github.com/AxsisAxsis0807/AxForge/actions/runs/50588244794)

公開 Chromium スモークも合格。3サイトの識別情報と HTML／JS／WASM を公開 URL から照合し、クロスサイトの子2サイト、各 ready 後の次ステージ接続、小型出力 `8, 11, 14, 17` を確認した。Cloud からの直接 HTTP は403のため、公開検証は Actions 上で実施した。 [公開スモーク](https://github.com/AxsisAxsis0807/AxForge/actions/runs/50588332211)

### iPhone 16e の再開位置

1. Safari の通常タブを前面に置いて公開親ページを再読み込みする。既存サイトデータを保持する。推論検証 → 三段階推論実験 → Cross-Site Iframe Backend を開き、接続ログで3ステージと上記ビルドIDを照合する。 [公開親ページ](https://axsisaxsis0807.github.io/AxForge/)
2. `9a. iframe 実行環境を確認` で各 Stage の JSPI、Asyncify と識別照合を記録する。失敗した場合は先に進まず `12. iframe 診断ログをコピー` を使用する。iOS／Safari の版、ステージ番号、最後に到達した工程、時刻、エラー全文を保存する。
3. 環境検査を通過したら `10. iframe 小型三分割テスト`、続けて事前の設定と同じ A／JSPI、1536 MiB、安全余裕256 MiB、Ultra Low Memory で `14. 小型重み供給・分散初期化テスト` を実行する。既存キャッシュと全前提が確認できた場合に限り、手順15の固定短文・1トークンへ進む。キャッシュ不足で止まった場合は不足を記録する。

iPhone Safari の修正効果、実4B出力、物理 RAM 削減、プロセス分離は引き続き未確認。PR #13 は Draft・未マージを維持する。

# AxForge 低メモリ推論最適化 第1回／全3回

開始 `ba139bee0b93080a71a3b78b4d354db1e72a30f6`。Draft PR #13 の先頭と一致。対象は固定 Qwen3.5 4B q4f16 の Stage 3 構造、Output Head の分割、メモリ見積もり、分離前後の構造と出力、および既存機能の回帰。直前の Safari Worker 修正と既存の小型・iframe・OPFS の検証結果を確認した。iPhone 上での再試験は引き続き未確認。

## 分割と構造検証

- `tools/three_stage/split_decoder.py` に `--separate-output-head` を追加。既存の固定 SHA、12/12/8 層の境界と、従来の3分割出力を維持する。追加モードは最終層の後にある logits 専用の連続区間を切り出し、Stage 3 の最大外部初期化子が Head に移って Stage 3 に残らないことを検査する。層境界・型情報・演算の由来を確認できない場合は出力を生成せず停止する。
- 分割の前後で、順番を含む ONNX ノードのバイト列、使用する初期化子のバイト列、opset、元の出力名・dtype・shape を照合する。境界の入力元・出力先を manifest に記録する。元グラフと外部重みは読み替えず、外部データのパス・オフセット・長さを保持する。処理対象はグラフ1ファイルで、重み本体の読取りやコピーは発生しない。
- 既存レシピによる分離前の Stage 3 は594ノード、外部初期化子の参照量883,930,112 B、最大の外部初期化子317,849,600 B。既存の logits は FP16 の `[batch_size, num_logits_to_keep, 248320]`。1トークン分は496,640 B。実グラフ上の分離位置、最終正規化や量子化演算の配置、境界テンソルは未確認。
- 生成した4分割グラフは今回のブラウザー推論に登録していない。既存の A/B/C と OPFS キャッシュを使うコード、モデルのリビジョン・精度設定、1536 MiB の予算と256 MiB の安全余裕は従来のまま。

## メモリ見積もり

| 対象 | 外部重み参照量 | 最大外部初期化子 | 管理対象メモリ |
| --- | ---: | ---: | --- |
| 固定モデル・分離前 Stage 3 | 883,930,112 B | 317,849,600 B | Asyncify 1465.23 MiB、JSPI 1466.23 MiB 以上。重み・初期化スクラッチ・初期 WASM の小計で上限1280 MiBを超過 |
| 固定モデル・分離後 Stage 3／Head | 未確認 | 未確認 | 固定 ONNX の取得が HTTP 403。生成した manifest で確認する |
| 小型比較・分離前 Stage 3 | 128 B | 128 B | Asyncify 20 MiB + 656 B |
| 小型比較・分離後 Stage 3／Head | 0 B／128 B | 0 B／128 B | Asyncify 20 MiB + 256 B／20 MiB + 608 B |

参照量は初期化子ごとの外部長の合計。ファイルの実読取り範囲を確認するため、重複範囲を除いたバイト数も別に出力する。予算計算は参照量、最大初期化子の2倍、初期 WASM 16 MiB、現行のグラフ上限とコピー、保持・入力・出力テンソルを使用する。JSPI の1 MiB ストリーム用スクラッチを加算し、Asyncify には加算しない。manifest には一括128、後半の64分割窓、累計143位置の1トークンを載せる。対象はデコーダーの事前見積もりであり、Embedding、実行時 WASM 増加、GPU ドライバーの物理メモリは未計測。

## 検証と再開位置

- Python ONNX 1.20.1 と ONNX Runtime CPU 1.24.4 の4件に合格。小型グラフの一体型・旧3分割・新4分割で、logits、argmax、KV／Linear State を模した状態の dtype・shape・バイト数・値が2ステップで完全一致し、NaN・Infinity は0件。第1ステップの状態を第2ステップへ渡す。分割をまたぐ状態の所属、外部重み原本、コピー用レシピの再構成、Head に状態出力が混入するケースの拒否も確認した。
- TypeScript、Pages ベースの Production Build、Node の小型 ONNX WASM・メモリ予算・GPU Governor 回帰に合格。既存の Vite バンドルサイズ警告あり。
- Chromium 156.0.8078.79 の既存回帰で、Worker の識別応答と二重実行防止、経路 A のクロスサイト File／JSPI と埋め込み OPFS 拒否、経路 B の JSPI／Asyncify、経路 C の小型 WebGPU、予算超過拒否、停止・解放、OPFS 原本保持・再開・復旧 UI に合格。既存の実行経路を対象とした検査で、分離後の4グラフのブラウザー実行は未検証。
- 次回は固定 SHA に一致する ONNX グラフを用意し、次のコマンドで境界、参照量、重複除外後の範囲、予算を取得する。実グラフで境界の型情報が不足する場合は固定モデルから型を裏付けてから再実行する。実重みでの logits・生成 ID・KV／Linear State 比較と、iPhone Safari の物理 RAM は未検証。

```sh
python tools/three_stage/split_decoder.py decoder.onnx split-with-head --separate-output-head
```

# AxForge 低メモリ推論最適化 第2回／全3回

開始 `ce2bbe3705d8283368808afed889aa25fc0596f4`。Draft PR #13 の先頭を確認。第1回の Python 分離ツールと既存のキャッシュ、Worker、予算、状態転送の実装を照合した。

## 実装と安全条件

- 親ページの OPFS から固定 ONNX のグラフを読み、SHA-256 を既存レシピと照合する。Stage 3 の最終層直後の logits 専用区間を Output Head とし、元のノード列、境界の dtype・shape、初期化子のバイト列、全モデル出力、重み参照範囲を検査する。最大外部初期化子が Head に移ったことも確認する。境界の型情報が得られない場合や構造が異なる場合は理由を記録して中断する。元のキャッシュには書き込まない。外部重みの整合性確認では既存の公式ハッシュがあるファイルを読み取る。
- 推論は Embedding → Stage 1 → Stage 2 → Stage 3 → Output Head。A/B は Stage 3 の既存 iframe を Head でも再利用する。実行側も元の固定グラフから分離結果を導き、照合したダイジェストのグラフだけを受理する。C は固定キャッシュを読み取り専用で使う。認証後の A/B は既存の File 参照または一時 OPFS の経路を使う。新規 iframe・サイトは不要。
- 各工程の Worker はスコープ内で Tensor、外部重みハンドル、ORT セッション、GPUDevice を解放し、親は Worker 終了要求と、A/B では一時保存・参照の解放応答を待つ。使用済み入力の参照を解除し、後続工程が読む中間テンソルと KV／Linear State を保持する。Head の完了と出力の検証後に状態を確定する。中断・失敗では未確定状態を返さない。Chunked Prefill も各窓で同じ順序を使う。物理メモリの回収は未計測。
- 実4B の予算には1536 MiBの上限と256 MiBの安全余裕を適用する。外部初期化子参照量と重複を除いた読取り範囲を分けて計算し、同時に存在する重み、最大初期化子の2倍のスクラッチ、WASM、CPU テンソル、グラフ、コピーを見積もる。従来の JSPI 用1 MiBと Asyncify の見積もりを維持。事前見積もりには親の連続状態と境界テンソルの保守的な保持量を含める。実行時は最後の使用箇所、移譲、受信クローンの別を扱い、工程ごとの Worker と転送スクラッチを全工程にわたって加算しない。
- 固定 ORT Web のソースで `preferredOutputLocation`、`Tensor.fromGpuBuffer` と I/O Binding の呼び出しを確認。同一 Worker・同一 GPUDevice で GPU 入力や出力を使い続ける場合に候補となる。今回は各工程終了後にデバイスを破棄し、次工程は別 Worker で起動する。CPU バッファを移譲し、GPUBuffer の共有や複数セッションの同時保持は導入していない。 [ORT WebGPU I/O Binding](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html#io-binding)

## 比較と実機診断

推論検証 → 三段階推論実験 → **Output Head 分離とメモリ予算を確認**。親ページのキャッシュ上で GPU セッションを開始せずに確認できる。コピー用診断にも境界、構造照合、分離前後の参照重み、重複除外後の容量、最大初期化子、JSPI／Asyncify・一括／64分割の工程別ピークと予算残量が残る。キャッシュの欠損時は失敗理由を保存する。

| 対象 | 分離前 | 分離後 |
| --- | --- | --- |
| 固定モデル Stage 3 | 外部参照883,930,112 B、最大初期化子317,849,600 B。重み・スクラッチ・初期 WASM の小計は Asyncify 1465.23 MiB、JSPI 1466.23 MiB | 実モデルのキャッシュをこの環境で確認できないため未計測 |
| Python／TypeScript 共通の小型モデル | Stage 3 の外部参照144 B、最大初期化子128 B | Stage 3 は16 B／最大16 B、Head は128 B／最大128 B |

## 検証と残範囲

- TypeScript と Python で生成した小型モデルの分割について、ノード、初期化子、入力・出力の Protobuf、境界メタデータ、外部参照長を照合した。固定版 ORT Web WASM の一体型・旧3分割・新4分割で、2ステップの logits、argmax、模擬 KV／Linear State の dtype・shape・値が同じ。NaN・Infinity を検査し、Head 中断時に結果が確定しないことを確認した。既存の一括／64／128／256 Prefill 比較、Python 4件、予算・GPU・状態継続の Node 回帰を実施した。
- Chromium 156／SwiftShader の JSPI・Asyncify で、小型モデルの一体型・旧3分割・新4分割の結果が一致し、次の Worker 起動前に ORT セッションの解放と Worker 終了要求を確認した。キャッシュ欠損時はモデル取得・推論なしで失敗ログを保存し、iframe 実行側では未照合グラフと改変元グラフをセッション作成前に拒否した。
- 既存 Chromium 回帰は A のクロスサイト File／JSPI、B の一時 OPFS／Asyncify・JSPI、C の Sequential、Worker 二重実行防止、iframe 通信、予算超過拒否、停止・解放、キャッシュ保持・範囲再開・復旧 UI に合格。実機固有の経路は未検証。
- TypeScript、親子 Production Build、同一ビルド識別子と子の相対資産パス照合に合格。既存の Vite バンドルサイズ警告あり。
- 再開は実機で診断操作を実行し、ログに分離境界と各工程の残り予算が揃うことを確認するところから。固定実4B ONNX の分離成立、実4B の1280 MiB以内、分離前後の実重み出力比較、iPhone Safari、物理 RAM、実4B の A/B/C での一連の実行は未確認。現時点は実モデルを合格扱いしない。

# AxForge 低メモリ推論最適化 第3回／全3回

開始 `df4bd483a274a2d12740c275097221c2cc94afc3`。PR #13 の Draft・未マージと先頭を照合。前回の構造分離・推論・診断、固定モデルと既存キャッシュの条件を再確認した。

| 周 | 監査結果 |
| --- | --- |
| 1 · ONNX 分離 | 固定 SHA、最終層の後の logits 専用区間、元ノード列、実行側の再照合を追跡。小型では Python 版と一致。実4Bの境界は未確認。 |
| 2 · 重み・演算・境界 | 初期化子とノードの保存、元の全出力集合、外部範囲上限、dtype・shape の検査を確認。Stage 3 最大初期化子を Head に移せない場合は拒否。 |
| 3 · メモリ | 想定最大コンテキストの診断結果が未合格でもボタンから実行できる欠落を修正。UI は現セッションの合格を必須とし、実行側でも固定予算で一括・64分割を再検査する。経路別の個別予算検査とスクラッチ2倍は維持。 |
| 4 · 排他 | 親の Web Locks、工程予算の排他、iframe の取引IDと次工程前の解放応答、C の直列 await を確認。 |
| 5 · 解放 | Tensor とセッションの解放、GPUDevice の破棄、Worker 終了要求、一時 OPFS の削除の順序を確認。物理回収は未確認。 |
| 6 · 状態確定 | Head 後に全出力の形状・有限値を確認し、継続状態を確定する。小型の2ステップで全体グラフと一致。 |
| 7 · 停止・失敗 | Abort 後に部分結果を返さないこと、後続工程の停止と一時 OPFS の解放、古い応答の排除を確認。 |
| 8 · Worker 一意性 | 起動チャンクの逆参照ビルド検査、識別応答の重複拒否、別ビルドへの送信拒否、1 Worker 1処理を確認。 |
| 9 · A/B/C と Prefill | 小型の JSPI・Asyncify、既存の A/B/C、分割窓の位置と継続状態を検証。実モデルの比較は未確認。 |
| 10 · OPFS・配備 | 診断はキャッシュを読み取る。配備時は子の旧アセットを残し、親の更新フローに現行配備のハッシュ付きファイルを引き継ぐ検査を追加。既存の HTTPS オリジンを使用。 |

実機手順では最初に「Output Head 分離とメモリ予算を確認」を実行する。A／JSPI、Ultra Low Memory、1536 MiB／256 MiB、固定 Qwen3.5 4B q4f16。番号と表示名を含む実機手順は [iPhone 16e Safari の実機操作](docs/iphone-iframe-trial.md#iphone-16e-safari-の実機操作)。iPhone 側の OPFS、実4Bの構造・1280 MiB上限、実4B出力、物理 RAM と GPU 回収は未確認。

ローカル検証は TypeScript、親子 Production Build と識別子・相対パス照合、Python／ORT WASM の分割比較、Chromium JSPI・Asyncify の小型分離比較、予算拒否、Worker 解放、固定グラフ不一致の拒否、キャッシュ欠損時に推論・ダウンロードを始めないことを確認。親アセット引き継ぎは、旧ハッシュを追加し現行ファイルを上書きしないことと、旧成果物の識別子が公開中の親と異なる場合に停止することを模擬アーカイブで確認。

配備対象は [親](https://axsisaxsis0807.github.io/AxForge/)、[準備側](https://axforge-prep.github.io/axforge-stage/)、[実行側](https://axforge-runtime.github.io/axforge-stage/)。子2先を先に更新し、親のワークフローが公開中の子の同一ビルド・通信プロトコル・資産を照合してから親を更新する。デプロイ結果は配備用ソースコミットと区別して追記する。

### 配備記録

- 公開ビルド ID `77119750313de1dfa0655608ebe5a0f8df676812`、プロトコル `3`。子2先は同じ配備コミット `2363f3046f046980dfd39ddd28401dbbe3d2e465`。旧アセットは削除せず、新しいハッシュ付きファイルと入口・識別情報を反映した。 [候補成果物](https://github.com/AxsisAxsis0807/AxForge/actions/runs/50619248561) · [準備側の配備](https://github.com/axforge-prep/axforge-stage/actions/runs/50619372918) · [実行側の配備](https://github.com/axforge-runtime/axforge-stage/actions/runs/50619377314)
- 両子の配備完了後、親のビルドで公開子の ID／プロトコル、HTML・JS・WASM を照合。直前の親成果物（Run `50588244794`）が公開中の親と一致することを検査し、旧ハッシュ付きファイルを保持して親を更新した。 [親の配備と公開確認](https://github.com/AxsisAxsis0807/AxForge/actions/runs/50619468272)
- 公開スモーク `verify-trial`（Job `156193916416`）は合格。公開3サイトの同一ビルド ID／プロトコルと HTML・JS・WASM、iframe の順次接続、環境プローブ、小型の一体型・旧3分割・新4分割の JSPI／Asyncify 出力・状態、キャッシュ欠損時の Head 診断の失敗記録と取得なしの停止、A の予算超過拒否と小型完走、停止後の iframe 解放と試験用 OPFS ファイル保持を確認した。 [公開検査](https://github.com/AxsisAxsis0807/AxForge/actions/runs/50619468272/job/156193916416)
- ローカルの再実行では Worker、Sequential、iframe（同一サイトの別 origin／クロスサイト）、OPFS 復旧・復旧 UI、Node の分離・Prefill・予算・GPU の各試験の終了コードがすべて 0。Python 4件も合格。iPhone の既存キャッシュを使った正常系の Head 診断と実4Bの段階試験は未確認。

## 推論基盤最適化 Phase 1-1/3

修正前は Draft PR #13 の `d12d8acd6a8417fc7c5827ecfe01f56169f724c9`。作業ブランチは `feat/cross-site-iframe-inference`。実装は `d2eea33196772a6f1fee2ec2f13752357474149b`、Sequential の回帰テスト更新は `ba557e9a69c6938e732ab2d90712c06c4744af38`、iframe ログ保持の調整は `38032ea3d95de52e4f58367629676390666738f6`。

### 実機報告と修正前後

依頼に記載された iPhone の実機ログでは、実4Bの1トークン計算後、後続の Stage 3 で141 B の小型 ONNX セッションを作成する際に `RangeError: Out of memory` が発生した。元のログファイルは作業環境に見当たらなかった。修正前 HEAD で小型グラフの Base64 をデコードし、141 B を確認した。呼び出し順とサイズは実機報告の失敗工程と一致する。物理 RAM の残留、リーク、OOM の原因は未確認。

| 対象 | 修正前 → 修正後 |
| --- | --- |
| 実4B A/B | iframe の `realStage` → `workerRunner` → `stage.worker` → `stageWorkerJob` → `initializeOrt`。JSPI は毎回141 B の小型モデルを実行・解放してから実モデルを作成 → ステージの環境診断で小型 ONNX と外部重みを確認し、親が接続中の全ステージで診断の識別情報を照合する。子と実行 Worker でも照合し、実行 Worker は固定の ORT モジュールを読み込み、最初の実モデルセッションで自身の WASM と WebGPU を初期化する。 |
| 実4B C | 親の Sequential も同じ実行 Worker で JSPI の小型セッションを先行作成 → 手順4の分割前後の WebGPU 比較に独立した WASM 小型診断を加え、成功結果を画面内に保持する。実行直前に親と Worker で照合し、実モデルの初回セッションで自身の WASM を初期化する。 |
| 診断結果の有効範囲 | Worker の成果物を照合、診断合格は主に選択中の設定で管理 → 成果物のビルド・通信プロトコル・固定モデルリビジョン・グラフ識別情報・経路に加え、ORT 版、選択バックエンド、実行 origin の一致を必須化。リロードや iframe 再接続後は再診断する。別 Worker の診断結果は互換性の確認に使用し、各実行 Worker の準備完了は自身のセッション生成で記録する。 |
| Worker 内状態 | 初期化 Promise を保存 → 未初期化、構成中、構成済み、セッション作成中・準備完了、失敗、使用終了を区別。構成中の同一要求のみ Promise を共有し、異なる構成を拒否する。失敗を状態に保持し、同じ拒否済み Promise を再利用しない。失敗・停止・タイムアウトでは Runner が Worker を終了し、次の操作は新しい Worker で行う。 |
| 計測 | ORT の共通セッション境界や Worker の終了要求を記録 → ORT モジュール読み込み、観測した WASM インスタンス化の試行と成功、小型ランタイム診断・比較用フィクスチャ・実モデルそれぞれのセッション生成、初期化時間、観測できる WASM 容量、失敗工程、起動元ごとのステージ Worker 生成・終了要求を個別に記録。WASM 容量は `WebAssembly.Memory` の観測値。iframe の詳細計測は Worker ごとの最新の累積値を保持し、経路や解放の履歴を残す。物理 RAM 回収は未確認。 |

Qwen3.5 4B q4f16、固定リビジョン `bb072268d0912bdc5cf4f41c8c6f53a03fd68624`、既存 OPFS キャッシュと固定グラフ検証、Output Head 分離、1536 MiB と安全余裕256 MiBを維持した。既存の JSPI、Asyncify、小型 ONNX、外部重み、WebGPU の診断を維持した。対応範囲は Phase 1-1/3。

実モデル実行 Worker あたりの小型セッションは JSPI が1回から0回、Asyncify は0回。実モデルセッションは両方とも1回作成する。Worker の終了後に次の Worker を起動する既存の順序を保つため、ORT モジュールの読み込みとローカル WASM 初期化は実行 Worker ごとに必要となる。

### 検証記録

| 検証 | 結果 |
| --- | --- |
| 型検査、親ビルド、可搬ステージビルド、成果物照合、`iframe-deployment.cjs` | 合格。親・子を実装コミットのビルド ID で照合。既存のチャンクサイズ警告あり。 |
| Chromium 156 / SwiftShader `stage-worker.cjs`、`three-stage.cjs` | 合格。JSPI と Asyncify の明示診断と小型 WebGPU、旧三分割と Head 分離後の出力・状態一致を確認。小型モデルを使った実行用の初回セッションでは、小型プローブ0回、モデルセッション1回、観測 WASM 初期化1回。診断欠落とビルド・ORT 版・実行 origin・バックエンド不一致を拒否。同じ構成要求の共有、異なる構成の拒否、WASM 確保失敗を注入した Worker の再利用拒否、新規 Worker の再試行、停止時の排他解放を確認。Sequential の比較結果は `[8, 11, 14, 17]`。 |
| Node `three-stage-core.cjs`、`iframe-memory.cjs`、`gpu-governor.cjs` | 合格。小型 WASM 分割・状態と FP16、模擬継続状態、予算・安全余裕、外部重み範囲・ACK、GPU 超過拒否と解放。 |
| `cache-recovery.cjs`、`cache-recovery-ui.cjs` | 合格。Chromium の OPFS／Web Locks、模擬 HTTP、再開、固定キャッシュ保持、復旧 UI。 |
| Python `unittest discover -s tools/three_stage -p 'test_*.py'` | ピン留め依存で4件合格。 |
| 通常推論 `inference-initialization.cjs` | Chromium 156 と SwiftShader で合格。通常の初期化と小型診断セッションを確認。 |
| 経路 A のクロスサイト iframe 小型検証 | Chromium がクロスサイトと判定した構成で合格。埋め込み OPFS が拒否された状態で File 供給、JSPI の各ステージの Blob 範囲要求と読込実績、出力・状態一致、異常要求拒否と停止後の解放、既存ファイル保持を確認。 |
| 経路 B のローカル iframe 小型検証 | 同一サイト内の別 origin で Asyncify／JSPI とも合格。境界を分けた準備・実行、範囲と ACK、32 MiB の小型予算での出力一致、超過拒否、転送中断での一時 OPFS 削除と既存キャッシュ保持、切断後の再接続を確認。Chromium の真のクロスサイト構成では埋め込み OPFS が拒否され、B の開始を保留することを確認。 |

### 未確認事項と再開位置

iPhone Safari での A/B/C の実4B、端末固有の WASM 容量とピーク、物理 RAM 回収、Stage 3 の OOM 再発有無を未確認とする。公開配置での今回のスモークは未実施。実機で使った設定のビルド ID と ORT 版を確認し、既存 OPFS を保持して環境診断と小型比較を実施する。1536 MiB／256 MiB で実4Bの1トークン試験に進み、続く試験で Stage 3 の小型セッション数、実モデルセッション数、WASM 容量、失敗工程を比較する。結果は経路別に保存する。

## 推論基盤最適化 Phase 1-2/3

指定開始 `b8452b67e77d95e56fab232859055f3e9155f3a0` は Draft PR #13 の最新 HEAD と一致。ローカルの `d12d8ac` から fast-forward し、Phase 1-1 の ORT 診断と実セッションの分離を起点とした。

### 処理と採用理由

- 従来の Tokenizer／デコード Worker は `stageWorkerJob.ts` → `ortRuntime.initializeOrt(false)` → `engine.loadTokenizer` → Transformers.js の `AutoTokenizer` を実行する。Transformers.js のブラウザー成果物の `onnxruntime-web/webgpu` import は Vite が `ortRuntime.ts` に解決する。ORT の JS モジュールの読み込み・構成は発生するが、この経路では ONNX セッションを作らない。通常のモデル初期化や今回の実4B経路には従来の構成を使う。
- 比較専用の独立 Worker は `@huggingface/tokenizers` 0.2.0（Apache-2.0）と `@huggingface/jinja` 0.5.10（MIT）を使用。固定 Transformers.js 4.3.2 のブラウザー成果物に組み込まれた両パッケージと同じ版を固定した。両パッケージはランタイム依存を追加せず、Vite の成果物検査が独立 Worker の静的・動的 import から Transformers.js・ORT・WASM へ到達する構成を拒否する。既存 Transformers.js の入口を流用するとモノリシックな SDK と ORT アダプターを引き込むため、専用経路では直接使用しない。
- 固定リビジョンの OPFS マニフェストと元ファイルの容量・公式ダイジェストを照合する。比較側は設定と Tokenizer 本体を各1回 JSON として読み、設定に埋め込みテンプレートがなければ認証済みの `chat_template.jinja` を読む。ダイジェスト確認の走査は別に最大1 MiBずつ行う。ファイルの論理容量と文字列変換、ダイジェスト用スクラッチを既存 Governor で検査する。Worker は比較1回で終了し、ファイルの更新・削除やネットワーク取得を行わない。
- 「Tokenizer の互換性を比較」で独立版と従来版を別 Worker で順に実行する。日本語、英語、混在言語、絵文字、改行・空白、特殊文字、コード、空入力、特殊トークン、上限付近を含む12ケースで、テンプレート文字列、Token ID列、入力長の可否、特殊トークンを省いたデコード結果を比較する。テンプレートでは `add_generation_prompt: true` と `enable_thinking: false`、エンコードでは `add_special_tokens: false` を使用する。独立版を実推論には接続していない。

### 計測結果と検証

Chromium の Production Build と合成 OPFS Tokenizer で12ケースが完全一致。115トークンが許可され、131・147トークンが拒否された。固定モデルと同一の精度や速度を示す計測ではない。

| 計測 | 従来経路 | 独立比較 Worker |
| --- | ---: | ---: |
| ORT JS モジュール読み込み回数 | 1 | 0 |
| ORT JS 読み込み時間 | 95.1 ms | 0 ms |
| WASM インスタンス化の観測回数 | 0 | 0 |
| WASM 容量 | 未観測 | WASM 非依存 |
| Tokenizer 初期化（ライブラリ import 後） | 10.3 ms | 26.2 ms（ファイルダイジェスト照合込み） |
| ケースごとのエンコード | 0〜1.5 ms | 0〜0.6 ms |
| ケースごとのデコード | 0〜0.2 ms | 0〜0.2 ms |
| Production Build の未圧縮 JS | Tokenizer を含む `engine` チャンク単体427,776 B、ORT JS 別 | 推移依存を含む3チャンク99,894 B |

合成キャッシュは657 B。これと1 MiBのダイジェスト用予約は論理量で、JS ヒープ確保量や物理 RAM は未計測。両比較 Worker の WASM 取得は0件。新 Worker に GPUDevice 作成経路はない。配布全体には従来用の ORT と WASM が残る。

固定配布元の `tokenizer.json`、`tokenizer_config.json`、`chat_template.jinja` の取得はすべて HTTP 403。固定モデルでの完全互換性、iPhone の実測時間・RAM・OOM は未確認。実機または固定キャッシュを保持するブラウザーで比較ログを取得し、固定モデルで一致を確認するまでは本番で独立版を有効にしない。固定モデル・リビジョン・Output Head・1536 MiB／256 MiB は維持。

実装コミット `c95cff72d16d8f84a7f69ed78806b5a004d8418d`。TypeScript、親子 Production Build、同一ビルド識別子、ライブラリ版の重複排除、JSPI／Asyncify の Phase 1-1 初期化分離、経路 A のクロスサイト File 供給、経路 B の一時 OPFS、経路 C の Sequential、小型分割推論と Prefill、予算と GPU Governor、Worker 停止・再実行、OPFS 範囲再開・原本保持・復旧 UI の回帰を確認。合成 Tokenizer の初回試験ではフィクスチャに `decoder: null` 等の必須フィールドがなく失敗し、フィクスチャ修正後に独立・従来の両経路と12ケースが合格した。


## iPhone 16e preset (2026-12-22)
- Preset settings, budget/runtime persistence, mandatory Output Head check and automatic device preparation implemented; real 4B consent remains manual.
- Clear preset request on backend switch (dc1fb3f) to prevent unintended replay on remount.
- Prior CI at 6322ba6 succeeded (51011146438). Final revision CI and iPhone real-device validation pending.
- Deferred under 80% policy: persistence of custom URLs and lifecycle profile, minor UI improvements. No model or precision change.

## 2026-12-22 · PR #13 マージ後の公開復旧

- 対象ソースと公開ビルド ID はともに `38869ca6d01bd7068466541b626e227ad037cf57`。通信プロトコルは `3`。マージ時の親配備は成功していたが、子との照合と公開スモークが試験ブランチに限定され、`main` ではスキップされていた。復旧前の子2リポジトリの配備コミット `62c991e573215207d5188a54ad39b078b8793a57` のマニフェストは別ビルド `bb5a26b703d9b0be01ca896fd3f97383ea6e2c5a` を示していた。 [マージ時の Actions](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51011947352)
- 同じ Actions 実行から親用・子用の成果物を取得し、識別情報が一致することを確認した。子2サイトには同一コミット `0f92bc7ced88b087f592d532a55a425cb1202abe` で配備し、既存ハッシュ付き資産を保持した。親は直前に公開された成果物を照合し、ハッシュ付き資産48パスを引き継いで再公開した。 [成果物生成](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51013077989) · [Stage 1・3 配備](https://github.com/axforge-prep/axforge-stage/actions/runs/51013538185) · [Stage 2 配備](https://github.com/axforge-runtime/axforge-stage/actions/runs/51013540218) · [親の配備](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51013777238)
- 公開URLのマニフェスト、HTML・JS・WASM を照合し、Chromium で親・Stage 1〜3・実行 Worker が上記 ID とプロトコルで稼働することを確認した。JSPI／Asyncify の小型分割比較、予算超過時の拒否、停止・解放、テスト用 OPFS ファイルの保持も合格した。 [親](https://axsisaxsis0807.github.io/AxForge/) · [Stage 1・3](https://axforge-prep.github.io/axforge-stage/iframe-stage.html) · [Stage 2](https://axforge-runtime.github.io/axforge-stage/iframe-stage.html) · [公開検証ログ](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51013777238/job/157497079254)
- 公開先のオリジンを維持し、OPFS の削除や移行は実行していない。プリセット、安全条件、実行コードは配備対象コミットのまま使用した。利用者端末にある実4Bキャッシュの再読込は未検証。
- 再発防止として親単独の push 時自動配備を廃止した。`main` の手動配備で候補 Actions 実行を指定し、同一実行の親子成果物、公開中の子2サイト、直前の親成果物を照合してから親を公開する。配備後の公開スモークも同じ実行で行う。 [公開手順](docs/iphone-iframe-trial.md#既存3サイトの更新順序)


## GPU Queue Drain 検証候補 (2026-12-22)

- 修正前 blob: `ad9f45b36e8e79fdea63aab55d3577e4e9a54c07` (`stageWorkerJob.ts`)。
- 修正コミット: `88f16fce31ea636a31c92c62933880723493f771`。GPUDevice finalizer で投入済み queue work の完了を最大10秒待機し、失敗時も destroy を実行する。失敗は ResourceScope に伝播する。
- 物理 RAM 回収は未確認。モデル、精度、OPFS、予算、JSPI policy は変更なし。
- CI・iPhone 実機・回帰監査は未実施。次工程は同一条件での1-token比較と解放ログ確認。マージ保留。

## 第1工程 · GPU Queue Drain 監査 (2026-12-22)

- 監査開始点は `fix/gpu-queue-drain` の `c969bac9f27427bfbb0365bef85c5d30407bcc7a`。既存 Drain は `88f16fce31ea636a31c92c62933880723493f771`、今回の実装とテストは `84db3ccaa1b20b80af0fcc2b120a3d987dfad403`。第1工程の差分を `main` 宛てのドラフトに集約した。 [PR #15](https://github.com/AxsisAxsis0807/AxForge/pull/15)
- キュー完了と GPU デバイス喪失を並行監視し、同時に通知された喪失や、観測済み GPU 障害も Drain 失敗として扱う。タイムアウトは10秒。Drain の成功・失敗にかかわらずデバイス破棄を要求し、結果を別イベントに記録する。推論や初期化がすでに失敗している場合は元のエラーを返し、解放エラーの詳細は Memory Sweeper の診断に残す。推論成功後の解放失敗は Worker の失敗として返す。
- 固定 Qwen3.5 4B q4f16 のリビジョン・精度設定、OPFS のパス・読み取り方式・キャッシュ回復処理、1536 MiB の予算・256 MiB の安全余裕をコード差分で照合した。iPhone のメモリ予算は実測待ち。
- Node.js 24.22.3 で Drain の模擬テスト7件、GPU Governor、three-stage-core、iframe-memory、iframe-deployment が合格。TypeScript と親子の Production Build は成功。同一ビルド ID と親オリジンを CI 設定に合わせて指定した再実行で親子成果物の照合も合格。
- Chromium 156 / SwiftShader では JSPI・Asyncify の小型分割 ONNX の出力が未分割グラフと一致。セッション解放、Drain 開始・完了、デバイス破棄要求、Worker 終了要求の順序を各実行で照合した。成果物の識別と不一致の拒否、初期化失敗後の別 Worker での再試行、Head の事前検査も合格。
- Deep Research の原文は対象ブランチと接続済み Drive の AxForge 検索から確認できなかった。上記の判断はブランチ内の検証候補記録、実装差分、実行したテストに基づく。iPhone での固定モデル1トークン比較、実機 GPU・物理 RAM の回収と予算内動作、利用者の既存実4B OPFS キャッシュの再利用は未確認。Drain 完了とデバイス破棄要求は物理解放の確認に含めない。
- 強制停止・ページ離脱時は既存どおり親が Worker を終了するため Drain 完了を保証しない。通常解放とは別の停止経路であり、80%方針により停止プロトコルの変更と軽微な性能調整は延期する。実機では同一設定・既存 OPFS キャッシュで修正前後の1トークン出力と解放ログを比較し、物理メモリを計測する。
- 既存の `three-stage.cjs`、`inference-initialization.cjs`、`cache-recovery.cjs`、`cache-recovery-ui.cjs` と合成 Tokenizer 比較12ケースが Chromium で合格。OPFS の範囲再開、キャンセル時の既存ファイル保持、復旧 UI を合成データで検証した。
- iframe 回帰テストの旧設定では、小型テストの総予算を既定の安全余裕より小さくしていたため実行ボタンが無効になった。テスト入力を「256 MiB＋従来の使用可能量」に変更した。実装側の予算設定は同一。テスト修正コミット `8770f6c5cf6f3f89273a646a68e390b671164ad9`。
- 未修正のテスト入力による開始ボタンの無効化は、監査開始点 `c969bac9f27427bfbb0365bef85c5d30407bcc7a` でも再現した。既定経路 A／JSPI とテストの前提 B／Asyncify の差も確認し、テストが経路とランタイムを明示するようにした。テスト修正コミット `2d937189efe802826da12955dfa48d36a04fc4ad`。
- 修正後の `iframe-inference.cjs` は同一サイト・別サイトの両モードで終了コード0。同一サイトで B／Asyncify・JSPI の出力一致、予算拒否、一時 OPFS の片付け、転送中断、既存ファイル保持、接続タイムアウト後の再実行を確認。別サイトで埋め込み OPFS 拒否下の A／JSPI File 供給、出力・状態一致、不正メタデータの拒否、既存ファイル保持を確認。いずれも Chromium／SwiftShader と小型合成データによる結果。
- 検証は Cloud のローカル実行。GitHub Actions の実行結果と iPhone 実機結果は未確認のため、PR はドラフト。

## AxForge 統合修正・実用化計画への引き継ぎ

本統合修正計画を正式な開発計画とし、旧計画の指示による追加作業は停止した。既存 PR、ブランチ、コミット、実装と検証記録を保持する。確認した `main` は `1baf0a69ba28f337a8aff289ec1be6e3ee463654`。PR #15 は未マージの Draft で、引き継ぎ時点の HEAD は `71b58f704c345147fe34c4dee2825c0fd3916280`。今回の作業ブランチ `fix/iframe-inference-monitoring` は PR #15 の HEAD を起点とし、そのブランチをベースに Draft PR を提出する。 [PR #15](https://github.com/AxsisAxsis0807/AxForge/pull/15)

- Draft PR #14（`26e6075fd46c0a22a9e35c93bf6a82e05d1d1d82`）には中断チェックポイント保持・出力順と、Ultra Low Memory の実4Bでのステージ間500 ms 待機がある。第5工程の障害再調査と診断に引き継ぐ。4トークン成功・8トークン中の Safari タブクラッシュは既存の端末報告で、物理メモリ回収とクラッシュ原因は未確認。今回と `iframeBackend.ts` に接点があるため、統合時に診断の退行と待機条件を再照合する。 [PR #14](https://github.com/AxsisAxsis0807/AxForge/pull/14)
- Draft PR #16（`fa6a4f8072195ae5f7df96f16f9983162d16f1bd`）は CPU 出力転送の第2工程候補。小型 Chromium／SwiftShader では JSPI・Asyncify とも64 Bの出力が一致し、追加コピーが64 Bから0 Bになったと記録されている。承認後に PR #15 の Worker 解放差分との整合と、固定実4Bでの互換性・計測を確認する。 [PR #16](https://github.com/AxsisAxsis0807/AxForge/pull/16)

| 工程 | 引き継ぎと再開位置 |
| --- | --- |
| 1 推論監視・解放 | PR #15 の GPU Queue Drain とテストを引き継ぎ、ハートビートと異常終了経路の差分を追加。第1工程の実装・回帰結果を以下に記録する。 |
| 2 メモリ管理 | 既存 ResourceScope と GPU 診断を維持。出力回収後の Tensor 寿命、コピー、固定 ORT のキャッシュ設定、BindGroup 累積の検証を引き継ぐ。 |
| 3 推論構造 | 既存の子2サイトと Output Head 分離を基準とする。子C、Retained Stages の常駐予算評価、実4Bでの JSPI／Asyncify 比較は承認後に再開する。 |
| 4 初期化 | 旧 Phase 1-1 の実行時小型セッション分離と Phase 1-2 の比較専用 Tokenizer を引き継ぐ。固定モデルの Tokenizer 一致、初期化と重複確保の再監査は未完了。 |
| 5 実用化 | プリセット、公開復旧、小型試験の記録を保持。iPhone Safari で1トークン10回から64トークン、通常チャット、4構成比較の順で検証する。 |

### 第1工程の実装と監査

- 第1工程の変更を Draft PR #17 に提出した。ベースは PR #15 の `fix/gpu-queue-drain`。第1工程のレビューと iPhone Safari の実機検証が残る。第2工程以降は承認待ち。 [PR #17](https://github.com/AxsisAxsis0807/AxForge/pull/17)
- 修正前 `71b58f704c345147fe34c4dee2825c0fd3916280`、今回の実装・テスト `2b3a6000a7d4c76a7ea4e775aa1989b665375cd1`。
- **1-1 ハートビート。** `iframeBackend.ts` では3秒間隔の待機監視が接続初期化、環境検査、推論・重み準備と並行し、ping の期限超過で全ステージを切断するコード経路を確認した。処理開始時に全ステージの待機監視と送信済み ping を解除し、終了時に再開する。遅い pong は request ID と run ID の照合で無視する。待機 ping の延期、待機中の失敗、処理期限超過を別イベントにした。iPhone の実際の失敗原因がこの経路だったかは未確認。
- **1-2 GPU Queue Drain。** PR #15 の実装を再利用。ResourceScope の逆順で Tensor、ORT セッション、GPUDevice を解放する。GPUDevice は `GPUQueue.onSubmittedWorkDone()` を最大10秒待ち、デバイス喪失・期限超過・観測済み GPU 障害を失敗として記録する。失敗時もデバイス破棄を要求し、推論エラーを保持する。強制終了・ページ離脱時は Worker を終了するため Drain 完了は未保証。物理 RAM／GPU メモリの回収は未測定。
- **1-3 終了経路。** `iframeBackend.ts`、`realStage.ts`、`stagedInference.ts` で停止と実行の解放待ちを共有し、旧接続の処理が再接続後の状態を上書きできないようにした。経路 B で転送停止と Writer 初期化が競合する際に Writer／ロックを二重解放する経路と、seal 後に終了済み Writer を再終了する経路を修正した。解放エラーを別に記録し、先に発生した推論・転送エラーを保持する。各操作の期限、Worker エラーと応答復号エラー、GPU 喪失の既存監視を確認した。
- 5周の監査では、①タイマーと MessagePort の応答照合、② Tensor → ORT セッション → GPUDevice の解放順と Drain 異常、③正常終了・停止・タイムアウト・推論失敗・Worker 異常時の所有権、④固定モデル・予算・OPFS・既存構成の差分、⑤テストの正常系・異常系と実機で残る検証を個別に照合した。固定 Qwen3.5 4B q4f16、1536 MiB／256 MiB、3つの既存 LifecycleProfile、2子サイト、Output Head、モデルキャッシュ用 OPFS に仕様変更なし。

### 第1工程の回帰結果

| 環境・検査 | 結果 |
| --- | --- |
| Node 24.22.3、`npm run typecheck`、親と可搬子の `npm run build`、`tools/iframe/check-artifacts.mjs` | 合格。配備設定の親子成果物は実装コミットを同じビルド ID として照合。既存のチャンクサイズ警告あり。 |
| Node `three-stage-core.cjs`、`iframe-memory.cjs`、`gpu-governor.cjs`、`iframe-deployment.cjs`、`gpu-queue-drain.cjs` | 合格。Drain の模擬7件で完了、タイムアウト、キュー拒否、デバイス喪失、観測済み GPU 障害、同期例外、破棄例外を確認。 |
| Chromium 156／SwiftShader `iframe-inference.cjs` の同一サイト・別サイト両モード | 合格。既存の小型出力一致、Worker 異常と停止、再接続、転送中停止時の一時 OPFS 削除と既存ファイル保持を確認。追加の時計制御試験では、送信済み ping の元の期限を超えても処理を継続し、遅い pong を無視し、完了後に全ステージの ping を再開した。待機時の古い run ID と、処理時の応答なしは別々の期限で切断した。 |
| Chromium 156／SwiftShader `three-stage.cjs` | 合格。小型 JSPI／Asyncify、予算拒否、Worker 終了・診断ロック解放を確認。 |
| Chromium 156／SwiftShader `stage-worker.cjs` | 合格。開発サーバーのページ再読み込みで初回比較が中断されたため再実行。Worker 識別、初期化失敗後の再試行、JSPI／Asyncify の Head 分離出力、セッション解放 → Drain → GPUDevice 破棄要求 → Worker 終了の順序を確認。 |
| Chromium 156 `cache-recovery.cjs`、`cache-recovery-ui.cjs` | 合格。合成 OPFS でキャッシュ保持、中断・再開、範囲取得、検証、復旧 UI を確認。 |
| PR #15 の GitHub Actions | HEAD のチェック一覧は空。PR の記載と、このブランチでの再実行結果を区別した。 |

### iPhone 16e Safari の未検証項目

PR #15 と今回の候補を同じ端末・同じ設定で比較する。既存 OPFS を保持し、A／JSPI・Ultra Low Memory・1536 MiB／256 MiB を選択する。親子のビルド ID を確認し、Output Head と環境／小型モデル／キャッシュを事前検査してから、同じ固定入力で実4Bの1トークンを試す。前後の生成 ID、処理開始と待機監視のログ、処理期限超過、WebGPU Device Lost、Tensor／ORT の解放結果、Drain と GPUDevice 破棄要求、Worker 終了、一時 OPFS の片付けと固定キャッシュの再利用を保存する。転送中と推論中の停止、再接続後の再実行も行う。可能なら端末側のピークメモリを併記し、論理上の解放とは別に扱う。固定実4Bの連続推論と通常チャットは未検証。 [実機操作手順](docs/iphone-iframe-trial.md#iphone-16e-safari-の実機操作)

## 第2工程 · CPU 出力の二重コピー削減
- 起点は `main` の `1baf0a69ba28f337a8aff289ec1be6e3ee463654`。実装・テストコミットは `71700f6e02a487abdd7f8f1867ddf305499eed9a`。PR #15 のコミットを含まない独立したドラフト。 [PR #16](https://github.com/AxsisAxsis0807/AxForge/pull/16)
- 修正前は `getData()` で得たビューを AxForge の新規 `Uint8Array` に全量コピーし、そのバッファを転送した。固定 ORT Web `1.31.0-dev.20260914-8d85527a0`（パッケージ内のソースコミット `8d85527a010e294a26b274749f74294b2a32cec5`）では、`preferredOutputLocation: 'cpu'` かつ事前割り当てなしの数値出力で、各出力に新しい TypedArray を確保し、`HEAPU8.subarray` からその配列へコピーする。CPU の Tensor はその配列を参照し、ネイティブ Tensor は ORT の run 内で解放される。 [WASM の出力生成](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/js/web/lib/wasm/wasm-core-impl.ts#L1041) · [Tensor への変換](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/js/web/lib/wasm/session-handler-inference.ts#L32)
- CPU／CPU-pinned の `getData(true)` は既存ビューを返す。GPU 等ではダウンロードを待ち、該当する場合にデバイス側の disposer を呼ぶ。CPU の `dispose()` は JS 側の参照を外す。新経路は確認済み CPU 出力にだけ `getData(true)` を使い、現行 WASM ヒープ、入力と全出力のバッファ同一性、ビュー範囲、共有・可変長を検査する。条件に合う固定長の全域 ArrayBuffer を Packet に渡し、Tensor・セッション・デバイスの解放処理後に既存の transfer list で転送する。 [getData と dispose](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/js/common/lib/tensor-impl.ts#L489)
- ヒープ未観測、非 CPU 出力、入力／出力の別名参照、部分ビュー、共有、可変長、空ビューはビュー範囲をコピーする。非 CPU 経路のダウンロードと解放順は従来どおり。回収ログに出力数、総バイト数、コピー量、削減量、直接転送数、方式（`direct`、`copy`、`mixed`）を記録する。削減量は AxForge 側の追加コピーの計数。
- Node.js 24.22.3 の新規テスト4件と既存 GPU Governor、three-stage-core、iframe-memory、iframe-deployment が合格。WASM ヒープ、入出力の別名参照、部分ビュー、SharedArrayBuffer、可変長、空ビュー、デタッチ済みデータ、読出失敗を含む。TypeScript、本番親子ビルド、成果物識別の照合も合格。
- Chromium 156／SwiftShader で修正前と修正後の本番 Worker を比較。JSPI、Asyncify ともに小型 ONNX グラフの3出力（64 B）が型・形状・全バイトで一致。各実行で3出力を直接転送し、追加コピーは64 Bから0 B。ResourceScope の解放成功後に結果を受信した。
- コード差分で Qwen3.5 4B q4f16、精度設定、既存 OPFS の扱い、1536 MiB の予算と256 MiBの安全余裕を照合。iPhone 実機での固定4B出力、実4Bキャッシュ再利用、ピーク RAM・実時間・予算内動作は未確認。実機では同じ OPFS キャッシュと入力でベースラインと比較する。80%方針により、所有権を証明できない出力の最適化は延期した。
- バイト比較は `tests/cpu-output-transfer-browser.cjs`。修正後と `main` 起点を同じベースパスで別々にビルドし、`TEST_URL`／`TEST_STAGE_DIST` と `TEST_BASELINE_URL`／`TEST_BASELINE_STAGE_DIST` で各プレビュー URL と成果物ディレクトリを指定して実行した。
- 既存 Chromium 回帰 `stage-worker.cjs`、`three-stage.cjs`、`cache-recovery.cjs` が合格。別サイト iframe の回帰も、第1工程側で予算と経路を明示したテストスクリプトを外部から使い、このブランチの本番成果物で合格。別サイトでの JSPI File 供給、出力・状態一致、一時リソースの解放、合成 OPFS ファイルの保持を確認した。第1工程側のテスト修正はこのブランチに含めていない。

## 第2工程 · メモリ管理の最適化

Draft PR #18 に提出済み。ベースは PR #17 の `fix/iframe-inference-monitoring`。第2工程のレビューと iPhone 16e Safari の実機検証が残る。第3工程は承認待ち。 [PR #18](https://github.com/AxsisAxsis0807/AxForge/pull/18)

- 承認後、改めて Draft PR #14〜#17 と `main` を取得した。基点は PR #17 の `88aa10776705485f44715ac25c80ec32a7b91277`。第1工程のハートビート、Drain、停止処理を継承する。PR #14 のクラッシュ記録は引き続き独立。PR #16 の実装・テストと既存記録を `2ce42d0`、`f3bc28d` で取り込み、`PROGRESS.md` の競合は両方の記録を残して解消した。作業ブランチは `fix/stage-memory-optimization`。 [PR #14](https://github.com/AxsisAxsis0807/AxForge/pull/14) · [PR #15](https://github.com/AxsisAxsis0807/AxForge/pull/15) · [PR #16](https://github.com/AxsisAxsis0807/AxForge/pull/16) · [PR #17](https://github.com/AxsisAxsis0807/AxForge/pull/17)

### A · Tensor の寿命と CPU 出力

- 実装コミット `cadfe4efd6ea1be0510315add7434c9a032a9576`。以前は `stageWorkerJob.ts` の最終処理で Tensor を一括解放していた。現在は `session.run()` の数値出力を Packet に移し、形状・継続状態とバッファ所有権を検証した直後に、入力・出力をオブジェクト単位で重複排除して `ResourceScope.release()` する。継続状態は Packet が保持する。未解放リソースは既存スコープが処理し、Tensor 解放、セッション解放、Drain、デバイス破棄、Worker 終了の順を維持する。処理中の強制終了では Worker の所有範囲を破棄するが、終了した Worker 上の個別 `dispose()` や物理回収は確認できない。
- 固定 ORT の CPU 出力生成と `getData(true)` の実装は上記の公式ソースとインストール済みコードを再照合した。直接転送の条件とコピーへのフォールバックは PR #16 を使用し、コピー回数と送信対象バイト数を追加記録した。検査用の `smallComparison.ts` と `ortRuntime.ts` の単一 Add 出力はすでに `finally` で入力・出力を解放し、セッションを解放する。

### B · GPU キャッシュと累積診断

- 実装コミット `21d7368a09838f41eeb0610a0f2d33e9b3578400` と `389593e`。固定 ORT の公開型、WASM の EP オプション変換、WebGPU EP の C++ パーサーで `storageBufferCacheMode` の `disabled`、`lazyRelease`、`simple`、`bucket` を確認した。既定のキャッシュ方式は ORT に委ねる。方式を変更すると、小型試験とキャッシュ確認が必要になる。 [ORT の WASM 実装](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/js/web/lib/wasm/session-options.ts#L152) · [ORT WebGPU EP](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/onnxruntime/core/providers/webgpu/webgpu_provider_factory.cc#L294)
- 最初の Chromium 小型比較では AxForge の4 B 診断用バッファだけが観測でき、ORT のコマンド送信は観測できなかった。固定 ORT のネイティブ WebGPU EP は `executionProviders[].device` からカスタムデバイスを登録するため、予算ガード・Drain が監視するデバイスをこのオプションで明示した。 `disabled` は両 WASM ランタイムの小型試験で、破棄済みバッファをキューに送信したという WebGPU 検証エラーが出た。ORT の DisabledCacheManager は `wgpuBufferRelease` を即時に呼び、`WebGpuContext::Flush` は遅延したコマンドをエンコードして送信する。この組み合わせに対し実4B では `disabled` を拒否する。小型診断では再現比較できる。 [ORT のデバイス登録](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/js/web/lib/wasm/session-options.ts#L106) · [バッファ解放](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/onnxruntime/core/providers/webgpu/buffer_manager.cc#L29) · [コマンド送信](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/onnxruntime/core/providers/webgpu/webgpu_context.cc#L1005)
- `gpuTrace.ts` は BindGroup、GPUBuffer の生成と明示破棄、CommandEncoder、CommandBuffer、キュー送信を計数する。実行・解放境界で観測したバッファの論理量とセッション作成・解放回数を Worker が報告し、生成側は分割 prefill を含むトークンごとに差分と累計を出す。API を経た生成数から、生存中の BindGroup 数、ORT の内部フリーリスト占有量、物理 RAM を推定しない。

### A／B の検証と実機手順

Node 24.22.3 の `three-stage-core.cjs`、`iframe-memory.cjs`、`iframe-deployment.cjs`、`gpu-governor.cjs`、`gpu-queue-drain.cjs`、`cpu-output-transfer.cjs` が合格した。Drain 模擬7件、出力所有権／フォールバック4件、生成2〜16トークンと分割 prefill の模擬試験で継続状態・生成 ID・トークンごとの累積を照合した。`npm run typecheck`、親子の `npm run build`、`tools/iframe/check-artifacts.mjs` は合格。親子の検証対象ビルド ID は `389593e4b8bdd1b1860dbdd0d0e8a3dc968f25a0`。Vite の既存チャンクサイズ警告あり。

Chromium 156／SwiftShader の `iframe-inference.cjs` は同一サイト・別サイトとも合格。小型の分割出力、キャッシュ方式の親子間伝達、予算拒否、一時 OPFS の削除と既存ファイルの保持、停止と再接続、遅い ping と操作期限を確認した。並行実行中の初回同一サイト試験は末尾の Sequential 再実行が待機上限を超えたため、最終候補をそのまま再実行した。`stage-worker.cjs` と `three-stage.cjs` も合格。JSPI／Asyncify の Head 分離、Queue Drain と Worker 解放順、初期化失敗と再試行、生成停止と診断ロック解放を照合した。

Chromium 156／SwiftShader で、1回の小型推論の GPU API 観測値を比較した。観測バイトは API で確保し明示破棄を観測した量で、ORT フリーリストの占有量や物理 RAM は測定していない。時間は比較を並行実行した単発観測で、方式の速度順位の根拠にしない。

| 方式 | 確保合計／同時ピーク | Tensor 解放直後の未破棄観測量 | 推論時間 Asyncify／JSPI |
| --- | --- | --- | --- |
| ORT 既定 | 996 B／768 B | 736 B | 約4.20 s／2.04 s |
| bucket | 996 B／768 B | 736 B | 約4.50 s／2.55 s |
| simple | 692 B／464 B | 432 B | 約2.35 s／2.10 s |
| lazyRelease | 692 B／464 B | 400 B | 約2.50 s／2.00 s |
| disabled | 推論失敗、両ランタイムで GPU 検証エラー | 未計測 | 未計測 |

成功した各実行で BindGroup 4、CommandEncoder 8、CommandBuffer 8、キュー送信8、セッション作成／解放各1。デバイス破棄要求後の未破棄観測量は0 B。成功した方式で初回の3出力（64 B）が PR #17 の Worker とバイト一致し、AxForge の追加コピーは3回・64 Bから0回・0 B、転送は64 B。強制GCと iframe 再読み込みによる対策は導入していない。第3工程は承認待ち。

`152a974c8233f6226ff5254c6f405688cd7d2f35` の追加比較では、前ステップから KV と線形状態の両方を受け渡した。成功した4方式は JSPI・Asyncify の2ステップとも3出力すべてが PR #17 とバイト一致した。各ステップで64 Bを追加コピーなしで転送。2ステップ合計で既定／bucket は1,992 B、simple／lazyRelease は1,384 Bを確保し、全方式で観測上の破棄量と一致した。BindGroup は4→8、送信は8→16と累積し、トークン単位の件数は一定だった。小型の観測範囲では、段階をまたぐ未破棄バッファの増加を観測しなかった。

5観点を個別に監査した。

1. **所有権と寿命。** WASM ヒープ、入力／出力共有、部分ビュー、共有・可変長・デタッチ済みバッファの処理と、転送前の重複排除した Tensor 解放を照合した。
2. **精度と状態。** バイト比較には logits・KV・線形状態を使い、2ステップ目の入力に1ステップ目の状態を戻す。固定レシピの模擬試験で分割 prefill と生成トークン ID を照合した。
3. **予算と解放。** 固定 1536 MiB と256 MiB の余裕を差分で照合し、実際の ORT デバイスに既存の予算ガードを適用する。Tensor→セッション→Drain→デバイス破棄の順、ORT セッションの終了と未破棄バッファの計数を確認した。
4. **停止と異常。** 無応答、起動例外、OPFS 転送の途中停止、旧 ping 応答、`disabled` 失敗時のセッション解放を照合した。強制終了境界では Worker 終了要求を確認する。
5. **既存機能。** 固定モデルと ORT、LifecycleProfile、2子サイト、Output Head、予算、OPFS 保存先、PR #17 のハートビート・Drain・終了処理に対する差分と回帰試験を照合した。

iPhone 16e Safari では固定キャッシュを維持したまま、PR #17 と候補の同一モデル・入力・経路 A／JSPI・Ultra Low Memory・1536 MiB／256 MiB を比較する。まず ORT 既定で Head 検証・環境診断・小型診断・キャッシュ検査を行い、通過後に実4Bの1トークンを試す。方式は一つずつ切り替え、小型診断と予算検査を通過した方式だけで同条件を再試行する。生成 ID と継続状態の形状、コピー回数／量・転送方式、`WebGPU ステージ計測` と `WebGPU トークン計測`、解放／Drain／Device Lost、OPFS 再利用、停止と再接続を保存する。実機の速度、キャッシュ再利用、物理 RAM／GPU 回収、連続推論は未検証。 [実機操作手順](docs/iphone-iframe-trial.md#iphone-16e-safari-の実機操作)

## 第3工程 · 推論構造の拡張

Draft PR #19 に提出済み。ベースは PR #18 の `fix/stage-memory-optimization`。レビュー、子Cの公開、iPhone 16e Safari での固定実4B検証が残る。第4工程は承認待ち。 [PR #19](https://github.com/AxsisAxsis0807/AxForge/pull/19)

- 作業起点は Draft PR #18 の `b95150819569a5b132f660fc5538112c997bd85c`。main `1baf0a6` と Draft #14〜#18 の先端、差分と依存関係を照合。#14 は別の診断復旧案、#15→#17→#18 は Drain・異常終了処理・メモリ最適化の依存列。#16 の CPU 転送は #18 に引き継がれている。作業ブランチは `feat/stage-topology-retention`。 [PR #18](https://github.com/AxsisAxsis0807/AxForge/pull/18)

### A · Stage 3 専用サイト

- `0ad247d`。Stage 3 URL を省略すると子Aに接続し、明示した子Cは別の Stage 3 iframe として順次照合する。実4B のサイト判定は親とすべての子のサイトを比較。Stage 3 本体と target 4 の Output Head は同じ Stage 3 iframe で順に実行し、Stage 3 本体の Tensor→セッション→Drain→GPUDevice→Worker 解放後に Head を開始する。
- 配備では `AXFORGE_IFRAME_STAGE_C_URL` に別の GitHub Pages 所有者の `iframe-stage.html` を設定できる。親の候補が記録した配備 URL 一覧とワークフロー変数を照合し、構成済みの各子で build、protocol、revision、グラフ識別、HTML のハッシュ付きスクリプト入口、JS と WASM を確認する。子Cには同じ候補の可搬子成果物を先に配備し、その後に親の手動 Pages ワークフローを実行する。公開用の子C URL と所有者は今回指定されていないため、公開操作は未実施。別サイトの物理メモリ分離は未計測。

### B · 部分常駐と合算予算

- `c9e2202`。既存3プロファイルは逐次解放を継続し、`Retained Stages` は選択式。保持数は最大1。比較用小型モデルでは Stage 1、実4B では埋め込みを候補とし、Stage 1〜3 のデコーダーと Output Head は逐次解放する。初回だけグラフ・外部重みを供給し、次回は同じ Worker に入力と継続状態を送る。各呼び出しで出力を転送可能な形にした後すぐ Tensor を解放する。保持中も新しい要求 ID を割り当て、同一 Worker の並列呼び出しを拒否する。
- 実4B では固定 1536 MiB と256 MiB を用いる。全ステージの事前見積もりのうち埋め込み以外の最大値を1280 MiBから引き、その残りが固定埋め込みの論理重み量＋初期 WASM 以上の場合だけ常駐枠を得る。既知の埋め込み参照量367,513,600 Bを用いると下限は384,290,816 B。Stage 1・2は参照量だけで合計1,549,218,816 Bとなり、実効予算1,342,177,280 Bを超える。全重みの同時常駐は候補外。段階ごとの処理予算に常駐枠を加算し、過大な保持や次の割り当てを検出したら逐次解放に切り替える。WASM と WebGPU 両方の観測が得られた場合だけ常駐を続け、保持 Tensor は0として記録する。物理 RAM、ORT 内部の未観測の使用量は計測していない。
- 完了時は保持セッションを閉じてからデコードへ進む。停止・通信喪失では Worker 終了要求を残し、応答可能な待機 Worker は期限内に解放する。強制終了やページ離脱では個別の GPU 解放完了は未確認。各子の固定キャッシュは削除せず、従来の一時領域の解放を継続する。

### C · JSPI と検証のチェックポイント

- 実4B の JSPI はすでに `configureStageOrt` から厳格な JSPI 構成に入り、事前の小型モデル用セッション生成を省いている。環境診断では JSPI と Asyncify の互換性を別々に確認する。固定 ORT の初期 WASM は両方式16 MiB。iPhone 上の実4B比較がないため、既定の互換経路と固定 ORT 版を維持する。
- `435db53` と `2871aa6` で2ステップ比較、予算フォールバック、保持中の途中停止、前のビルドの子Cの拒否を検証した。Chromium 156／SwiftShader の経路 B／Asyncify と、Pages に見立てた別サイト HTTPS オリジンの経路 A／JSPI（ネットワークを使わずローカル成果物を応答）で A/B/C/D の全構成を実行。出力は `[8,11,14,17]`、`[11,17,23,29]`、次回入力に使う状態は `[2,3,4,5]`、`[3,5,7,9]` で一致した。

| 構成 | セッション・重みロード・Worker 生成／終了（比較用一体型を含む） | 分割ステージ GPU 確保合計 | 分割ステージ BindGroup | 分割推論時間の合計 Asyncify／JSPI |
| --- | --- | --- | --- | --- |
| A 2子・逐次 | 各8 | 1,944 B | 10 | 約1.93 s／1.52 s |
| B 3子・逐次 | 各8 | 1,944 B | 10 | 約1.76 s／1.54 s |
| C 2子・部分常駐 | 各7 | 1,620 B | 10 | 約1.67 s／1.89 s |
| D 3子・部分常駐 | 各7 | 1,620 B | 10 | 約1.58 s／2.37 s |

各 Worker の観測 WASM 容量は16 MiB、追加 CPU 出力コピーは0 B。Stage 1 の第2ステップの GPU 確保は388 Bから64 Bへ減り、分割全体では第1→第2ステップの確保量が逐次の972 B→972 Bに対して部分常駐では972 B→648 Bだった。BindGroup の生成は各ステップ5件。時間は小型の単発観測で、JSPI と Asyncify はデータ供給経路も異なるため、速度や物理メモリ分離の結論には使わない。小型試験は64 MiBの実効枠で保持、32 MiBで逐次に戻り、停止時には子Aの保持 Worker の停止要求応答と全 iframe の解放を確認した。

ローカル検証は `npm run typecheck`、親子の `npm run build`、`tools/iframe/check-artifacts.mjs`、`three-stage-core.cjs`、`iframe-memory.cjs`、`iframe-deployment.cjs`、`gpu-governor.cjs`、`gpu-queue-drain.cjs`、`cpu-output-transfer.cjs` が合格。最終コードの成果物 ID は `b0ef86a9be51db2696710340d8580b8173092d84`。4サイト候補の URL 一覧、親と3つの子成果物を照合し、古い子Cの識別子は模擬試験で拒否した。Chromium の同一／別サイト `iframe-inference.cjs` は `6ae42f9` のブラウザービルドで合格した。並行実行中に先行候補で Sequential 再実行のテスト待機上限を超えたため、待機上限を90秒にして再検査した。

最終の `d0b30d3`、`b0ef86a` では、待機中に失われたデバイス由来の終了エラーを、次の要求が始まった直後でも受け取れるようにした。模擬 Worker で旧成功応答の無視、並列要求の拒否、次の要求が待機中の GPU デバイス喪失、終了要求が1回であることを確認した。4構成の再現コマンドは、ローカル候補を配信して `TEST_RETENTION=1 node tests/iframe-inference.cjs`（経路 B／Asyncify）と、`TEST_RETENTION=1 TEST_FOUR_SITES=1 node tests/iframe-inference.cjs`（経路 A／JSPI、別サイトの子をローカル応答）を使う。

5観点を個別に監査した。

1. 接続は厳密な親／子オリジンと MessagePort を使用し、全ステージで同一ビルド・プロトコル・モデルリビジョンを照合する。子C未指定の子Aフォールバック、子Cの旧ビルド拒否、配備変数と候補の照合を確認した。
2. 保持 Worker は1要求ずつ処理し、独立した ID と予算を使う。出力を移譲した後は、不要な CPU Tensor やグラフ・重みの参照を残さない。デバイス喪失時は待機処理も終了する。
3. 逐次ステージの最大見積もりと保持枠を合わせて判定し、持ち越す WASM／GPU の観測が不足する場合は保持しない。実行時に次の工程の予算が足りない場合は先に保持 Worker を解放する。
4. 2ステップの状態・出力、予算フォールバック、停止、Worker 異常、期限超過を照合した。強制停止後に個々の物理解放が完了したかは未確認。
5. 固定モデル、ORT、OPFS 保存先、既存プロファイル、Output Head、第1工程の監視・Drainと第2工程の出力転送・GPU ガードをコード差分と回帰で照合した。

iPhone 16e Safari での再開は、固定キャッシュを保った状態で2子／ORT既定／Ultra Low Memory／1536 MiB・256 MiBを基準とし、子Cと Retained Stages を別々に有効化する。Head 検証、環境診断、小型2ステップ、予算・既存キャッシュ検査を通したうえで、固定入力の1トークンから段階試験を実施する。生成 ID、出力形状、実際に選択された常駐数と切り替え理由、タイムアウト、セッションと Worker の解放、WASM・GPU と CPU コピー量、既存 OPFS 再利用を保存する。実4B、端末の物理メモリ、性能比較、公開子Cの照合を未検証として第5工程へ引き継ぐ。

## 第4工程 · 初期化負荷の削減

Draft PR #20。ベースは PR #19 の `feat/stage-topology-retention`。レビューおよび固定実4Bの Tokenizer と端末での確認が残る。 [PR #20](https://github.com/AxsisAxsis0807/AxForge/pull/20)

- 起点は Draft PR #19 の `8e85af48f69aa03d5ad458960d48d7413abcf934`。main と PR #14〜#19、既存ブランチの先端・差分を照合した。作業ブランチは `feat/initialization-efficiency`。第1〜第3工程の既存コードを起点とし、重複実装を避けた。 [PR #19](https://github.com/AxsisAxsis0807/AxForge/pull/19)

### A · 固定 Tokenizer の互換診断

- 独立 Worker は既存の `@huggingface/tokenizers` 0.2.0 と `@huggingface/jinja` 0.5.10 を使用。Vite が閉包から Transformers.js／ORT／WASM を排除する。従来 Worker は Transformers.js 4.3.2 と固定 ORT 1.31.0-dev.20260914-8d85527a0 の JS 構成を使用。従来コードの Tokenizer 専用処理で ONNX セッション、WASM 実体化、GPUDevice は発生していなかった。独立 Worker は既存の File サイズ・公式ダイジェスト照合と、最大1 MiBずつのハッシュ読込の後に JSON を解析する。管理対象はファイル容量、文字列見積もり、一時ハッシュ用領域。
- `a483f9e` で既存比較を15ケースに拡張した。単一／複数ターン、system、日英・多言語、絵文字、空入力、長文、コード、特殊トークンを含む。テンプレート、入力 ID、特殊トークンあり／なしのデコード、BOS／EOSと登録済み特殊 ID、逐次デコードの各プレフィックスを照合する。公式ハッシュで読める生成設定がある場合は、固定版 SDK の設定優先順に沿って EOS を取得し、EOS・長さ・中断の試験条件を比較する。比較はデコード入力と停止判定の診断で、実モデル生成中のストリーマーのコールバック時刻や GPU 停止完了は別途実機で測定する。
- 固定リビジョン `bb072268d0912bdc5cf4f41c8c6f53a03fd68624` の公式 URL から `tokenizer.json`、`tokenizer_config.json`、`chat_template.jinja`、`generation_config.json`、`config.json` を再確認した。すべて HTTP 403 でローカルに保存できなかった。Cloud の作業ツリーに固定キャッシュは見つからなかった。独立版の本番統合は保留。利用者の既存 OPFS を変更せず、「Tokenizer の互換性を比較」から固定版の読み取り診断が可能。ファイルの来歴を確認できない合成結果から本番採用を判断しない。 [固定モデル配布元](https://huggingface.co/onnx-community/Qwen3.5-4B-ONNX-OPT/tree/bb072268d0912bdc5cf4f41c8c6f53a03fd68624)

### B · 読み込みと初期化の再監査

- `engine.ts` は、Tokenizer ロード直前に存在確認で取得した2ファイルの `File` スナップショットを、その1回の SDK 呼び出し内で再利用する。revision を照合し、呼出し終了かエラーで参照を外す。SDK のレスポンス解析とテンプレート選択は既存のまま。キャッシュファイルの書き換え、全文保管、検証省略はない。
- `stageWorkerJob.ts` の既存 Transformers.js を使う段階試験の入力変換だけ、`return_tensor: false` で ID を受け取る。従来の Tensor 版との ID 比較を診断に組み込み、チャット本体のテンプレート・入力 Tensor・ストリーマー・停止条件は変更しない。固定グラフの検証では、同一 Worker 内で読み取ったマニフェストをデコーダー／埋め込みの読込に渡して再取得を省いた。単独での実行 Worker も同じリビジョン内のグラフと重みにマニフェストを共用する。既存のグラフサイズ・内容・重み範囲・公式ハッシュ検証は維持する。
- 実モデル Worker の JSPI は厳格な遅延初期化を維持する。逐次解放の Worker、ORT／WASM、GPUAdapter／GPUDevice はステージごとの生存期間に必要。部分常駐の対象と上限は第3工程のまま。比較用 JSPI／Asyncify プローブと、接続ごとの親子ビルド検証はそれぞれの能力を確認する。別のデバイスや停止済み Worker の再利用は導入しない。固定キャッシュの繰り返し診断はファイル改変・破損検出を保つためスキップしない。GPU 初期化の監視対象は段階 Worker で ORT に明示したデバイス。旧計画で除去した実モデル Worker 内の小型診断セッションは復活させない。
- `efae38f` で既存のモデル読込にも管理対象 GPUDevice を明示した。固定 Transformers.js は指定がない場合に `['webgpu']` を渡し、固定 ORT のネイティブ EP は明示したセッションのデバイスを登録する。従来は環境だけに設定していたため、モデルと AxForge が別のデバイスを使いうる。既存モデルの1回の読み込み・解放の範囲で所有するデバイスを渡し、別の読み込みへの持ち越しは行わない。Adapter／Device 取得と、セッションに実際に渡した設定を計測する。 [Transformers.js セッション設定](https://github.com/huggingface/transformers.js/blob/4.3.2/packages/transformers/src/models/session.js) · [固定 ORT のデバイス登録](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/js/web/lib/wasm/session-options.ts#L106)

### 変更前後の計測

比較前 `8e85af4`、診断と読み込み修正 `a483f9e`、最終コード `efae38f`。Chromium 156 の同じ合成ファイルと固定の入力で、段階 Worker の入力 ID、デコード結果、入力上限を超えたときのエラーが修正前後で一致した。候補の15ケースはすべて一致し、同サイズで内容だけ変えたファイルは診断で拒否され、既存ファイルとマニフェストの内容を保持した。

| 項目 | 修正前 | 修正後 |
| --- | --- | --- |
| Tokenizer JS 依存閉包（独立 Worker） | 3チャンク 99,911 B | 3チャンク 101,648 B。追加は診断コード。 |
| 独立 Worker の ORT／WASM／セッション／GPUDevice | 各0 | 各0。 |
| 従来の段階 Tokenizer Worker | ORT JS 読込1、WASM 実体化0、セッション0 | 同じ。 |
| 従来 Tokenizer の OPFS スナップショット | 存在確認2件＋SDK参照3件を個別に取得するコード | 存在確認2件のスナップショットをSDKの3要求で再利用。 |
| 段階試験で入力とマスクを作る Tensor | 合成ケースで2（モデルによっては型IDを含む3） | 0。 |
| 検証 Worker 内のマニフェスト読込 | 検証開始、デコーダー、埋め込みの計3回 | 検証開始の1回。 |

Browser Worker の開始から合成入力 ID の受信までの単発観測は約1,203→1,031 ms、デコードは約951→897 ms、従来 Tokenizer のライブラリ import 後の初期化は約186→103 ms。並行回帰実行中の値で、恒常的な高速化の判定に用いない。削減の根拠は同一出力での File 参照と Tensor 個数。実4B の初回推論までの時間、WASM/GPU 初期化時間、重みロード、物理メモリは未確認。

### 5観点の監査

1. **互換性と精度。** パース・テンプレート・制御 ID・段階デコードと停止条件を照合し、従来 SDK 内で Tensor／配列の経路も比較する。固定実ファイルが取得できないため互換性ゲートは本番未適用。
2. **初期化と依存関係。** 独立 Worker の import 閉包、従来ライブラリが ORT のエクスポートを参照する時点、小型プローブの役割、各 Worker の初期化範囲を照合。独立 Worker の既存の 0 セッションを維持し、段階入力の Tensor、OPFS の重複 File 参照、固定グラフ検証内の重複マニフェスト取得を削減した。
3. **予算とキャッシュ保護。** 1536 MiB／256 MiB、OPFS 保存先、固定グラフのサイズ・整合性・範囲検証と、Token ファイルの読み取り専用照合が継続する。合成キャッシュで同サイズ破損を拒否した。
4. **異常・停止・解放。** GPUDevice は既存モデルのロード／解放間でのみ使用する。モデル初期化失敗後の `destroy()`、終了時のモデル解放、段階 Worker の Tensor→セッション→Drain→GPUDevice 順、常駐と逐次の切り替え、キャンセル後の同一 OPFS 保持を個別に照合した。
5. **既存回帰。** 2子既定／別子C、Output Head、部分常駐、JSPI／Asyncify、GPU ガード、CPU 出力直接転送とそのフォールバック、ハートビート／Drain を差分で確認し、対応するテストを実行した。

### 回帰検査

- 型検査、親子の本番ビルド、`tools/iframe/check-artifacts.mjs`、`three-stage-core.cjs`、`iframe-memory.cjs`、`iframe-deployment.cjs`、`gpu-governor.cjs`、`gpu-queue-drain.cjs`、`cpu-output-transfer.cjs` が合格。合成 Tokenizer の本番成果物テストでは15ケースが一致し、同サイズの破損ファイルを拒否した。
- Chromium の `iframe-inference.cjs` で同一・別サイトの通信、ハートビート、停止、異常終了と再接続、OPFS 保護を確認。同一サイトの経路 B／Asyncify と、別サイト模擬の経路 A／JSPI の両方で、A〜D の2ステップの出力と継続状態は一致。逐次のセッション／重みロード／Worker生成・終了は各8回、部分常駐では各7回。観測された WASM は Worker 当たり16 MiB、CPU 出力追加コピーは0 B。両経路とも分割ステージの2ステップの GPU 確保量は逐次1,944 B、部分常駐1,620 Bで、BindGroup の生成は各10件。予算不足で逐次解放に切り替わり、停止時に保持 Worker の応答と全 iframe の解放を確認した。先行実行では D の表示待機上限を超えたため、回帰テストの待機上限とエラー表示を調整した。

- Chromium／SwiftShader の `TEST_SOFTWARE_WEBGPU=1 TEST_GPU_LOAD_ONLY=1 node tests/inference-initialization.cjs` が合格。既存 UI の4モードで小型モデルを読み込み、解放した。自動診断の5モードでは各64トークンを生成し、読み込み当たり Adapter と GPUDevice の取得が各1回、ORT へ管理対象 GPUDevice が渡ること、セッション解放とロック終了を確認した。

### 第5工程への引き継ぎ

- マージの依存順は #15 → #17 → #18 → #19 → 第4工程 PR。各親のレビュー後に次の PR のベースと差分を確認する。#16 の CPU 転送は #18 に取り込まれており、同じ変更の単独マージは不要。#14 はクラッシュ診断の別案で、iframe と進捗記録に接点がある。レビュー時に診断保存の変更を現在の処理と照合し、500 ms のステージ間待機は実機の効果を確認するまで採用判断を保留する。
- 配備は同一 main 候補の可搬成果物を子A・子Bに配備し、子Cを採用する場合は別 Pages 所有者の公開 URL を `AXFORGE_IFRAME_STAGE_C_URL` に設定した候補を作り、子Cにも同じ成果物を配備する。親の公開前に全子の一致と直前アセットの引き継ぎを確認する。子C 公開先はまだ未指定。 [Pages 配備手順](docs/iphone-iframe-trial.md#既存3サイトの更新順序)
- 実機は iPhone 16e Safari、親と子ビルド一致、Ultra Low Memory、2子、ORT既定、1536 MiB／256 MiB、経路 A／JSPI を基準とし、互換性が必要なら各 iframe の OPFS 可否を確認してから Asyncify／経路 B を試す。親の既存 OPFS を保持して固定 revision、公式ハッシュ、Head、環境、小型試験を順に照合し、キャッシュの新規取得は利用者が許可した場合だけ行う。影響を切り分けるため子C・部分常駐は個別に切り替える。
- 固定入力で1トークン10回、2、4（8の前段階条件）、8、16の順で前段階と接頭出力を照合する。32／64は現在の検証済み診断範囲が最大16であるため、承認後にメモリ見積もり、コンテキスト上限、継続段階のガードを評価してから検証する。異常時はビルド・モデル revision・実行経路・入力/生成数、Tokenizer 比較、GPU Device Lost、Drain、ハートビート、Worker 終了、直前の予算・WASM/GPU/CPU コピー計測、OPFS 確認結果と Safari の診断を保存する。マージ、公開、実機試験、通常チャット統合は第5工程承認待ち。

## 第5工程 A · 最終統合準備

第5工程Aのみ承認済み。統合候補は `integration/phase-five`。main の統合前基点は `1baf0a69ba28f337a8aff289ec1be6e3ee463654`。候補の実装は `afb2f872effbc71eb576103ec289fcef452ec5eb`、試験追加とクリーンな親子ビルド ID は `b4f9aa9cc9b218fc570efa8d98336761aa7ce9de`。第5工程B（main 反映・公開）とC・Dの実行は別途承認待ち。

### PRの統合判断

| PR | GitHub上のベース | 最新先端 | 統合判断 |
| --- | --- | --- | --- |
| #14 | main | `26e6075` | 分岐。中断した診断の保存、コピー、生成完了時のチェックポイントを現行の診断に移植。 |
| #15 | main | `71b58f7` | #20の祖先。Queue Drain、期限・失敗処理を維持。 |
| #16 | main | `fa6a4f8` | 別SHA。CPU転送の実装は #18 の `2ce42d0` と計測の追補に含まれる。 |
| #17 | `fix/gpu-queue-drain` | `88aa107` | #20の祖先。操作中の監視、タイムアウト、異常終了時の処理を維持。 |
| #18 | `fix/iframe-inference-monitoring` | `b951508` | #20の祖先。Tensor、CPU転送、GPU計測と予算ガードを維持。 |
| #19 | `fix/stage-memory-optimization` | `8e85af4` | #20の祖先。任意の子C、Head分離、部分常駐、JSPI／Asyncifyを維持。 |
| #20 | `feat/stage-topology-retention` | `0a3aae0` | 承認時の報告と GitHub の先端が完全一致。初期化と独立Tokenizer診断を維持。 |

7件とも Open／Draft、各ベースに対して GitHub は `MERGEABLE`。各 PR の `statusCheckRollup` は空で、PR先端の CI 合格・失敗・未完了は登録されていない。成果物ワークフローは対象ブランチ以外で手動起動、公開は main の手動起動を要求する。main と候補の `git merge-tree --write-tree` は競合なしで候補と同じツリーを生成した。

承認後は候補を main 向けの統合 PR 1件として作り、レビューした先端と main 基点を再照合して、祖先を保持する merge commit で統合する。統合前後でツリーが一致することを確認し、新しい main SHA から親子成果物を一度ビルドする。main が進んだ場合は新しい差分と競合を監査し、統合候補を再検証する。#15→#17→#18→#19→#20 はこの履歴に含まれ、#16 は機能が重複する。既存PRの操作をまとめて行う工程は設けない。

### #14から統合した修正

- `iframeJournal.ts` は既存キーを維持し、後続診断が開始される時点で、前の実行が中断中または失敗なら別のキーへ直前の1件を保存する。以前は同じキーへの上書きで失敗の手掛かりが失われた。書き込み失敗は既存の診断保存失敗と同様に処理する。
- `IframeDiagnostics.tsx` はコピー結果に現在と直前の中断を含め、実4Bのトークン完了時に番号、ID、コンテキスト、間隔を同期保存する。次の重い工程で終了しても完了済み範囲を再確認できる。GPU／常駐／CPU転送の既存項目を維持。診断の保存先は小さな localStorage メタデータで、モデルファイルは OPFS のまま。類似のブラウザー処理では保存容量とプライバシーに配慮し、件数・項目を制限できる場合に適用できる。
- #14 の500 ms固定待機は、正確な Drain／終了順序のある現行処理への追加効果が未確認で、1トークン当たり複数回の遅延が加わるため保留。実機ログで解放後の残留が再現した場合に、待機の位置、キャンセル、安全性、待機あり／なしの効果を比較する。

### 親子 Pages と復元の準備

- 親は Actions 配備、子A・子Bは既存の branch-based Pages（APIでは `legacy`）で、直近の子ビルドは両方 `0f92bc7ced88b087f592d532a55a425cb1202abe`。対象リポジトリ3件の API 上の操作権限を確認した。親 Pages 環境には `main` と旧試験ブランチのブランチポリシーがあり、現行公開ワークフローのビルドは `main` に限定。ワークフローの権限はビルド側が `contents: read` と `actions: read`、配備側が `pages: write` と `id-token: write`。実際の Actions リポジトリ権限一覧と Actions 変数値の読み取りは HTTP 403。Cloud の公開URLへの HTTP 接続も CONNECT 403 で、現在の HTML／JS／WASM は未照合。 [親](https://axsisaxsis0807.github.io/AxForge/) · [子A](https://axforge-prep.github.io/axforge-stage/iframe-stage.html) · [子B](https://axforge-runtime.github.io/axforge-stage/iframe-stage.html)
- 公開前のブロッカー。最後の親配備 `51013777238` とその前の `51011947352` には Actions API で成果物が0件。現行ワークフローは配備済み親の `github-pages` アーカイブの取得、公開 build JSON と一致、旧ハッシュ付き資産の引継ぎが必須。候補生成 `51013077989` の親子アーティファクト名は取得できたが、配布先へのダウンロードは Cloud で403。以前の親候補だけでは、その後に引き継いだ旧資産も含む配備済み親の完全なコピーを保証できない。Bでは公開中の識別子と旧ハッシュ付き資産を照合できる保存済みアーカイブを確保し、必要なら復元済みアーカイブを検証して取り込める公開手順をレビューする。これを完了してから子の公開更新を始める。 [最後の親配備](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51013777238) · [親子の旧候補](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51013077989)
- 子Cは親・子A・子Bと異なる **管理権限のある GitHub Pages 所有者** とリポジトリが必要。承認後に公開先の Pages を有効化し、別オリジン・HTTPS と親の許可設定を確認して、親リポジトリの `AXFORGE_IFRAME_STAGE_C_URL` に実在する `iframe-stage.html` を登録する。親子は同一 Actions 実行の成果物を使い、子の入口と build ID／protocol／revision／グラフ、JS／WASM を確認してから親を更新する。Pages が `_headers` を配信するとは仮定せず、アプリ側の exact origin・source・MessagePort 検証を維持する。子Cの公開先は未指定。既存の2子での試験は子Cなしの設定で進められる。
- 経路 A／JSPI は固定リビジョン・ハッシュ・範囲を検証した親 OPFS の File を必要なステージに渡す。別オリジンから親 OPFS への直接アクセスや全モデルの複製は不要。経路 B の子 OPFS は一時領域として実行前に容量を評価し、対象工程の最大値を使う。子Cへの変更時はそのストレージ境界の空き容量を別に確認する。固定ファイル約2.63 GiBは既存の親オリジンに保持し、移行、削除、再取得は行っていない。端末上の再利用と容量は未測定。

### 独立した10観点の監査

1. **PRと欠落** — main と全PRの祖先・差分を比較。#16 の所有権検査、コピー・共有バッファのフォールバックとテストが入っている。#14 の差分で引き継いだ機能と保留を上記に明記。
2. **精度と継続状態** — 同じ境界の Tensor の形状と型、次のステップに渡す状態、生成 ID の前段階照合を確認。固定 q4f16 のモデルファイルと版は固定。
3. **予算** — 実4Bの1536 MiB／256 MiB、合算した1280 MiB、最大1常駐と予算不足時の逐次切替を確認。測定された実効メモリと端末の物理メモリは別項目。
4. **寿命** — CPU転送可能性の判定と Tensor 即時解放、保持時の要求ID、失敗時のセッションと Worker 解放を照合。保持を Stage 3 と Head に広げる差分はない。
5. **GPU と WASM** — ORTに明示したデバイス、Tensor→セッション→Queue Drain→Device→Worker、Drainの期限と元エラー保護、既定キャッシュと計測を照合。JSPIの厳格経路とAsyncifyの互換経路を維持。
6. **OPFS** — `storage.ts` と固定キャッシュキーは main との差分なし。親の File 供給と子の一時領域を分け、改変ファイルの拒否とキャッシュ回復時の原本保護を検査。
7. **通信・公開** — Stage 3 の子Aフォールバック、子C、Head の実行先、子の不一致拒否、親子成果物 ID、旧資産引継ぎの前提を確認。模擬4サイトと本番URLの結果は別扱い。
8. **停止と異常** — 操作中の遅延 heartbeat、古い応答、期限、停止と再接続、GPU Device Lost、診断メタデータの再読み込みを点検。強制終了した端末の物理解放は未確認。
9. **Tokenizer** — SDK Tensor／配列経路、独立版の読み取り専用比較、制御 ID、テンプレート、生成停止条件の確認経路を照合。本番Tokenizerの置換条件は実モデル互換性の確認。
10. **チャットと既存機能** — 既存チャット UI・履歴は差分なし。モデル初期化の GPUDevice 明示設定を既存UI・自動診断の小型モデルで検証。段階推論のチャット接続は後工程。

### 統合回帰の結果

- `npm run typecheck`、クリーンな親子の `npm run build`、`tools/iframe/check-artifacts.mjs` 合格。親子とも protocol 3、固定 revision `bb072268d0912bdc5cf4f41c8c6f53a03fd68624`。初回のローカル親子ビルドは同一 SHA を指定せず識別子の差を検知した。共通の `GITHUB_SHA` を指定し、クリーンな出力先で再検査した。
- Node は `three-stage-core.cjs`、`iframe-memory.cjs`、`iframe-deployment.cjs`、`gpu-governor.cjs`、`gpu-queue-drain.cjs`、`cpu-output-transfer.cjs` の6件合格。中断前トークン記録の保持、同じ実行の更新、ストレージ書き込み失敗も検証した。
- Chromium の `iframe-inference.cjs` の同一／別サイトが合格。操作中 heartbeat の遅延・古い応答、期限切れ、停止、Worker 起動例外、再接続を検査し、リロード後に直近の失敗と以前の中断を export できた。`stage-worker.cjs` は両ランタイム、Head の分離と一致、セッション解放、キャッシュ欠落／不正グラフの拒否に合格。`three-stage.cjs` は破損 JSPI から独立した Asyncify で回復し、Worker の版不一致とキャンセルも確認した。初回の Asyncify 再試行はテスト待機30秒を超えたため、同じ成功条件のまま最大120秒に調整して再検査した。
- `tokenizer-comparison.cjs` は合成15ケース一致と同サイズの改変拒否に合格。`cache-recovery.cjs` と `cache-recovery-ui.cjs` は既存キャッシュ保護、範囲再開、容量不足、切断後の回復に合格。初回の Node 一括実行ではブラウザー前提の `cache-recovery.cjs` を実行環境なしで呼び出したため、開発サーバーと Chromium で再実行。初期ビルド先に残っていた旧 Worker に起因する Tokenizer／Worker の再試験も、クリーンな成果物で合格した。
- `cpu-output-transfer-browser.cjs` は成功した設定で2ステップの出力バイト列が旧 Worker と一致し、候補の各64 Bパケットを追加コピー0 Bで転送。`inference-initialization.cjs`（`TEST_SOFTWARE_WEBGPU=1 TEST_GPU_LOAD_ONLY=1`）はモードごとの管理対象 GPUDevice とセッション解放に合格。

小型 A〜D の比較では、2ステップの出力が `[8,11,14,17]`／`[11,17,23,29]`、継続状態が `[2,3,4,5]`／`[3,5,7,9]` と一致した。同一サイトの経路 B／Asyncify（`TEST_RETENTION=1`）と、3つの子を別 HTTPS サイトに見立てた経路 A／JSPI（`TEST_RETENTION=1 TEST_FOUR_SITES=1`）の両方で検証した。下表は小型試験の論理計測。GPUとBindGroupは分割ステージ分、セッション／ロード／Worker は比較用一体型も含む。

| 構成 | セッション／重みロード／Worker生成・終了 | GPU確保合計 | BindGroup生成 |
| --- | --- | --- | --- |
| A 2子・逐次 | 各8 | 1,944 B | 10 |
| B 3子・逐次 | 各8 | 1,944 B | 10 |
| C 2子・部分常駐 | 各7 | 1,620 B | 10 |
| D 3子・部分常駐 | 各7 | 1,620 B | 10 |

全構成の追加CPUコピーは0 B、観測WASMは各Workerで16 MiB。小型の実効枠を64 MiBから32 MiBに下げると逐次経路に切り替わり、保持中に停止するとWorker応答と全iframeの解放を確認できた。固定4Bにおける削減量・速度・物理メモリの推定には使わない。

### 実機と再開位置

iPhone 16e での固定4B生成、物理 RAM／GPU、最大安定トークン数は未検証。Bの承認後、main 統合、配備済み資産の確保、同一の親子成果物の公開と公開URLでの小型スモークが次の作業。Cで実OSとSafariの版を記録し、既存キャッシュのまま事前環境→接続→再利用→Output Headと予算→1トークン→1トークン10回→2→4（8の前提）→8→16の順に検証する。現行の入力上限128・生成上限16・総コンテキスト上限143を維持している。32／64の実機試行に先立ち、固定入力のコンテキストと全トークンの見積もり、診断ログ上限を再評価する。通常チャット経路は成功した実機経路の確認後にDで評価する。 [実機操作](docs/iphone-iframe-trial.md#iphone-16e-safari-の実機操作)

## 第5工程 B · 最終統合と4サイト公開

### B-1 · 復元と子Cの公開条件

- 統合前 main は `1baf0a69ba28f337a8aff289ec1be6e3ee463654`。統合候補 `integration/phase-five` の先端は `f8b6a8645b3098744f5a9d958320f81e941fd4b8`、PR #20 は `0a3aae0ddce3b974566118d0917a9de2fe37afcc`。PR #15・#17〜#20、#16 の採用コミット `2ce42d0`、#14 の診断保存 `afb2f87` が祖先にある。main に対するマージ試算は候補と同じツリー。並行中の推論改善計画と500 ms固定待機は今回の差分に含めていない。
- 親の直前配備ではソース `38869ca6d01bd7068466541b626e227ad037cf57`、通信プロトコル3。Actions 実行 `51013777238` と `51011947352` の配備アーカイブは0件。候補生成 `51013077989` には親候補 ZIP が残り、GitHub 記録の SHA-256 は `12f32a8d0bb272bd9309fdcdbd0a43b6c9bffd35996d565b2b70ad49120da904`。コネクタは取得できたが、Cloud 作業領域への転送は HTTP 403。候補ZIPが取れても、直前の親配備が追加した旧資産の全体はそのZIPから確定できない。 [直前の親配備](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51013777238) · [旧候補生成](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51013077989)
- 旧コミットの作業ツリーを分離し、同一のロックファイルと Node 24 で既知の2設定を再ビルドした。旧 Actions の2つのビルドログは各48資産で、親の許可オリジン設定による iframe JS が1件だけ異なっていた。各再ビルドのファイル名が対応するログと完全一致し、共通47資産は再ビルド間の SHA-256 も一致した。子Aの確定配備との共通17資産も SHA-256 が一致した。
- Cloud の直接HTTPは CONNECT 403 のため、復元専用ブランチ `recovery/phase-five-pages` で公開中の親から取得した実バイトを照合した。対象は両ビルドの和集合49資産と公開入口・ビルド識別子。復元処理には配備権限を与えず、`actions/upload-pages-artifact` でアーカイブだけを保存した。最終復元ランは `51553712090`（ブランチ先端 `2512729`）。52ファイル（49資産、親とiframeのHTML、build JSON）の SHA-256 を照合し、`github-pages` アーティファクト `17754184801` を保存した。ZIP の SHA-256 は `3d1cb2c29caab70643a0f1bc7d939597a31f89aa30ed9ecff1a4aa45230e30b7`、期限は2027-01-23 09:17 UTC。新候補と同名の11資産も内容が一致。公開識別子の応答を固定したローカルの引き継ぎドライランで、49資産の全ハッシュと新しい親の入口・識別子・サイト設定が保持された。 [復元アーカイブ](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51553712090)
- 公開再開時は、同一 main SHA の親子候補をビルドし、復元済みのラン ID を `previous_pages_run` に指定する。子サイトの旧入口と旧ハッシュ付き資産を削除せず、新しいバージョン用のディレクトリを別パスで先に配備すると親の切り替えまで旧接続を維持できる。公開親と同じ識別子からの旧資産引き継ぎを確認し、子A/Bの復元コミット `0f92bc7` を保持する。候補の子すべてと親を実URLで照合して小型スモークを実行する。
- GitHub の管理可能な Pages の一覧を確認した。既存の親と同一所有者の別リポジトリは同一オリジンで、既存の子A・子Bにも別のカスタムドメイン設定はなかった。現行成果物照合の対象は別所有者の HTTPS `github.io`。ユーザーが管理する別の個人アカウントまたは Organization の下に Pages 用リポジトリを用意し、Settings → Pages でブランチのルートから HTTPS 配備を有効にする。管理者からリポジトリの配備権限と親の Actions 変数更新権限を付与し、実際の HTTPS の `iframe-stage.html` URL を確認して `AXFORGE_IFRAME_STAGE_C_URL` に設定する。子CのURLは未確定。
- 経路 A／JSPI では既存親オリジンの固定 OPFS から必要な File と範囲を MessagePort で子へ渡すので、子Cに追加モデルダウンロードや恒久的なモデル複製は不要。B／Asyncify では子Cの一時 OPFS に Stage 3 または Output Head の範囲を配置し、連続同時保持ではなく大きい方の容量を検査する。対象の固定グラフは `onnx/decoder_model_merged_q4f16.onnx`。Stage 3 と Head の範囲は同グラフに対応する `onnx/decoder_model_merged_q4f16.onnx_data` と `onnx/decoder_model_merged_q4f16.onnx_data_1` を親が参照する。分離前の Stage 3 の論理外部参照量は883,930,112 B。子Cに実際に必要な一時書込量は固定グラフ分離後に手順14aで照合する。対象リビジョン `bb072268d0912bdc5cf4f41c8c6f53a03fd68624`。既存の2子方式と親キャッシュは維持し、移行・削除・再ダウンロードは実施していない。

### B-2 · 統合PRと回帰

[統合PR #21](https://github.com/AxsisAxsis0807/AxForge/pull/21)。候補のSHAで親・子の両方を再ビルドし、ローカルで照合した。main に必須チェックの追加設定はなく、候補 SHA で手動実行した GitHub Actions の親子ビルドと成果物照合は合格した。履歴を保持するマージコミット `1b936f968e6eef323c2a310a493bd8f15a5fdbb2` で main に反映済み。両親は当初 main と検証済み候補、マージ後のツリー `ff08cd8846dc375d4f590d316ac406898ef5df66` は候補と完全に一致。統合PRには本番復元専用ワークフローや推論コードの追加変更を含めていない。 [成果物CI](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51553007774)

- `npm run typecheck`、親と子の `npm run build`、`check-artifacts.mjs`、Node のコア／予算／配備／Queue Drain／CPU転送を含む6スイートに合格。ブラウザーで親子の同一／別サイト、ハートビートの誤爆防止、停止・再接続、破損JSPIからのAsyncify再試行、Tensor解放とCPU出力の旧Workerとのバイト一致、TokenizerとOPFS復旧UIを再確認した。
- 構成 A〜D で2ステップの出力 `[8,11,14,17]`／`[11,17,23,29]` と状態 `[2,3,4,5]`／`[3,5,7,9]` は一致した。経路 B／Asyncify と模擬別サイト A／JSPI の両方で、逐次のセッション／重みロード／Worker生成・終了は各8回、部分常駐は各7回、CPU追加コピーは0 B。予算不足時に逐次解放へ切り替わり、停止後に保持Workerと全iframeが解放された。公開環境とiPhoneの結果は未取得。

### B-3 · 公開と iPhone の引き継ぎ

親 `https://axsisaxsis0807.github.io/AxForge/`、子A `https://axforge-prep.github.io/axforge-stage/iframe-stage.html`、子B `https://axforge-runtime.github.io/axforge-stage/iframe-stage.html` は既存配備先。復元アーカイブは確保済み。4サイト公開の継続条件は子Cの公開先と配備権限。既存2子先行公開は別途承認待ち。現行の親 build ID `38869ca6d01bd7068466541b626e227ad037cf57` は復元ジョブで公開URLから確認済み。新しい本番 build ID、公開後の資産照合、公開小型スモークは未実施。

公開確認後の実機操作は [iPhone 16e Safari 手順](docs/iphone-iframe-trial.md#iphone-16e-safari-の実機操作) を使用する。通常タブで同一の親URLを開き、既存のサイトデータを保持する。13を1536 MiB、13bを256 MiB、13aを経路 A／JSPI、リソース再利用を Ultra Low Memory とする。合成比較と公開スモークを確認してから、事前準備で接続・WebGPU／JSPI／OPFS・小型モデル・固定キャッシュ、Output Head と実効1280 MiB を確認し、すべて通過した場合は手順15で固定1トークンを実行する。最初は子C欄を空にした A から開始。B は子Cを設定、C は子C空欄で Retained Stages、D は子Cを設定して Retained Stages。構成は一つずつ、同一入力で比較する。停止・異常は手順11で解放し、手順12のログに iOS／Safari のバージョン、入力、構成、build ID を添える。ページ終了時は同じURLを開いて直前の中断記録をコピーする。固定実4Bの単発・連続、端末メモリと実機の OPFS 再利用は未検証。第5工程Cは承認と実機ログを待つ。

### B-3再開 · 子Cの設定待ち

- main は `1b936f968e6eef323c2a310a493bd8f15a5fdbb2`。PR #21 のマージと `f8b6a86` とのツリー一致を再確認した。指定された子Cリポジトリは公開、既定は `main`、初期先端は `8277cde`。GitHub API は管理・書き込み権限を示すが、Pages 設定取得は HTTP 404、Pages 作成と Actions 権限取得は連携トークンに対して HTTP 403。親の `AXFORGE_IFRAME_STAGE_C_URL` の設定も HTTP 403。ブラウザーは未認証で親の設定を開けなかった。 [子Cリポジトリ](https://github.com/axforge-output/axforge-stage)
- 管理者側で子Cの **Settings → Pages → Deploy from a branch → main / (root)** を設定する。親リポジトリの **Settings → Secrets and variables → Actions → Variables** で `AXFORGE_IFRAME_STAGE_C_URL=https://axforge-output.github.io/axforge-stage/iframe-stage.html` を追加する。子Cの想定ホストは既存3サイトと別オリジン。実際のHTTPS配信と埋め込みは候補を配備してから照合する。
- 固定 main から指定の3子URLを含む候補をローカルで作成した。配備先リスト、親と可搬の子成果物の build ID `1b936f968e6eef323c2a310a493bd8f15a5fdbb2`、protocol 3、モデル revision `bb072268d0912bdc5cf4f41c8c6f53a03fd68624` とグラフ指紋を照合した。子Cを設定したビルドでは Stage 3 URL が初期表示される。欄を空にするか実機プリセットを使用すれば子Aへフォールバックし、部分常駐は別の選択項目。Route A／JSPI は親の既存OPFSから必要範囲を渡すため、子Cへのモデル移行や再ダウンロードは不要。
- 復元ラン `51553712090` の `github-pages`（ID `17754184801`）は有効で、旧親の52ファイルを照合済み。新候補と旧資産の同名11ファイルも SHA-256 が一致。子A/Bは、公開と main がいずれも `0f92bc7ced88b087f592d532a55a425cb1202abe`。切り替え前に両子のこの版と親バックアップを保持する。失敗時は子A/Bの入口・識別子を旧コミットに戻し、親を切り替え済みなら検証済み旧アーカイブを親の許可済み配備経路で再配備する。現行の通常公開フローはアーカイブを旧資産継承用に使うため、親アーカイブそのものの再配備経路も本番切り替え前に確認する。 [復元ラン](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51553712090)
- 配備ワークフローは起動していない。新しい公開 build ID、公開後の全4URL・A〜D・スモーク、端末上の固定4B、物理RAMと速度は未検証。既存OPFSの削除・更新は実施していない。公開後のiPhone操作とログ採取は直前の B-3 手順を使用する。

### B-3再開 · 配備権限の確認と切り戻しの実証

- 子Cの Pages 設定を API で確認した。公開元は `main` のルート、HTTPS は強制。親の Actions 変数は `main` の成果物CI `51568804907` のログで反映を確認した。親子成果物 build ID は `1b936f968e6eef323c2a310a493bd8f15a5fdbb2`、protocol 3、固定モデルリビジョン `bb072268d0912bdc5cf4f41c8c6f53a03fd68624`。 [成果物CI](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51568804907)
- 既存の Pages 許可ブランチ `feat/cross-site-iframe-inference` に、明示選択が必要な手動 `rollback_mode` を追加した。main の公開ワークフローは変更していない。preflight `51569077335` で旧アーカイブ52ファイル（旧資産49件を含む）の SHA-256 と、転送用候補の全バイトが main CI の同一実行の成果物と一致することを確認。ロールバック時は更新済みの子を履歴を残す復元コミットで戻し、親も切替済みなら同ブランチの `pages.yml` を `rollback_mode=restore` で手動起動して旧親の検証済みアーカイブを再配備する。切り戻しジョブは preflight で検証のみ、配備は未実施。 `1dbeb47` に、子C単独・全4サイトの公開バイト照合、旧資産49件と A〜D の公開ブラウザー検査を追加した。 [切り戻し事前検査](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51569077335)
- 子Cへの本番 Git push は HTTP 403。Github Git Data API の書込とコネクタのブランチ作成も HTTP 403。Cloud Runtime の GitHub push 権限確認は `Could not verify repository access for this GitHub push`。子C の `main` は `8277cdeee1b83a4278bbb8f0aef9d25ae7bbcccb` のまま。管理者が `axforge-output` Organization の GitHub Apps 設定で Codex の GitHub 連携に `axforge-stage` のアクセスと書き込みを付与する必要がある。手動の場合は検証済みのバンドル `axforge-output-1b936f9.bundle` の `candidate`（`51859d9437bdba6a7daae8d7637f42d0bcc26f6c`）を、先端が `8277cde` のときに子Cの `main` に通常の fast-forward で反映する。
- 親と既存子A/Bへの本番更新は未開始。A/B の `main` は `0f92bc7ced88b087f592d532a55a425cb1202abe`。再開時は子Cの切替後に `rollback_mode=child-c` で実URLと全配備資産を照合し、子A/Bを旧資産を残して更新する。親は `candidate_run=51568804907`、`previous_pages_run=51553712090` で配備し、`rollback_mode=verify-live` で新しい公開状態を検証する。端末OPFS、iPhone操作、固定4B推論は未実施。公開後の手順とログ採取は前節のとおり。

### B-3本番切り替え · 公開後の検証

- 子Cの Codex 連携の書き込み権限を再確認した。Git Data API の書き込みと既存コミット `51859d9437bdba6a7daae8d7637f42d0bcc26f6c` の fast-forward が成功。Cを先に公開し、実URLから取得した配備ファイル52件を既存CI成果物と SHA-256 で照合した。 [子C配備](https://github.com/axforge-output/axforge-stage/actions/runs/51752225022) · [子C公開照合](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51752320112)
- 子Aを `6ae78e1ddef83e1aa08c931132d811ce232d42b9`、子Bを `6a95eed6dcbd23e5417cb4d99c251cc1f3300dcc` へ更新後、親を `candidate_run=51568804907`、`previous_pages_run=51553712090` で公開した。親・全子の build ID は `1b936f968e6eef323c2a310a493bd8f15a5fdbb2`、protocol 3、revision `bb072268d0912bdc5cf4f41c8c6f53a03fd68624`。旧親資産49件を保持。旧入口の復元コミットは子Aが `4210225123e6f8e7f29ecfb6662b0d999aec47b7`、子Bが `c379a5e98b7ff226e9d865bc4752c12cb041b2c0`。配備に使ったアプリソースとリビジョンは従前の候補のまま。 [子A配備](https://github.com/axforge-prep/axforge-stage/actions/runs/51752448339) · [子B配備](https://github.com/axforge-runtime/axforge-stage/actions/runs/51752447978) · [親配備](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51752533995)
- 親配備の手順で公開URLの HTML・JS・WASM と識別子を照合した。Chromium の公開基本スモークで、JSPI／Asyncify の Head出力／状態の一致、順序どおりの iframe 接続、予算超過の拒否、解放、検査用 OPFS の保持を確認した。実機利用者の OPFS は変更・削除していない。
- iPhone 16e Safari では親の公開URLを通常タブで開き、既存サイトデータを保持する。事前に Output Head 分離と予算を確認する。基準Aは Stage 3 URL を空欄、経路 A／JSPI、Ultra Low Memory、1536 MiB／256 MiB。事前準備がすべて成功した場合に限り、手順15の固定入力1トークンへ進む。Bは子C URLを設定、Cは空欄＋Retained Stages、Dは子C URL＋Retained Stages。異常時は手順11で停止、手順12でログをコピーし、iOSとSafariの版・構成・試行段階を添える。端末の固定4B、物理RAM、速度、既存実キャッシュの状態は未検証。 [親](https://axsisaxsis0807.github.io/AxForge/) · [子A](https://axforge-prep.github.io/axforge-stage/iframe-stage.html) · [子B](https://axforge-runtime.github.io/axforge-stage/iframe-stage.html) · [子C](https://axforge-output.github.io/axforge-stage/iframe-stage.html)
- 追加公開検証は成功。親92件、各子52件を実URLから取得して SHA-256 を照合し、旧親資産49件もバイト一致。Chromium で全A〜Dが2ステップ出力 `[8,11,14,17]`／`[11,17,23,29]`、継続状態 `[2,3,4,5]`／`[3,5,7,9]` で一致した。検査上のセッション／Worker終了は逐次A/Bが各8、部分常駐C/Dが各7、追加CPUコピーは0 B。保持予算不足から逐次解放への切り替え、全iframe解放と再接続も合格。第5工程B-3の公開検証を終了し、利用者の実機ログを待つ。 [全4サイトの公開検証](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51752669600)
