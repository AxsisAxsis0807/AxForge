"""Generate a tiny synthetic CPU test; no model weights or network."""
from pathlib import Path
import onnx
from onnx import helper, TensorProto

out = Path(__file__).resolve().parents[1] / "App" / "Fixtures"
out.mkdir(parents=True, exist_ok=True)
x = helper.make_tensor_value_info("x", TensorProto.FLOAT, [4])
y = helper.make_tensor_value_info("y", TensorProto.FLOAT, [4])
bias = helper.make_tensor("bias", TensorProto.FLOAT, [4], [1, 2, 3, 4])
graph = helper.make_graph([helper.make_node("Add", ["x", "bias"], ["y"])],
                          "cpu_smoke", [x], [y], [bias])
model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 21)], ir_version=10)
onnx.checker.check_model(model)
onnx.save(model, out / "cpu_add.onnx")
