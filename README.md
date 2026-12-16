# AxForge
Axion Subspecies

## 開発とプレビュー

Node.js 20.19 以降の 20 系、または 22.12 以降を使用します。

```sh
npm ci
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
