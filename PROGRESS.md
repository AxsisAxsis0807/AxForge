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
