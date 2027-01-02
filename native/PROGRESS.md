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

### Checkpoint A Actions結果

- c75ba5e37b92bea7bf3507918c61c7f07a4944bc の Actions 52975783640 は成功。保存処理の iOS arm64 コンパイルと旧合成モデルの回帰を確認。
- 8dbcac2e933030c5f83151c068974a801504e9fb の Actions 52976172051 は固定ファイルの Git/LFS 整合性と SHA-256 算出、Node と macOS JavaScriptCore の全15ケースの完全一致、既存 ORT キャッシュの再検査、iOS arm64 ビルド、IPAアーカイブ検査を通過。署名なし artifact は 18334174384。Open/SideInstaller、取得中断からの再開、破損修復、再起動・上書き保持、アプリ内15ケースは実機未確認。
- Actions で確認した5件のサイズ・SHA-256を native/tools/tokenizer-pins.json に固定した。以後は Hub の Git blob/LFS 照合に加えこの記録と一致した場合だけ IPA を生成する。

## CPU完全グラフ統合候補 — Checkpoint B/C

- native/App/ORTBridge.h と ORTBridge.m に ORT 1.30.0 CPU と未変更のモデルファイルをパス指定で読み込むブリッジを追加。FP32 embedding、INT64 mask/position/logit count、64個のFP16状態、全入力の一括Prefill、1 tokenずつのDecode、FP16 logitsの有限性検査とgreedy選択、RunOptionsのTerminate、状態とセッションの解放を実装。
- native/App/NativeInference.swift にUI非依存の準備、ロード、状態、ストリーム、停止、エラー、解放、計測、削除の入口を追加。モデル参照中はストアのリースにより削除・修復を拒否。生成競合を拒否し、正常なEOS・上限と停止・失敗を区別する。
- native/App/InferenceDiagnosticSection.swift と AxForgeApp.swift に操作を追加。1/16トークン、明示した512トークンの診断範囲、TTFT、メモリ、温度、端末で最後に開始した工程、比較用JSON。プロセス強制終了時は最後の工程の記録を調べる。製品コンテキストの上限は未計測。
- native/tools/reference-cpu.py は固定ファイルの検証後に参照CPUを実行し、デバイスの比較用JSONと greedy token IDs・最大logit・top-2差を比較する。実モデル比較は未実行。数値の閾値は設定せず、差分を診断出力する。
- 次の再開地点は同コミットのActionsでコンパイルを確認し、必要に応じて修正すること。実機では Checkpoint A の後、Bで1 token、Cで16 token・停止・解放・再ロード・再生成を個別に確認する。メモリ不足時は最後に開始した工程を回収し、精度・モデルを変更せず原因を特定する。

### 今回の差分の自己監査

1. 仕様。固定モデル、Bundle ID、保存キー、Web版を照合。UIに明示された長さを超える入力はエラーにする。ストリームのEOS・上限・取消・失敗を分離。Checkpoint A の端末操作、B/C全体の実機確認は残る。
2. トークナイザーと数値。Actions上の2実装・15ケースを確認。Cの状態名生成をGCCでコンパイルし、Webグラフ定義の64入力・出力名、rank、FP16型、初回形状と一致。完全グラフの数値・トークン参照実行は未実施。
3. リソース。Workerの直列実行、停止時のrun options寿命、部分出力の解放、64状態の一括更新、終了待機、サンプル数上限、モデルの使用リースを静的確認。端末のピーク、メモリ警告、発熱、異常終了は未検証。
4. データ保全。ネイティブと専用workflowの変更のみ。Web回帰14本の結果は引き継ぎ。キャッシュ無効・公開環境専用・残存移植監査は未完了。更新後の保存確認は実機で行う。
5. ビルド。AのIPAの成功と既存ORTキャッシュ再利用をActionsで確認。今回追加のPython/Node構文とCの状態表をCloudで確認。B/Cの実機と参照実行は新しい端末報告で判断する。

### 参照CPUの自動検証

- CPU実装のコミットは 24ff2aba6f4eebb731544e1d7afca8902c0408f2。Native IPA の Actions は 52977098864。
- .github/workflows/native-cpu-reference.yml を追加。公開リポジトリの標準 Ubuntu ランナーで固定モデルの5ファイルをSHA-256・サイズ検証し、既定の診断プロンプトを独立の Transformers.js で整形、ORT 1.30.0 CPUでPrefillと16トークンを実行する。成果物はトークンID・最大logit・top-2差・入力ID。iPhone側の一致とは別判定とする。
- 検証対象プロンプトは「Explain in one paragraph how a seed grows into a plant.」。実機の同じ入力と16トークンで「Copy token comparison data」のJSONを取得し、固定モデルがある参照ホストで `python native/tools/reference-cpu.py /path/to/model --device device.json` を実行して比較する。差があれば最初に異なる位置を調べる。

- 参照 Actions 52977245901（22035bbb2e883145fd1db64a086b200afce422fb）成功。固定ファイル5本を照合し、Linux CPU/ORT 1.30.0で入力の一括Prefillと16回のトークン選択を実行。全64状態の形状・型・有限性を各ステップで検査した。選択IDは 4350, 264, 10014, 11496, 303, 14037, 16665, 440, 24719, 30137, 11, 39026, 11, 321, 22817, 11。参照 artifact 18333764195 に入力ID、出力ID、最大logit、top-2差を収録。iPhone出力との一致は未確認。

### CPU候補のリソース監査による修正

- Tokenizer診断もモデル使用リースを取得し、診断中のモデル削除・修復・重複ロードを防ぐ。未受理の範囲応答と取消時はURLSessionのデータタスクを終了する。
- メモリ警告と重大な発熱では生成の停止を待ってからセッションを解放する。ロード中は作成処理が戻り次第、作成されたセッションを破棄する。固定モデルファイルは保持する。
- IPAに配布するトークナイザーJSの依存パッケージのライセンスと通知をFixturesへ収録し、既存のIPA展開後バイト照合に含める。
- ローカルで更新したNodeスクリプトの構文を確認。Swiftの再コンパイル、IPAの通知収録、メモリ警告時の停止・解放はそれぞれActionsと実機確認が必要。

### 現在のビルド待機

- リソースと通知の修正は 88c480ad5d110fdb89b9e7443382db96bab3d84d。Native IPA の Actions は 52977843353。CPU初版の Actions 52977098864 の後に同じmacOSキューを使用する。
- 基準 550ede1534bfa372a9e0c688d013069e7bb3bfd8 からのリモート差分18ファイルを再照合。変更は native と専用Actionsのみ。
- Checkpoint AのIPAは artifact 18334174384。B/Cの候補は上記ActionsのSwift/Objective-CコンパイルとIPAの結果を確認し、失敗時はログの該当箇所から再開する。B/Cは署名なしIPAができた後も実機確認と参照比較が必要。

- CPU初版 24ff2aba6f4eebb731544e1d7afca8902c0408f2 の Actions 52977098864 は成功。合成演算、固定Tokenizerの15ケース、既存ORTキャッシュ再利用、iOS arm64 Swift/Objective-Cコンパイル、署名なしIPA検査を通過。artifact は 18335985422。iPhone上の完全グラフのロードと生成は未確認。
- 同ビルドのAxTensorで、ORTの型・rank取得がすべて成功した場合だけ読まれる出力変数2個にコンパイラの初期化警告が出た。既存の画面方向警告も継続。これらの警告単独のためのIPA再生成は行わない。次の関連修正で出力変数を明示初期化する。
- リソース修正版の Actions 52977843353 の初回ジョブ 164032312788 は、macOSランナー待機後に cancelled となり、workflow は failure と記録された。コンパイルは未開始。ジョブログは取得できず、取消原因は特定できていない。同じコミットからジョブの再実行を開始し、新ジョブは 164040317859。
- iOSの範囲再開に必要なHTTP前提を独立検証するため、Native fixed CPU reference に Range確認ジョブを追加した。固定10ファイルについてアプリと同じ8 MiB境界、先頭と末尾の応答コード、Content-Range、バイト数を確認する。既存の完全モデル参照を重複実行しないよう、以後の完全参照は標準ランナーへの明示 dispatch で実行する。
- Range検証 Actions 52981321815（4a29db86f9226d1cc6c1dbd46a83788906618918）は成功。対象10ファイルの14リクエストすべてで HTTP 206、期待した Content-Range、バイト数を確認。完全グラフの再ダウンロードと参照の再実行は省略した。検証対象は配信元のHTTP挙動で、iOSのURLSessionや保存処理の実機検証は残る。

### 最新CPU候補のIPA検証結果と実機への引継ぎ

- Actions 52977843353 の再実行（ジョブ 164040317859）は成功。対象実装SHAは 88c480ad5d110fdb89b9e7443382db96bab3d84d。合成演算、固定Tokenizerの15ケース、既存ORTキャッシュ再利用の検査、iOS arm64 Swift/Objective-Cコンパイル、Tokenizer通知を含むIPAの展開照合、ZIP・SHA-256を通過。最新版の署名なしIPAは artifact 18336983351。
- 実機の順序は A → B → C。A は同じ署名経路の上書き、明示取得・中断/再開・再起動、アプリの「Verify 15 tokenizer cases」で判定する。B は「Load verified model」でロードし、既定の診断入力で1トークンの生成を確認。C は16トークン、停止、セッション解放、同じプロンプトでの再実行を確認する。Aの上書き保持を実際に調べる場合は A の artifact 18334174384 で取得後に最新版へ更新し、既存カウンターとモデルを再確認する。
- 参照 artifact 18333764195 と実機の「Copy token comparison data」のJSONを照合する。初回ロードが失敗した場合は「Read last inference stage」で停止箇所・物理フットプリント・追加使用可能メモリ・温度を記録する。iPhone 16eの実推論、パリティ、解放・再実行、保存/上書き保持は未確認のため、完了判定は保留。

## バックグラウンド実行と自動復旧

基準は native/phase1 の bb77343d12384df650585d7650190f57b044ebe4。既存 Cloud checkout は Web の main だったため、GitHub コネクタから native ソースを取得して作業。Git HTTPS はプロキシ接続不可。モデルのリビジョン、量子化、ORT演算、Bundle ID、既存のモデル保存パス、カウンターキー、Web版を維持した。

- モデル取得は固定識別子の Background URLSession と既存のHTTP Range・SHA-256検査を使用。要求単位はファイルの残り全体。配信応答と長さを検査し、既存部分ファイルへ追記する場合はジャーナルで中断後に巻き戻す。アプリ再起動時は取得意思、既存OSタスク、保存済み範囲を照合。検証済みディレクトリへの公開は全ファイル検証後。
- CPU推論は iOS 26 の BGContinuedProcessingTask を要求し、API非対応・要求拒否では画面に前景モードを表示。メモリ警告または重大な発熱で停止してセッションを解放する。iOSの割当時間は端末とOSの判断に依存する。
- 推論チェックポイントはタスクIDと入力、生成済みトークンとテキスト、工程と状態、日時、エラー、再試行回数をアトミックに保存。保存済みトークンを固定モデルで逐次再実行し、各IDと保存済みテキストのUTF-8接頭辞を検査。過去のテキストは再送しない。手動停止の記録は実行中のチェックポイント更新から独立。自動復旧は連続2回まで。未知のプロセス終了原因は推測せず、最後の工程・トークン位置を表示する。
- iOSの終了予告で保存済み地点への復帰を案内するローカル通知を要求。突然のプロセス終了では即時通知を保証できない。予約監視通知は正常終了時との競合による誤通知を考慮し採用しなかった。
- Linux 上で plist と workflow YAML を読み込み確認。macOS のコンパイル、チェックポイントの自動テスト、IPA生成、実機の挙動は初回 Actions と実機で判定する。

### 5観点の自己監査

1. 要求と入口。モデル操作・推論・通知・再起動経路を静的確認。iOS APIの登録・システム起動は実機待ち。
2. 出力と状態。保存したトークンごとに再実行時の一致、テキストのバイト単位照合、更新後のUI発行順を確認。実モデルの端末一致は未確認。
3. 障害と資源。手動停止記録、再試行上限、ダウンロード追記ジャーナル、発熱・メモリ警告での解放を確認。回線断、強制終了と書込失敗の注入は未実施。
4. 既存データ。固定モデル定数、精度経路、保存パスとBundle IDの差分を確認。上書き導入後のモデルと既存データ保持は実機待ち。
5. ビルドと配布。Native IPA に iOS 26 SDK、チェックポイントのホストテスト、生成 plist の確認を追加。既存のarm64、ZIP、SHA-256検査を使用。署名とSideInstallerの動作は実機待ち。

### 再開地点

対象コミットの Native IPA Actions の結果と artifact を確認し、失敗時は最初の失敗ステップから修正する。SideInstallerで同じ署名・同じBundle IDを使って上書きし、iOS 26 搭載実機で以下を検証する。旧OSの前景フォールバックも別に確認する。

- 取得と推論をそれぞれ開始し、アプリ切り替えと画面ロックで5分、15分、30分、60分の結果を記録する。短い生成が終わった場合は「完了」と継続中断を区別し、OSの割当時間も記録する。
- OSの終了予告で通知文と通知タップ後の復帰を確認する。強制終了後は通常起動で復旧するか、継続取得と既存タスクの重複がないか確認する。
- 手動停止直後に終了しても自動再開しないこと、同一地点で連続異常終了した場合に自動復旧が停止し、工程と原因表示が残ることを確認する。
- 上書き前後でモデル・Tokenizer・既存保存値を照合する。中断あり／なしの同じ入力でトークンIDとテキストを比較する。比較データには既存の参照artifactも利用する。
- メモリと発熱を測定し、停止・セッション解放・復帰時の挙動を記録する。端末、OS、ビルド番号、時間、結果をこの記録に追記する。実機未検証の項目は完了扱いにしない。

### Actions の確認記録

- 初回実装 ed5d51475bf38ccf8e02a8665a0a715d8c9219a4 の [Native IPA 53058514215](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53058514215) で、iOS 26 SDK の選択、チェックポイントの保存・復元、手動停止記録の維持、合成 CPU 演算、固定 Tokenizer 15ケースの照合を通過。最終確認時は ORT 検証・ビルド段階。
- iOS へ生成済みトークン数の進捗を報告する修正版は 7bf1a455c8f179f6ff8f713d7751ef092030f897。[Native IPA 53059680541](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53059680541) は初回実行後に着手する同一ブランチのキューで待機。IPA はこの修正版の成果物を使用する。確認済みの現在地は Actions のホスト検証まで。修正版のアプリビルド・IPA・実機試験を追記して判定する。

- ORT は同じ標準 macOS ランナーの既定ツールチェーンで既存のキャッシュキーと整合性検証を使用し、アプリ生成の直前に Xcode 26 を選択する構成へ更新。既存の成功ジョブ 164040317859 が Xcode 16.4 の ORT キャッシュを使用したことをログで確認した。新しい直列化グループは、この構成の検証を旧グループ内の ORT 再ビルドから独立させる。

### 最終自動検証と実機への引継ぎ

- IPAの対象は 94d40d5167e1aa013b58d2ad8933e9f006802921。[Native IPA 53060629691](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53060629691) のジョブ 164304506802 は成功。署名なし [AxForgeNative-unsigned artifact 18369656668](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53060629691/artifacts/18369656668) に IPA と IPAのSHA-256ファイルを収録。実機試験にはこの成果物を使用する。
- アトミック保存の往復と手動停止記録、合成 CPU 演算、固定Tokenizer全15ケース、Xcode 16.4 でのキャッシュ済み ORT の検証、Xcode 26.3 での iOS arm64 コンパイルとリンク、Bundle ID と plist の設定、IPA 展開・ZIP・SHA-256 検査に合格。ORTヘッダー、既存のCPUブリッジの変数初期化、画面方向にコンパイラ警告が残る。
- 実機の再開地点は上記 IPA の SideInstaller 上書き。接続された iPhone がないため、署名とインストール、アプリ切り替え・画面ロック、5/15/30/60分、通知、強制終了復旧、手動停止、モデルと既存データの保持、生成結果の一致、メモリ・発熱は未検証。自動テストは iOS デーモンによる取得継続や実推論の再開を検証したものではない。

## 実機登録失敗の修正候補 (2027-01-01)
- 実機ログ: registration=false、1/16と8/16で中断、2回の復旧後16/16完了、通知成功、最大2947.97 MiB、thermal nominal。
- Apple WWDC25 227に沿って開始時登録へ変更、完全一致識別子を追加、実行時Bundle ID・許可一覧・モードを記録。IPA検査に完全一致項目を追加。即時実行戦略は維持し、登録失敗と要求拒否を区別する。モデル・Webは変更しない。実機登録・開始・バックグラウンド継続は未確認。

## Background pressure investigation (2027-01-01)
Device: runtime bundle differs from original; dynamic registration, submit and handler succeeded. Four tokens before resource-pressure release; peak 2836.57 MiB, after release 467.60 MiB, sampled thermal nominal. Exact warning previously ambiguous. Diagnostic now logs memory versus thermal warning and scene/thermal state; safety policy unchanged. Reviewed native ORTBridge session creation, NativeInference pressure handling, Web outputHead.ts graph splitting/integrity, partitionLoad.ts and stageWorkerJob.ts excerpts. Native CPU uses default session options. Next: verify arena/prepacking/thread options against pinned ORT API, measure parity and memory; investigate recipe-based graph partition if insufficient. No partition implementation or measured reduction yet. Preserve fixed model and foreground baseline.

### Low-retention CPU trial
DisableCpuMemArena and DisableMemPattern on fixed-model session options only; synthetic fixture path unchanged. Trial applies to foreground and background because sessions are shared; not yet a separate background profile. No thread, graph, weight or quantization changes. Expected reduced allocator retention, not guaranteed lower peak; possible performance regression. Build and real-device foreground/background 16-token parity, memory and timing comparison required before acceptance. Revert trial if regression; graph partition remains pending. Prior diagnostic build run 53073525099 was in progress at inspection.

## Parallel agent and partition checkpoint (2027-01-01)
- Partition structural workflow run 53074563717 succeeded. CPU parity and sequential session experiments wired to Actions; actual parity and iPhone memory benefit pending. Full native executor unchanged.
- Agent execution draft and isolated Swift state, atomic store, permission policy, findings/history, coordinator and core checks added. Explicit reconciliation records independently verified pending outcomes without retrying side effects. Current reconciliation requires an active phase; remote verification adapter, pending operation identity, pause/stop integration, role prompts, RAG, UI and actual model/GitHub integration remain pending. No claim of end-to-end functionality. Resume from coordinator tests and adapter contract. Retry limits remain configurable, proposed defaults not approved.

### Partition external data correction
- Run 53074875655 failed before inference: ORT rejected external data symlinks escaping the temporary graph directory.
- Commit bace3c2fdc5a1f1a607f1958b68b08f9202d23d8 creates temporary graphs beside the original ONNX files and verified hardlinks to weights, with no weight duplication or security bypass. Retry run 53076504334 in progress at inspection; parity and RSS not yet established.
- Agent core run 53076364871 succeeded (compilation and existing checks, not full integration). Allocator IPA run 53073603466 build job cancelled; no compiler failure established. Device memory validation pending.

## Phase A 再開チェックポイント

- 基準 HEAD は `996c43820163c55047e27e8b9e9aa7edb7641e8c`。前回の承認内容照合、Reader の受信制限、Core のコンパイル対象拡張は反映済み。
- チェックポイントの読み込み・変更・保存を単一 Store インスタンス内で直列化し、Coordinator が古い状態を非同期処理の後で上書きする経路を廃止。未確定の試行がある状態で新しい試行・通常遷移・再開を拒否。上限到達時はブロック状態を保存する。再検証・調査への移行時は以前の証跡を消去する。
- Coordinator の停止・一時停止・再開は、同じ Coordinator で処理中の場合に busy を返す。操作中断の伝播と、複数 Store インスタンスや別プロセスで同じディレクトリを使う場合の排他は未統合。外部操作の結果記録を停止状態でも受理できるが、照合アダプタは未実装。
- 次は Agent Core と IPA を確認。完了証跡の対象 HEAD・独立した検証元への紐付け、試行種別と対象問題の検証、異常終了時の外部操作照合を残す。Phase B〜I は未完了。固定モデル、Web、IPA 設定は本差分の対象外。配布判定は No-Go。

### Phase A 完了証跡と試行種別

- `fbbe715` の [Agent Core 53087313475](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53087313475) は成功。[IPA 53087313543](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53087313543) はこの記録時点で実行中。
- 試行種別ごとに開始可能な工程を制限。完了には同一コミットの成功監査履歴に存在する参照が全必須要件に必要。旧チェックポイントの証跡は復号可能だが、進行中タスクの完了には再検証が必要。
- 次はこの差分の Core と IPA を確認し、GitHub/Actions アダプタで監査結果の出所と現在 HEAD を検証する。完了直前の HEAD 再照合、要件と検査の対応確認、同一問題および差分の重複判定は残る。Phase B〜I は未完了。

### Phase A 停止・排他・HEAD・重複判定

- 基準 `5afb1f4` の [Core 53087452970](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53087452970) と [IPA 53087452909](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53087452909) は成功。
- 実行中の一時停止・停止要求を同一 Coordinator の処理 Task に伝播する。中断時は試行を未確定として保持し、照合後に再開する。中断は協調型で、送信済みの外部操作を取り消さない。アプリ側で単一 Coordinator を所有し、操作側がキャンセルを確認する必要がある。
- Store の作成と更新にタスクID単位のファイルロックを追加。完了は専用 API で HEAD 解決結果と証跡を照合する。実際の GitHub 解決と外部操作の照合は Phase B/C の接続時に検証する。
- 同じ変更識別子の再試行と、先行する問題記録がない代替修正を拒否。問題識別子と変更識別子は信頼するホストから受け取る。実質同一差分の正規化と外部操作アダプタによる識別子の生成は未統合。
- 次は当該コミットの Core と IPA を照合し、Phase B の原子的コミット・操作台帳・切断時照合を接続。Phase C〜I、通常5周・最終10周、iPhone 16e 実機は未完了。配布は No-Go。

- Core 53090194889 は操作クロージャに `@escaping` がなく型チェックで失敗。クロージャの宣言を修正し、修正コミットで再検証する。

### Phase B 操作台帳の土台

- Git操作ID、タスクID、リポジトリ、ブランチ、期待HEAD、変更パスと変更前後のSHA-256、確定コミットIDをチェックポイントに記録できるようにした。重複パス、古いHEAD、同一操作の再予約を拒否する。未確定操作があると新規試行・通常遷移・再開を拒否する。
- 次は台帳の予約と試行カウンタを同じ更新で保存する書き込みアダプタを接続し、GitHubのリポジトリ・権限・HEADを照合してから expectedHeadOid 付きで変更を送る。切断時のリモート照合、未実行と証明できた場合の解決、実差分の記録、Phase C〜Iは未完了。

### Phase B 書き込みアダプタ

- 基準は `7da0c110142568a23c8e5c8c630c825e7cd46e0e`。GitHub GraphQL の createCommitOnBranch と expectedHeadOid を使用し、送信前に同じチェックポイント更新で試行と操作台帳を保存する。パスごとの変更前後のバイト列と SHA-256 を保存する。
- リポジトリ・書き込み権限・ブランチ・期待HEAD・変更前の内容を確認する。応答を受け取れなかった場合は、対象ブランチの直近50コミットで操作マーカー、単一親、変更ファイル数、前後のハッシュを照合する。確定できない場合は未確定のまま停止し、書き込みを繰り返さない。
- 操作中のキャンセルを伝播する。中断後に送信済みか判断できない場合はリモート照合が必要。完了前には同じアダプタから対象ブランチの最新HEADを取得する。変更識別子は順序やコミット文面の違いを吸収する。バイト列が異なる意味的に同じ修正の自動判定は未実装。
- Core では模擬リモートで送信直前のHEAD競合、応答消失後の照合、再送拒否を検証する。実アカウント書き込み、フォース更新・長い履歴、確実に未実行と証明された操作の解除、旧台帳との照合、Keychain実機連携は未検証または未実装。Phase C〜I と監査は残る。配布は No-Go。

### Phase C Actions の読み取り

- 許可したワークフローID、対象ブランチ、コミットSHAの一致を要求する Run 検索・取得、実行試行ごとのジョブ・ステップ結果、成果物情報の読み取りを追加。キャンセル・タイムアウト等の GitHub conclusion は元の値を取得する。ページが不完全なら証跡として受理しない。
- 残りはモックHTTPと実ワークフローでの検証、失敗ログ、pushとの重複を防ぐdispatch、再試行管理、完了証跡への接続。
- 書き込みアダプタの [Agent Core 53090943616](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53090943616) は成功。Actions 読み取りには旧コミット・許可外ワークフローの拒否、ジョブ試行番号とタイムアウトの保持をモックで確認するチェックを追加。
- HTTP モックで実際の GraphQL リクエストを検査し、固定エンドポイント、期待HEAD、対象リポジトリとブランチ、追加ファイルの Base64 を確認する。
- [Agent Core 53091073295](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53091073295) で対象SHA・許可リスト・試行番号の読み取りチェックが成功した。対象 Run と照合済みの失敗ジョブに限りログ取得を追加。署名付きログURLに移る場合は認証ヘッダーを破棄し、転送先とサイズを制限する。署名付き実URLの動作は未検証。dispatch と再試行は引き続き未実装。

### Phase B 重複差分の追加判定

- 書き込みアダプタの [IPA 53090943613](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53090943613) は成功。修正済み差分の判定に、変更バイト範囲と直近の文脈を使用する。変更箇所から離れた未変更文脈に差がある場合も同じ変更と認識する。完全な前後ハッシュは台帳とリモート照合に引き続き保持する。
- 複数の離れた変更を一つの変更範囲として扱う。コードの意味を解析する判定は対象外。以前の識別子で保存した履歴との完全な同等判定は未検証。Phase C の dispatch・再試行、Phase D〜I、通常・最終監査と実機検証が残る。

### Phase C 必須検査の証跡連携

- 対象 SHA の成功 Run から、ホストが各必須要件に対応付けたジョブとステップの成功を検証する。Run・試行・ジョブ・ステップの参照を保存し、不足・重複・未成功の検査を拒否する。旧コミットの Run は採用しない。
- 限定範囲の実装。実運用では要件とチェックの対応表、push の Run 監視、既知の一時障害の再試行、完了間際の実API試験を接続する。Phase D〜I の進捗は未完了。次にこの変更の Core と IPA を確認する。

### Phase C push Run の永続監視

- 基準は `003fbed3ff9418d0527fc9afee3c09942fb20cf8`。[Agent Core 53091437749](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53091437749) と [署名なし IPA 53091437758](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53091437758/artifacts/18382871118) は成功。
- 確定したGit操作と許可済みワークフローを対象に監視IDを確保する。対象SHAのpush Runを一意に特定した後は同じRun IDを使用し、進捗・試行番号・Job・Step・成果物の情報を保存する。複数候補は自動選択しない。停止・一時停止はローカル監視をキャンセルし、リモート実行は継続する。模擬APIで、別Store・Coordinatorからの再開時にも発見を繰り返さないことを確認する。
- ワークフローが存在しない場合のdispatch、応答消失時のdispatch照合、一時障害の分類と永続再試行、ブラウザ検証の構造化、実API試験は残る。Phase C〜I と監査は未完了、iPhone 16e 実機は未検証。配布は No-Go。

### Phase D 原文とロール出力の基盤

- 指示書のページ番号・原文、要求ID・原文行範囲・依存関係・検証方法をタスクに保存できる。未抽出ページ、原文の不一致、必須IDの不一致、未知の依存関係、循環を拒否する。PDFKit の抽出結果は空ページも元のページ番号で保持する。既存チェックポイントに新項目がない場合は従来通り復号できる。
- 構造化ロール出力にタスク・作業単位・コミットを追加し、許可操作、要求ID、証跡参照、出力長を確認する。旧形式のデコーダは既存呼び出し向けに維持する。
- 未統合。固定モデルへのロール入力の生成、Guardian による原文全体の要求漏れ検査、作業キュー・再生成予算・停止報告、モデル実行は次工程。必須IDは信頼するホストの確定リストを受け取る。

### Phase E 原因究明レポートと承認の基盤

- 既存の原因情報に期待・実際の挙動、原因説明、再現条件、反証、影響、修正候補、未確認項目を追加。詳細報告の証拠は対象リビジョンの履歴参照に紐付け、確定には直接証拠の参照を要求する。証拠の妥当性を判断するホスト側の再現検証は未統合。
- 詳細付きの修正承認を対象リポジトリ・ブランチ・実HEADにも紐付ける。承認後の書き込みは承認時の対象とHEADから逸脱すると拒否する。既存の詳細なし記録を復号できる。原因究明ボタン、読み取り専用調査の実行、外部AI向け引き継ぎ生成は未統合。
- リポジトリ・ブランチ情報のない旧承認は表示・復号できるが、新規書き込みへの移行には調査と承認を取り直す。異なるブランチへの承認流用を Core で確認する。
- 停止またはブロックからの独立原因究明は明示的な操作でのみ開始し、未確定の外部操作があると拒否する。調査中の書き込み拒否を Core で確認する。
- Phase C 監視の [Agent Core 53094885499](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53094885499) と Phase D 基盤の [Agent Core 53095036195](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53095036195) は成功。次に詳細承認の Core と IPA を検証。Phase F〜I、実機検証と監査は未完了。

### Phase F ローカル知識の検索と移送

- 旧形式のローカル配列を維持したまま、任意のプロジェクト、ロール、タグ、技術、関連ファイル、証跡、版・日時・無効化情報を追加。日本語は語句に加えて文字ペアで検索し、プロジェクト・ロールを絞れる。必須ルールの経路は既存どおり別枠で、検索順位での削除は行わない。
- バージョン付きアーカイブを導入。取り込み元の検証済みフラグは採用しない。成功知識への登録には、完了したタスクの対象コミットと参照証跡の一致を要求する。ロールへの検索結果の注入、トークナイザによる実トークン容量管理、管理UI、Axion相互運用は残る。

### Phase G 固定 CPU の全テンソル数値比較

- 固定モデル・ピン・既存の greedy 16 トークン合格条件を維持。CPU参照の logits と64状態をステップごとにランナーの一時領域に保存し、分割保持方式・逐次解放方式で型・形状・有限値と max absolute difference / RMSE / 不一致要素数を比較する。異なる生成文脈に分岐した後の数値は比較しない。成果物は数値結果を含み、テンソルスナップショットは含まない。
- 比較は許容差を新設せず測定として記録する。RSS・時間はスナップショット I/O・比較込みなので純粋な推論速度ではない。次に CPU Actions の数値成果物を確認する。iOS 分割経路、停止・再開、ピークメモリ・速度・長時間安定性、iPhone 16e 実機、Phase H/I は未完了。
- Phase F 初回 Core 53095279492 は検索フィールド配列の型推論でコンパイル失敗。配列の生成を分割して修正し、日本語検索・プロジェクト分離・未検証インポート・無効化の再検証を行う。

### Phase H 保存済みタスクの読み取り UI

- 既存診断画面とモデル操作を残し、ツールバーから保存済みタスクの一覧と詳細を開けるようにした。検証済み・未解決要件、GitHubの確定コミット・照合待ち、Actions状態、停止理由、折りたたみ式試行履歴を表示する。不正なチェックポイントの件数は明示する。
- この画面は Application Support 内の AxForge/AgentTasks を読み取る。タスク作成・起動・停止ボタン、プロジェクト・会話・フォルダ・添付・RAG設定との統合は未実装。既存の会話データを移行していない。SwiftUI のコンパイルと実機の表示確認が必要。
- Phase E の [Core 53095167532](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53095167532) と Phase F 修正後の [Core 53095420524](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53095420524) は成功。Phase G [固定 CPU 53095420506](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53095420506) は実行中。Phase H の Core では破損チェックポイントを削除せずに一覧読み込みを継続することを確認する。

### 検証結果と統合監査への再開地点

- 実装HEAD `8b473dade6e703275f0221106189144ff9f56629` の [Agent Core 53095562921](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53095562921) は成功。前の基盤変更からの差分には Web ソース・固定モデルリビジョン・量子化設定・既存データ形式の削除を含まない。
- `994b0d6` の [固定 CPU 53095420506](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53095420506) は成功。[数値成果物 18383743461](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53095420506/artifacts/18383743461) に各ステップの logits と64状態の比較結果を収録。保持方式・逐次解放方式とも greedy 16 トークンが一致。数値報告の許容差合否は未設定。
- Linux ホストの計測は全体 3,122,456 KiB / 10.215 秒、分割保持 3,156,008 KiB / 12.246 秒、分割逐次解放 2,804,748 KiB / 48.652 秒。全体比の逐次解放のピークRSSは約10.2%減、計測時間は約4.8倍。全体のハッシュ検証、スナップショット I/O、比較処理を含む。iPhone 16e の推論速度・ピーク値には転用しない。
- 監査の事前確認で、必要な実装が残っていることを確認した。仕様追跡ではモデル駆動ワークフロー・Guardian のカバレッジ確認、状態管理では Actions dispatch・失敗分類・再試行、データ保全では既存ファイルを使った端末回帰、推論では iOS 分割と復旧、UIではチャット・フォルダ・操作ボタンの統合が未完了。事前確認を通常5周・最終10周として計上しない。
- 次は [IPA 53095562862](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53095562862) を確認し、Phase C の dispatch と再試行を検証する。続いて D/E/F を同一固定モデルの実行経路へ接続し、G の全体・分割経路の実機比較と H の操作画面を実装する。通常監査 0/5、最終監査 0/10。配布は No-Go。

### Phase C 一時障害の再試行と照合

- 基準 `9cf641fa`。タスクUIを含む実装HEAD `8b473da` の [署名なしIPA 53095562862](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53095562862/artifacts/18384212704) は成功した。
- 再試行を個別許可したワークフローの startup_failure のみに限定。既存 Run ID・SHA・試行番号を再確認し、外部操作IDと試行予算をアトミックに記録してから再実行要求を送る。応答消失後は同じ Run の試行番号を監視し、新しい試行が観測されるまで再送しない。アプリ再起動後、停止・一時停止状態でも読み取り照合できる。観測は同一Runの新しい試行を示すが、別クライアントの操作との厳密な因果関係は証明しない。
- 残作業。起動前のローカルキャンセルを確実に分離する処理、実アカウントでの再試行、未起動の安全な確定と解除、個別許可された dispatch、より広い障害分類。次は、この変更の Core と IPA を確認し、同じ Run への再送防止とレート制限時の取扱いを実APIで検証する。Phase D〜I と実機検証は引き続き未完了。配布は No-Go。

### Phase D 作業単位キューの基盤

- 要求ID・作業ID・依存関係を持つ承認済み計画をタスクに固定する。必須要件の欠落、未定義ID、循環依存を拒否する。依存完了済みの作業を計画順で一つ選び、実行中の作業IDと検証済み作業を保存する。
- 検証済み作業は、同一HEADの成功監査に対応する要件ごとの証跡を要求する。作業計画付きタスクは全作業単位と最終HEADの必須証跡が揃うまで完了できない。旧データとの互換性のため、計画フィールドは任意で復号する。
- 固定モデルへの接続、作業単位の自動遷移、修正ループ、Guardian 承認UIは未実装。推論チェックポイントをロール実行で上書きしない分離が必要。Phase C dispatch、および E〜I の残項目も引き続き未完了。
- Phase C の [Agent Core 53100552295](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53100552295) は成功。応答消失後に一時停止し、別 Coordinator で同じ Run の新しい試行を照合して再開できることを確認。Phase D では計画の依存順、未検証完了の拒否、再読込後の次作業選択を Core で確認する。

### Phase D 固定モデルのロール実行アダプタ

- ロールごとの指示と対象タスク・作業ID・HEAD・参照IDを構造化し、共有の固定 NativeInference で実行する。コンテキスト超過は既存のトークナイザ検査で拒否し、出力サイズとJSONを検証する。ロール出力は提案として返し、外部操作を自動実行しない。
- ロール実行には会話用チェックポイントを保存しない経路を追加した。既存の診断・バックグラウンド推論は従来の既定の保存経路を使う。ロール実行中断後の復旧は、将来のタスク側の永続実行記録から再実行する構成。キューとの結合、再生成の予算、RAG、iPhoneでの実動作は残る。
- ロール実行の開始前に、作業ID・対象HEAD・ロール・予算を保存する。実行後は提案・中断・拒否を記録する。開始前に設定した全体予算を強制し、同じモデルへの実行を Coordinator で直列化する。強制終了で pending が残る場合の起動時復旧、Plannerからの自動実行順、ロール別再生成枠は未実装。

### 検証チェックポイント

- `9caaf5c` の Actions 再試行は [Core 53100552295](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53100552295) と [IPA 53100552382](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53100552382) に合格。
- `c4b82e3` の作業キューは [Core 53100697656](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53100697656) と [IPA 53100697664](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53100697664) に合格。
- ロール予算・提案履歴の実装HEADは `5a78bdc79d312e4b437ea0b8084ee4138174ff0b`。[Core 53100973289](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53100973289) は成功。[IPA 53100973230](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53100973230) は成功。[署名なし成果物](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53100973230/artifacts/18385728125) を生成した。Core のロール生成は模擬入力。固定モデルによる構造化出力、会話用チェックポイントの端末回帰、実際のActions再試行は実環境未検証。
- 再開地点は、保存済みのロール試行を強制終了後に照合して中断として確定する処理と、Planner・Guardian・Coderを実作業キューに順次接続する工程。Workflow dispatch、RAGのロール入力への統合、iOS分割推論、会話・操作画面、通常5周・最終10周は未完了。配布は No-Go。

### Phase D ロール試行の起動時復旧と作業内の実行順

- 基準 `f1758d95`。ロール実行中はプロセス間で共有するタスク単位のリースを保持する。アプリ起動時、実行者のリースが解放済みの未確定ロールを中断に更新する。試行履歴・予算・タスク状態は保持する。GitHub書き込みやActionsの未確定操作はこの経路では扱わない。
- 実装中の作業単位から Coder → Reviewer → Guardian の次ロールを決定する。現在のコミットと作業に一致する提案を渡す。Reviewer が承認を返さない場合は後続へ進まない。検証時に保存済みの次ロールと照合し、別の処理で状態が変わっていれば要求を拒否する。
- この経路は提案まで。実差分に紐付けた事前承認、否決内容からの再計画、Planner と作業開始の接続、UI起動、自動ループ、端末でのロール推論・強制終了検証は残る。Phase C dispatch、E〜Iの残項目も未完了。配布は No-Go。

### Phase H タスク詳細からの状態操作

- タスク詳細から一時停止・停止・再開可能状態への復帰・読み取り専用の原因究明への切り替えを、共有 Coordinator に接続した。停止には確認を表示し、外部処理の結果が未確定である場合は再開を無効化する。結果を照合中と断定せず、未確定と表示する。
- 保存済みの原因情報と作業IDも表示する。操作は保存済み状態を変更し、推論ループやリモートキャンセルを開始しない。iPhoneでの操作、原因の自動調査・修正承認画面、チャット・フォルダ統合は未検証または未実装。
- 復旧・順序付け初回の [Core 53102022548](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53102022548) は、旧形式のデコーダにもレビュー必須チェックが入りコンパイルで失敗した。チェックを構造化形式のデコーダに限定して再検証する。

### 検証・次の作業

- 実装HEAD `08e9ea2e2437df71a5debe3a2a46ea398d043aa9` の [Core 53102132751](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53102132751) は成功。別Storeからリースを保持する試行を復旧しないこと、解放済みの試行を中断として一度だけ保存すること、予算・作業IDを保持すること、Reviewerの否決でGuardianに進まないこと、異なるHEADの提案を再利用しないことを確認した。
- 同じ実装HEADの [IPA 53102132725](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53102132725) は成功。[署名なしIPA](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53102132725/artifacts/18385779326) を生成した。端末での強制終了、ロール推論、タスクボタンの操作は未検証。通常監査 0/5、最終監査 0/10。
- 次は Planner の構造化計画を既存の作業キューへ接続し、Reviewer・Guardian の結果を同じHEADの具体的な修正差分に紐付ける。CI dispatch と実機分割推論・会話UIは引き続き未完了。固定モデル・量子化・Web版への変更はない。

### Phase D Planner 提案と実差分への承認の結合

- 基準は `b4274e01ef13a03d23e507f0c2d201fb3c26e089`。Planner が既存の計画スキーマを返し、依存関係・必須要件を検査して試行履歴に保存する。ホストが対象 GitHub HEAD を再取得してから明示的に承認した場合だけ作業キューへ反映する。
- 作業計画付きの書き込みは、レビュー用に保存された UTF-8 の変更前後、対象リポジトリ・ブランチ・HEAD、変更ハッシュが一致し、同じ差分IDに Reviewer と後続 Guardian の両方の承認がある場合だけ予約する。書き込み中は既存の操作台帳と expectedHeadOid を使用する。異なる差分への承認流用は拒否する。
- Core で、古い Planner 提案の拒否、差分を変えた書き込みが送信されないこと、同一差分が一度送信されることを模擬検証する。Coder の出力から差分を自動構築する工程、承認UI、RAG、実端末での固定モデル検証と実GitHub書き込みは残る。Phase C dispatch、iOS分割推論、通常・最終監査は未完了。配布は No-Go。

### Phase D Coder 提案からレビュー対象を構築

- Coder が提案する変更をパス・変更前SHA-256・変更後のUTF-8全文として検証する。ファイルの新規作成と削除を区別し、同一パスの重複やサイズ超過を拒否する。
- 許可スコープと対象HEADを照合してから変更前ファイルを取得し、提案されたハッシュが一致した場合だけレビューに回す。取得中に新しい Coder 試行があれば古い提案のステージングを拒否する。承認後の書き込みにも既存の操作台帳と expectedHeadOid を適用する。
- Core で変更前ハッシュの偽装拒否と、構造化 Coder 提案から作成した差分の送信経路を模擬検証する。固定モデルが実際の端末でこの形式を安定生成できるか、要求ごとのコード取得の自動化、再計画とUI統合は未検証または未実装。

### 検証結果と再開地点

- `e75c98e` の Planner・差分承認は [Core 53103252134](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53103252134) と [IPA 53103252099](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53103252099) に合格。
- 実装HEAD `5b3e51b9d88ccb11bfe8348c986d19d72a5e0de1` の [Core 53103391536](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53103391536) は成功。古いPlanner提案、偽の変更前ハッシュ、承認済み差分の変更を拒否し、承認された差分だけを模擬リモートへ一回送った。[IPA 53103391584](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53103391584) は成功。[署名なしIPA](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53103391584/artifacts/18387337670) を生成した。
- 次は信頼できるコード取得から Coder への組み立て、保存済み提案と具体的な差分のユーザー確認UI、修正を否決したときの再計画、続くTesterとActionsの自動接続。実iPhoneでの固定モデル構造化出力、実GitHub書き込み、自動実行の全体統合は未検証。通常監査 0/5、最終監査 0/10。

### Phase D 初回許可に基づく通常モードの自動承認

- 基準 `f538880`。通常の自律開発では、ホストがユーザーの初回許可からリポジトリ・作業ブランチ・対象ディレクトリまたはファイル・必須要件をタスクに一度だけ結び付ける。
- Planner 提案は、対象の実HEAD、保存済みの計画、必須要件、初回許可、ホストによる変更区分が一致すれば、作業単位ごとの手動承認なしで採用する。書き込みはステージ済み差分の対象・内容、Reviewer と Guardian の承認、初回許可、変更区分を送信前チェックポイント内で再照合する。
- 範囲外・重大な仕様変更・判定不能を自動承認しない。仕様書および主要な権限・モデル保全ファイルはパスでも検出する。独立原因究明からの修正は従来のリポジトリ・ブランチ・原因全文・HEADに紐付く明示承認を必要とする。範囲や重大変更の例外には明示的な別の許可が必要で、この差分はそれをモデル出力から作成しない。
- Core で通常モードの自動計画採用、範囲拡張の拒否、重大変更の拒否、従来の書き込み経路からの迂回拒否、承認済み差分だけの送信を模擬確認する。ユーザーが初回許可を設定するUI、ホストの変更区分判定の全体統合、プラン→修正→テストの連続実行、実GitHubと実機は未検証または未実装。Phase C dispatch と通常・最終監査は未完了。配布は No-Go。

### Phase D 自動開発ロールへの対象コード入力

- Coder に渡すパスを、元の要件に記録した候補と初回許可の両方で検証する。固定したコミットから UTF-8 のファイル本文と SHA-256 を取得し、存在しない新規ファイル候補は明示する。件数・サイズ・コンテキスト上限を超えた場合は省略せず拒否する。
- 各ロールに元の要件と既存の差分・証拠を渡す入口を追加。Review の差分IDと自動書き込みの期待IDを紐付け、分類後に別の差分が置かれた場合は送信しない。必要なファイル候補を自動探索する機能、初回許可UI、連続実行と実機検証は残る。

### Phase D 重大な仕様変更の個別承認経路

- 重大な仕様変更は通常の自動書き込みで拒否し、信頼するホストがユーザー確認後に発行した一回限りの承認を別経路で受け取る。承認をレビュー済み差分IDと内容のハッシュに紐付け、GitHub書き込み予約と同じチェックポイント更新で消費する。
- 個別承認でも元の許可リポジトリ・ブランチ・パス・要件から逸脱する書き込みは拒否する。範囲拡張は変更後の範囲をユーザーが明示的に許可した別タスクとして開始する。独立原因究明は既存の原因全文に紐付く個別承認経路を使用する。
- この差分はホストAPIまで。重大変更を開示して承認を受けるUI、実モデル・実GitHub・端末試験は未統合。

### 自動承認・個別承認の検証記録

- `1e776c0` の [Core 53105463643](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53105463643) は成功。初回許可による自動採用と書き込み、範囲拡張・重大変更・独立調査の自動化拒否を模擬確認した。
- `11a5b8e` の [Core 53105628955](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53105628955) と [IPA 53105629045](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53105629045) は成功。範囲外のコード取得と差分ID差し替えを拒否する。
- 最新実装HEAD `d021eae0df10b03ff8f2f0ad92f31830304d59d3` の [Core 53105777299](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53105777299) と [IPA 53105777237](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53105777237) は成功。[署名なしIPA](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53105777237/artifacts/18388088009) を生成した。Core では別差分の承認を拒否し、正しい個別承認が送信前に消費されることを確認した。
- 次は初回許可・例外承認のUIと通常モードの連続実行を接続し、ユーザー操作は例外時の承認に限定する。端末上のロール、実GitHub、Phase C dispatch、通常5周・最終10周は引き続き未検証または未完了。固定モデル、量子化、Web版への変更なし。配布は No-Go。

### Phase H 初回許可と例外承認

- 基準 `91e8d52`。保存済みタスクの詳細から、初回のみリポジトリ・作業ブランチ・許可ディレクトリと個別ファイルを入力し、必須要件を表示したうえで許可を保存できるようにした。入力の形式と危険なパスは UI と Store で検証する。
- 例外操作として、同一HEADに対するレビュー済み変更の前後全文とハッシュを確認し、ユーザーの明示操作で個別承認を保存する。保存しただけでは送信しない。
- 通常の自動承認にこの画面での差分承認は不要。初回モデル準備、タスク作成と会話、実行開始UI、Keychain設定、実機操作は未統合または未検証。配布は No-Go。

### Phase D 再開可能な通常モードの工程ドライバ

- 保存状態から次の工程を決定する。計画の生成・許可内での採用、依存順の作業取得、単一モデルのロール実行、差分レビュー、許可内の送信、対象SHAのpush Runと必須チェックによる検証を、一回一工程のホストAPIに接続した。コミット台帳に作業IDを保存し、送信後にアプリが中断しても次の検証対象を判別する。
- 未確定の外部操作、否決したレビュー、重大変更、CIと最終監査の待ちを区別する。既に保存したCI証跡から再開できる。最終監査を自動的に合格とはしない。初回許可画面でロール実行上限も明示設定する。
- アプリ画面からのドライバ開始、ポーリング、失敗からの自動再計画、複数ワークフローと final audit の連結は未統合。固定モデルを使う実シナリオ、実GitHub、iPhoneは未検証。
- 初回許可・個別承認UIの [Core 53106628380](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53106628380) と [IPA 53106628376](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53106628376) は成功。工程ドライバの初回 [Core 53110329702](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53110329702) は検証コード内のローカル変数の二重宣言で失敗し、変数名を修正した。

### 再開用の工程別状態

| Phase | 今回までの実装 | 検証状況と未完了 |
| --- | --- | --- |
| A | チェックポイント排他、停止・再開、承認と証跡の基盤 | Coreで模擬検証済み。端末強制終了と実外部操作の統合は未検証 |
| B | 期待HEAD付き書き込み、台帳、重複拒否、リモート照合 | 模擬リモート検証済み。実アカウント・実切断復旧は未検証 |
| C | push Runの永続監視、照合、起動失敗時の許可済み再試行 | Coreで模擬検証済み。dispatch、実Runと自動修正への接続は未完了 |
| D | 計画、作業キュー、許可内の差分承認、固定モデル用アダプタ、工程ドライバ | 実アプリからの連続実行と異常系は未検証。ホストの判定・設定を要する |
| E | 読み取り専用の調査状態と対象付き承認 | 自動調査、報告生成と詳細画面の統合は未完了 |
| F | ローカル・日本語検索、プロジェクト分離、未検証インポート | Coreで基盤を検証済み。モデル入力への統合、管理画面は未完了 |
| G | 全状態の固定CPU比較とホスト計測 | Linux比較済み。iOS分割経路・端末の安定性・精度・メモリは未検証 |
| H | タスク詳細、状態操作、初回許可・例外承認画面 | ビルド済み。iPhone操作、開始・停止を含むUI、チャット・フォルダ、認証設定は別途必要 |
| I | 開発段階の個別検証 | 通常監査 0/5、最終統合監査 0/10。配布 No-Go |

- 工程ドライバによる通常モードは、起動元が許可済みのWriter/Actions Readerと判定ポリシーを与えた場合に動作する。次はアプリの起動元と接続設定を実装し、モデルの提案を信頼済み判定として利用せずに連続実行できるかを確認する。保留中の端末検証とは切り分ける。

- 工程ドライバの実装HEAD `355de66119b68a0c61d102a34d87c6cb6537eabb` の [Core 53110437418](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53110437418) は成功。模擬Git送信の応答消失後、新しいCoordinatorで復旧し、保存済みの作業IDと確定コミットから同じ検証対象を選択した。[IPA 53110437438](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53110437438) は成功。[署名なしIPA](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53110437438/artifacts/18390192626) を生成した。

### Phase D CI失敗からの修正・再検証経路

- 基準 `36c93bb`。許可済みRunの同一SHAで、要件に対応する完了済み失敗Job・Stepを一意に特定できた場合だけ、作業単位の再計画へ進む。Runner不明・タイムアウト・要件未紐付けの失敗は製品修正に転用しない。
- 失敗Run、ジョブ、ステップと対象コミットを保存し、Coderへ構造化した失敗情報を渡す。前回の差分と承認を無効にして、既存のレビュー・スコープ・HEAD検査からやり直し、修正後は新しい対象SHAのpush Runを検証する。同じ必須チェックで再度失敗した場合と修正上限時は停止する。生ログや認証情報はモデル入力に含めない。
- Coreでは送信復旧後の対象SHAの失敗Runを受け、既存の試行回数を保持したまま Coder の再計画へ進むことを模擬検証する。実モデルが問題を修正できること、実GitHub、iPhoneでの連続実行は未検証。配布は No-Go。

### Phase D アプリからの連続実行と接続設定

- 保存済みタスクの詳細に、GitHubトークンのKeychain保存、既存pushワークフローID・必須Job/Step、コンテキストと生成上限の設定を追加。接続対象は初回に許可したリポジトリ・ブランチを再利用し、個別ファイルだけの許可も下位Gitスコープに渡す。
- 通常モードを開始すると、タスクの保存状態を見ながら、必要時だけ既存固定モデルをロードし、工程を一つずつ進める。push Runの待機は2秒から30秒までのバックオフで監視する。画面を離れた場合や停止操作ではローカル実行をキャンセルする。確定できない送信を再送せず、GitHubを読み取り照合する。
- Coderは要件に宣言された許可内のファイルを読み、対象要件とチェックを構造化して用いる。既存の保護対象・Reviewer/Guardian承認・コミットID・操作台帳を維持。CIの対象チェック失敗では保存済み失敗情報に基づく修正・再レビュー・再検証へ進む。
- 保存済みタスクが対象。新規会話・文書取り込みからのタスク作成UI、要件別に異なる必須チェックの設定UI、詳細な失敗分類、独立原因究明後の実行UI、実GitHubと実機連続運転は未完了または未検証。最終監査の開始点で停止し、配布判定は No-Go。
- CI対象のWorkflow・Job・Stepと生成予算の変更は開始前の待機状態に限る。処理中や一時停止後に証跡基準の差し替えを許可しない。個別ファイルの範囲は同じディレクトリ内の別ファイルに自動拡張しない。

### Phase C 許可済みの起動失敗再試行を連続監視へ接続

- 接続設定の明示オプションでのみ、同一Runの Runner startup_failure に既存の永続化済み再試行を使う。製品の必須チェック失敗は別経路の修正へ渡し、同じ失敗したRunを再実行しない。
- 応答が失われた再試行は同じRunの試行番号だけをバックオフ付きで照合し、一定回数で画面へ制御を返す。新しい試行を確認する前に新規再試行を送らない。旧設定は再試行無効として復号する。
- 任意の workflow_dispatch、実アカウントのActions書き込み、端末でのポーリング・再起動の実測は引き続き未完了または未検証。
- [Core 53111682381](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53111682381) は検証ソース転送の途中に省略文字が入り失敗。対象コミットの全変更ファイルをローカルの Git blob SHA と照合し、差異があった Core 検査ファイルを完全な内容で復元した。検証は復元後のHEADで取り直す。

### 検証と再開地点

- 修正ループの `272d970` は [Core 53111323065](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53111323065) と [IPA 53111323095](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53111323095) に合格。アプリ開始の `b43e28d` も [IPA 53111589519](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53111589519) に合格した。
- 実装・検証HEAD `0a7dec7420e7a62974ab02a0795140e3cf4a9e7d` の [Core 53111868848](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53111868848) は成功。同じRunの失敗判定、修正回数と対象SHAの保持、接続設定の保存と個別ファイルの範囲チェックは模擬・ホスト検証。[IPA 53111868912](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53111868912) は成功。[署名なしIPA](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53111868912/artifacts/18391195130) を生成した。
- 次は、要件別CIマッピングと、任意dispatchの各許可・照合・重複防止を接続し、Phase Dに残る読み取り専用の原因分析ロールと失敗後の代替手法を検証する。Phase E〜I、iOS分割推論、チャット・作業作成、実GitHub・iPhone 16eでの連続運転、通常監査 0/5 と最終監査 0/10 は未完了または未検証。固定モデル・量子化・Web版への変更なし。配布は No-Go。

### Phase D 失敗の構造化と読み取り専用Debugger

- 基準 `efa82ac`。同じチェック名だけで同一失敗と判定する条件を廃止。対象SHA、確定した変更と編集の識別子、過去の試行、許可パスに対応するコンパイラ診断の位置・種別・メッセージ署名を保存し、症状差を比較する。診断が得られない場合は同一と断定しない。意味的に同じ診断と編集が再現した場合や既存予算を使い切った場合は停止する。
- 同一SHAの必須チェック失敗後は自動修正用の読み取り専用調査段階へ進む。Debugger に対象原文・関連ファイル・構造化した失敗と過去の修正を渡す。既知のRun/Job/Stepを参照した原因候補がない提案は採用しない。次のCoderへ候補を引き継ぎ、既存のReviewer/Guardianと新コミット検証に戻す。生ログの本文はモデル入力やチェックポイントに保存しない。
- 任意ログが取得できない場合は既存のRun/Step証跡だけで調査する。汎用ランタイムのエラー分類、原因の独立再現、同一メソッドの意味的比較とPlanner再計画の接続は残る。固定モデルと実GitHub・端末は未検証。

### Phase C/D 要件別CIとタスク障害記録

- 接続設定で各要件を具体的なJob/Stepに紐付ける。すべての許可済み要件の対応表が揃わない場合は開始設定を保存しない。旧タスクは保存済みの共有チェック設定を維持し、開始後の検査設定は変更しない。
- Planner/Coder/Reviewer/Guardian/Debugger、推論準備、GitHub、Actions、チェックポイント等の失敗をタスクの障害記録に保存する。生のエラー文字列は保存せず、安全な分類、作業・工程、保全した未確定操作、復旧先を記録する。チェックポイントが破損・保存不能な場合は書き換えを試みず、エラーを返す。診断・設定・他タスクの閲覧は独立して利用できる。
- Actionsの通常監視を1回10分で区切り、保存済みRunを手動で再取得できる状態を保持する。再試行予算や外部書き込みの検証条件は変更しない。RAG、推論中のメモリ警告と端末再起動、画面単位の障害注入、構造化された詳細原因と復旧結果の追記は今後の確認項目。
- 模擬検査に、要件別CI表の不足・余分なIDの拒否、Reviewerのタイムアウト分類と保存・復旧履歴、タスク領域をファイルにした保存失敗時のバイト保全と他タスクの読み込みを追加した。これは個別の開発時障害注入で、通常5周・最終10周には計上しない。

### 障害注入の対応表と未解決項目

- Coreの開発段階の模擬ケースは、旧HEAD・権限外の入力、構造化出力の不正、承認対象の差し替え、GitHub送信応答消失、HEAD競合、Actions応答消失、保存済みロールの中断と復旧、チェックポイント破損を扱う。今回追加したReviewerタイムアウトは分類と保存・復旧履歴の模擬ケースであり、実モデルが無応答の端末試験とは別。
- 未完了の障害注入。Planner/Coder/Guardianそれぞれの実行段階での生成不良と無応答、実環境RAGの読込不能、推論・メモリ警告・強制終了、復旧途中の再中断、複数障害の連鎖。書込不能と破損の模擬検証でも、実機のファイル保護・空き容量不足は未検証。
- Dispatchは未実装。GitHubの通常の workflow_dispatch は可変ブランチを指定するため、対象SHAを実行時に照合して違うSHAなら初期段階で拒否する許可済みワークフローと、応答消失時の一意なRun照合を先に用意する。既存pushの検証は継続利用する。
- 次は最新HEADのCore・IPAを確認し、許可済みdispatchのworkflow側のSHAガード、原因候補からのPlanner再計画、エラー分類の拡張へ進む。Phase C/Dは部分実装。E〜Iと実機は既存の未完了項目を維持。通常監査0/5、最終監査0/10。配布はNo-Go。

### 最新検証

- 実装HEAD `ed4f6f3e6c7a42e031a84ed2c4d610a72f331473` の [Agent Core 53118596822](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53118596822) は成功。模擬CIの失敗からDebuggerへ移行し、証拠がない候補を拒否し、証跡に紐付いた候補の後にCoderへ戻ることを確認した。診断メッセージの差を署名で区別すること、要件別CI入力、障害と再開の記録、保存不能時の既存バイト保持をホストで確認。
- [Native IPA 53118596823](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53118596823) はランナー待ち。最新実装のiOSビルドと実機は未検証。

### Phase C SHAガード付きdispatchと失われた応答の照合

- 基準 `d2ea192`。既存push Runを探してから、明示許可したdispatch専用ワークフローだけを候補にする。GitHub上のリポジトリ、対象ブランチ、期待HEAD、Workflow ID・パスと、既定・作業両ブランチの完全一致した定義を照合する。操作IDは送信前に同じCI観測へ保存し、ランタイムでもSHA一致までチェックアウト・検証を行わない。
- 応答消失後は同じSHAとdisplay titleの操作IDに一致するRunだけを確定する。照合が未完了の状態では再送しない。通常のpush・リトライ機能を維持。対象定義例は `native/tools/guarded-dispatch.example.yml`。信頼する管理者が既定・作業ブランチへ設置し保護する必要があり、今回の作業は既定ブランチに書き込んでいない。
- Coreでは応答消失、関係ないdispatch Runの拒否、再送の拒否、正しいRunの後日取得を模擬検証する。実際のセットアップ、GitHub上でのdispatch、ブランチ保護条件の実運用、端末は未検証。現時点で Phase C は実環境確認が残る。

### Phase D Debugger から Planner への再計画

- CI失敗を保存し、読み取り専用のDebuggerが対象SHAの既知の証跡を参照した後、同じ作業単位で Planner の修正計画を作る。原因候補、修正方法、対象パス、再検証項目を保持する。元の作業計画・要件・許可範囲を置き換えない。
- Planner 提案は実際の失敗証跡と既存要件IDに結び付いていることを確認し、対象候補を初回許可と要件で宣言されたパスに制限する。別パスへの差分の差し替えもレビュー前に拒否。次のCoderに対象原文、原因候補、修正計画を引き継ぎ、既存の差分レビュー・SHA照合・再検証を維持する。
- 模擬テストは Debugger → Planner → Coder の順、Plannerの範囲拡張拒否、同じ失敗証跡への紐付けを対象とする。実モデルの原因判定・修復品質、実GitHub、iPhone16eの連続運転と監査は保留。
- 直前の障害分離実装 `ed4f6f3` の [IPA 53118596823](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53118596823) は成功。dispatch 初回 [Core 53122734011](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53122734011) は、未確定操作IDを連結する式の型推論でコンパイル失敗。配列処理を分けた `63a9a86` で再検証する。
- 一時停止・停止中の詳細画面から、未確定dispatchを読み取りだけで再照合できるようにした。Runを確認してもユーザー停止を解除したり新しいdispatchを送ったりしない。

### 確認済みのPhase Cと残り

- 修正版 `63a9a86475d8c6404a61c75e95449d375580d3b8` の [Agent Core 53122943123](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53122943123) と [Native IPA 53122943115](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53122943115) は成功。定義例のSHA-256・起動トリガー・最初のガードとcheckout順・読み取り権限を静的確認した。未承認の別Runを取得結果に使わず、応答消失後も起動要求を一度に抑えたことをCoreで確認。
- Phase Cの実環境導通は保留。定義例を信頼済みCI管理者が既定ブランチと作業ブランチに同一内容で登録・保護した検証用リポジトリが必要。AxForgeのmainに変更やマージは行っていない。
- Phase Dの後は、Phase Eの読み取り専用原因究明と持ち出し前に内容を確認できる引き継ぎ、Phase Fの取得不能時の縮退、Phase G/HのiOS分割・アプリ統合へ進む。通常監査 0/5、最終監査 0/10、配布は No-Go。

### Phase E 操作履歴から生成する共有用引き継ぎ

- 停止・ブロック・原因究明・一時停止のタスクで、タスクID、工程と再開地点、要件、試行数、Runと操作、対象コードの位置と原因の確実性を含む引き継ぎをプレビューし、ユーザー操作で共有できるようにした。ソース本文、差分バイト、モデルの自由記述、CI生ログ、認証情報をまとめて持ち出す経路にはしない。
- 原因箇所・既存タスクの未解決要件が入り、引用コードの本文が入らないことを Core で確認する。外部AIの結果取り込み、実機共有操作、未実施の障害注入と監査は残る。

### 検証結果と再開地点

- Phase C 実装 `63a9a86` の [Core 53122943123](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53122943123) と [IPA 53122943115](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53122943115) は成功。実dispatchは信頼済み対象リポジトリの設定待ち。
- Phase D 実装 `19320af` の [Core 53123206216](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53123206216) と [IPA 53123206254](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53123206254) は成功。失敗証跡を引き継ぐ修正Planner、範囲逸脱の拒否、同じ作業単位への復帰を模擬確認した。
- Phase E 最新実装 `ce150e306f6df797ce0ed319bce26172a11ef255` の [Core 53123486122](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53123486122) は成功。[IPA 53123486157](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53123486157) はランナー待ち。実機での共有操作は保留。
- 次はPhase Eの独立原因究明開始から候補の保存・検証済み修正までを接続し、誤承認と再試行の回帰を検証する。その後Phase Fのロール別RAGと必須ルールの失敗時停止、Phase G/HのiOS統合へ進む。通常監査0/5、最終監査0/10、配布はNo-Go。

### Phase E 独立原因究明から承認付き修正へ

- 基準 `97a8f88`。停止・ブロックから開始した読み取り専用の独立調査に、保存済み失敗Runのコンパイラ診断と同じSHAのソース行を照合する候補保存を追加した。根本原因は仮説として扱う。対応する診断がない場合、違うHEAD、範囲外のソースを候補へ流さない。
- 原因候補の内容・パス・HEADを表示して明示承認を受ける。承認によって読み取り専用の調査状態を抜けた後も、元の許可範囲、候補と同じファイル、Reviewer/Guardianによる差分承認を必須とする。承認前や別HEADへの書き込みを拒否する。
- 確定した修正コミットを同じCI検証経路へ返す。独立調査後の再失敗では自動で次の修正を開始しない。Coreで模擬候補保存・承認拒否・承認後の書き込みと検証工程遷移を確認する。今回の候補生成は記録済みコンパイラ位置に限り、独立した再現・複数原因の自動発掘、実GitHub、実iPhoneは未検証。

### Phase F ロールへの検索接続・任意知識の縮退

- 各ロールの共通入力で、保存済み指示書を検証し、必須要件の原文・制約を別枠で渡す。必須ソースが欠ける、壊れる、または必須IDが合わない場合は推論を開始せず、実モデルのトークン上限も従来どおり適用する。
- 任意知識はリポジトリ・ロール別に絞り、検証済み・有効な項目の少量だけをデータとして渡す。明白な認証情報マーカーを含む項目は除外する。任意ストアが読めない場合、障害を保存し、必須仕様だけで継続する。輸入した文章を必須仕様へ昇格させない。
- 保留。実モデルでの検索効果・文脈上限、任意知識の資格情報検知精度、知識管理UI、外部共有形式の相互運用、実機検証。
- 模擬テストで、必須原文欠落時の拒否、破損した任意ストアの非上書き、必須要件を維持した継続、別プロジェクト・認証マーカーを含む項目の除外を確認する。
- Phase E `c829d9e` の [Core 53126200647](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53126200647) は成功。模擬候補を保存し、承認前・古いHEADの操作を拒否し、明示承認後の差分を新しい確定コミットに反映して、同じSHAの成功Runと必須Stepから証跡を保存した。通常監査・最終監査の合格には進めない。

### 検証と再開地点

- 既存の引き継ぎUI `ce150e3` の [IPA 53123486157](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53123486157/artifacts/18395940442) は成功した。
- Phase E実装 `c829d9ed93ddd5ca4de7d343d0dd61c9dba01f21` の [IPA 53126200662](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53126200662/artifacts/18396112409) は成功。候補→承認→差分レビュー→確定コミット→必須CIチェックはCoreの模擬経路まで。実際に端末での候補・承認画面操作や実GitHubでの書き込みは未検証。
- Phase F実装 `d62ca1eac4f5a53262e4dce4eb4dffcfab8b9b6c` の [Core 53126557124](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53126557124) と [IPA 53126557137](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53126557137) は成功。
- 次は Phase F の知識管理と実トークン予算での任意文脈の制御、Phase G の iOS 分割セッションと同一プロンプトでの比較。実環境dispatch、独立原因の再現、RAGの実モデルでの効果、実機、通常監査0/5、最終監査0/10は保留。配布は No-Go。

### Phase F ローカル知識ライブラリ

- タスク一覧から独立してローカル知識を閲覧し、検証状態・無効状態を確認できるようにした。明示操作でのJSONアーカイブ入出力と無効化を既存Storeに接続した。取り込みはサイズ制限を適用し、未検証扱いを維持する。障害メッセージを画面内に限定し、タスク・会話・モデルを変更しない。
- UIの実機操作、複数種類のファイルプロバイダ、外部フォーマットとの相互運用、ローカルモデルでの検索効果測定は保留。Phase G以降の残項目と通常・最終監査は未完了。

### Phase F 実トークンによる任意文脈の制御

- 必須要件と元の入力を保持したまま、任意知識を除いた入力を作る。共有の既存トークナイザでトークン数を確認し、任意知識込みの入力が上限を超えた場合のみ、必須情報を含む入力を再トークナイズする。どちらも超過する場合は推論前に拒否する。
- 任意知識の取捨選択は ORT の生成開始より前に行う。既存の永続チェックポイント・診断・モデル・量子化は同じ入力と同じ条件を維持する。Coreで上限ちょうど、任意知識なしで収まる、必須だけでも超過の3ケースを確認する。固定モデルを使う端末測定は保留。

### Phase G iOS分割グラフ準備

- Webの固定レシピを変更せずiOSアプリへ同梱し、バイト同一性をIPA検査に追加する。固定のレシピ・元グラフ・各ステージのSHA-256と出力数を確認し、範囲外オフセットと破損を拒否する。
- 検証済みモデルの貸し出しを保持した呼び出し元で使える、一時分割ワークスペースを追加した。外部ウェイトは同じinodeのハードリンクで参照し、元ファイルを保持する。検査失敗またはワークスペース解放時は一時領域だけを除去する。今のiOS推論経路ではまだこのワークスペースを使わない。
- ホスト検査に実レシピの固定値確認、合成グラフの再構築、範囲エラー、一時領域の後始末、元ウェイトの保持を追加。ORTへの分割セッション接続、64状態の所有権と寿命の検証、iOSでの比較計測と実機は保留。

### 検証と再開地点

- 知識ライブラリ `d3e8fdf` の [IPA 53143343264](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53143343264/artifacts/18402892724) は成功。入出力・無効化の端末操作は未検証。
- 実トークン制御 `3409f40` の [Core 53143469263](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53143469263) と [IPA 53143469252](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53143469252/artifacts/18403381521) は成功。上限内、必須のみなら収まる、必須のみでも超過するケースをホストで確認。固定モデルの実端末動作と知識検索効果は保留。
- 分割準備の実装HEAD `4df1d2345bef0887a306942a0bc2199956282cb5` で、Webの固定レシピとモデル・グラフの値、3段階、65出力（logitsと64状態）を静的確認した。[Native IPA 53143780966](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53143780966) は成功。一時ワークスペースのホスト検査と同梱レシピのバイト一致に合格。[署名なしIPA](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53143780966/artifacts/18402583664) を生成した。
- 次は、既存の全体ORT経路を維持したまま、新しいワークスペースと分割セッションを接続する。64状態の寿命、入力・出力を同一プロンプトで比較し、端末のピークメモリと停止・復旧を検証する。実GitHub・iPhone16eは未検証、通常監査0/5、最終監査0/10。配布は No-Go。

### Phase G ORT分割セッション保持経路

- 基準 `c1e96b9f7b35f0cc8bb868a73a0b3d5d18a0642d`。固定レシピから生成した3ステージをORTに接続。iOS診断の推論方式で選択でき、次回ロード時に適用する。初期値は全体CPU。既存のモデル貸し出し中に限り一時グラフと重みのハードリンクを保持する。
- ORTの入出力名で境界を受け渡し、全セッションを保持して境界テンソルと状態の寿命を確保する。全ステージが成功し、logits・64状態の型、形状、有限性を確認した後にのみ状態を確定する。失敗や停止時の部分出力は破棄し、既存のトークン単位チェックポイントを利用する。セッションを解放してから一時領域を破棄する。
- 検証は固定CPU参照の既存結果と本実装のiOSビルドを区別する。実機の数値・メモリ・長時間・停止再開は保留。逐次生成解放方式、iOSでの全状態数値比較と異常終了後の一時領域回収、Phase Hの会話／階層フォルダ／文書の統合、Phase Iの要件照合は実装残。監査は後工程で通常0/5、最終0/10。配布はNo-Go。

- 実装コミット `0ec587b4748bfc1cfb3f208b1630e32c7e8b8585`。固定レシピの入出力名を静的に照合した。Stage 1は27入力・32出力、Stage 2は32入力・26出力、Stage 3は25入力・17出力。未解決入力、出力名衝突、最終65出力の欠落はいずれも0件。
- iPhone 16eでは、診断の分割設定を切り替えるたびにモデルを解放・再ロードし、同一入力・同一生成上限で全体と分割保持を実行する。トークン列、ステージ別のメモリログ、ロードと生成時間を保存する。途中停止・OS中断時は最後に確定したトークン位置から再開して同じ出力と照合する。全状態とlogitsの数値比較を端末で行うための計測経路と逐次セッション方式は次の実装対象。長時間・背景の安定性と実機メモリは未検証。
- [Native IPA 53146469175](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53146469175) は成功。ホストの合成ONNX・既存チェックポイント・固定トークナイザ15件・分割ワークスペースの検査、iOSアプリのコンパイル、IPAの梱包を確認した。[署名なしIPA 18404731273](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53146469175/artifacts/18404731273) の実装SHAは `0ec587b4748bfc1cfb3f208b1630e32c7e8b8585`。分割ORTの実推論、精度、メモリ、長時間安定性は未検証。
- 再開地点は `native/App/ORTBridge.m` の `runStages`。セッション逐次解放は、境界と全状態のバッファが次のセッションまで有効な所有方式を確立してから実装する。次にiOSの同一入力比較経路を作り、Phase Hの会話・フォルダ・文書統合とPhase Iの要件照合を進める。仮完成未達、配布No-Go。

### Phase G 逐次セッションと異常終了後の一時領域回収

- 基準は `6a8148a70d75dd03271ed907bcee459bf4cadeca`。全体・分割保持に加えて、診断設定から逐次解放を選択できる。既定は全体CPU。逐次方式は一度に1つのデコーダセッションを生成・実行し、必要な出力だけをセッション非依存の既定CPUアロケータへ一度コピーしてから解放する。境界は最終参照後に解放する。保持方式でのコピーは追加しない。外部ウェイトは引き続き固定ファイルへのハードリンクを使う。
- 部分出力の破棄、キャンセル、64状態とlogitsの検査、既存チェックポイントの再生経路を共有する。逐次方式はロード直後・実行後・解放後のフットプリントとステージ所要時間を記録する。専用の一時領域は次回ロード時に回収し、回収失敗は分割ロードに閉じ込める。
- 同一入力でのiOSの全テンソル数値差計測は実装残。次は固定CPU参照と同条件の比較診断。iPhone 16eでの逐次モードの実推論、速度、ピーク、停止・復旧、長時間運転は未検証。Phase H/Iは未完了。通常監査0/5、最終監査0/10、No-Go。
- 逐次実装 `3fe50dd4820b71b757e393b87ad804981aa1a2d7` の [Native IPA 53147329814](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53147329814) で基本検証を開始した。回収テストには独立した仮ディレクトリを使用し、残留ハードリンクが消え、元の保存データがバイト一致することを検査する。
- 回収テストを含む実装コミット `269f98f318f4ad63618940edb3b4886d34e7d091`。[Native IPA 53147443046](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53147443046) は記録時点で `pending`、先行ビルド [53147329814](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53147329814) は `queued`。
- 固定レシピの静的照合で、3段すべての出力型はFLOAT16・FLOAT・INT32、最大rankは4でコピー処理の範囲内。65最終出力が揃い、10境界テンソルの解放時点がレシピの最終消費段と一致した。
- 次回は上記Runの結論とIPAを確認し、`ORTBridge.m` のトークン確定直前で同一入力のlogits・64状態を採取できる比較診断を接続する。現時点の端末向け最新確認済みIPAは先行保持方式の `18404731273`。

### Phase G 3方式の数値比較診断

- 基準 `4a7664f0dbad7ea26065a2989e736e80adbbaf30`。既存 [IPA 53147329814](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53147329814) と [IPA 53147443046](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53147443046) は両方成功。回収テストを含めて基礎検証済み。再実行なし。
- モデルを解放した状態から起動する診断で、全体、分割保持、逐次解放を一度に一方式ずつ読み込む。固定入力から16ステップを評価し、全体方式のトークンで3方式の入力を揃える。各ステップのgreedy候補は別途記録する。
- 型・形状・有限性を確認したlogitsと64状態を、トークン確定前に比較する。全体方式の参照を一時領域へTensor単位で書き出し、候補ごとに最大絶対誤差、RMS、FP16のビット差を出力する。許容差が決まっていない指標の合否は判定しない。通常推論では書き出し・比較を行わない。
- 8ステップ後に一度ORT状態を破棄し、同じ入力をリプレイしてgreedy候補を照合する。これは診断中の復元検査。実OS割り込み・長時間・永続チェックポイントからの端末再開は実機待ち。ロード時間、比較I/Oを除く推論時間、診断実行中のサンプルピークを記録する。端末のメモリ値と数値誤差は未取得。
- 残る工程はPhase Hの会話・階層フォルダ・文書統合とPhase Iの要件照合。仮完成未達、通常監査0/5、最終監査0/10、配布No-Go。

### Phase H 会話・階層フォルダ・添付文書

- 診断画面から会話ライブラリを開ける。階層フォルダの作成・名称変更・移動、空フォルダの削除、現在のフォルダ内での会話作成、会話の移動、端末内モデルへの会話の送信を追加した。
- 専用JSONへ原子的に保存する。循環・存在しない所属・破損したライブラリを拒否し、既存ストアを扱う経路と分離する。ユーザー入力と未完了の応答枠を生成前に保存する。通常終了または手動中断で得られた応答を保存する。会話途中のOS強制終了からの応答再生は未接続。
- PDFとUTF-8文書をページ情報付きで会話に添付する。未抽出ページを表示し、含まれるときは入力を送らない。文書・会話履歴を無断で切り捨てず既存トークン予算で検証する。文書からの要求抽出・タスク作成連携は残る。
- ホスト検査に階層と添付ページの復元、非空フォルダ削除拒否、循環時に保存済みファイルを保全、破損検出を追加。iOSビルドと実機操作は確認待ち。Phase Hは部分実装。Phase Iの全要件照合、仮完成、通常5周・最終10周、配布Goは未達。

### 仮完成に向けた要求照合の再開メモ

- Phase G比較診断の実装 `0e851d6b6b0562d3bf1039bd2d77538fe4f7046d` の [Native IPA 53152129514](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152129514) は成功。[署名なしIPA 18406597248](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152129514/artifacts/18406597248)。端末の比較実行は未実施。
- Phase H会話ライブラリの実装 `08709fc7509a7777255c914ec6f60e762fc1cd70` の検証は [Native IPA 53152440432](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152440432)。

| Phase | 実装済みの範囲と証跡 | 部分実装・未接続・検証待ち |
| --- | --- | --- |
| A | 状態、修正承認、操作制限のCore検査を既存記録に保全 | Keychain・強制終了の実機条件と全障害注入の照合待ち |
| B | 操作台帳・HEAD束縛書き込みの模擬検証 | 実リポジトリ権限・通信切断後の結果照合を実環境で検証待ち |
| C | RunとSHA照合、応答消失時の再送拒否の模擬検証 | 保護済みワークフローでの実dispatchと生ログ・ブラウザ検証の網羅待ち |
| D | ロール制御・再計画・永続試行回数の模擬検証 | 原文からの要件抽出・Guardian照合を含む入力経路と実モデルによる全工程の連続検証が残る |
| E | コンパイラ診断から候補・承認・再検証の模擬経路 | 隔離再現、複数原因候補の独立調査、実機の承認操作が残る |
| F | 必須文脈の予算検査と任意知識縮退をCoreで確認 | 実機検索品質、知識の昇格・更新と外部相互運用の全経路照合待ち |
| G | 3方式の比較診断と逐次セッションを実装しiOSビルド成功 | 端末の精度・メモリ・時間・OS中断からの復旧・長時間は実機検証待ち |
| H | 会話・フォルダ・添付文書を既存推論へ接続 | 文書からのタスク化、プロジェクトと作業範囲の連携、起動時モデルロード、会話途中の永続復旧、端末UI検証が残る |
| I | ここまでのPhase別証跡を整理 | 全必須要件の照合と不足の補完は未完了。通常0/5・最終0/10 |

- 次は `NativeConversationLibraryView.swift` の添付文書から `AgentInstruction` を編集・検証し、初回範囲承認前の保存済みタスクへ接続する。その後、会話生成の永続復旧とモデルロード設定を繋ぎ、全要求単位の照合に進む。仮完成未達、配布No-Go。

### Phase H 文書から未承認タスクへの接続

- 基準 `08709fc7509a7777255c914ec6f60e762fc1cd70`。添付文書のページと行範囲を選択し、原文を確認しながら要件・検証方法を登録できる。そのまま既存 `AgentInstruction` の原文・必須ID・ページ参照検証を通し、`AgentTaskStore` に未承認タスクとして保存する。初回の作業範囲承認はタスク画面の既存経路で行う。通常監査5・最終監査10を維持し、その他の上限は編集可能。
- ここで接続したのはユーザーが行範囲を指定する準備経路。モデルによる自動要件抽出とGuardianとの照合、会話からの既存タスクへの即時遷移、プロジェクト設定・会話復旧は実装残。次は `AgentDocumentTaskView.swift` の保存前に原文から構造化要件を作る経路を追加し、承認範囲を変えずに起動設定へ繋ぐ。

### Phase H 読み込み・表示・文書抽出の隔離

- 会話ライブラリ実装 `08709fc7509a7777255c914ec6f60e762fc1cd70` の [Native IPA 53152440432](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152440432) は成功。会話ホスト検査も成功。[署名なしIPA 18405614747](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152440432/artifacts/18405614747)。
- 文書タスク連携の実装 `890f18863f242d6766f9eb5de7e79941536e8065` は [Agent Core 53152671169](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152671169) と [Native IPA 53152671127](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152671127) を起動済み。
- PDFのページ抽出をUIのタスクから分離し、元ファイルと抽出テキストを明示的な8 MiB上限で検査する。ページを無断で省略しない。会話のインラインMarkdown、端末・ライト・ダークの外観設定、保存済みモデルの起動時非同期ロード設定を追加。既存の手動起動を維持するため初期値はオフ。モデルの追加ダウンロードは開始しない。
- ブロックを含むMarkdown、会話中心のメイン画面、プロジェクトとタスクの永続紐付け、会話中のOS中断からの復旧、要求抽出とGuardianの入力連携は残る。実機UIとモデルロード時の操作は未検証。仮完成未達、No-Go。

### iPhone 16e 検証待ち

1. 既存の固定モデルが検証・保存済みの端末でモデルを解放し、「CPU方式の比較」を実行して結果を共有する。各方式の同一入力ID、16ステップのgreedy候補、候補ごとの65テンソルの誤差、各方式の8ステップ後の再生結果を確認する。
2. 全体・分割保持・逐次解放を別々の起動で選び、同じ入力・生成条件で通常の診断も実行する。比較のI/Oを含む同一プロセスのサンプル値と、方式ごとに分離した通常時のピーク・時間を区別する。
3. 逐次実行を停止し、OSによる中断・終了・再起動後の再開、長時間、背景と前景の切り替え、温度警告とメモリ警告を記録する。
4. 会話の子フォルダ作成・移動・再起動復元、正常と画像のみのPDF、文書からの未承認タスク、既存GitHub範囲承認画面の到達、起動時ロード中の操作を確認する。

### 検証結果と再開地点

- 文書からの未承認タスク準備を含む [IPA 53152671127](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152671127) は成功。[Core 53152671169](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152671169) は確認時点で `queued`。
- 実装 `ae87a4d379a44e4a2e1e058c3fac805e8c885f8b` の [Native IPA 53152854442](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152854442) は成功。固定トークナイザ、チェックポイント、分割ワークスペース、会話ライブラリ回復のホスト検査とiOSビルド・梱包を確認。[署名なしIPA 18407596501](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53152854442/artifacts/18407596501)。端末上での機能検証は未実施。
- 再開順は `AgentDocumentTaskView.swift` の要件自動抽出と原文照合、会話生成の永続チェックポイントとプロジェクト／タスクの紐付け、会話中心UIの統合、Phase Iの全要求単位の検証状態付け。現在はPhase H部分実装、Phase I予備照合のみ。仮完成未達、通常監査0/5、最終監査0/10、配布No-Go。

### Phase H 原文からの要件候補と出典

- 基準 `a90eeb20337c6fd9244b128089f7d54cfce528d4`。文書内の空行で区切った連続行を原文のまま候補として抽出し、ページ・行範囲と共に表示する。未抽出ページは拒否する。意味を推測するモデルは使わず、全非空行を初期候補に残す。保存前に利用者の原文確認を要求し、既存の未承認タスク・初回承認の経路へ渡す。
- 旧データが持たない任意の出典として、文書ID・会話ID・作成時点の階層IDを指示書へ保存する。階層IDからリポジトリ権限は導出しない。ホスト検査に複数ページ・行範囲・出典の復元と未抽出ページ拒否を追加。
- 次はモデルによる意味別抽出と独立Guardian照合、移動後も解決できるプロジェクトとタスクの統合、会話生成の永続復旧。Phase I全要件照合は未完了。仮完成未達、配布No-Go、通常0/5、最終0/10。

- 会話生成中は約1秒間隔で取得済み本文を未完了として原子的に保存する。次回起動時はその本文を閲覧でき、自動で生成や書き込みを再実行しない。保存異常は当該生成経路を停止する。保存済み入力とORTのトークン再生を用いる明示再開は残る。
- 要件候補と出典の実装 `b6b50dd3ecf6ecfd8979c63c5c46274ecbad3258`。CI確認時点は Native agent core checks 53222690798 (in_progress)、Native IPA 53222690812 (in_progress)。iPhone 16eの端末比較は引き続き未検証。
- 会話の「関連するタスク」から、保存時に同じ会話IDを記録したタスクを既存タスク画面で開ける。旧タスクは全タスク一覧から引き続き開ける。作業対象は引き続き既存のリポジトリ・ブランチ承認で確認する。プロジェクト単位の設定とRAGの紐付けは残る。
- 会話本文の途中保存 `ecb79c985793bbe2aef1ef0d0e3052cefd6bc369` のIPA `53222749023` は後続Runで置き換わりキャンセル。会話とタスク導線を含む実装 `b0d13f6608077c10c2b74eaaefbfb472837e2056` でまとめて検証する。記録時点の [Native agent core checks 53222815802](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53222815802) は `in_progress`、[Native IPA 53222815747](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53222815747) は `pending`。
- 再開時は上記CIの結果を確認し、`AgentDocumentTaskView.swift` の意味別抽出とGuardianの照合、`NativeConversationLibraryView.swift` の明示再開、安定したプロジェクト参照によるRAG・権限の統合を進める。全要求単位の照合は開始条件を満たしていない。仮完成未達、No-Go。

### Phase H 会話の明示再開

- 基準 `43cc11f6c8ec1c6ad0777ce6f1cfcf7b6262975b`。関連タスク導線の IPA 53222815747 と Core 53222815802 は成功。
- 生成前に応答IDと入力スナップショットを原子的に保存する。中断後は利用者が最後の未完了応答を選択して同じ入力をローカルモデルで再生し、保存済みUTF-8前方一致を検査して残りだけを同じ応答へ保存する。照合失敗は既存本文を保全する。旧応答は閲覧可能。自動再実行や外部書き込みは発生しない。
- 仮完成後の検討事項は外部知識パック、公式資料取得、自律Web検索・再検索、外部情報の信頼性検証、知識不足の自律検知、調査結果のRAG蓄積。仕様との全件照合で必須と判明した項目は実装残へ移す。
- 意味別の要件抽出とGuardian照合、プロジェクトと権限・RAGの統合、全要求単位のPhase I照合は残る。実機復旧検証待ち。通常0/5・最終0/10・配布No-Go。

### 要求照合の作業記録（抜粋）

| 要求ID・原文 | 実装と証跡 | 判定と残作業 |
| --- | --- | --- |
| H-RECOVERY — 会話中断からの永続復旧 | `NativeConversationLibraryView.runResponse` と `NativeConversationLibrary.Entry.pendingRequest`。実装 `104beba5fa56994d54b428f3a28d9b03899142c5`、[IPA 53225970851](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53225970851) | 実装済み・検証待ち。iPhone 16eでOS終了、再起動、照合失敗時の本文保全を確認する。 |
| H-TRACE — 抽出要件と原文・出典の照合 | `AgentInstruction.sourceDrafts` と `validate`、[Core 53222815802](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53222815802)・[IPA 53222815747](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53222815747) | 部分実装。原文・ページ・行範囲の照合経路を実装済み。意味上の漏れのGuardian照合と端末UI確認が残る。 |
| H-PROJECT — 会話・プロジェクト・フォルダ・文書・タスクの連携 | `AgentInstruction.Source` と `AgentTaskBrowser` の会話ID照合、[IPA 53222815747](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53222815747) | 部分実装。プロジェクトの永続IDと承認済み対象・RAGの関連付け、実機操作が残る。 |
| D-PERMISSION — Retrieved documents cannot grant permissions. (`AGENT_EXECUTION_SPEC.md`) | 文書からのタスクは `AgentTaskStore.create` で未承認として保存し、初回範囲承認へ渡す。[Core 53222815802](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53222815802) | 関連経路の基本検証済み。最終統合と実環境のGitHub操作は別途確認待ち。 |

全仕様の要求単位照合は未完了。次は `AgentDocumentTaskView` の候補レビューに意味別抽出とGuardian照合を接続する。起動直後の自動再開を避け、既存タスクの外部操作台帳と会話のローカル再生を分離して維持する。

### Phase H ローカル文書抽出とGuardian照合

- 基準 `a3db805e2c24fa20aa1e062c318b36756261222d`。文書の原文範囲を4件ずつ同じ固定モデルで処理し、要件説明と検証案のJSONを得る。別のGuardian推論で原文との整合を各IDについて確認する。ID集合・件数が一致し、全判定が承認された場合にのみ候補を反映する。原文、行範囲、必須区分、権限に関わる項目は既存データから再構成する。
- 構造不正、上限、未承認、キャンセルで候補を反映しない。原文を保持する手動経路と、未承認タスク保存前の利用者確認は維持する。意味上の取りこぼしをどの程度防げるかは固定実モデルでの検証待ち。
- 将来の性能評価では、外部収集の市場・技術資料を使い、既存製品の不満点を改善しながら長所を維持できるかを確認する。今回の実装範囲は既存仕様に限る。
- 次はプロジェクトIDと承認済み対象・RAGの接続、Phase Iの全仕様要求単位の照合。不足が残っているため仮完成未達、配布No-Go。
- 最上位フォルダに安定したIDとリポジトリ・作業ブランチを保存し、新規文書タスクへ作成時点の対象を引き継ぐ。既存の初回承認で対象が一致しない場合は拒否する。RAGの検索対象は既存の承認済みリポジトリ境界を再利用する。フォルダ設定だけで実行権限を付与しない。旧タスク・旧フォルダは任意フィールドを持たないまま読み込める。

### Phase I 要求照合の追加記録

| ID / 仕様原文 | 実装または検証証跡 | 状態・残り |
| --- | --- | --- |
| H-SOURCE — 抽出要件と原文・出典の照合 | `AgentDocumentReview.drafts`、`AgentDocumentReview.bind`、`AgentInstruction.validate` | 実装済み・検証待ち。意味の照合精度は固定モデルで実行して確認。 |
| H-PROJECT — “Task ID, project/folder ID, repository and branch” | `AgentInstruction.Source` と `AgentTaskState.authorizeAutonomy` | 実装済み・検証待ち。未設定フォルダは従来の初回承認経路。プロジェクトUIと誤対象拒否を検証する。 |
| F-PERM — “Retrieved documents cannot grant permissions.” | 文書の候補から権限を再構成せず、`AgentTaskState.authorizeAutonomy` で別途認可。RAGは `AgentCoordinator.nativeRoleKnowledge` の承認済みリポジトリで絞り込み | 関連経路実装済み。実GitHub・端末連続実行は保留。 |
| H-PRESENTATION — “PDF reading, chat history, Markdown, stop, themes, GitHub editing/PR.” | `NativeConversationLibraryView`、`AxForgeApp`、`NativeInference`、`AgentGitWriter` | 部分実装。会話中心画面、ブロックMarkdown、PR操作との照合を継続。 |
| E-ISOLATION — “Read-only evidence collection and isolated non-mutating tests only” | `AgentTaskStore` と独立原因究明の読み取り制約、Core 53126200647 | 部分実装。隔離再現の実行・反証の収集は残る。 |

この表は全仕様の要求網羅を意味しない。端末に依存しない次の再開地点は `NativeConversationLibraryView` の会話中心の画面統合とブロックMarkdown、Phase Eの隔離検証経路。

- 意味抽出・照合は `8136959b2285bfffcf876de17b66325e0e60443f`。IPA `53226612637` は後続で置き換わりキャンセル。プロジェクト連携を含む `3f773a35b1c393a907a3173a72be2f90a14e1459` の [Native agent core checks 53226729590](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53226729590) は `queued`、[Native IPA 53226729518](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53226729518) は `queued`。後続Runでコンパイルとホスト検査を確認する。
- 会話復旧の [IPA 53225970851](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53225970851) は記録時点で `success`。端末上の復旧・モデル品質・数値比較は引き続き未検証。通常監査0/5、最終監査0/10。仮完成未達、配布No-Go。

### 自己開発移行を優先する残要件

- **P0** 固定モデルの精度・停止・復旧、権限境界、承認とHEAD・差分の照合、台帳の重複防止、必須要件とGuardianの検査、実CI証跡からの完了判定、上限付き修正と独立原因究明。失敗すると権限外操作や誤った完了判定につながる。実GitHub・iPhone 16eでの全ループ、独立した隔離再現、連続障害注入は未検証または不足。
- **P1** 仕様書・進捗文書からの要件化、役割別文脈と検証済みRAG、要件別CI設定、停止報告からの再開、タスクとプロジェクトの接続、実操作を成立させるタスクUI。関連する経路は部分実装。AxForge自身に対する実際の承認付き実行は未検証。
- **P2** 開発タスクを妨げない会話画面の外観・配置改善、ブロックMarkdown表示、補助的な見た目の調整。未実装要件として保持し、後の自己開発候補にする。タスク進捗・承認・停止・復旧へアクセスできるUIはP1。
- **自己開発移行可能**は、承認済みのAxForge作業ブランチで固定モデルが仕様理解から計画・実装・独立レビュー・同一SHAのCI・失敗時の修正・再検証・停止復旧・進捗保存まで到達し、範囲外操作と重複操作の拒否を証跡で確認した時点で判定する。現時点は未達。全必須機能と全要求照合が必要な仮完成、監査・実機・配布条件まで満たす正式完成とは別の判定。配布はNo-Go。
- P0修正。独立原因候補の保存を同じCoordinatorの処理と直列化し、ソース取得後のHEAD再照合で調査中に進んだブランチの承認候補を拒否する。既知の認証情報マーカーを含む行は候補に保存しない。模擬リモートで読み取り中のHEAD更新を注入し、候補未保存かつ調査状態を維持する検査を追加した。
- 独立調査の読み取り待機中でも当該タスクの停止・一時停止を受け付ける。停止要求が入った場合は候補保存へ進まない。保存側でも永続状態の調査フェーズを再検証する。
- 調査時のHEAD競合検査は、独立したホストテスト関数内で直接 `precondition` を呼ぶよう修正した。中間コミットのCore結果と修正後の検証を区別する。
- 指定されたプロジェクト連携のCore [53226729590](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53226729590) は `in_progress`、IPA [53226729518](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53226729518) は `queued`。記録時点の状態。P0修正を含む実装 `bddb66f05d2eb20e2f8754566ab63a4546ae9af9` のCore [53227346089](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53227346089) は `queued`、IPA [53227346028](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53227346028) は `pending`。
- 次は最新Coreで調査中のHEAD更新・承認・再検証の回帰を確認し、隔離再現から検証証跡への接続、AxForge作業ブランチの承認付き全工程検証、Phase Iの全要求照合へ進む。通常監査0/5、最終監査0/10。

### P0 再現可能な診断証跡と P1 文書タスクの作業ファイル

- 基準 `ef9e32dc25929649ce2e99e1b77b773a4b46a048`。指定のCore 53226729590、IPA 53226729518、修正後Core 53227346089、IPA 53227346028 はすべて成功。成功済みRunの再実行なし。
- 独立調査では保存済み失敗と同一のRun・attempt・SHAのジョブを読み直し、必須Stepの失敗とコンパイラ診断の構造・ハッシュをメモリ内で再現してから候補を保存する。新規CI、書き込み、製品コードの実行は行わない。証跡には再現したRun/attempt/job/stepと診断ハッシュのみを記録する。これは診断の再現であり、製品の根本原因を隔離環境で再実行する機能は残る。
- 文書から作ったタスクにファイルが指定されていない場合、初回承認で個別指定されたファイルを作業候補に使う。指示書にファイルがある場合はその一覧を優先し、承認外を拒否する。ディレクトリからの自動展開は行わない。
- Coreの模擬経路で、異なるattempt・診断の拒否、証跡保存、HEAD競合、明示承認、修正、同一SHAの再検証を扱う。実GitHub、iPhone 16e、全要求単位のPhase Iは未完了。自己開発移行未達、仮完成未達、正式完成未達、配布No-Go。

### 自己開発移行の検証記録

| 要求・根拠 | 実装と検査 | 残り |
| --- | --- | --- |
| E — “Read-only evidence collection and isolated non-mutating tests only” | `AgentActionsReader.replayFailureDiagnostic` と `AgentCoordinator.saveIndependentCandidate`。保存済みRunのattempt・SHA・失敗ジョブ・Step・診断ハッシュを照合 | 模擬検査追加。端末からの実ログ再取得と、製品の隔離再実行は未検証または未実装。 |
| D — “Coder proposes scoped patches.” | `AgentAutonomyAuthorization.developmentPaths` と `AgentApplicationAutonomy.run`。個別承認ファイルの故障回避、範囲外指定とディレクトリのみでの暗黙展開を拒否 | 模擬検査追加。固定モデルで文書から計画・適用・CIまで進むことは未実証。 |
| D/E — “Repair requires explicit user approval tied to finding ID and revision; stale findings must be revalidated.” | `AgentRepairApproval.matches`、`AgentCoordinator.approveRepair`、`checkIndependentRepair` | 既存Core 53227346089は成功。最新Coreで診断再取得を含む経路を確認する。 |
| I — 自己開発移行条件 | 承認範囲の事前確認、既知の失敗Runを使う読み取り診断、明示承認、変更SHA一致のCI成功と進捗記録を揃える | 実際の端末・承認済み対象での完走は未実証。P2は引き続き保留。 |

- 基準の確認済み [署名なしIPA 18435584703](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53227346028/artifacts/18435584703) の実装SHAは `bddb66f05d2eb20e2f8754566ab63a4546ae9af9`。今回の変更を含むIPAは後続Runの成果物を使用する。
- 実装 `8fb8662bb9e4f4e08bb2cc967a30dfa861cd4fd4` の [Core 53228840573](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53228840573) は記録時点で `queued`、[IPA 53228840604](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53228840604) は `queued`。
- 再開地点は上記Runの確定、`AgentActionsReader.replayFailureDiagnostic` で拒否された際の故障報告と関連試験、隔離環境での製品コード再現、承認対象での端末全工程検証、Phase I要求単位の残り照合。自己開発移行未達、仮完成未達、正式完成未達、配布No-Go。通常0/5、最終0/10。

### P0 隔離した製品コア実行の証跡

- 基準 `10b04fe33561d3c1341bc48a867c40be968a9a48`。コアCIはcheckoutのSHAを確認し、そのSHAから製品コードとテストを一時領域に展開してコンパイルする。製品コアの実行はGitHub資格情報を渡さない環境で、ネットワークと一時領域外書き込みを拒否するmacOSの隔離プロファイル下で行う。
- 模擬リモートでソース読取中にHEADを変更し、実際の製品Coordinatorが候補を保存せず調査状態を維持することを検査する。テスト通過時のみ、実装SHA、Run/attempt、ケース名、結果を構造化成果物へ保存する。既存の診断ログ再解析とは別の証跡。対象はこの競合ケースで、個別利用者の任意の製品障害をアプリから隔離再実行する機能は未実装。
- 次に新規Runの成功と成果物を照合する。証跡を端末の独立調査へ取り込む検証済みアダプタ、承認付き全工程実証、Phase Iの全要求照合は残る。P2は保留。自己開発移行未達、仮完成未達、配布No-Go。
- 端末の独立調査で証跡の照合に失敗した場合、Run差異・証跡不足・中断などを分類してDebugger障害としてチェックポイントへ記録する。ログ本文は保存せず、失敗した候補を承認へ送らない。
- ローカルでワークフローYAML、Bashスクリプト、成果物生成Pythonの構文を確認した。macOSの隔離実行とIPAはActions結果待ち。

| P0 / P1 要求 | 証跡と残作業 |
| --- | --- |
| E — “Read-only evidence collection and isolated non-mutating tests only” | 隔離済み製品コアのHEAD競合ケースをCIに追加。macOS実行と構造成果物の発行は未確認。実障害と端末側の証跡取り込みは実装残。 |
| E — “Findings include repository revision, file path, line range, exact excerpt” | 既存の同一SHA診断に加え、取得拒否をDebugger障害として保存。認証情報や生ログは保存しない。 |
| I — 承認対象での自己開発経路 | 先行IPAは生成済み。現在の実装SHAのIPA、実際の対象での統合実行、全要求照合は残る。 |

- 記録時点で指定Core [53228840573](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53228840573) は `queued`、指定IPA [53228840604](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53228840604) は `queued`。再実行なし。
- 隔離CIの実装は `97f12c42b08bf98dcb7cd8762f973f2557fbb1e5`。障害報告まで含む実装 `d42f7e0b831e4485df3478a6ca0e2ae35964d2ce` の [Core 53229366045](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53229366045) は `queued`、[IPA 53229365890](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53229365890) は `pending`。
- 再開地点は上記Coreの隔離実行ステップと成果物の確認、SHA・Run・attemptを照合するアプリ取り込み、任意障害の隔離実行と基本検証。通常監査0/5、最終監査0/10。自己開発移行未達、仮完成未達、正式完成未達、配布No-Go。

### P0 隔離CI証跡のアプリ取り込み

- 基準 `96a0a51fa1b7e0ad1c37d06f31489c98c005641b`。隔離コアCIが出力したJSONのSHA-256とattemptを成果物名に結び付ける。タスク画面でJSONを選ぶと、承認済みリポジトリ・ブランチ・ワークフロー内のRun、成功状態・SHA・attempt、期限内の一意な成果物、ファイルのバイト一致を読み取りで照合する。タスクに保存した確定コミットへの関連付けを再検証する。
- 既知のHEAD競合ケースを参考証跡として保存する。修正承認、根本原因の確定、必須テストの合格には流用しない。同じレコードは再保存せず、未対応のケースを拒否する。Coreに同一バイトの成功と、JSONの意味が同じでもバイトが異なる場合の拒否を追加。
- 任意の個別障害の実行は未実装。次は既存の隔離環境を使う承認済みケースの入力・実行・出力契約、端末上の取り込み、Phase I全要求照合。自己開発移行未達、仮完成未達、配布No-Go。
- 取り込み実装 `37012ca8a488dea9b1000741b4541ab4ca7eb425`。既存Runと新規Core/IPAの確認状態は [53228840573](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53228840573) `queued`、[53228840604](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53228840604) `queued`、[53229366045](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53229366045) `queued`、[53229365890](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53229365890) `pending`、[53229702159](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53229702159) `in_progress`、[53229702213](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53229702213) `pending`。新規Core/IPAは末尾2件。成功済み検証の再実行なし。ワークフローYAMLとBash構文はローカルで確認済み。
- 取り込みは同じタスクの承認済みワークフローが出した同じタスクの確定SHAに限定する。既存のダイジェストを持たない古い成果物や、別のタスク・Run・attemptは参照証跡として登録できない。アプリ側の端末操作は未検証。
- Phase Iの差分確認。Eの独立調査はログ再生、固定ケースの隔離CI、参考証跡取り込みをコードへ接続。P0/P1の個別障害の隔離実行契約と事実確認、自己開発実証、Phase I全件照合は残る。次は最新Coreの隔離実行と成果物を照合し、その共通基盤に承認済み再現ケースを接続する。通常0/5・最終0/10、正式完成未達、配布No-Go。
- Core 53229702159 はコンパイル時に、失敗側のRunと修正後Runに同じローカル変数名を使用していたため失敗。失敗側を `failureObservation` に変更した。隔離実行と証跡の検査は修正版で再確認する。
- テストの変数名修正を含む実装 `9d97598b20c7f65923a9c7579de68e651c9ca9ca` の [Core 53229840563](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53229840563) は `in_progress`、[IPA 53229840585](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53229840585) は `pending`。この実装SHAの成果物を確認してから端末の取り込み検査へ進む。

### P0 共通の隔離ケースと再現実行の修正

- 基準 `ba2c795b598aa53c53766dea5a8bbbc9e0d9294d`。[Core 53229840563](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53229840563) は製品コアのコンパイル後、macOSがFoundationの一時領域をサンドボックス外に解決し失敗した。テストフィクスチャへ許可済みのディレクトリを明示で渡す。ネットワーク拒否と一時領域外書き込み拒否は維持する。
- HEAD読取競合のほか、Actions attemptの取り違えとコンパイラ診断の食い違いを同じ隔離ランナー、模擬リモート、JSON証跡で扱う。すべてのケースがテストを通り、期待された結果が一度ずつ出た場合にのみ成果物を発行する。端末は同一のバイト照合で追加ケースも取り込み、参考証跡として表示する。未知のケースは拒否する。
- ワークフローYAML・Bash・成果物生成Pythonの構文をローカル確認。macOS隔離実行、変更を含むIPAと実機は後続Runで確認する。任意の個別障害向けの安全な実行入力、個別障害での根本原因の再現、Phase I全件照合は実装残。自己開発移行未達、仮完成未達、正式完成未達、配布No-Go。
- ローカルで実際の成果物生成コードを実行し、3件の完全な入力をJSON化できることと、1件しかない入力では成果物を作らず失敗することを確認した。これは生成処理の検証で、製品コアの隔離実行結果ではない。
- 指定IPA [53229840585](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53229840585) は確認時点で `success`。共通ケース対応の実装 `a2d6fa302ca02b0bfeea91a44179eaa564c01c21` の [Core 53230429141](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53230429141) は `queued`、[IPA 53230429012](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53230429012) は `queued`。
- Phase Iの追加照合は `AGENT_EXECUTION_SPEC.md` の “Read-only evidence collection and isolated non-mutating tests only” を対象とした。固定3ケース、参照証跡の分離、アプリでの承認対象照合は実装済み・統合検証待ち。任意障害の隔離再現と全要求照合は未完了。次はCoreの実行結果と成果物を検査し、同じSHAのIPAと端末取り込みで照合する。通常0/5、最終0/10。

### 自己開発移行の残存要求と依存関係

基準 `7786a07ed5fa0e8b330f3cf42640ea3dd69ad42f`。関連する開発仕様、推論契約、研究・移行・並行計画、エージェント実行契約を確認した。以下の件数は自己開発移行の残件をまとめた管理単位であり、全仕様の原文単位の要件総数とは別。

| ID | 優先度・要求 | 依存先 | 今回の状態と未解消理由 |
| --- | --- | --- | --- |
| SD-01 | P0 個別のコンパイラ障害を隔離再現 | 対象SHA、承認済みソース、失敗診断 | 入力のエクスポート、手動ワークフロー、コードの型検査、結果取り込みを実装。実Run検証待ち。 |
| SD-02 | P0 参考証跡と必須検証の分離 | SD-01、ActionsのRun照合 | 補助と必須のワークフローIDを分け、補助ジョブを必須テストの合格に使えないようにした。統合検証待ち。 |
| SD-03 | P0 自律タスクの最終判定 | 全作業検証、正しいHEAD、全必須チェック | 最終SHAの必須チェックを再照合してから完了する経路を実装。模擬回帰追加、Core待ち。 |
| SD-04 | P0 任意の実行時障害の隔離再現 | SD-01、実行許可・入出力契約 | 未実装。今回の共通経路はコンパイラ診断の型検査に限定し、製品バイナリの任意実行を含まない。 |
| SD-05 | P0 固定推論の整合性・停止復旧 | 端末向けビルド、iPhone 16e | 3方式実装済み、数値・メモリ・長時間・OS復旧は実機待ち。 |
| SD-06 | P0 外部操作の実環境検証 | 許可済みGitHub環境、保護済みCI、接続資格情報 | 模擬検証あり。実書き込み、通信途絶後の照合、重複防止は実環境待ち。 |
| SD-07 | P0 障害注入と永続復旧の網羅 | SD-04〜06 | 一部Core検査済み、複数障害の連鎖とOS強制終了の検査不足。 |
| SD-08 | P1 文書理解・Guardian・RAG | 固定モデル、明示承認、プロジェクト | 主要経路を実装済み、モデルの抽出・レビュー・検索品質と成功知識再利用の確認待ち。 |
| SD-09 | P1 AxForge自身への連続運用 | SD-01〜08、実機と承認済み作業ブランチ | 未実証。実際の計画、変更、CI、原因究明、修正、再開の証跡が未取得。 |
| SD-10 | P0 Phase Iの全要求照合と不足修正 | 上記の成果物、最新HEAD | 依存順を記録した。全原文単位の照合・不足修正は未完了。 |

- この10件のうち今回、実装不足を解消して検証待ちに移したのは3件（SD-01〜03）。自己開発移行条件として検証まで解消した件数は0件、残存は10件。SD-04/07/10は実装・照合上の残、SD-05/06/08/09は実機または実環境の証跡待ちを含む。
- 補助再現は、独立調査から元のSHA・明示承認されたSwiftソース・行・診断ハッシュだけをエクスポートする。別ワークフローで利用者が対象refを選び手動実行する。既定ブランチへワークフローを登録する操作が必要な場合は信頼済み管理者の工程とし、今回mainへ書き込まない。診断結果は元の調査内容と再照合し参考証跡に保存する。型検査後の製品コード実行は残る。
- 全作業の終了地点に、既存の同一SHA成功Runを使った必須チェック全件の最終照合と、直前HEAD確認を接続した。全体照合に失敗した場合は完了にしない。自律タスクの最終Actions確認とプロジェクト全体の最終監査10周は別。通常監査0/5、最終監査0/10。
- CI待機中に独立して、補助ワークフロー構文、入力パス制限、重複、SHA不一致、診断の一致・不一致をローカル検査した。実機以外にも残件があるため自己開発移行・仮完成・正式完成はいずれも未達。配布No-Go。
- 基準Core 53230429141 のログでFoundationの原子的保存がmacOSの別置き換え領域を使用し、サンドボックス内のチェックポイント更新が失敗することを確認した。タスク・知識保存は同一ディレクトリ内の一時ファイルを同期してから原子的にrenameする方式へ統一した。既存データ形式とファイルロック、隔離領域外への書き込み禁止は維持する（SD-07の障害1件に対応。統合検査待ち）。

### Phase Iの要求・証跡追跡（今回の確認範囲）

| 仕様と要求ID | 既存証跡／今回の実装 | 状態 |
| --- | --- | --- |
| NATIVE_REQUIREMENTS 2–3 / G-IDENTITY、G-LOCAL | モデル外部保存、固定q4f16、iOS全体・保持・逐次方式。Run 53095420506のホスト比較と既存IPAを保全 | 固定リビジョンとWeb版は変更なし。実機比較・更新時の署名と保存維持は未検証。 |
| NATIVE_INFERENCE_CONTRACT 4–10 / G-LIFECYCLE、G-STOP | `NativeInference` の排他、ストリーム、中断、復旧。CoreとIPAの既存結果 | 実際のiPhone 16eでの長時間、警告時、アプリ終了時は未検証。 |
| AGENT_EXECUTION_SPEC Durable state / A-CHECKPOINT、A-RECOVERY | `AgentTaskStore`、`AgentCheckpointFile`、操作台帳、停止後の復旧ガード | 既存Coreは模擬検証済み。隔離領域での原子保存変更と多重障害後の復旧は再検証待ち。 |
| AGENT_EXECUTION_SPEC Role permissions / D-BOUNDARY、F-KNOWLEDGE | `AgentPermission`、`AgentCoordinator`、`AgentNativeRoleRunner`、`AgentKnowledgeStore` | 役割別の許可・同一モデル逐次・必須ルール予算あり。実モデルの全役割と成功知識昇格の一連の実証は残る。 |
| AGENT_EXECUTION_SPEC State transitions / D-COMPLETE | `AgentTaskState.hasFinalActionsEvidence` と `AgentApplicationAutonomy.run` | 今回接続。最終SHAで全必須チェックを照合する。最新Coreと実環境の自律連続運用は未検証。 |
| AGENT_EXECUTION_SPEC Investigation / E-REPRO、E-APPROVAL | `native-isolated-reproduction.yml`、`isolated-typecheck.py`、`compilerReproductionRequest`、既存の原因全文とHEADによる承認 | コンパイラ診断の共通再現を実装。実行時障害の再現は実装残。補助ワークフローの登録と実Runは外部待ち。 |
| AGENT_EXECUTION_SPEC Budgets、Stop report / D-BUDGET、D-HANDOFF | `AgentAttempt`、`AgentTaskFault`、`AgentStopReport`。Coreの拒否と故障注入 | 全故障連鎖と実機の履歴復元は未検証。 |
| NATIVE_REQUIREMENTS 3 と NATIVE_PARALLEL_PLAN UI / H-CHATS、H-DOCUMENT、H-TASK | 会話・階層・PDF・文書タスク・プロジェクト連携・明示再開を実装 | 必須操作の端末確認待ち。メイン画面統合とブロックMarkdownはP2として欠落を記録。 |
| NATIVE_REQUIREMENTS 5 / I-AUDITS、I-RELEASE | 本記録と既存のPhase別検証結果 | 全原文単位の必要条件の通し照合、通常5周・最終10周および正式判定は未完了。 |

研究メモ・移行計画の既存観測値は実測の範囲で使用した。型検査ワークフローの成果物には診断本文を含めない。手動再現の確認では、保護された補助ワークフローが登録された検証先で、アプリが出力するJSONを入力し、失敗時と結果不一致時に参考証跡から承認・必須合格へ進まないことを確認する。mainへの登録変更は今回の作業範囲外。
- 一括実装 `3180c7f54f00c3314961fe1c111afbadec6b731d` のCore・IPAは記録時点で [53231400678](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53231400678) `in_progress`、[53231400680](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53231400680) `pending`。先行Core 53230429141 の隔離内保存失敗を修正済み。修正版の隔離実行、正式なGitHub補助Run、端末への取り込み、最終チェックのCore回帰を分けて確認する。
- 次の再開地点は最新Coreの実行結果。続いて `.github/workflows/native-isolated-reproduction.yml` の承認済み検証先での動作確認、個別実行時障害の型付き実行契約、Phase I未照合要求の補完。今回の件数は10件中3件の実装不足を解消、検証まで解消0件、移行判定としての残件10件。
- Core 53231400678 はSwiftコンパイルと隔離環境での起動まで進んだが、テスト中に `AgentStateError.missingEvidence` で停止した。出力から停止箇所を特定できなかったため、再現・承認・最終チェックの各境界にテスト診断を追加した。証跡条件を緩和せず先に失敗箇所を特定する。
- 隔離Coreでの `missingEvidence` を追跡し、候補保存時の診断SHA-256をActions参照IDの配列へ入れていたことが失敗条件と一致することを確認した。診断ハッシュを専用の任意フィールドへ保存し、参照IDの既存照合は維持する。修正後のCoreで確認する。
- 診断SHAの参照分離を含む実装 `a2f0c6441fe6575c0a1d5916b0a9c7c5f754e45a`。確認できた後続CIは [Native IPA 53231867306](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53231867306) `pending`、[Native agent core checks 53231867307](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53231867307) `in_progress`。自己開発移行台帳は10件のうち実装不足解消3件、検証まで解消0件、残件10件。追加の保存障害修正はSD-07の一部であり件数に重複加算しない。
- 再開地点はこのSHAのCoreとIPAの確定、補助ワークフローの管理者登録済み検証先での実行、実行時障害を受ける隔離ケース契約、Phase I残項目。最新の隔離実行は未合格のため、実機だけが残る段階ではない。

### 実行時再現の共通化と10件の状態更新

- 基準 `b822e1f7b3cdbd5841b46849312dd4d140824fe0`。Core 53231867307は成功し、[隔離Core証跡 18437309294](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53231867307/artifacts/18437309294) のSHAは `a2f0c6441fe6575c0a1d5916b0a9c7c5f754e45a`。最新IPA 53231867306は記録時点で待機中。成功したCoreの再実行なし。
- 実行時再現を補助ワークフローに追加した。固定SHAから承認対象のSwiftファイルと管理者が保護領域に置いたハーネスを取り出し、固定コンパイラ設定で組み立てる。生成した実行ファイルだけを、ネットワーク拒否、読取り範囲制限、隔離外への書き込み拒否、資格情報なしの環境で動かす。タイムアウト・出力量上限・異常終了を証跡の成立条件から除く。診断本文や実行出力は成果物に含めず、期待値と実測の正常終了コード・出力SHA-256を記録する。
- アプリは別の承認済み補助ワークフロー、Run・attempt・SHA、JSONバイト、対象タスクの確定コミットと独立調査のファイル許可を照合する。実行時の観察結果は参考証跡であり、必須チェックの判定や修正承認には使用しない。フォーマットやパスを検査するローカルテストを実施。macOSでの手動補助Run、端末取込は未実行。
- 補助ワークフローの承認済み検証先で、`paths: ["native/App/AgentPermission.swift"]`、`harness: "readOnlyBoundary.swift"`、終了コード0、UTF-8の `independent-investigation-read-only\n` のSHA-256を指定して境界を再現できる。登録のない既定ブランチへ変更はしない。管理者登録済みの検証リポジトリで、信頼済み操作者の明示起動と必要な権限を要する。

| ID | 実装状態 | 検証状態・証跡 | 解消条件 |
| --- | --- | --- | --- |
| SD-01 | Swiftコンパイラ再現と照合を実装済み | ローカル入力検査済み。補助Runと端末取込待ち | 承認先で実際の診断を再現し、異なるSHAや診断拒否を確認 |
| SD-02 | 補助／必須の分離を実装済み | Core 53231867307成功。端末での補助Run取込は未実施 | 補助結果で必須合格や修正承認が成立しないことを実Runで確認 |
| SD-03 | 最終HEADと全必須チェック照合を実装済み | Core 53231867307成功。最終照合なしの完了拒否を含む | 承認先の実ワークフローで最終SHA一致・不一致を検証 |
| SD-04 | 管理者承認ハーネス方式を実装済み、端末の依頼導線はコンパイラ再現のみ | ローカルJSON・パス・型検査。実行隔離プロファイルと成果物は実Run待ち | 保護済み検証先で正常・再現不一致・隔離違反・タイムアウトを確認 |
| SD-05 | 固定推論3方式、停止復旧を実装済み | 保存済みホスト比較あり。iPhone 16eで数値と資源未検証 | 実機で同一入力、全状態、メモリ、速度、停止復旧を測定 |
| SD-06 | 範囲・HEAD・台帳・復旧の処理実装済み | Coreの模擬遠隔操作あり。実GitHubは外部依存 | 承認先で書き込み、不明応答後の照合と重複拒否を確認 |
| SD-07 | 保存保護・故障分類あり。多重障害の網羅は未完了 | 隔離Coreの原子的保存修正確認。端末のOS終了は未実施 | 未実施故障注入と端末再開を検査 |
| SD-08 | 文書抽出、Guardian、RAGあり | 既存ホスト検査あり。固定モデルでの実運用品質未確認 | 端末で文書からの全要件保持、役割比較、成功知識の再利用を照合 |
| SD-09 | 個別連携あり。自己開発の全工程実証待ち | 模擬とIPAのみに留まる | 承認済みAxForge作業先で実際の連続運用と進捗保存を確認 |
| SD-10 | 原文単位の全件照合は未完了 | 部分照合を継続 | 全必須要求に同一HEADの証跡または未検証理由を紐付け、不足実装を完了 |

管理単位は変更なし。解消判定0件、残件10件。今回SD-04を実装と検査待ちへ進め、SD-02・03の隔離Core証跡を追加した。通常監査0/5、最終監査0/10。自己開発移行・仮完成・正式完成は未達、配布No-Go。
- SD-07の別工程として、読み取り専用のActions最終チェックがOS終了で途切れても保留状態のまま詰まらないよう、検証種別・回数・SHAを開始前にチェックポイントへ記録した。既存の実行リースが他の処理に保持されていない場合に限り、起動時に失敗として確定し一時停止させる。回数は戻さず、成功証跡や外部操作は作らない。手動再開が必要。模擬検査は実行中リースの拒否、再起動・再実行防止、回数維持を対象とする。
- 実行時再現 `6126ce7353cc95d55f2d9bf84478eaeadd14859d` に続き、読み取り専用監査の復旧まで含む実装は `142c6866054f69bd1dec082a57ee46594a54cb7a`。先行IPA・隔離実行追加Core・最新Core/IPAの確認時点は [53231867306](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53231867306) `queued`、[53232460824](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53232460824) `in_progress`、[53232640436](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53232640436) `in_progress`、[53232640417](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53232640417) `pending`。成功済みの先行Core 53231867307は再実行していない。ローカルではPythonのコンパイル・実行呼び出しを模擬し、隔離プロファイル選択、空に近い環境、出力ハッシュの証跡化も確認した。macOSの実行結果とは区別する。
- 再開時は最新CoreとIPAの結果確認、管理者登録済み補助ワークフローでの実行境界の確認、同じRun・試行・SHAのアプリ取り込み、Phase I未照合分を進める。SD-07の今回の追加は監査中断のみであり、全障害注入の解消とは数えない。
- 実行時ハーネスと証跡型を追加した `6126ce7353cc95d55f2d9bf84478eaeadd14859d` の [Core 53232460824](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53232460824) は成功。[隔離Core成果物 18439580191](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53232460824/artifacts/18439580191) の対象SHAも一致した。これはCore検査と証跡型の結果で、手動補助ワークフローでの実行時ハーネス実行までは未検証。

### 一括残工程 00–03 / 05-01 — CI確定と保存障害

開始時リモート・ローカル HEAD は `7d572f6e12088be284ed482e660a55d364a9a857`。作業ツリーはクリーンで、`native/phase1` の差分は 0/0。直近2コミットは本台帳のみ。既存の実装基準は `142c6866054f69bd1dec082a57ee46594a54cb7a`。

| 種別 | Run / attempt | 実装 SHA | Job・結果 | 成果物 |
| --- | --- | --- | --- | --- |
| Core | [53232640436](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53232640436) / 1 | `142c686` | 164849066706。隔離 Core のコンパイル・実行とアップロード成功 | 18439136949 |
| IPA | [53232640417](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53232640417) / 1 | `142c686` | 164852560430。チェックポイント・Tokenizer 15例・分割ワークスペース・会話復元・端末ビルド・IPA検査成功。キャッシュ保存はスキップ | [18439985439](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53232640417/artifacts/18439985439) |
| IPA | 53232460816 / 1 | `6126ce7` | 取消。Job 一覧は空 | — |
| Core | 53232460824 / 1 | `6126ce7` | 164848483100。隔離 Core 実行成功 | 18439580191 |
| IPA | [53231867306](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53231867306) / 1 | `a2f0c64` | Run 失敗、Job 164847427089 取消。注釈はホスト Runner 未割当と macOS arm64 容量制約。Step なし。ログ URL は 403 | — |
| Core | 53231867307 / 1 | `a2f0c64` | 164846588298。隔離 Core 実行成功 | 18437309294 |
| CPU参照 | 53095420506 / 1 | `994b0d6` | 164416197811 / 164416198023。固定モデルの取得・16トークン・分割3方式・Range検査成功 | 過去のホスト結果 |

GitHub のブランチ別一覧で 53232640436 / 53232640417 より新しい Run は見つからなかった。Core 3成果物は API の Run・SHA と成果物名の試行を照合済み。CLI では保存先の ZIP ダウンロードが 403。成果物内部の JSON のバイト照合と IPA の再検査は別工程。

- Phase A / SD-07 / A-CHECKPOINT、AGENT_EXECUTION_SPEC の Durable state。実装 `f87a263aedc90062c1107ea244c580816391a73e`。対象は `native/App/AgentTaskStore.swift` と `native/tools/AgentCoreCheck.swift`。排他的な一時ファイル作成の直後に後片付けを登録し、同じファイル記述子で書き込みと同期を実施する。作成・書き込み・同期・rename の直前に ENOSPC を模擬し、以前のチェックポイントのバイト列と一時ファイルの後片付けを検査する。破損チェックポイントに対する更新が破損元データを保持する検査も追加した。ロックと JSON 形式は従来どおり。この実装 SHA の macOS Core / IPA は未実行。
- Phase E / SD-01・02・04。既存の補助ワークフローと `AgentTaskState.recordIsolatedEvidence`、`AgentApplicationAutonomy.exportCompilerReproduction` を照合。実行時依頼の端末導線、永続的な依頼 ID と原因候補への結合、承認済み補助 Run の端末取込は残る。
- Phase C/D / SD-03。既存の最終判定と監査中断復旧の基準 Core は成功。認可済み実環境の最終 SHA 照合は未実施。
- SD-05 は過去ホスト比較を確認。最新 IPA での iPhone 16e の固定推論・停止復旧・上書き導入は未実施。SD-06 は模擬結果と実 GitHub 検証を分離し、承認先・資格情報・管理者登録が必要。SD-08 は文書・Guardian・RAG の固定モデルによる品質検証、SD-09 は自己開発の通し実証、SD-10 は原文全件の照合と不足修正が残る。
- 通常監査 0/5、最終統合監査 0/10、SD 完全解消 0/10。自己開発移行・仮完成・正式完成は未達。配布 No-Go。再開地点は保存変更の Core と IPA、残りの障害連鎖、実行時依頼の生成・取込契約、原文全件照合。

- 保存処理のローカル検証。Swift 6.2.4 で変更済み Swift 2 ファイルを構文解析。保存関数だけを抽出した Linux 検証では Darwin の POSIX 呼び出しを Glibc に置換し、ENOSPC の4段階と正常置換が成功した。破損 JSON を含む統合 Core と iOS の挙動はこの検査の範囲外。
- Web はロック済み依存を `npm ci --ignore-scripts` で取得し、`npm run build` が成功。依存のインストール後スクリプトと実機相当 GPU 推論はこの結果に含まない。Web ソースと依存定義に差分なし。

### 18-01 — iPhone 16e の検証手順

最新の取得可能な候補は基準 SHA `142c6866054f69bd1dec082a57ee46594a54cb7a` の署名前 IPA 18439985439。保存修正の検証時は、その実装 SHA で新たに成功した成果物と付属の SHA-256 を使う。端末試験結果には IPA ID、対象 SHA、OS ビルド、試験日時、方式、入力と設定を記録する。

1. iOS 27.2.1 の iPhone 16e で現在のモデル状態、会話、設定、タスク、知識を記録する。同じ署名経路と Bundle ID で SideInstaller 上書き導入し、再起動後も全項目が保持されることを確認する。
2. 「Verify 15 tokenizer cases」を実行する。同じ既定入力と固定モデルで完全グラフ、セッション保持、逐次解放を個別にロードする。1トークンで起動と終端を確認し、16トークンで保存済みホスト参照と入力・出力 ID、logits、全64状態の比較結果を保存する。ロード時間、TTFT、tokens/s、各ステージ時間、ピークと解放後のフットプリント、温度を同条件で比較する。
3. 各方式で長時間・画面ロック・前景復帰・期限切れを記録する。明示停止後の出力、メモリ警告または温度警告、アプリの強制終了、復旧中の再中断をそれぞれ試し、確定本文の保持、再開前の無出力、明示再開時の一致を確認する。
4. ページ番号と行範囲を追跡できる PDF、画像だけのページを含む PDF で抽出と Guardian 照合を試す。候補と原文を照合し、未承認で保存されることを確認する。フォルダ内会話作成・移動・再起動・停止・復旧と、タスクの表示・進捗・承認操作を確認する。
5. 承認済み検証先と固定モデルが揃った段階で、実際のタスクを流し、成功と意図的な通常 CI 失敗からの再計画、停止・復旧、最終 SHA、要求別必須証跡、成功知識の記録を同一タスクで照合する。補助 Run は別途、その SHA・Run・attempt の端末取込と参考証跡扱いを確認する。

上記は準備手順。接続済み実機と承認済み実 GitHub 検証先が確認できていないため実行結果は未取得。

### 02 / 09-04 — 状態の再照合

| Phase | 現在の状態 | 追跡先 |
| --- | --- | --- |
| A | 保存境界の修正と Linux の段階別試験。統合 Core・実機・障害連鎖は残る | AgentTaskStore / AgentCoreCheck、SD-07 |
| B | スコープ、期待 HEAD と操作台帳の既存実装。承認済み環境での書き込み・PR 検証は残る | AgentGitWriter / AgentGitOperation、SD-06 |
| C | 基準 SHA の Core・IPA 結果を照合。実 dispatch・再照合・要件別の実証は残る | AgentActionsReader / AgentCoordinator、SD-02/03/06 |
| D | 既存の構造化ロール・再計画・最終判定。固定モデル通し実証と障害注入は残る | AgentApplicationAutonomy / AgentNativeAutonomousDriver、SD-03/07/09 |
| E | 旧 SHA の隔離 Core は成功。承認済み補助 Run と実行時依頼導線が残る | AgentPermission / AgentTaskState / AgentTaskBrowser、SD-01/02/04 |
| F | 既存の文書抽出と知識管理。モデル品質と知識昇格の通し実証は残る | AgentDocumentReview / AgentKnowledgeStore、SD-08 |
| G | 固定 revision の実装配置と過去のホスト比較を確認。実機での数値・資源・復旧を残す | ModelStore / NativeInference / ORTBridge / tokenizer-pins.json、SD-05 |
| H | 基準 IPA の会話復旧検査成功。Native の操作・可読性・互換性確認は残る | NativeConversationLibraryView / AgentDocumentTaskView、SD-08 |
| I | 部分追跡。原文の全要求台帳、統合回帰と15周の監査は未完了 | 本台帳、SD-10 |

Web ローカルモバイル表示は Chromium で幅390 px、横方向のページ全体オーバーフローなし、推論検証ボタンと三段階推論実験のパネル表示後に捕捉したコンソール・ページエラー0。証跡はワークスペースの `/workspace/scratch/axforge-web-mobile.png`。GPU governor と queue drain の既存テストも成功。公開 Pages 用の cross-site smoke は今回未実施。
- 既存の `tests/cache-recovery-ui.cjs` がローカル Chromium で成功。HTTP再試行、メタデータ・ハッシュ処理のキャンセル、Worker タイムアウト、OPFS 再走査、再読み込みと再開、進捗、Web Lock、キャッシュ保全、模擬 verifier 引き継ぎを確認。 `tests/three-stage-core.cjs` はロック済み依存へ戻した後に成功。小型 ONNX 合成モデルで WASM の全体・複数 prefill サイズ・逐次セッションの出力と状態経路、障害後の未確定状態を検証。固定モデルの実機結果とは別。

### 再開時の停止原因・反映・既存保存修正の CI

- 最初の最終報告で「実行枠」と記載したが、参照可能な会話・ツール結果に明示的なクレジット、時間、コンテキスト上限による終了通知はない。作業が残った状態でアシスタントが最終回答を送った。具体的なシステム制限は確認できず、前回の記載を訂正する。その後の別ターンでは公開 Pages のアクセス申請中にターン中断が通知された。両者は別の停止。
- 工程 00・03・05-01。開始時 `origin/native/phase1` は `7d572f6e12088be284ed482e660a55d364a9a857`、ローカルとの差は 0/2、作業ツリーはクリーン。実装 `f87a263aedc90062c1107ea244c580816391a73e` と進捗 `344524d5e5a676ad672d0b6ad52f7ac62ab8cdfc` を別々に通常 push。リモートが後者と一致し、両元コミットを保持。CI の対象は前者。
- Phase A / SD-07 / A-CHECKPOINT。macOS Core [53274907435](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53274907435) 試行1、Job 164983966991。Step 3 のコンパイル・隔離 Core 実行と Step 4 のアップロードが成功。ZIP 18456208468 を取得し、API の ZIP SHA-256 と ZIP 内の `isolated-core.json` の SHA-256 が成果物名の `ffb64a1e15472373e3166cc145144263705effafe47942ef3275df89731438fa` と一致した。JSON 内の対象 SHA、リポジトリ、Run、試行、3ケースの結果を検証。端末取り込みと補助実Runは別工程。
- Phase G/H / SD-05・07。IPA [53274907503](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53274907503) 試行1、Job 164983967271。Step 3/7/13/14/16–19 の保存・Tokenizer・分割・会話復旧・arm64ビルド・ORT依存・IPA検査・アップロードが成功。Step 11 はキャッシュ保存をスキップ。成果物 [18455873347](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53274907503/artifacts/18455873347) の ZIP、IPA の付属 SHA-256 `88c5366e86f8e5855015194f093a2deed874f469c28c2099d8a51dfed2187abd`、IPA ZIP の CRC、Bundle ID、arm64 Mach-O ヘッダーを確認。診断用の小型 ONNX 3個を確認し、q4f16グラフ・外部重みの内包は検出されなかった。実機インストール未実施。
- 工程 09-04。公開親 Pages のビルド識別子へのローカル HTTP は 403。既存の公開検証 Run 51752669600 は過去の公開版で成功。現在の同一公開ビルドの smoke としては未集計。アクセス申請中の中断後、環境の追加許可ホストは空と確認した。

### 04-02〜07 — 調査と原因候補に結び付く実行時再現依頼

- Phase E / SD-02・04 / E-REPRO。開始 `344524d5e5a676ad672d0b6ad52f7ac62ab8cdfc`、実装 `890f191c33e6e7fe43bda6f0b496c4905c52ce13`。対象は `AgentTaskState`、`AgentActionsReader`、`AgentApplicationAutonomy`、`AgentTaskBrowser`、`isolated-typecheck.py` と `AgentCoreCheck`。
- アプリには既存の管理者用 `readOnlyBoundary.swift` ケースを登録。対象 Swift パス、終了コード、出力ハッシュをそのケースに固定。現在の独立調査で記録された原因候補、タスク、調査、リポジトリ、対象 SHA、元の失敗 Run・試行を保存してから JSON をプレビューする。依頼の再作成時には同じ ID を返す。既存のワークフローの30秒と1 MiBの実行時上限を使用する。
- 補助 Run の JSON 取り込みでは既存の Workflow・Run・試行・SHA・成果物バイト照合の後、保存済み依頼との完全一致と現在の調査・原因候補・失敗証跡を確認。成功した再現だけを候補に参考証跡として関連付ける。旧チェックポイント内の参考証跡は読込可能。未紐付けの実行時 JSON の新規取り込みは拒否する。コンパイラ依頼と補助・必須 CI の区分は既存経路を使用。
- ローカル Swift 構文解析と Python の依頼契約検査（新旧正常入力と9拒否入力）が成功。追加 Core 検証は依頼の再起動後の保持、別 Workflow、未紐付け、ハーネス差し替え、未再現、必須証跡と候補の独立を対象とする。任意の障害への登録ケース拡充、管理者承認済みの実Run、端末取り込み、旧調査の新規依頼には調査の再開始が必要。SD-04 は部分実装。
- 03。旧 Core 18437309294、18439580191、18439136949 も ZIP を取得。各 ZIP の API SHA-256、JSON の成果物名 SHA-256、対象 SHA・Run・試行1、固定3ケースを確認した。
- 09-04。既存の公開検証 Job のみを再実行し、公開 Pages の cross-site smoke が成功。[Run 51752669600 試行2 / public-verification 164987293763](https://github.com/AxsisAxsis0807/AxForge/actions/runs/51752669600/attempts/2)。実ログで公開親・子3つ・Workers のビルド `1b936f968e6eef323c2a310a493bd8f15a5fdbb2` と protocol 3、JSPI/Asyncify の logits・状態、予算拒否と逐次解放、A/B/C/D の2ステップ出力、OPFS 保全を確認。デプロイ Job は全てスキップ。これは公開中の Web ビルドの証跡。
- `890f191` の [IPA 53275625675](https://github.com/AxsisAxsis0807/AxForge/actions/runs/53275625675) は成功、成果物 18456373069。Core 53275625703 はコンパイル後の実行で `staleApproval`、Step 3 失敗。Core fixture の通常自動書き込み対象を特別承認ファイル `AgentPermission.swift` に変えたことが既存ガードに反した。通常 fixture の対象を戻し、実行時再現候補だけをきり分けた修正 `737617ba45ed5702d45e4aa73e2e7c2e7e97a8e9` を反映した。製品の保護ガードは従来どおり。
- 05-01・06・07 / Phase A/D/E / SD-07 / A-CHECKPOINT・A-RECOVERY。実装 `e84bb4f7622be68f93445c0b4a7cbba6ee731318`。チェックポイント保存の段階別障害注入をストアで利用できるようにし、送信前の保存失敗、GitHub 応答消失と照合保存失敗、Actions dispatch 応答消失と照合保存失敗、最終照合中断と回復保存失敗を Core に追加。再試行後の消費回数・操作ID・重複送信・成功証跡の有無を検査する。Planner・Coder・Reviewer・Guardian・Debugger は模擬タイムアウトを注入し、再読込後の試行と既存承認・証跡を検査する。構文解析済み。修正版 `737617b` の Core 53276091670 / IPA 53276091661 で検証する。実モデル生成、実際の OS 強制終了、全障害連鎖の網羅は残存。

### 08-04 — 完了済みタスクの明示承認付き下書き PR

Phase B、SD-06、NATIVE_REQUIREMENTS.md 3行の GitHub editing/PR。開始時の実装基準 `737617ba45ed5702d45e4aa73e2e7c2e7e97a8e9`。実装 `fc981d217f7e39d1e39e70d5c216a2ed6ace5bd0`。以前の Native API と画面では PR 作成の入口を見つけられなかった。

- `AgentTaskState` が完了状態・最終必須CI証跡・確定コミット・承認済み対象を照合する。`AgentTaskBrowser` でリポジトリ、head、base、SHA とタイトルを表示し、利用者が明示操作で下書き PR を作る。 `AgentGitHubWriteRemote` は同じリポジトリ内のデフォルトブランチを base として再確認し、既存 PR と対象 HEAD を調べてから送る。マージ操作はない。
- 作成操作 ID をタスク JSON に保存してから送る。応答消失後は操作マーカー・base・head・リポジトリ・SHA の一致する PR を読む。未確定の自動再送を拒否する。GitHub の作成 API に期待 HEAD の原子的な条件はないため、送信直前の照合と、返却された SHA の照合を両方実施する。競合後に違う SHA の応答を得た場合はタスク側で確定せず、未確定として表示する。
- Core は未完了タスクの拒否、承認後の HEAD 変化、応答消失と再起動後の照合、重複送信の拒否を模擬する。ローカル Swift 構文解析済み。Core/IPA の結果と、PR 権限を持つ承認済み実 GitHub での検証は別途記録する。

### 17-01 — 原文必須条件の追跡追加

以下は行単位で照合を進めた範囲。検証対象と実施環境を併記し、原文全件照合と監査の完了判定は保留する。

| 要求ID・原文 | Phase / 優先度 | 対応と現在の証跡 | 残る完了条件 |
| --- | --- | --- | --- |
| NR-02A、NATIVE_REQUIREMENTS.md 2行 | G/H / 必須 | `native/project.yml`、IPA ワークフロー、SideInstaller 手順。f87a263 の署名前 IPA の SHA-256・arm64・Bundle ID を検証 | iPhone 16e / iOS 27.2.1 の既存署名経路・上書き・PC不要かつ追加費用なしを実端末で確認 |
| NR-02B、同 2行 | H/I / 必須 | `src` と Web ビルド定義の差分なし。公開版 1b936f9 の cross-site smoke 試行2と、ホスト Web の OPFS 回帰 | 最終実装 SHA の Web 差分を再照合 |
| NR-02C、同 2行 | A/F/G/H / 必須 | `AgentTaskStore`、`AgentKnowledgeStore`、`NativeConversationLibrary`、`ModelStore`。f87a263 の Core・IPA と外部モデル保管を照合 | 既存実データの全種別の上書き保持と明示削除を実機試験 |
| NR-03A、同 3行 | G / 必須 | `PinnedModel` と tokenizer pin のモデル・量子化・固定 revision を比較。過去の CPU 参照 53095420506 と f87a263 IPA の15トークナイザケース | 実機3方式のトークン・logits・全状態・許容条件を確認 |
| NR-03B、同 3行 | B/C/G / 必須 | `NativeInference`、`ModelStore`、`BackgroundModelTransfer`、`AgentGitReader`。推論はローカル、GitHub は独立アダプター。トークン超過は拒否経路あり | 実機の上限、取得・停止・再開、接続権限とユーザー操作を検証 |
| NR-03C、同 3行 | B/F/H / 必須 | 文書ビュー・チャット・テーマ・診断・GitHub 書込み経路。下書き PR と操作台帳を追加 | 実機 UI・Markdown と PR の実 GitHub 検証 |
| NR-05、同 5行 | I / 必須 | 台帳と分割コミット。通常0/5・最終0/10 | 開始条件照合、通常5周・集中修正・最終10周、最終 SHA の正式判定 |
| NIC-04〜05、NATIVE_INFERENCE_CONTRACT.md 4–5行 | G / 必須 | `ModelStore.prepareModel/acquireModel`、`NativeInference.load`。ソース照合と過去の範囲検査 | 実機の中断・容量不足・不正 Range・同時ロードを確認 |
| NIC-06〜10、同 6–10行 | A/G / 必須 | `NativeInference.generate/stop/release`、`InferenceCheckpoint`。f87a263 IPA ホスト試験と過去の数値参照 | 受理要求ごとの終端回数、UI への遅延出力、メモリ警告、再開一致、別操作での明示削除を実機で確認 |
| NIC-11、同 11行 | G/H / 必須 | actor と MainActor、固定 tokenizer 比較。IPA の15ケース完了 | 端末のコンテキストと温度別の3方式を計測。模擬 UI と実モデルの結果を分ける |
| AES-05、native/AGENT_EXECUTION_SPEC.md 5行 | A/B/C / 必須 | `AgentTaskState`、`AgentTaskStore`、操作台帳。f87a263 の Core。保存・応答消失の連鎖を追加 | 最新 Core と実 GitHub の保存・照合、実機の再起動 |
| AES-08〜12、同 8–12行 | A/C/D / 必須 | `AgentTaskState.transition/complete` と `AgentCoordinator`。必須証跡・独立調査・中断復旧の Core fixture | 最新 SHA の Core と固定モデルの通し実証 |
| AES-15、同 15行 | B/D/E/F / 必須 | `AgentPermission`、`AgentRolePrompt`、`AgentCoordinator`、`AgentKnowledgeStore` | ロールごとの障害・実環境・実モデル品質、知識昇格を検証 |
| AES-18、同 18行 | E / 必須 | 参考証跡・原因候補・承認・実行時依頼を照合。補助 workflow の対象 SHA と harness 制約 | 承認済み補助 Run と端末取込、個別ケース拡充、古い承認・依頼の否定試験 |
| AES-21、同 21行 | A/D/G / 必須 | `AgentAttempt` と各ロール予算を開始前に保存。固定モデルの実トークン計測経路 | 実測限界、全停止報告・異なる修正・回数非巻き戻り。未確定な提案数値は採用せず |
| AES-24、同 24行 | A/D/E / 必須 | `AgentStopReport.portableHandoff` は参照・要件ID・試行・未確定操作。プレビューあり | 原要求・必要コード・安全なログ抜粋・反証の明示共有と、外部提案の未検証取り込みを補完 |
| AES-27、同 27行 | A/B/D/G / 必須 | Core の状態遷移・権限・停止・回復、固定モデル逐次実行 | 最新 Core と実 GitHub、iPhone で成功／失敗・停止／再開を一連で確認 |

| 要求ID・原文 | Phase / 優先度 | 対応と現在の証跡 | 残る完了条件 |
| --- | --- | --- | --- |
| MIG-03、NATIVE_MIGRATION.md 3–12行 | G/H/I / 必須 | Swift/ORT と Web 経路のコードは別。固定グラフ・外部データ・Tokenizerの参照を `ModelStore`、`NativePartitionWorkspace`、`tokenizer-pins.json` で照合。公開 smoke 51752669600 試行2 | 端末での初回・更新・復元、ダウンロードと破損保全、最終 SHA |
| MIG-21、同 21–36行 | G / 必須 | Git/LFS と固定パスの既存証跡、15例のトークン ID、64状態のホスト比較あり。ブラウザ実行予算を Native で再利用していない | iPhone の資源制約、各ステージでの所有権と再開の実測 |
| RES-02、NATIVE_RESEARCH.md 2–7行 | G/I / 確定条件 | 同一固定 ONNX を ORT CPU で検証。候補形式への自動変換は導入なし。表示する計測値の端末とホストを分ける | iOS実機の導入・最初の生成・継続速度とメモリ、最終判定。候補 backend の調査を製品必須へ昇格しない |
| RSR-08、NATIVE_RESEARCH_REPORT.md 8–23行 | G / 必須 | IPA 18455873347 の bundle ID・arm64・外部重み非内包と固定 ORT ビルドの Actions を確認 | SideInstaller が埋込 framework を扱えること、固定重みの実機検証 |
| RSR-33、同 29–46行 | G / 必須 | 固定アセットと CPU 型経路の過去のホスト比較あり。GGUF/MLX 経路の追加なし | 合成 FP16 の成功と端末の固定実推論を区別して比較 |
| RSR-53、同 48–78行 | G / 必須 | `ORTBridge`、`NativeInference` の資源寿命と段階実行を対象化。16トークンと64状態の参照 Run 53095420506 | cold load、長時間、メモリ・熱・解放、入出力状態パリティ。実測による判断 |
| RSR-82、同 82–107行 | G/I / 確定条件 | 調査文書上の5回のレビューは製品通常監査に未算入。既存ホスト証跡を引継ぎ | 端末試験と実測条件を最新 SHA の証跡へ結合 |
| PAR-03、NATIVE_PARALLEL_PLAN.md 3–4行 | G / 必須 | `reconstruct_partitions.py`、`NativePartitionWorkspace`、`ORTBridge`。既存3方式・固定レシピ | 実機の状態更新・ピーク、停止の資源解放 |
| PAR-06、同 6行 | A–G / 必須 | 逐次ロールと決定論的ホスト、独立調査、承認、RAG、有限予算。今回の PR と外部提案経路は明示操作 | 実運用やロール品質、全予算条件、成功知識の再利用 |
| PAR-08、同 8行 | G/H / 確定条件 | `NativeConversationLibraryView`、`AxForgeApp`、診断画面。ロードの排他と既存フォルダ/会話を維持 | 端末上のロード設定・階層・長文/添付/UIを操作確認 |

### 実装優先の継続チェックポイント

- 実装優先へ切り替えた。既存証跡を再利用し、網羅回帰、追加の監査と Actions 完了待機は全機能を実機検証へ回せる段階まで保留する。必須仕様・合格条件は既存どおり。
- 04 / Phase E / SD-04。 `7e7385e` で `AgentPhase` を純粋な権限定義と同じファイルへ配置し、登録済みの読み取り専用ハーネスが指定の1ソースと共に単独コンパイルできるようにした。Linux で期待終了・出力 SHA-256 と一致。管理者承認済みの補助ワークフローによる実行と、他の障害への登録ケース拡充は残る。
- 05–07 / SD-07。Core 53276091670 でテストが宣言前の `reopened` を参照しコンパイル失敗。後続で別ストアからの再起動をその場で生成するよう修正し、既存の検証項目を維持して巨大な Core fixture を機能別に分けた。Linux の全 Core 移植確認は未確定。最初の一括コンパイルは exit 137 と cgroup の OOM kill を確認したため、分割方式へ移行した。IPA 53276091661 は `737617b` で成功し、候補は 18457496258。
- 11・12 / Phase D/E/F / SD-08。 `d569719` で引き継ぎに停止理由、試行、Job/Step、明示選択した原要求・コード・証拠を追加。既知の認証マーカーは共有文から除外し、共有前プレビューを維持。外部AI提案はプロジェクト・SHAつき未検証のローカル知識として保存し、自動承認・GitHub送信・成功知識への昇格経路を与えない。必須 CI 済みの完了タスクから要件・SHA・検証参照つきの知識を保存し、重複チェックと要件ID検索を追加。 `f97e250` でローカル知識の再有効化を追加。実モデルでの再利用と秘密検出の網羅は未検証。
- 12・16 / Phase F/H / SD-08。 `f485d3f` で会話を起動画面とし、タスク・設定・診断への入口を移した。会話に見出し・コードブロック表示を追加。 `af3b758` で未抽出と文字化け兆候のページを表示し、判読不能時の文書タスク化・添付生成を止める。タスクの作業単位、実行中のロール、必須要件検証進捗、予算と再開地点を表示。Swift 構文解析済み。iPhone上の表示・操作は未検証。
- 実装 HEAD `f97e250c3cc53551c4f4f29785d781d82eb25088`。次は実行時ハーネス登録範囲の拡充、各ロールと複合障害の残り、固定モデル・復旧の実機、承認済み GitHub/Actions と PR、自己開発の通し実証。最新実装の結果は既存 Actions に委ねる。 SD 完全解消0/10、通常監査0/5、最終0/10。自己開発移行・仮完成・正式完成は未達。配布 No-Go。
- Phase C/H。 `07d5ff1fe98f6f845dd98907d79384a851b1c716` が最新の実装。タスク詳細で対象 SHA、Run、試行、Job・Step の保存済み状態を展開表示する。構文解析済み。既存 Actions は実装 SHA で起動し、完了を待たず引き継ぐ。

### 実装優先 — 登録型再現と中断復旧

- Phase E / SD-01・02・04。 `49eb5f9` で保護対象の再現カタログから、対象 SHA・原因候補のパス・承認済みソースに合うケースを取得するようにした。既存の読み取り専用境界に加え、欠落ページを含む文書が要件抽出で拒否されるケースを登録。ワークフローも同じカタログに対して依頼のファイル・ハーネス・終了コード・出力 SHA-256 を照合する。Linux で新ケースの単独ビルド、出力ハッシュ、2登録ケースの入力可否を確認。保護済みの実 Run と端末取り込みは後工程。
- Phase A/C/D / SD-07。 `49eb5f9` で中断ロールの予約と回数を保全し、リースが解放された作業は失敗を記録して一時停止し、再開を明示操作にした。ロール失敗と結果の保存失敗を同じ障害として扱う。Reviewer のタイムアウトと保存失敗が重なった場合の再読込・停止を既存 Core に追加。Tester の証跡確認障害を分類し、破損タスクの存在を起動時に通知する。
- Phase C/E/F / SD-04・07・08。 `eb786cd` は Swift の実行時診断を原因候補へ接続。ログ欠落時は取得できた失敗証跡で継続し、試行が変わった場合は古い結果に基づく再計画を止める。知識画面はプロジェクト・検証状態で絞り込み、出典・要件ID・証跡を表示する。Swift 構文解析と診断パーサーの部分型検査を実施。既存 Actions を起動し完了は待たない。
- 最新実装 `eb786cd67fb43de53fb3cdc42e7ab3203a380283`。次は他の原因・故障連鎖の実装残、固定モデル・文書・自律開発の統合、GitHub・iPhone の承認済み検証環境。SD 完全解消0/10、通常監査0/5、最終統合監査0/10、配布 No-Go。
- Phase F/H / SD-08。 `54007e5` でフォルダの安定プロジェクト ID を知識の保存とロール検索に接続。同じリポジトリの別フォルダの Project 知識をロール入力から除外する。旧項目は保全し、フォルダIDを持たない従来のリポジトリ単位の検索と手動閲覧で使用できる。
- Phase A/H / SD-07。最新実装 `a6498406f954e55c8675729daa89d65847c80068`。停止・一時停止中もタスク詳細から中断ロールと読み取り専用照合を明示的に復旧できる。稼働中のリースを保持し、外部操作の照合とは別に既存チェックポイント上で処理する。構文解析済み。追加監査、網羅回帰、実機・実GitHub検証は保留。

### 実装優先 — 再提案・外部操作復旧・診断取り直し

- Phase A/B/C/D/H / SD-07。 `7f0521f`。一時停止・停止中の詳細画面から、Git 反映・Actions 起動・Runner 再試行の未確定操作を読み取り専用で照合できるようにした。片方の照合に失敗しても、独立した操作を照合し、未確定の予約は再送しない。Reviewer/Guardian の否決後は利用者の明示操作で Coder に旧差分と指摘を戻す。前の承認候補を無効化し、新しい差分のレビューと必須 CI を維持。
- Phase E / SD-04。 `7f0521f`。許可ファイルでの正常チェック、HEAD 不一致と範囲外パスの拒否を行う `writeScopeHeadGuard.swift` を保護対象カタログに追加。Linux で実際の権限型と単独ビルドし、期待終了と出力 SHA-256 を照合。実ワークフローへの登録・端末取込は後工程。
- Phase A/D/F / SD-07・08。 `5b6d2d9`。任意設定のロール生成時間で中断を要求し、既存の保存済み試行・排他・停止経路を使用。失敗した修正と Debugger 仮説を別区分に保存し、成功知識に昇格させない。成功知識には該当作業の確定修正コミット・実変更ファイル・作業単位の検証参照を付加する。
- Phase C/E/H / SD-01・04・07。実装 HEAD `01df10b7786ce4bbec1214165c0ca688f7668506`。一時的に取得不能だった失敗ログを、同じ Run・試行・対象 SHA に限定して独立調査から再取得。既存診断を保全し、候補生成とコンパイラ再現の対象診断を利用者が選べるようにした。Swift 構文解析と Linux 用ブリッジによる Core ソースの型検査を実施。既存 Actions に引き継ぐ。追加監査、網羅回帰、実 GitHub と iPhone の通し検証は未実施。
- 次は登録済みケースの補助ワークフロー取込、ロール障害と複数障害の残件、固定モデル・保存復旧を含む端末統合。SD 完全解消 0/10、通常監査 0/5、最終統合監査 0/10、配布 No-Go。

### 自己開発の入口・複数障害・IPA 引き継ぎ

- Phase C / SD-02・03・07。 `4c5649a`。Native IPA のチェックポイント、合成モデル、分割、会話復旧の検査を独立 Job に分離。ホスト検査が失敗しても端末ビルドを試行し、元の `build` Job・Step 名による必須バインディングを維持。既存の合格条件が揃った場合にのみ IPA を公開する。 `b60ad79` と `0319179` では同一 SHA・Run・試行の失敗 Job のログを取り、構造化診断を重複排除して Debugger に渡す。必須 Step の失敗が確認できない場合は、自動修正を開始せず独立調査用に保存する。Job・Step の未実行と失敗は API の状態から区別する。
- Phase A/D/F/H / SD-08・09。 `b60ad79`。自由記述から要件レビューと明示承認に進める。Planner の質問は生成と同じトランザクションで永続化し、利用者の回答待ちで停止する。保存済みの回答は元の指示と共にローカルの各ロールに渡す。タスク詳細で元の指示全文、質問・回答、作業計画、検証済み作業、保存差分、ロール判断、最後の検証済み SHA を確認できる。権限付与は既存の明示操作を使用する。
- Phase B/C/H / SD-06・09。 `0319179`。任意で指定した IPA ワークフローから、完了済みタスクの確定 SHA に対応する既存 push Run を読み取り専用で照合し、Run・試行・成果物リンクを表示する。IPA の有無を自律タスクの必須 CI 合格と混同しない。
- Phase D/E / SD-08・09。最終実装 `2f0f06f5b1ea0779c0b2e8745ba373a775cb45f5`。Planner・Coder・Debugger・再計画で同じ承認済み作業ファイルを用いる。自由記述にファイルが含まれない場合は、既存の個別ファイル承認を使用する。
- 構文、Core ソースの部分型検査、CI Job 依存関係の YAML を確認。実機・実 GitHub の自己開発通し実証、保護済み再現の実Run、全要求・監査は未実施。次は固定モデルで「指示→質問・回答→計画→差分→審査→Actions→失敗修正→知識→IPA」の通し確認。高度な複合障害、追加の再現ケース、残る A〜I の不足は自己開発で引き継ぐ候補として保留。通常監査 0/5、最終統合監査 0/10、正式完成未達、配布 No-Go。
