# Native migration audit — 2026-12-30

Preserve Web implementation and deployment as fallback. Native target remains isolated in native/App. No iframe, WebGPU, WASM, JSPI, Asyncify, OPFS or browser viewport dependencies in native target.

## Verified source review (native/phase1)
- package.json, src/App.tsx, src/chat/Thread.tsx, src/chat/runtime.ts: retain UI behavior, replace React with SwiftUI. Existing runtime disconnected and history session-only; implement actual inference and persistent history. PDF/GitHub are requirements, not verified completed features.
- native/project.yml, native/App/AxForgeApp.swift: preserve bundle ID and diagnostic persistence test.
- src/inference/storage.ts: retain revision/path validation, size and digest checks, manifest validation, partial downloads, cancellation, repair and HTTPS validation. Replace OPFS with native persistent files, URLSession and streaming hashing. Never silently delete existing models.
- src/inference/threeStage/recipe.ts: pinned graph identity and hashes are reference assets; graph reconstruction only if native backend needs partitioning.
- integrity.ts (same directory): retain graph/tensor validation concepts and precision tests; adapt to chosen backend.
- prefill.ts: retain prefill/decode semantics; diagnostic 128-token limit is not a production context limit. Measure safe limits on device.
- sequential.ts: retain last-use lifetime and atomic state update principles; discard structured-clone/transfer mechanics.
- controller.ts, memoryBudget.ts, iframeBackend.ts: preserve cancellation, error handling and memory accounting principles; do not copy iframe backend or fixed Safari memory budget.

## Proposed integration boundary (not implemented)
UI owns chat/history/settings/PDF/GitHub. Inference owns model identity, availability, loading, streaming, cancellation, release, errors and resource metrics. Agree on typed Swift interface before parallel implementation. Keep model outside IPA; verify update persistence and signing compatibility. Qwen3.5-4B fixed; no silent precision change. Native backend and format not selected; require equivalence tests before accepting conversion.

## Status
14 source files reviewed across audit rounds, not an exhaustive repository inventory. User reported native install, launch, Metal recognition and restart persistence success; update persistence and actual inference pending. No source code removed or changed by this audit. Next: inspect model protocol, tokenizer, cache integrity and stage execution; establish backend compatibility and shared interface. This root-level document avoids triggering native build path filters.

## Additional audit
- src/inference/protocol.ts: preserve model ID and q4f16 identity, lifecycle states, cancellation, progress, metrics and terminal errors. Replace worker messaging, WebGPU and WASM-specific fields. Diagnostic prompt/generation limits are not production limits.
- src/inference/cacheIntegrity.ts: preserve both Git blob SHA-1 (including blob size header and NUL) and LFS payload SHA-256; use streaming native hashing, cancellation and progress.
- src/inference/threeStage/realStage.ts (first 11000 characters reviewed): exclude iframe transport, Worker writer, OPFS scratch and JSPI/Asyncify probes. Retain cancellation epoch, cleanup serialization and graph validation concepts. Remaining body not yet reviewed.
- src/inference/threeStage/outputHead.ts: preserve as reference; only port graph splitting if native backend requires it, with graph equivalence checks.
- tokenizer.ts at guessed threeStage path returned 404; locate actual implementation before deciding migration.
18 source files inspected in total, some partially. No runtime source changes.

## Tokenizer and backend audit
controller.ts and stageWorkerJob.ts (partial review), partitionLoad.ts, tokenizerComparison.ts, tokenizerCache.ts and engine.ts (partial review): preserve pinned tokenizer files, template, enable_thinking=false diagnostic reference, EOS precedence config/decoder/generator/text_config/generation_config, multilingual and streaming parity tests (15 conversations). Preserve all 64 model state tensors if using existing ONNX graph, including linear attention state. Remove browser worker/ORT initialization dependency from tokenizer. Existing staged path is diagnostic, not production sampling; engine.ts also contains a separate standard model path, not yet fully reviewed.

Backend priority: test native ONNX Runtime with unchanged q4f16 files first. Check operator/kernel coverage, external data loading, float16 and quantized MatMul support, full prefill/decode, peak memory and cancellation on actual iPhone. llama.cpp/GGUF and MLX Swift are alternatives only after explicit format/precision equivalence validation. No backend selected yet. Do not assume Core ML or Metal acceleration without measurement. Preserve Web fallback. No runtime source changes.

## Final triage and handoff
Reviewed engine.ts remaining generation path: existing greedy single-user generation uses TextStreamer, interruptible stopping, metrics and tensor disposal; preserve semantics, extend to ordered conversation history, do not copy diagnostic 128/64 limits. workerRunner.ts: retain request identity, exclusive ownership, terminal handling and cleanup principles, discard browser workers and fixed browser timeouts. resourceScope.ts: retain reverse acquisition release and explicit failure reporting. native/project.yml confirms only native/App is compiled; no Web deletion required.
Primary migration triage complete, not exhaustive repository audit. See NATIVE_REQUIREMENTS.md, NATIVE_INFERENCE_CONTRACT.md (proposed, not compiled), NATIVE_RESEARCH.md. Research and actual backend implementation remain pending. No runtime changes or main merge.
