# Three-stage inference — Part 1/3

Experimental branch based on main after PR #7: `58ddf7ae6d9ea94dd8b4a71ed36a853840ed10cd`.
No production UI, inference worker, model cache, lock format, Pages workflow or existing diagnostic mode is modified in this part.

## Goal

Reduce the number of decoder weights resident simultaneously, while keeping exactly the original Qwen3.5 4B q4f16 model and existing external weight references. This is **decoder graph partitioning**, not a three-way split of the downloaded byte files, a smaller model, or deleting KV/recurrent state. No additional model-weight download is needed by the conversion itself. Safari runtime integration is not implemented yet.

## Reproduce

Use Python 3.12 and a local virtual environment. The conversion reads only the pinned graph, not the approximately 2.63 GiB model cache.

```sh
python -m pip install -r tools/three_stage/requirements.txt
curl -fL 'https://huggingface.co/onnx-community/Qwen3.5-4B-ONNX-OPT/resolve/bb072268d0912bdc5cf4f41c8c6f53a03fd68624/onnx/decoder_model_merged_q4f16.onnx' -o decoder.onnx
python tools/three_stage/split_decoder.py decoder.onnx generated-three-stage
python -m unittest discover -s tools/three_stage -p 'test_*.py' -v
```

Output: three ONNX graphs and a JSON manifest in a new directory. No weight files are copied, generated, modified, downloaded, or deleted by the splitter. The input graph SHA-256 is checked before conversion. The manifest records its pinned revision, graph hashes, tensor names/dtypes/shapes, origin of each input, and destination(s) of each output. The graphs retain their original external-data location/offset/length; a later runtime must explicitly map these original paths to existing cached OPFS files. The output is not a standalone runnable model without those weights. Generated model files are deliberately not committed yet; this PR contains the conversion and tests, not a new public model release.

## Structural result on the actual pinned graph

Source: 933,554 bytes, SHA-256 `8f159924389ced435ff445b9aaf1604d7de7756961299568f106990415bedcbb`. The graph is flat, 2,472 nodes, 982 initializers, 68 inputs and 65 outputs. Splitting keeps each original node's serialized contents in order, preserves each used initializer's serialized contents, and accounts for all original outputs and cross-stage inputs.

| Stage | Layers (zero-based) | Nodes | External reference bytes | Graph bytes | Inputs / outputs |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | 0–11 | 999 | 774,609,408 | 379,126 | 27 / 32 |
| 2 | 12–23 | 879 | 774,609,408 | 337,278 | 32 / 26 |
| 3 | 24–31 + final output head | 594 | 883,930,112 | 228,791 | 25 / 17 |

The byte counts sum external tensor range lengths, not measured RAM, not necessarily unique bytes, and exclude the separate embedding session and ORT/GPU/runtime overhead. Stage 3 has one external tensor of 317,849,600 bytes. Stage 1 exports six shared mask/RoPE/attention tensors directly used by stages 2 and 3 plus two residual-path tensors used by stage 2. Stage 2 exports two residual-path tensors for stage 3. All 65 original outputs, including every layer's state and final logits, are accounted for.

Graph SHA-256 values in stage order:
- `60570c81f89bb7802d5d2bcee4ba56d8c15a0ebcf17319b9c1a0b9f0d21562f4`
- `54a92dbeb2e9e12450e927f5090f8f0d65fe73708d67925d0c6b3dcf47fe04fd`
- `9d94357d36ec001ffe33a7d553b0af20a3f02a0d8f3f7c342e0ce8a02996390c`

The script ran twice on the actual graph; output directories were byte-identical. Standard ONNX checking of actual graph/parts could not complete without external data files. Real weights were not retrieved. This is a structural validation, not real Qwen inference.

## Numerical and negative fixture tests (2026-12-17)

Python ONNX 1.20.1 / ONNX Runtime CPU 1.24.4:
- Small flat ONNX with three external tensor ranges, an original output from an early stage, and a direct stage 1 to stage 3 edge: all partition files passed ONNX checker with real fixture weights, both input/state cases produced exactly the same outputs as the unpartitioned graph, and original weight bytes stayed unchanged.
- Invalid cuts and an unpinned source graph rejected.
- 2/2 unittest cases passed. This fixture is not a Qwen model, nor a browser benchmark.
- No browser / actual Qwen / iPhone inference, memory, latency, ORT Web operator compatibility, worker resource release, Pages deployment, or runtime integration was verified in Part 1.

## Part 2/3 — runtime prototype (not implemented)

- Add a separate experimental sequential controller, isolated from existing modes. Generate/verify split graphs from the exact pinned original, establish the distribution/license approach before publishing any derived graph.
- Use the manifest for tensor routing: original inputs, two residual tensors at each boundary, six shared tensors from stage 1 used again by stage 3, original 65 outputs. Preserve all per-layer recurrent/convolution/KV state; never zero or discard it as a memory optimisation.
- Keep at most one decoder stage session active in the experimental sequential mode. Run it, copy only live tensor results to an explicitly owned CPU representation, dispose session/tensors and terminate its worker before starting the next worker. Release embedding session before decoder if feasible. Re-open existing read-only OPFS external weights by range (not whole shards), with explicit runtime compatibility checks and locks. No automatic model download or deletion.
- Worker termination/release requests do not guarantee immediate OS/GPU memory recovery. Do not promise RAM limits or speed. Per-token recreation of stages could be extremely slow; compare against retaining all stages only if device budget permits.
- First validate small WebGPU/ORT Web graph and token-state routing, including exact output equality, missing tensors, cancellation, stale response rejection, crash recovery and no cache writes.

## Part 3/3 — actual device evaluation (not implemented)

- Run explicit low-load and one-token test with extended PR #7 diagnostics before multi-token generation. Save last stage, requested/read weights, observed WASM and GPU allocations and release markers before risky allocations; do not classify missing completion as OOM without evidence.
- Compare logits/state (or predefined documented numerical tolerance) against a reference runtime on actual weights, then attempt a single real token on iPhone 16e and only then repeated generation. Measure initialisation and per-token cost, state correctness and actual compatibility. Keep existing mode as a fallback. No merge without review.

# Part 2/3 + Part 3/3 implementation — 2026-12-17

A separate experimental path is now wired into the existing inference diagnostics. Existing production chat and manual A–E inference modes are unchanged. The feature is not automatically started and does not change or download any model weights.

## Graph delivery without redistribution

The pinned conversion repository README only identifies the base model, and its pinned LICENSE URL returned 404. Rather than distribute a binary ONNX model, the app ships a 130,957-byte deterministic **copy recipe**: offsets/lengths into the verified original graph and small protobuf headers / tensor metadata. The generator rejects literal node or initializer payloads. The original graph and all weight bytes remain in the user's existing OPFS cache. The recipe reconstructs graph bytes locally, checking the original SHA-256 and each output SHA-256. The separately cached embedding graph is also pinned by SHA-256 `0e5fe965e5575b6428b7dea82661ed09bf7abadf29450c279e46e8113745110e`. Cache verification checks manifest file sizes and the minimum required external weight range ends (2,065,635,328 / 367,513,600 decoder bytes; 367,513,600 embedding bytes), but does not read/hash the entire weight shards; same-size corruption remains possible.

Reproduce the recipe and self-authored fixture after Part 1:
```sh
python tools/three_stage/make_recipe.py decoder.onnx generated-three-stage src/inference/threeStage/qwenRecipe.json
python tools/three_stage/make_fixture.py src/inference/threeStage/fixture.json
```
Both regenerated JSON files matched the committed versions byte-for-byte. No graph binaries or external weight files are in this change.

## Sequential runtime

- Lazy-loaded experimental panel under the existing diagnostic dialog. On entry from an idle manual mode, terminate its Worker to avoid retaining its WASM runtime. Return to manual mode recreates the original Worker. Shared diagnostic, cache and model-session Web Locks exclude overlapping model operations.
- Separate Workers prepare tokenizer, embedding, decoder stages 1–3, and output decode. Each decoder Worker verifies/reconstructs only its own graph, uses the pinned ORT Web WebGPU backend, and opens the original external weight files by the existing range reader (Asyncify sync OPFS or strict JSPI Blob). Constant Folding disabled. No JSPI fallback in the same Worker. Explicitly close weight readers after session creation, copy only numeric CPU output packets, dispose tensors, await session release, request GPU device destroy, and terminate the Worker before starting the next.
- Transfer CPU buffers on their last use, keep all six shared stage-1 mask/RoPE/attention tensors until stage 3 and both residual-path tensors at each cut. Validate tensor types, dimensions, named inputs and outputs; retain all 64 state outputs and the final logits. The 2-token diagnostic passes returned convolution/recurrent/KV state to the next token, validates KV sequence length, and recreates the embedding + three decoder sessions. Text-only unpadded input, three-axis position IDs, scalar 1 for last-token logits and greedy selection from FP16/FP32 logits. One-token first; only after successful real first-token execution can the same prompt/backend use two tokens. This is a fixed-step diagnostic, not production chat or complete EOS-aware generation.
- Per-Worker requests use unique IDs, timeout, explicit abort/termination, and pagehide handling. Store bounded diagnostic logs with stage boundaries, measured read and GPU/WASM API values, progress completed Worker count (not duration/bytes), previous incomplete attempt and copy fallback. Physical RAM and physical GPU release are not measured. The fixed model path never calls download, clear or write model cache.
- The experimental sequential design deliberately trades speed for low simultaneous residency. ORT/GPU driver physical reclamation may lag; memory can still exceed the device limit, including the 317,849,600-byte individual output/embedding quantized tensor, CPU states, WASM and GPU overhead. Recreating every stage for every token can be very slow; no claim about actual iPhone latency, speed or memory reduction.

## Validation
- Python ONNX CPU tests: 2/2 pass. Real pinned source graph acquired with matching SHA, reconstructed graphs matched expected SHA in Node and in Chromium.
- Node 24, **actual pinned ONNX Runtime Web WASM**: unpartitioned fixture vs sequential Workers, two steps (previous state forwarded), exact original state and final output, direct stage-1-to-stage-3 edge, missing-input and injected failure rejection, FP16 conversion, wrong graph digest rejection all passed.
- Chromium 158 headless (npm @sparticuz/chromium external to repo; SwiftShader): actual WebGPU fixture reference + three new Workers, CPU result equality `[8,11,14,17]`, all four session-release completions and ordered Worker termination. Asyncify and JSPI passed on the tiny in-memory external-weight fixture (not the real OPFS range path). Explicit cancel stopped queue and released diagnostic lock. Browser reconstructed each real pinned decoder graph with exact SHA and verified embedding graph; missing real weights rejected without requesting Hugging Face; journal restored after reload. Browser used only small fixture weights and the actual graph metadata, never actual 4B weights.
- Locked browser dependencies installed with `npm ci --ignore-scripts` because transitive onnxruntime-node native installer could not reach its download service; browser build does not rely on that native module. Typecheck and Pages-style build passed with existing Vite main chunk warning.
- Standard Chromium launcher lacked the system binary and Playwright download returned HTTP 403; alternate npm Chromium was used for tests. Safari/WebKit and physical iPhone remain untested.
- Full existing regression suite: initial run reached the software WebGPU automatic diagnostic/small-session phase, then failed at manual progress test line 745 (mock clock / disabled load button). A production rebuild overwrote its preview assets during that run. The exact case passed in isolation on both the unchanged PR #8 Part 1 baseline and the final candidate. The complete suite was then rerun on a stable final Pages-style build and passed (Chromium inference initialization regression passed). The initial failure cause is not independently proved.

## Run on iPhone (after PR #8 is reviewed, merged and Pages deploys)

1. Use the existing Pages origin / Safari profile. Do not delete the 2.63 GiB cache.
2. Open 推論検証 → 三段階推論実験. Choose Asyncify first (JSPI is separate). Run 1. 小型三分割テスト and 2. 既存キャッシュ・3 グラフ検証; both must pass before enabling the real test.
3. Check the explicit real-model confirmation, then run 3. 実 4B 1 トークン. No auto-retry. Keep Safari foregrounded; if Safari exits, reopen the same URL and copy the previous diagnostic before attempting anything again.
4. Only after the real one-token test passes, the same prompt/backend can explicitly run the 2-token state continuity test. This recreates sessions per token; do not interpret a successful fixture or one returned ID as full validated chat capability.
5. Collect stage traces and actual token IDs/text/time. Actual logits/state parity against a reference Qwen execution, actual memory and GPU release, performance and stable multi-token chat remain outstanding. The PR stays Draft pending review and the real-device validation plan.
