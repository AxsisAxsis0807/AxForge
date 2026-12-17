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
