"""CPU fixture verification; actual Qwen graph checks are structural only."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper

from make_recipe import make_recipe
from split_decoder import (build, compare_structure, decoder_preflight, encoded, external_range,
                           output_head_cut, split_graph, unique_external_bytes, weight_summary)


def fixture(directory):
    def vi(name):
        return helper.make_tensor_value_info(name, TensorProto.FLOAT, [4])
    # Shared intermediate from stage 1 must reach stage 3 directly; state is an
    # original output from stage 1, not only a stage 3 result.
    graph = helper.make_graph([
        helper.make_node("Add", ["x", "state"], ["shared"]),
        helper.make_node("Add", ["shared", "w1"], ["s1"]),
        helper.make_node("Mul", ["s1", "w2"], ["s2"]),
        helper.make_node("Add", ["s2", "shared"], ["skip"]),
        helper.make_node("Add", ["skip", "w3"], ["y"]),
    ], "split_fixture", [vi("x"), vi("state")], [vi("y"), vi("s1")],
        [numpy_helper.from_array(np.full(4, i, dtype=np.float32), name=f"w{i}") for i in range(1, 4)])
    original = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 21)], ir_version=10)
    path = directory / "original.onnx"
    onnx.save_model(original, path, save_as_external_data=True, all_tensors_to_one_file=True,
                    location="weights.bin", size_threshold=0)
    return path


def session(path):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    return ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])


class SplitTests(unittest.TestCase):
    def test_sequential_equivalence_and_external_references(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            original = fixture(directory)
            weights_before = (directory / "weights.bin").read_bytes()
            model = onnx.load(original, load_external_data=False)
            parts, stages = split_graph(model, (2, 3))
            original_weights = {w.name: encoded(w) for w in model.graph.initializer}
            paths = []
            for stage, part in enumerate(parts, 1):
                for w in part.graph.initializer:
                    self.assertEqual(encoded(w), original_weights[w.name])
                    self.assertIsNotNone(external_range(w))
                path = directory / f"part{stage}.onnx"
                path.write_bytes(encoded(part))
                onnx.checker.check_model(str(path))
                paths.append(path)
            self.assertEqual(stages[0]["external_reference_bytes"], 16)
            self.assertEqual(next(v for v in stages[0]["outputs"] if v["name"] == "shared")["needed_by"], [3])
            self.assertTrue(next(v for v in stages[0]["outputs"] if v["name"] == "s1")["original_output"])
            for x, state in [(np.arange(4, dtype=np.float32), np.ones(4, dtype=np.float32)),
                             (np.ones(4, dtype=np.float32), np.full(4, 5, dtype=np.float32))]:
                feeds = {"x": x, "state": state}
                full = session(original)
                expected = dict(zip((v.name for v in full.get_outputs()), full.run(None, feeds)))
                del full
                available = dict(feeds)
                for path in paths:
                    model_session = session(path)
                    result = model_session.run(None, {v.name: available[v.name] for v in model_session.get_inputs()})
                    available.update(zip((v.name for v in model_session.get_outputs()), result))
                    del model_session
                for name, value in expected.items():
                    np.testing.assert_array_equal(available[name], value)
            self.assertEqual((directory / "weights.bin").read_bytes(), weights_before)

    def test_output_head_preserves_logits_and_continued_states(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            def vi(name, shape):
                return helper.make_tensor_value_info(name, TensorProto.FLOAT, shape)

            graph = helper.make_graph([
                helper.make_node("Add", ["x", "kv"], ["hidden"]),
                helper.make_node("Mul", ["hidden", "layer_weight"], ["middle"]),
                helper.make_node("Add", ["middle", "linear"], ["last"], name="/model/layers.31/last"),
                helper.make_node("Identity", ["last"], ["present_kv"], name="/model/layers.31/kv"),
                helper.make_node("Identity", ["middle"], ["present_linear"], name="/model/layers.31/linear"),
                helper.make_node("MatMul", ["last", "head_weight"], ["logits"], name="/lm_head/MatMul"),
            ], "head_fixture", [vi(name, [1, 4]) for name in ("x", "kv", "linear")],
                [vi("logits", [1, 8]), vi("present_kv", [1, 4]), vi("present_linear", [1, 4])],
                [numpy_helper.from_array(np.full((1, 4), 2, dtype=np.float32), name="layer_weight"),
                 numpy_helper.from_array(np.arange(32, dtype=np.float32).reshape(4, 8), name="head_weight")])
            original = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 21)], ir_version=10)
            source = directory / "source.onnx"
            onnx.save_model(original, source, save_as_external_data=True, all_tensors_to_one_file=True,
                            location="weights.bin", size_threshold=0)
            weights = (directory / "weights.bin").read_bytes()
            model = onnx.load(source, load_external_data=False)
            cut = output_head_cut(model.graph, "/model/layers.31/")
            self.assertEqual(cut, 5)
            old_parts, old_stages = split_graph(model, (1, 2))
            parts, stages = split_graph(model, (1, 2, cut))
            compare_structure(model, parts)
            self.assertEqual([entry["name"] for entry in stages[-1]["inputs"]], ["last"])
            self.assertEqual([entry["name"] for entry in stages[-2]["outputs"]],
                             ["last", "present_kv", "present_linear"])
            self.assertEqual(weight_summary(old_parts[-1], old_stages[-1])["unique_external_bytes"], 128)
            self.assertEqual(weight_summary(parts[-2], stages[-2])["unique_external_bytes"], 0)
            summary = weight_summary(parts[-1], stages[-1])
            self.assertEqual(summary["unique_external_bytes"], 128)
            self.assertEqual(summary["weight_and_scratch_bytes"]["Asyncify"], 384)
            self.assertEqual(summary["weight_and_scratch_bytes"]["JSPI"], 384 + 1024 * 1024)

            for graphs, specs in ((old_parts, old_stages), (parts, stages)):
                for part, stage in zip(graphs, specs):
                    stage.update(weight_summary(part, stage))
            previous = decoder_preflight(old_stages, 1, 1)
            self.assertEqual(previous[-1]["managed_bytes"]["Asyncify"], 20 * 1024**2 + 656)
            estimates = decoder_preflight(stages, 1, 1)
            self.assertEqual(estimates[-2]["managed_bytes"]["Asyncify"], 20 * 1024**2 + 256)
            self.assertEqual(estimates[-1]["managed_bytes"]["Asyncify"], 20 * 1024**2 + 608)
            self.assertTrue(estimates[-1]["within_budget"]["JSPI"])

            def save_parts(label, graphs):
                paths = []
                for i, part in enumerate(graphs):
                    path = directory / f"{label}-{i}.onnx"
                    path.write_bytes(encoded(part))
                    make_recipe(source.read_bytes(), path.read_bytes())
                    onnx.checker.check_model(str(path))
                    paths.append(path)
                return paths

            def run(paths, feeds):
                available = dict(feeds)
                for path in paths:
                    ort_session = session(path)
                    results = ort_session.run(None, {v.name: available[v.name] for v in ort_session.get_inputs()})
                    available.update(zip((v.name for v in ort_session.get_outputs()), results))
                    del ort_session
                return {name: available[name] for name in ("logits", "present_kv", "present_linear")}

            paths = ([source], save_parts("before", old_parts), save_parts("after", parts))
            states = [{"kv": np.zeros((1, 4), dtype=np.float32),
                       "linear": np.ones((1, 4), dtype=np.float32)} for _ in paths]
            for offset in (0, 1):
                results = [run(group, {"x": np.arange(4, dtype=np.float32)[None, :] + offset, **state})
                           for group, state in zip(paths, states)]
                expected = results[0]
                for result in results[1:]:
                    for name, value in result.items():
                        self.assertEqual((value.dtype, value.shape, value.nbytes),
                                         (expected[name].dtype, expected[name].shape, expected[name].nbytes))
                        self.assertTrue(np.isfinite(value).all())
                        np.testing.assert_array_equal(value, expected[name])
                    self.assertEqual(np.argmax(result["logits"]), np.argmax(expected["logits"]))
                states = [{"kv": result["present_kv"], "linear": result["present_linear"]} for result in results]
            self.assertEqual((directory / "weights.bin").read_bytes(), weights)

            model.graph.node[-2].name = "unrelated"
            model.graph.node[-3].name = "unrelated_state"
            with self.assertRaisesRegex(ValueError, "no state outputs"):
                output_head_cut(model.graph, "/model/layers.31/")

    def test_overlapping_external_ranges_are_counted_once_per_file(self):
        refs = [
            {"location": "a.bin", "offset": 20, "length": 20},
            {"location": "a.bin", "offset": 10, "length": 20},
            {"location": "a.bin", "offset": 18, "length": 3},
            {"location": "a.bin", "offset": 64, "length": 4},
            {"location": "b.bin", "offset": 20, "length": 20},
        ]
        self.assertEqual(unique_external_bytes(refs), 54)

    def test_reject_invalid_cuts_and_unpinned_source(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            original = fixture(directory)
            model = onnx.load(original, load_external_data=False)
            for cuts in [(0, 3), (3, 2), (2, 5)]:
                with self.assertRaises(ValueError):
                    split_graph(model, cuts)
            with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                build(original, directory / "out")
            self.assertFalse((directory / "out").exists())


if __name__ == "__main__":
    unittest.main()
