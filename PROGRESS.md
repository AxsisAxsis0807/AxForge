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
