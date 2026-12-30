# AxForge Native 技術調査

2026-12-30。調査対象は native/phase1。実機の直接測定なし。

## 0. 基準の固定

- 仕様 blob: NATIVE_RESEARCH.md b5a2ea9a59891e3bea38dd6eff2a35ef5721d605、NATIVE_REQUIREMENTS.md 34cbc661c2695e335ba0e2e5dcb56cbaca52ae34、NATIVE_MIGRATION.md 7f0f0070b5378a2181ed8e53e2926368067daf34、NATIVE_INFERENCE_CONTRACT.md 34a93fc6aaa21d518456375eec0f52cdeb8c2b58。
- iPhone 16e / iOS 27.2.1、PC・追加費用・TestFlight不要、Actions macOSでIPA、SideInstaller、固定bundle ID、Web維持。固定モデルは onnx-community/Qwen3.5-4B-ONNX-OPT q4f16 revision bb072268d0912bdc5cf4f41c8c6f53a03fd68624。変更は承認ゲート。PDF・履歴・Markdown・停止・テーマ・GitHub編集/PRを維持。
- recipe.ts (blob 906cb2039371c979c0daaf23d73d6fe5f52f5d78) はデコーダ、分離embedding、外部重み、tokenizerをピン留め。native/project.yml (blob fc9a9edf9a7c44801b208b1d6012006fefd7fdc0) は iOS 17 deployment target、Swift 5、ソース App、bundle ID com.axsis.axforge.native。

再開地点: 工程1。固定decoder/embeddingのONNXメタデータを実査し、ORT iOS配布・CPU/CoreMLのkernel coverageをソースと対応づける。重み本体の再取得は不要。

## 1. 固定 ONNX と iOS ORT

調査日 2026-12-30。重みを取得せず Python onnx 1.20.1 の load_external_data=False で実グラフを解析。両ファイルの SHA-256 は AxForge の qwenRecipe.json、identityData.json と一致。
- decoder 933,554 bytes、SHA-256 8f159924389ced435ff445b9aaf1604d7de7756961299568f106990415bedcbb。embedding 1,064 B、0e5fe965e5575b6428b7dea82661ed09bf7abadf29450c279e46e8113745110e。両方 IR10、ONNX opset21、com.microsoft opset1。decoder 2472ノード、If/Loopなし。embed は GatherBlockQuantized → Cast、4bit/block32、axis 0、quantize axis 1、出力 FP32。
- decoder 標準ドメイン: Add 96、Cast 541、Concat 21、Cos 1、Expand 3、Gather 43、MatMul 1、Mul 425、Neg 2、Range 16、Reciprocal 72、ReduceMean 24、ReduceSum 48、Reshape 278、Shape 20、Sigmoid 88、SimplifiedLayerNormalization 17、Sin 1、Slice 68、Softplus 24、Split 32、Sqrt 72、Squeeze 6、Sub 2、Tile 48、Transpose 81、Unsqueeze 57。
- com.microsoft: MatMulNBits 249 (4bit/block32、accuracy_level属性なし)、CausalConvWithState 24、LinearAttention 24、GroupQueryAttention 8、RotaryEmbedding 16、SkipSimplifiedLayerNormalization 64。
- 68入力・65出力。FP32 embeds [B,S,2560]、I64 mask [B,total]・positions [3,B,S]・logits count scalar。入出力状態64本ずつ。FP16 logits [B,L,248320]。32層のうち 24線形、8 full attention。線形内部FP32カーネルと境界FP16状態の扱いは区別する。
- 重み一覧: decoder .onnx_data 2,065,635,328 B (SHA-256 83a2b12931978d2a3577f1f1a19e7ec42b87a760e87567dd26313fd933dcddd3)、decoder .onnx_data_1 と embed .onnx_data は双方 367,513,600 B (同じ SHA-256 fc1bb145d8839272a87c71e0cb4d34832a0d7bb4de06ab4fb74fea1aa6ddf7e5)。三つの期待名は必要。単純コピー合計2,800,662,528 B、同一ファイルの安全な再利用を検証できれば固有データ2,433,148,928 B。Manifest は各パスとサイズ・LFS digestを固定し、ファイル単位でストリーム検証。候補は同一世代ディレクトリ内のハードリンク。初回検証が失敗すれば独立ファイル。絶対パス・親ディレクトリ脱出・外部データoffset/length越境を拒否。
- CPU: ORT v1.24.4 (2d924974ef147392ced8409d36bd6d2e7fcc8a74) には MatMulNBits FP32/FP16、GatherBlockQuantized FP32/FP16、GQA、Rotary、SkipNormなどが掲載。Hybridの CausalConvWithState / LinearAttention が未掲載なので採用しない。v1.30.0 (f2c39fe2f838cf35ce7da92824f5a5e3ee6e88a7) のCPU表に両 hybrid FP32 を確認。v1.31.0 (402979ac1bef89dcd55add41eaa7277c407599eb)、v1.32.0 (fab30a46491a40f5e4c968b80e8a59acbbb91b53) も確認。CocoaPods trunkの onnxruntime-c / objc は両方1.30.0を確認。優先はこの同一版で未変更ONNXをロード。登録表だけで個々のFP16ノード、最適化後の再割当、arm64 MLAS実行型、最大メモリ、速さは確定しない。MatMulNBits のFP16 packed pathと、条件により展開して計算する fallbackを別に計測。accuracy_levelを書き換えない。
- CoreML: 公開対応表に主要量子化・hybrid contribが載らず、通常演算にも定数・形状制限あり。まずCPU単独。CoreML A/BはEP partition・割当ノード数と境界copyを記録し、改善を測定。GPU/ANE利用をEP名だけで判定しない。CPU以外では CUDA/DML は iPhone 対象外。XNNPACKは一般演算の候補で、固定グラフの主要contribの対応証拠は未取得。WebGPU系ネイティブEPは配布物・Dawn iOSリンク・全ノードを別途証明する必要あり。
- ビルド: MITのORTと第三者通知を同梱。XcodeGen既存ターゲットからCocoaPodsを使う場合は xcodeproj 生成→Podfile.lock固定→pod install→xcworkspace をgeneric/platform=iOS arm64でビルド。SwiftにObj-C bridge、FP16/I/O binding/キャンセル周りは必要に応じ薄いC/C++ shim。署名は既存SideInstaller経路で確認し、動的frameworkがあれば埋込・再署名・@rpath・arm64を検証。足りないAPIやビルド構成があれば同じタグから full iOS build、--use_xcode --ios --apple_sysroot iphoneos --osx_arch arm64 --apple_deploy_target 17.0、CoreMLの実験時のみ --use_coreml。最初から reduced/minimal buildにしない。IPAに重みを入れない。

出典: [固定モデル](https://huggingface.co/onnx-community/Qwen3.5-4B-ONNX-OPT/tree/bb072268d0912bdc5cf4f41c8c6f53a03fd68624)、[固定重みメタデータ](https://huggingface.co/api/models/onnx-community/Qwen3.5-4B-ONNX-OPT/tree/bb072268d0912bdc5cf4f41c8c6f53a03fd68624/onnx)、[ORT 1.30 kernel表](https://github.com/microsoft/onnxruntime/blob/f2c39fe2f838cf35ce7da92824f5a5e3ee6e88a7/docs/OperatorKernels.md)、[1.24比較](https://github.com/microsoft/onnxruntime/blob/2d924974ef147392ced8409d36bd6d2e7fcc8a74/docs/OperatorKernels.md)、[iOS build](https://onnxruntime.ai/docs/build/ios.html)、[ObjC](https://onnxruntime.ai/docs/get-started/with-obj-c.html)、[CoreML](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html)、[CocoaPods trunk](https://trunk.cocoapods.org/api/v1/pods/onnxruntime-objc)。

再開地点: 工程2。工程1の残検証は iOS arm64実行、パッケージ中のkernelとshape/type、MLAS packed/unpacked、CoreML割当。

### 1. 補足 — 最大の型互換ゲート

実グラフの value_info と initializer を照合。CausalConvWithState 24件は入出力FP16・ndim=1・silu、LinearAttention 24件は入出力FP16・gated_delta・32/32 heads・chunk_size 64。両者とも state_window 明示なしで既定0。GQA はFP16、seqlens/totalはI32、16/4 heads、do_rotary=0。MatMulNBits は A/scales/Y FP16、B/zero-point U8。標準ドメインの SimplifiedLayerNormalization は実グラフで入出力FP32。

v1.30.0 の [CPU convolution](https://github.com/microsoft/onnxruntime/blob/f2c39fe2f838cf35ce7da92824f5a5e3ee6e88a7/onnxruntime/contrib_ops/cpu/bert/causal_conv_with_state.cc) と [CPU linear attention](https://github.com/microsoft/onnxruntime/blob/f2c39fe2f838cf35ce7da92824f5a5e3ee6e88a7/onnxruntime/contrib_ops/cpu/bert/linear_attention.cc) は FP32のみ登録。内蔵 [InsertCastTransformer](https://github.com/microsoft/onnxruntime/blob/f2c39fe2f838cf35ce7da92824f5a5e3ee6e88a7/onnxruntime/core/optimizer/insert_cast_transformer.cc) が CPU カーネル不足時の FP16→FP32→FP16 経路を持つ。固定2グラフの通過はセッション実験で確定し、変換範囲と境界精度を記録する。内部float計算は精度低下を許可する条件ではない。固定アセットと返却状態型を保持し、Web基準とのパリティ判定を行う。CPUのLinearAttentionの chunk_size 属性は同ソースで予約扱い。アプリ側 prefill chunking は別の実験。

## 2. llama.cpp と MLX Swift

- llama.cpp v1.2.0。MIT。[密モデル qwen35.cpp](https://github.com/ggml-org/llama.cpp/blob/v1.2.0/src/models/qwen35.cpp) に Gated Delta Net、recurrent/full layer割当、RoPE設定。モデル変換は [HF converter](https://github.com/ggml-org/llama.cpp/blob/v1.2.0/convert_hf_to_gguf.py) で公式HF元重み→GGUF、別工程で量子化。元の4Bを実モデルとして固定し、GGUFの tensor map と tied weight、32層、8 full/24線形、2560 hidden、248320 vocabを照合。iOSは同タグの [XCFramework script](https://github.com/ggml-org/llama.cpp/blob/v1.2.0/build-xcframework.sh) をmacOS runnerでビルドしC APIを薄く包む。Metalを含む実ビルドで device slice、shader resources、オフロード状況とGPU割当を確認。変換通常は元重み約8 GB級＋中間＋出力のディスクが必要という概算。標準ランナーのディスクで同時保持できない場合は承認後に既存GGUFをピン留めするかステージ分離を検討。
- MLX Swift LM 3.33.0。MIT。[Package.swift](https://github.com/ml-explore/mlx-swift-lm/blob/3.33.0/Package.swift) の deployment は iOS17、mlx-swift 0.33.0 系を要求。[LLM registry](https://github.com/ml-explore/mlx-swift-lm/blob/3.33.0/Libraries/MLXLLM/LLMModelFactory.swift) の qwen3_5・qwen3_5_text は密モデル専用構成を登録。[VLM registry](https://github.com/ml-explore/mlx-swift-lm/blob/3.33.0/Libraries/MLXVLM/VLMModelFactory.swift) も qwen3_5 を登録。ActionsでSwiftPM/Xcode archive、Package.resolved固定、MLX Metalカーネルを含むbundleを検査し、まずローカルディレクトリからロード。モデル候補 [MLX 4bit](https://huggingface.co/mlx-community/Qwen3.5-4B-MLX-4bit) は group64、MLX-VLM変換、Apache-2.0。公式モデルからの再変換にはMac MLX環境と元safetensors・出力・一時データが必要。
- どちらもそのまま固定 q4f16 を入力できない。ONNX の4bit/block32とGGUF Q4系の tensor別量子化・ブロック表現、MLX affine group64は一致しない。量子化名が4bitでもビット等価や品質保持は証明できない。ONNXから展開・再量子化も丸めが増える。候補導入にはユーザーによる形式/数値変更の明示承認、元revision・変換ツールcommit・量子化パラメータと各ファイルdigestの記録、ONNX基準との比較が必要。自動切替禁止。
- Tokenizer: 固定 tokenizer_config のEOS文字列は <|im_end|>、PADは <|endoftext|>。generation_config EOSは [248046,248044]、text_config EOSは 248044。集合を無条件に変更せず既存実装の優先順を参照し、15ケースで最終採用ID、thinking制御、role順、中間空白、BOS、streaming結合を固定。GGUFのembedded tokenizer/templateとMLX側のloader/templateに同じ入力を通し、整形文字列とtoken IDsを照合。greedyを先に比較し、元のgeneration_configのサンプリング既定値を暗黙採用しない。

再開地点: 工程3。native memoryと実機測定設計。並行でORT型フォールバックの小型机上再現が可能なら実施。

### 2. 補足 — upstream と机上実行の識別

llama.cpp v1.2.0 commit 7b923e60af99239b876f33c192b736623ab573cf、MLX Swift LM 3.33.0 commit ca661dc6885f8603e911746838b60d312439a368。Linux x86_64 / onnxruntime Python 1.30.0、CPU EPで小型の単一ノード再現を実施。CausalConvWithState FP16（ndim=1、silu、短い合成入力）で自動Castを確認しFP16出力と状態を取得。LinearAttentionも最適化グラフで前後Castを確認し、実グラフと同じrank・32/32 heads・4096隠れ次元・128×128状態・gated_delta・chunk_size=64でS=1,4を合成実行。両方とも出力と状態は期待shape、FP16、有限。固定4B全体・ARM64・Metal・仕事量/速度・数値パリティは未確認。

## 3. メモリ・実行寿命

- 実ファイル量（固有）約2320.43 MiBはディスク量。iPhoneの7720 MiBはユーザー報告の物理RAM。Webの1536 MiB予算や141 Bグラフ時OOMは経緯として保持し、native上限には採用しない。
- グラフからの理論値（B=1）: 線形 recurrent 24×32×128×128×2 = 24 MiB、conv 24×8192×3×2 = 1.125 MiB、full KV 8×2×4×256×2 = 32 KiB/token。状態一世代 = 25.125 MiB + length×32 KiB。4,096 tokenで153.125 MiB、旧新同時なら概算306.25 MiB＋次token分。内部cast・ワークスペース・arena・packed weights・UI・GPU・page residencyは別。logits 1位置248320×2 = 496640 B、128位置で60.625 MiB。契約と既存マスクに適合するなら num_logits_to_keep=1。必要なら last-token slice が head の前にあることを最適化プロファイルで再確認。context configの262144は100%端末対応の証拠ではなく、KVだけで8 GiB。
- パス指定でセッションを作り、ORT [GetFileContent](https://github.com/microsoft/onnxruntime/blob/f2c39fe2f838cf35ce7da92824f5a5e3ee6e88a7/onnxruntime/core/framework/tensorprotoutils.cc) の mmap 優先と読込copy fallbackを測る。アプリ側から重み全体Data/ArrayBufferを作らない。ページマップしても初回アクセス・量子化prepack・EP転送・byte alignmentの影響は残る。CocoaPods binaryで default vs session.disable_prepacking のロードピーク/最初のdecode/定常速度を測り、CPU arena on/offも一要素ずつ比較。共有prepackは同一重み・共有寿命・実際の解放が確認できた場合のみ。埋め込みsessionの常駐/解放は各token再初期化コストと合わせて評価。
- CPU baselineでは OrtValueをtoken間で引き継ぎ、Swiftへの配列化は必要なlogits/テキストだけ。input/output aliasは公式APIと個々のkernelで保証がない限り禁止。OrtIoBindingは実装経路の検証後に使う。旧stateは全64出力のshape/type検査とキャンセルepoch確認後に一括置換。例外時は新stateを破棄。アプリ側による prefill chunk は最初に一括 vs 固定32/64/128の比較。各chunkでglobal positions・attention mask・past statesを維持。明示的なcontext limit超過はreject。境界差、特にgated_deltaの丸めでgreedyがずれるなら既定化しない。
- GPUを採用する場合は各ステージ最後のcommand buffer完了を記録してから依存bufferを解放。waitUntilCompletedはMainActor外の診断または非同期completionを利用し、全tokenで不用意に同期しない。共有storageやbytesNoCopyはaligned buffer、所有者寿命、コマンド完了までの保持が条件。CoreML内部GPUキューはMetalアプリ側のキュー完了と同一視しない。
- 計測: bootstrap/manifest/load/embedding/first prefill/state swap/output head/decode/stop/releaseのbegin/end stampと phase-only peak を記録。os_proc_available_memoryで残り許容量をサンプリング、task_vm_info.phys_footprintを境界と制御間隔で取得。MetricKit peakは後日集計として併用。OS memory warning、ProcessInfo.thermalState、cold/warm、充電、バッテリー、OS/build/model/実験設定を記録。GPU経路はcurrentAllocatedSizeも記録し、physical footprintに単純加算しない。突然終了に備え実験phaseとtoken countのみを小さいログに逐次書き、再起動で診断を提示。ログに会話・PDF本文・資格情報を含めない。
- 契約: 生成前に許容量評価、生成中ピークが安全域を食い込む場合は診断付き停止。警告やthermal serious/criticalの閾値と処理は実験結果で確定（criticalを出荷条件にしない）。プロセス終了をcatchできる前提にしない。署名時のmemory entitlementには依存しない。

出典 [Apple process headroom](https://developer.apple.com/documentation/os/os_proc_available_memory)、[MetricKit peak](https://developer.apple.com/documentation/metrickit/mxmemorymetric/peakmemoryusage)、[Metal working set](https://developer.apple.com/documentation/metal/mtldevice/recommendedmaxworkingsetsize)、[ORT session options](https://github.com/microsoft/onnxruntime/blob/f2c39fe2f838cf35ce7da92824f5a5e3ee6e88a7/include/onnxruntime/core/session/onnxruntime_session_options_config_keys.h)。

再開地点: 工程4。候補順位、最小実機試験とロールバック。

## 4. 順位と最小実験

| 順位 | 選択肢 | 現在の判定 | 次に通すゲート |
| --- | --- | --- | --- |
| 1 | ORT 1.30.0、CPU、完全な固定ONNX | 技術検証Go、採用保留 | iOS arm64配布物または同版source build、完全グラフ初回/再実行、メモリ、パリティ、継続速度 |
| 2 | 同固定ONNX、ORT CPU＋CoreML または検証済みの分割 | 条件付き実験 | CPU基準取得後、割当とコピー計測。分割はグラフdigest・精度・状態更新一致、ピーク改善を必須にする |
| 3 | llama.cpp/GGUF または MLX Swift | 現条件で採用No-Go | 形式/量子化変更の承認後、検証ブランチで同一4B・パリティ・速度・ピークを比較 |
| — | 精度低下、別モデル、Web構成の削除 | 対象外 | 現仕様を維持 |

- CocoaPods CDNから取得した1.30.0 podspecは両方 MIT、iOS 15.1 min、static framework指定、C podに onnxruntime.xcframework。配布ZIP（https://download.onnxruntime.ai/pod-archive-onnxruntime-c-1.30.0.zip と objc版）は本環境からHTTP 503で未取得。Actions側でHEAD/GETとSHA-256・sliceを検査し、再現するなら同一commit source buildへ。runnerは最初に既存workflowのXcode/runnerに合わせ、version logとdependency lockを成果物に含める。標準runnerの公開repo無料枠または既存無料枠の範囲で実行。今回ビルドや課金操作は実行していない。[Actions runner](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)。
- 最小実機試験 A: IPA1をSideInstallerで上書き可能な状態で導入し、bundle ID・実署名identity/Team IDの確認範囲を記録。履歴、設定、検証済みmodel manifestを保存。再起動後、IPA2へ上書きして既存データとSHAを比較。導入機構が上書きできない場合は破壊的再導入を試験の代用にしない。バックアップ/エクスポート可否を設計し、実機の既存Web環境も保持。
- B: 明示ダウンロード許可→pin manifest→容量確認→同世代staging→全digest一致→atomic publish。通信切断、容量不足、SHA違い、cancel、resumeを検証。一度取得済みの重みは再利用し、起動・推論を機内モードで確認。モデルURL以外への通信・実行時package取得を禁止。
- C: iPhone 16e 実機で cold loadを3回。最初はbatch1、短い既知の英日入力→prefill→初token→greedy 16 token。固定model ID、ort/provider、optimizer settings、すべてのstate shapeとdtype、有限logits、TTFT、RSS情報を診断へ。各runの初回失敗理由を保持。単一グラフがOOMの場合だけ既存3ステージ参照を次の候補にし、CPU arena/prepackと合わせて最小要因から比較。
- D: 同一sessionで連続3生成、stop→terminal→次生成を3回、release→reload→再生成を2回。prefill中とdecode中の停止、二重stop、release中generate、バックグラウンド復帰、memory warningを試す。late deltaなし、terminal1件、partial状態明示、永続履歴破損なし。停止はORT C APIのRunOptionsSetTerminateを評価し、最終的にはblocking Run終了と解放完了を待ってからreadyに戻す。
- E: 既存15会話を使い、まず整形・token IDs・EOS完全一致。固定ONNXの参照runを取得し、同一inputs/greedyで最初の16 token、logits差（最大/平均、top-k、top-2 margin）、代表層のstate shape・有限性を比較。GPU/CPUやchunk化由来の差は測定値を採取し、差の閾値を結果に合わせて勝手に緩めない。差の原因が未解決なら採用保留。baselineがiPhone Safariで全トークンを生成できなければ、同一固定ファイルを十分なRAMの参照環境で動かす。Webの初回token記録は補助。
- F: 128/512/1024/2048 tokenまで段階を上げ、各回生成64 token、実測headroomとピークを確認後に次段を許可。10分反復でTTFT p50/p95、prefill/decode tokens/s、peak、停止latency、熱、エラー率を測る。温度/余裕だけで限界まで攻めない。実用の速度/最小contextはユーザーと数値を決めるまで出荷合否未確定。128/64を製品上限に流用しない。
- 失敗時は同一branchの診断buildへ戻し、固定アセットと履歴を保持。外部データ破損は明示的修復フロー。未対応カーネルは該当schema/型・providerを特定し、同一モデルを維持した同タグビルド、または承認された新しいORT版で比較。推論不能時は状態と理由をUIに出して既存Web fallbackに戻れるようにする。

再開地点: 工程5。実装分割、受入と5レビュー。

## 5. 実装に引き継ぐ小工程

既存 .github/workflows/native-build.yml blob b9d8611b81b916e39c1a5e7ec8a9651fa5c27438 を確認。macos-15、20分、XcodeGen、iphoneosのunsigned build、RUN_NUMBERでbuild番号、Payload ZIP、SHA-256とartifact。公開repo確認済み。報告書のroot docs更新は当該workflowのpush paths対象外。

| 工程 | 差分の範囲 | 受入 |
| --- | --- | --- |
| A 配布 | 現行workflowを土台に、pod 1.30.0（objc Coreがc 1.30.0に依存）または同期したC APIだけをリンク。配布ZIPが503なら同commitの build_apple_framework.py にfull build設定を与え iphoneos arm64を出力。Podfile.lockまたはsource/submodule lockと実際のXcode/CMake版を記録。20分を超えるsource buildはbuild artifact/cacheを別jobで再利用し、失敗時に課金枠へ切替しない。 | v1.30.0バージョン読取、arm64 Mach-O、deployment target、ライセンス、IPA整合性、SideInstaller上書き。同期前にモデルは不要。 |
| B 保管・トークン | UIと独立したmanifest/URLSession/CryptoKit/永続化。既存shared contractをSwift型にし、公開 lifecycle と内部backendを分離。tokenizer.jsonのBPE・added token・decoder、template処理をローカル実装/依存で補い参照fixtureに合わせる。 | 一時ファイル・中断・重複タップ・ディスク枯渇・既存データ保全・15 tokenizer fixture合格。権限のないネットアクセスなし。 |
| C CPU backend | ORT CreateSession にpath。Embed Runでids→FP32、decoderのint64 mask/positions/countと64状態を構築。初回は実グラフmetadataと参照処理に従いKV長0・線形状態ゼロ。step完了時に64状態交換、EOS/stopを判定。CヘッダのCreateTensorWithDataAsOrtValueは所有バッファをRun完了まで保持。OrtRunOptionsはリクエストごとに生成しTerminate。 | 原形式・SHA一致、完全グラフ first token、試験C〜E、run→stop→再開、リソース解放。EPとCast挿入を記録。 |
| D 実用化 | 測定順に prepack/arena・last-logit・長文chunk・CoreML。分割が必要なら別コミットで機能フラグを付け、元グラフを保存。生成tokenごとに外部重み再ロードする方式は定常性能で判定。 | 10分試験、メモリ安全域、熱・計算効率、パリティ、失敗からの復帰。同じ入力、同じ設定で一要素ずつ比較。 |
| E UI統合 | SwiftUI側は履歴/PDFKitによるテキストPDF抽出・Markdown・テーマ・GitHub編集/PRを契約に接続。PDF非抽出ページは明示。OCRが必要な場合は別テストと合意。表示するprefixと保存するordered messagesを一致させる。Webの既存公開導線を保全。 | PDF読込・日本語・欠損/画像PDFの扱い・context超過の明示・履歴復旧、GitHub操作とoffline推論の独立、回帰試験。 |

### 調査文書レビュー5回

1. **仕様** — 指定3文書と照合。固定機種/モデル/無課金/SideInstaller/永続化/Web維持を確認。形式変更案は承認ゲートを記載。
2. **固定ファイル** — 両グラフをAxForgeの期待ハッシュと比較。外部サイズを固定revision APIで取得し、849/3/3 initializerのoffset＋lengthが正当範囲に収まることを追加確認。最後の参照終端が各ファイルサイズと一致。
3. **runtime** — CPU表と実コード、CoreML表、synthetic実験を照合。hybridのFP16直接kernelとFP32 fallbackの違い、配布503、実機未検証を明示。C APIの CreateSession / CreateTensorWithDataAsOrtValue / RunOptionsSetTerminate / CreateIoBinding を同タグheaderで確認。
4. **設計** — 関連式を再計算。表示した数値はグラフ境界と理論値。旧新state、Mapping、prepack、App budget、熱、再起動時の監査ログを検討。
5. **再開性** — 現行workflowと実験順、承認、出荷判定を照合。変更対象はこの調査報告書のみ。10最終監査は実装の統合時に別途実行し、今回の調査レビューにカウントしない。

### 最新チェックポイント

- 机上調査5工程完了。設計上の第一候補は ORT 1.30.0 CPU＋未変更q4f16。iOS採用と出荷は保留。
- 再開時は工程Aから。macos-15側でpod ZIPのURL→整合性→iPhone arm64 slice・linkを確認し、失敗時は同版source build。次に工程Cの固定完全グラフ初回→反復。成果物にはGit SHA、ORT build ID、パッケージchecksum、端末OS/モデル、テスト条件を紐付ける。今回の小型結果・グラフ解析は再収集不要。
- 未検証: iOSパッケージ取得/リンク、完全4Bロード/最初のtoken、update persistence、端末ピーク・取消・速度・熱、CoreML割当、参照パリティ、製品許容context/速度、統合時10監査。量子化・形式変更の承認は付与されていない。

