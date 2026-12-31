# Native Phase 1 — ORT Test 01

- 対象HEADは 54759f5410872de52f1c6013393467b9c58228a4。旧IPAの Actions 52913697311（53fe02aa91c4f667242d2a0988ed55540e05757e）は成功。iPhone 16eへの上書き、起動、カウンター維持、ORT 1.30.0表示はユーザー報告。旧IPAでは演算未実行。
- 今回の差分は .github/workflows/native-build.yml、native/project.yml、native/tools/build_ort.sh、native/tools/generate_smoke.py、native/App/ORTBridge.h、native/App/ORTBridge.m、native/App/AxForgeApp.swift と本記録。
- Full ORTのソース・構成を保持。キャッシュは同一キーの範囲で復元し、ファイルハッシュ・arm64・iOSリンクを検査して不合格ならソースから再生成。ブランチ単位で古い実行を取消。
- 合成 Add と FP16 hybrid演算を収録。LinearAttention は 32 heads × 128、gated_delta、chunk_size 64。Convはチャネル数を2に縮小し、状態は [B,C,K-1]。どちらも4回の1トークン実行で前回の出力状態を次回へ受け渡す。
- 事前に固定したFP16許容誤差は abs(actual-reference) ≤ 2^-8 + 2^-8 × abs(reference)。FP16の1付近の4 ULPを基準とし、短い系列の状態の丸めと演算差を許容する。Addは完全一致。各状態と出力を比較し、実機の再初期化後は出力と状態のバイト列のSHA-256も照合。
- 端末表示は物理フットプリント、追加使用可能メモリ推定、サンプル最大値、解放前後、温度状態、単調時計によるセッションとRunの計測。総RAMは既存端末診断に保持。
- このチェックポイントのローカル検証はPython構文、YAML読み込み、シェル構文。LinuxにXcodeなし。Python依存インストールはCloudプロキシ接続エラー。新規Actions・IPA・iPhone演算の結果は未確認。

## 再開地点

対象ブランチにコミット後、該当SHAの Native IPA 実行を確認。host CPU比較、Objective-C/Swiftコンパイル、arm64リンク、IPA収録・ZIP・SHA-256を通し、Actions IDとartifactをここに追記する。iPhoneでは現カウンターを控え、同じ署名経路で上書き後に「Run all tests」を選び、全4項目と再初期化結果を確認して結果をコピーする。終了後に再起動してカウンターを照合する。実機の合格確認後に次工程の移行を判断する。
