"""CPU fixture verification; actual Qwen graph checks are structural only."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper

from split_decoder import build, encoded, external_range, split_graph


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
