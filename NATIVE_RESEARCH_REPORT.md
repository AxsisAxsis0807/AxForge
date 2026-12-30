# AxForge Native 技術調査

2026-12-30。調査対象は native/phase1。実機の直接測定なし。

## 0. 基準の固定

- 仕様 blob: NATIVE_RESEARCH.md b5a2ea9a59891e3bea38dd6eff2a35ef5721d605、NATIVE_REQUIREMENTS.md 34cbc661c2695e335ba0e2e5dcb56cbaca52ae34、NATIVE_MIGRATION.md 7f0f0070b5378a2181ed8e53e2926368067daf34、NATIVE_INFERENCE_CONTRACT.md 34a93fc6aaa21d518456375eec0f52cdeb8c2b58。
- iPhone 16e / iOS 27.2.1、PC・追加費用・TestFlight不要、Actions macOSでIPA、SideInstaller、固定bundle ID、Web維持。固定モデルは onnx-community/Qwen3.5-4B-ONNX-OPT q4f16 revision bb072268d0912bdc5cf4f41c8c6f53a03fd68624。変更は承認ゲート。PDF・履歴・Markdown・停止・テーマ・GitHub編集/PRを維持。
- recipe.ts (blob 906cb2039371c979c0daaf23d73d6fe5f52f5d78) はデコーダ、分離embedding、外部重み、tokenizerをピン留め。native/project.yml (blob fc9a9edf9a7c44801b208b1d6012006fefd7fdc0) は iOS 17 deployment target、Swift 5、ソース App、bundle ID com.axsis.axforge.native。

再開地点: 工程1。固定decoder/embeddingのONNXメタデータを実査し、ORT iOS配布・CPU/CoreMLのkernel coverageをソースと対応づける。重み本体の再取得は不要。
