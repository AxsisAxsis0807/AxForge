# ORT Test 01
Checkpoint: 2026-12-31. Podfile pins C and ObjC 1.30.0. Build runs 52885992783 and 52886536298 queued when checked. Initialization diagnostic commit b67c1fe; compile not confirmed. No model download.
Acceptance: actual runtime version 1.30.0; arm64 link; CPU Add fixture with known output; FP16 CausalConvWithState and LinearAttention fixtures matching research attributes, compare shape/dtype, finite values and reference values; repeat runs and record elapsed time and process footprint/headroom. Distinguish initialization from execution. Generate fixtures offline in CI with pinned ONNX tooling, include only tiny synthetic fixtures, never substitute them for full-model validation. Preserve diagnosticCounter and bundle ID; user checks overwrite and restart. Do not distribute as complete until build and fixture packaging verified.
Next: inspect Actions logs; resolve package availability and Swift module/API names; then implement fixture execution. If 503 persists, evaluate same-tag full source build without paid runner. No Web/main changes.

## Build failure confirmed
Run 52886536298 job 163728006128: XcodeGen 2.49.1 succeeded; CocoaPods 1.17.0 resolved onnxruntime-c 1.30.0 but curl error 60 hostname mismatch for download.onnxruntime.ai. No Swift compilation occurred. Do not bypass TLS. Switch to official source commit f2c39fe2f838cf35ce7da92824f5a5e3ee6e88a7; verify commit and build full iOS arm64, then integrate C API. Source build is not yet verified. Synthetic Add generator b892f17 exists.

## Device checkpoint
Run 52913697311 (53fe02a) succeeded, artifact 18311423524. User reported no problems after requested overwrite installation, launch, counter persistence and linked ORT 1.30.0 check. User report, not independently measured. Next: CPU Add execution, FP16 hybrid fixtures and memory/timing diagnostics. Full model not tested.
