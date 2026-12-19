# AxForge
Axion Subspecies

## 開発とプレビュー

Node.js 20.19 以降の 20 系、または 22.12 以降を使用します。

```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run dev
```

ブラウザで `http://localhost:5173/` を開きます。プロダクションビルドを確認する場合は、次のコマンドを実行して `http://localhost:4173/` を開きます。

```sh
npm run typecheck
npm run build
npm run preview
```

iPhone など別端末から同一ネットワーク経由で確認する場合は、`npm run dev -- --host 0.0.0.0` を起動し、開発機の LAN アドレスのポート 5173 にアクセスします。コードコピーを実機で検証する場合は HTTPS プレビューを使用してください。

## Phase 1 第1回

ローカル推論は未接続です。送信したユーザーメッセージとチャット履歴は同じページセッション内で確認できます。再読み込みすると消去されます。

検証結果と次工程の接続点は [PROGRESS.md](./PROGRESS.md) に記録しています。

## iPhone でローカル推論を検証する

Safari 26 以降の iPhone で、認証付き HTTPS プレビューを Safari のタブとして開きます。Cloud 環境では **Edit Environment → HTTP Previews** にポート **4173** を追加し、このチャットに適用します。Cloud 内のアプリは次のコマンドで起動できます。

```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run build
npm run preview -- --host 0.0.0.0 --port 4173 --strictPort
```

`ONNXRUNTIME_NODE_INSTALL=skip` は、ブラウザビルドで使用しない ONNX Runtime Node の追加ネイティブバイナリの取得を省きます。
公開先を別途選ぶ場合は HTTPS と JavaScript モジュール、`application/wasm` の配信を用意します。現構成の ONNX Runtime はシングルスレッドのため COOP / COEP によるクロスオリジン分離を要求しません。モデル配布元とリダイレクト先への通信には、ブラウザからの CORS 付き取得が必要です。

iPhone 16e での三段階実4B試験と親子の公開設定は [実機検証手順](docs/iphone-iframe-trial.md) を参照してください。

1. 画面上部の **推論検証** を開き、WebGPU と `shader-f16` の表示を確認します。
2. 数 GB の通信とストレージが利用できる状態で **モデルをダウンロード** を選びます。
3. 取得完了後に **モデルを読み込む** を選びます。
4. 短い文章を入力して **推論を開始** します。初回は日本語、英語、短いコード生成を別々に試してください。
5. 生成停止と連続生成を確認し、**モデルを解放** した後に同じキャッシュから再読み込みします。**診断結果をコピー** で GPU 制限、計測結果、エラーを共有できます。

取得・初期化・生成の間は Safari を前面に保ってください。モデルはブラウザの OPFS に保存され、Safari のサイトデータ管理やストレージ制約によって消去されることがあります。推論の入力と生成は端末内で処理します。

## GitHub Pages（iPhone 実機検証）

初回のみ、リポジトリの [Settings → Pages](https://github.com/AxsisAxsis0807/AxForge/settings/pages) で Build and deployment の Source を **GitHub Actions** に設定してください。設定後、[Actions](https://github.com/AxsisAxsis0807/AxForge/actions) の `Deploy AxForge to GitHub Pages` を main で実行します。以降は main への push で自動ビルド・配信されます。

予定 URL: https://axsisaxsis0807.github.io/AxForge/

ワークフローは Node.js 24、`ONNXRUNTIME_NODE_INSTALL=skip`、`npm ci`、`npm run build -- --base=/AxForge/` を使用し、dist のみ配信します。ローカル開発の設定は変更しません。Pages は公開サイトです。認証情報・モデル重み・端末内のチャット履歴を配信物に含めないでください。Pages へのデプロイと iPhone 実機推論の成功は別に確認してください。
