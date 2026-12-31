# Native Phase 1 — ORT Test 01

- 対象HEADは 54759f5410872de52f1c6013393467b9c58228a4。旧IPAの Actions 52913697311（53fe02aa91c4f667242d2a0988ed55540e05757e）は成功。iPhone 16eへの上書き、起動、カウンター維持、ORT 1.30.0表示はユーザー報告。旧IPAでは演算未実行。
- 今回の差分は .github/workflows/native-build.yml、native/project.yml、native/tools/build_ort.sh、native/tools/generate_smoke.py、native/App/ORTBridge.h、native/App/ORTBridge.m、native/App/AxForgeApp.swift と本記録。
- Full ORTのソース・構成を保持。キャッシュは同一キーの範囲で復元し、ファイルハッシュ・arm64・iOSリンクを検査して不合格ならソースから再生成。ブランチ単位で直列化し、実行中のビルドを維持。さらに更新された場合はGitHubが待機中の実行を置き換える。
- 合成 Add と FP16 hybrid演算を収録。LinearAttention は 32 heads × 128、gated_delta、chunk_size 64。Convは8192チャネル、状態は [1,8192,3]。どちらも4回の1トークン実行で前回の出力状態を次回へ受け渡す。
- 事前に固定したFP16許容誤差は abs(actual-reference) ≤ 2^-8 + 2^-8 × abs(reference)。FP16の1付近の4 ULPを基準とし、短い系列の状態の丸めと演算差を許容する。Addは完全一致。各状態と出力を比較し、実機の再初期化後は出力と状態のバイト列のSHA-256も照合。
- 端末表示は物理フットプリント、追加使用可能メモリ推定、サンプル最大値、解放前後、温度状態、単調時計によるセッションとRunの計測。総RAMは既存端末診断に保持。
- このチェックポイントのローカル検証はPython構文、YAML読み込み、シェル構文。LinuxにXcodeなし。Python依存インストールはCloudプロキシ接続エラー。新規Actions・IPA・iPhone演算の結果は未確認。

## 再開地点

対象ブランチにコミット後、該当SHAの Native IPA 実行を確認。host CPU比較、Objective-C/Swiftコンパイル、arm64リンク、IPA収録・ZIP・SHA-256を通し、Actions IDとartifactをここに追記する。iPhoneでは現カウンターを控え、同じ署名経路で上書き後に「Run all tests」を選び、全4項目と再初期化結果を確認して結果をコピーする。終了後に再起動してカウンターを照合する。実機の合格確認後に次工程の移行を判断する。

## 自己監査チェックポイント

1. 必須仕様 — スコープの差分を比較。変更はnativeプロトタイプと専用workflow。ORTの公式固定SHA、iOS 17.0、arm64、Release、既存Bundle IDと保存キーを照合。
2. 数値 — 調査報告にあったConv状態幅8192を反映。独立したスカラーConvとヘッド別行列演算で、FP16参照の4ステップと全状態を再計算し、完全一致。CIでのORT比較は各ビルドで別途判定。
3. 寿命 — ORTステータス、部分取得した入力／出力、型・形状情報、状態、セッション、オプション、環境の解放経路を照合。状態移譲は全出力の検証後。ARCを明示し、Run直後のテンソルが生存している地点でメモリをサンプル。
4. ビルドと配布 — YAMLと全シェルブロックの構文を確認。合成キャッシュで同一内容、バイナリ改変、シンボリックリンクの変更を検証。macOSのリンクと実際のアーカイブ検査はActionsの結果で判定。
5. 既存機能と実機手順 — カウンターの保存キー、Bundle ID、Metal/OS/既存物理RAM表示を照合。テストを明示操作に限定し、逐次実行とコピー、失敗メッセージを確認。実機での表示・演算・上書き保持は未確認。

初回実装コミット 0c88cf1028a0cb1e773597575bcc65df46e52cdb の Actions 52933323121 で、合成モデルの生成・構造検証・macOS CPU上での数値照合が成功。監査で修正した8192チャネルのConvを含むIPAは後続コミットのActionsで判定する。

修正版のビルド対象SHAは 0eb8f56109d9f16999e32d1702f12ab89b34e08e。Actions 52935464041 は初回のキャッシュ作成が終わるまで待機中。初回のソースビルドの参考所要時間は旧Actions 52913697311で56分24秒。
