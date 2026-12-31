# Native Phase 1 — ORT Test 01

- 対象HEADは 54759f5410872de52f1c6013393467b9c58228a4。旧IPAの Actions 52913697311（53fe02aa91c4f667242d2a0988ed55540e05757e）は成功。iPhone 16eへの上書き、起動、カウンター維持、ORT 1.30.0表示はユーザー報告。旧IPAでは演算未実行。
- 今回の差分は .github/workflows/native-build.yml、native/project.yml、native/tools/build_ort.sh、native/tools/generate_smoke.py、native/App/ORTBridge.h、native/App/ORTBridge.m、native/App/AxForgeApp.swift と本記録。
- Full ORTのソース・構成を保持。キャッシュは同一キーの範囲で復元し、ファイルハッシュ・arm64・iOSリンクを検査して不合格ならソースから再生成。ブランチ単位で直列化し、実行中のビルドを維持。さらに更新された場合はGitHubが待機中の実行を置き換える。
- 合成 Add と FP16 hybrid演算を収録。LinearAttention は 32 heads × 128、gated_delta、chunk_size 64。Convは8192チャネル、状態は [1,8192,3]。どちらも4回の1トークン実行で前回の出力状態を次回へ受け渡す。
- 事前に固定したFP16許容誤差は abs(actual-reference) ≤ 2^-8 + 2^-8 × abs(reference)。FP16の1付近の4 ULPを基準とし、短い系列の状態の丸めと演算差を許容する。Addは完全一致。各状態と出力を比較し、実機の再初期化後は出力と状態のバイト列のSHA-256も照合。
- 端末表示は物理フットプリント、追加使用可能メモリ推定、サンプル最大値、解放前後、温度状態、単調時計によるセッションとRunの計測。総RAMは既存端末診断に保持。
- このチェックポイントのローカル検証はPython構文、YAML読み込み、シェル構文。LinuxにXcodeなし。Python依存インストールはCloudプロキシ接続エラー。macOS Actions の結果と IPA は下記に記録。iPhone演算は未確認。

## 再開地点

対象ブランチにコミット後、該当SHAの Native IPA 実行を確認。host CPU比較、Objective-C/Swiftコンパイル、arm64リンク、IPA収録・ZIP・SHA-256を通し、Actions IDとartifactをここに追記する。iPhoneでは現カウンターを控え、同じ署名経路で上書き後に「Run all tests」を選び、全4項目と再初期化結果を確認して結果をコピーする。終了後に再起動してカウンターを照合する。実機の合格確認後に次工程の移行を判断する。

## 自己監査チェックポイント

1. 必須仕様 — スコープの差分を比較。変更はnativeプロトタイプと専用workflow。ORTの公式固定SHA、iOS 17.0、arm64、Release、既存Bundle IDと保存キーを照合。
2. 数値 — 調査報告にあったConv状態幅8192を反映。独立したスカラーConvとヘッド別行列演算で、FP16参照の4ステップと全状態を再計算し、完全一致。CIでのORT比較は各ビルドで別途判定。
3. 寿命 — ORTステータス、部分取得した入力／出力、型・形状情報、状態、セッション、オプション、環境の解放経路を照合。状態移譲は全出力の検証後。ARCを明示し、Run直後のテンソルが生存している地点でメモリをサンプル。
4. ビルドと配布 — YAMLと全シェルブロックの構文を確認。合成キャッシュで同一内容、バイナリ改変、シンボリックリンクの変更を検証。macOSのリンクと実際のアーカイブ検査はActionsの結果で判定。
5. 既存機能と実機手順 — カウンターの保存キー、Bundle ID、Metal/OS/既存物理RAM表示を照合。テストを明示操作に限定し、逐次実行とコピー、失敗メッセージを確認。実機での表示・演算・上書き保持は未確認。

初回実装コミット 0c88cf1028a0cb1e773597575bcc65df46e52cdb の Actions 52933323121 で、合成モデルの生成・構造検証・macOS CPU上での数値照合が成功。監査で修正した8192チャネルのConvを含むIPAは後続コミットのActionsで判定する。

修正版のビルド対象SHAは 0eb8f56109d9f16999e32d1702f12ab89b34e08e。Actions 52935464041 はキャッシュ再利用で成功。初回のソースビルドの参考所要時間は旧Actions 52913697311で56分24秒。

## 最終自動検証 — 実機検証待ち

- IPAビルド対象は 0eb8f56109d9f16999e32d1702f12ab89b34e08e。初回の Actions 52933323121 は公式ソースビルド、キャッシュ保存、リンク、IPA生成に成功。最終 [Actions 52935464041](https://github.com/AxsisAxsis0807/AxForge/actions/runs/52935464041) はそのキャッシュを復元し、ファイル整合性、arm64、iOSリンクを再検査。ORTの再ビルドは実行されなかった。
- 最終macOS CPUでは Add 3回、CausalConvWithState 4回、LinearAttention 4回の構造・型・形状・有限値・参照値の照合が成功。Swift/Objective-C、iOS arm64リンク、合成モデルとORTフレームワークとライセンス・第三者通知のIPA同梱、ZIP整合性、SHA-256生成も成功。
- [AxForgeNative-unsigned artifact 18320217497](https://github.com/AxsisAxsis0807/AxForge/actions/runs/52935464041/artifacts/18320217497) に IPA と IPA用SHA-256ファイルを格納。署名とiPhone 16e上の確認は従来のSideInstaller手順で実施する。
- 次の再開地点はiPhone 16eの上書き検証。既存カウンターを控え、同じ署名経路で上書きし、カウンター、ORT 1.30.0、3つの演算と状態の再現性、時間・メモリ・温度表示を確認してコピー。再起動後のカウンター値も照合する。4Bモデルの次工程は実機結果を確認して判断する。

## 固定モデル統合の再開記録

基準は native/phase1 の 550ede1534bfa372a9e0c688d013069e7bb3bfd8。Cloud の既存 checkout 1b936f9 は45コミット前で作業差分なし。Git HTTPS はプロキシ接続を確立できず、GitHub コネクタでブランチを比較。同コネクタから取得した19変更ファイルはすべて blob ID を照合し、別ディレクトリに基準スナップショットを復元した。

- 実装中の差分は native/App/ModelStore.swift、native/App/ModelStorageSection.swift、native/App/AxForgeApp.swift、本記録。固定グラフ2本と外部重み3本（計2,801,597,146 B）を対象に、明示取得、HTTP範囲再開、容量確認、段階保存、SHA-256・サイズ、世代ディレクトリ公開、取消、再試行、確認付き削除を追加。OSの更新をまたぐ保存先として Application Support を選択し、再取得可能な取得物はバックアップ対象外とした。同じ重みは個別パスで保存する。
- 既存 Actions 52935464041 のビルド成功を GitHub で再確認。合成演算は NATIVE_ORT_TEST01.md の Build 13 実機報告に従い成功。新規コードや4Bモデルの成功を示す結果ではない。
- HEAD の Actions 52966565554 は成功。CPU出力転送比較の再検証ステップも成功。Webの累計14本は引継ぎ報告。キャッシュ無効モード、公開環境専用テスト、残存移植監査は未完了。
- 今回のローカル検証は復元した19ファイルの blob ID、および固定グラフ一覧のリビジョン、パス、サイズ、ダイジェスト定数の照合。Swift/Xcodeがなく新規コードのコンパイルは未実行。Hugging Face への取得試行はCloudプロキシ接続エラー。アプリの HTTP Range 動作、容量不足、キャンセル復旧、破損修復は未実行。新規Actions・IPAなし。

### 差分の自己監査

1. 必須仕様。重みとグラフの保存処理まで。Tokenizerと生成設定は固定サイズ・ハッシュの根拠を入手してから同世代の管理に追加する。現状ではグラフの確認表示だけを行う。
2. 数値。Webの候補実装とEOS優先順、既存状態の形状を確認。15ケースのNativeパリティ、64状態と実推論の実装、参照数値比較は未着手。
3. リソース。範囲応答と書込バイト数を検査。書込は256 KiB、SHA-256は1 MiB単位。取消や応答不正時は範囲の開始位置に戻す。公開はすべてのファイル検証後。ダウンロード同士の並行操作は共有actorで拒否する。強制終了とストレージ枯渇後の挙動は実機で確認が必要。
4. データ保全。Web、Bundle ID、diagnosticCounterの変更なし。削除対象は専用リビジョンのディレクトリのみ。上書き保持と既存データの回帰確認は未実施。
5. 再現性。既存のORTキャッシュとビルド設定は維持。パッチをブランチ基準で照合。新規コンパイルと実機の検証は未実施。5観点は今回の差分のみで、統合後の監査は未実施。

### 次の再開地点

対象ブランチを取得できる環境で本差分を適用し、固定Tokenizer・設定ファイルの信頼できるサイズとSHA-256を取得する。Webの standaloneTokenizer、tokenizerCache、tokenizerComparison を基準に実装し、既存15ケースの一致と保存の障害復旧を確認して Checkpoint A の実機試験に進む。CPUの完全グラフと共有インターフェースは独立して先行実装できるが、Checkpoint B/C の合格はそれぞれの実機結果に依存する。A/B/C はすべて未合格。

## Checkpoint A — 固定Tokenizerの統合

- Graph保存パッチを最新 550ede1534bfa372a9e0c688d013069e7bb3bfd8 に適用し、4ファイルだけの fast-forward を確認。native/phase1 上のコミットは c75ba5e37b92bea7bf3507918c61c7f07a4944bc。初回の Native IPA Actions は 52975783640。
- 固定リビジョンの Hub tree からサイズと Git blob/LFS ID を照合するビルド手順を追加。実体から得た SHA-256 とサイズのマニフェストを IPA に収録する。Tokenizer重み、設定、テンプレートはアプリの明示取得時にグラフと同じ世代へ段階保存し、検証して公開する。IPAには配布アセット本体を含めない。
- native/App/NativeTokenizer.swift と native/tools/tokenizer-* で既存 Web の standaloneTokenizer と15ケース定義を共有し、Transformers.js 独立参照と Node・macOS JavaScriptCore・実機で照合する。Nativeでの停止条件には設定の優先順から得たEOS IDを使う。モデル推論は開始しない診断ボタンを追加。
- ローカルでは Node スクリプトの構文と Python の構文を確認。実アセットの取得、Node/JavaScriptCore の15ケース、Swiftコンパイル、IPAは同コミットのActionsで確認する。実機での取得・再起動・上書き・15ケースの結果は未確認。
- 次は初回ビルドおよびTokenizerビルドの Actions ID、失敗時の該当段階を確認し、本記録に追記する。Checkpoint A は実機結果待ち。Checkpoint B/C は別途 CPU ブリッジと生成ライフサイクルを実装し、合格には実機結果が必要。
