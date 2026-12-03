"""Convert Real-ESRGAN realesr-general-x4v3 (.pth, SRVGGNetCompact) to ONNX without PyTorch,
then verify the ONNX graph (run by OpenCV DNN) against an independent numpy forward pass."""
import pickle
import sys
import zipfile

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

PTH, OUT = sys.argv[1], sys.argv[2]

# ---------------------------------------------------------------- read torch zip checkpoint
DTYPES = {"FloatStorage": np.float32, "HalfStorage": np.float16, "DoubleStorage": np.float64}


def load_pth(path):
    z = zipfile.ZipFile(path)
    prefix = z.namelist()[0].split("/")[0]

    class StorageRef:
        def __init__(self, dtype, key):
            self.dtype, self.key = dtype, key

    def rebuild_tensor(storage, offset, size, stride, *args):
        raw = np.frombuffer(z.read(f"{prefix}/data/{storage.key}"), dtype=storage.dtype)
        n = int(np.prod(size)) if size else 1
        flat = raw[offset:offset + (max((s - 1) * st for s, st in zip(size, stride)) + 1 if size else 1)]
        return np.lib.stride_tricks.as_strided(flat, shape=size, strides=[s * flat.itemsize for s in stride]).copy() if size else flat[:n].copy()

    class U(pickle.Unpickler):
        def find_class(self, mod, name):
            if name == "_rebuild_tensor_v2":
                return rebuild_tensor
            if name in DTYPES:
                return name
            if mod == "collections" and name == "OrderedDict":
                import collections
                return collections.OrderedDict
            if name == "_rebuild_parameter":
                return lambda data, *a: data
            return super().find_class(mod, name)

        def persistent_load(self, pid):
            _, stype, key, _loc, _n = pid
            st = stype if isinstance(stype, str) else getattr(stype, "__name__", str(stype))
            return StorageRef(DTYPES[st], key)

    return U(z.open(f"{prefix}/data.pkl")).load()


ckpt = load_pth(PTH)
sd = ckpt.get("params_ema") or ckpt.get("params") or ckpt
keys = sorted({int(k.split(".")[1]) for k in sd if k.startswith("body.")})
print("layers:", len(keys), "first/last:", keys[0], keys[-1])

# SRVGGNetCompact: body = [conv, prelu, (conv, prelu) * num_conv, conv]; pixel_shuffle(4); + nearest upsample(x)
nodes, inits = [], []
x = "input"
for idx in keys:
    w = sd.get(f"body.{idx}.weight")
    b = sd.get(f"body.{idx}.bias")
    if w is not None and w.ndim == 4:  # conv
        wn, bn = f"conv{idx}_w", f"conv{idx}_b"
        inits += [numpy_helper.from_array(w.astype(np.float32), wn), numpy_helper.from_array(b.astype(np.float32), bn)]
        y = f"conv{idx}"
        nodes.append(helper.make_node("Conv", [x, wn, bn], [y], pads=[1, 1, 1, 1], kernel_shape=[3, 3]))
        x = y
    elif w is not None:  # prelu (per-channel)
        sn = f"prelu{idx}_s"
        inits.append(numpy_helper.from_array(w.astype(np.float32).reshape(-1, 1, 1), sn))
        y = f"prelu{idx}"
        nodes.append(helper.make_node("PRelu", [x, sn], [y]))
        x = y
nodes.append(helper.make_node("DepthToSpace", [x], ["ps"], blocksize=4, mode="CRD"))
inits.append(numpy_helper.from_array(np.array([1, 1, 4, 4], np.float32), "scales"))
nodes.append(helper.make_node("Resize", ["input", "", "scales"], ["base"], mode="nearest"))
nodes.append(helper.make_node("Add", ["ps", "base"], ["output"]))
graph = helper.make_graph(nodes, "realesr_general_x4v3",
                          [helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 3, "h", "w"])],
                          [helper.make_tensor_value_info("output", TensorProto.FLOAT, [1, 3, "H", "W"])], inits)
model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 13)], producer_name="vidcc-convert")
model.ir_version = 8
onnx.checker.check_model(model)
onnx.save(model, OUT)
print("saved", OUT)

# ---------------------------------------------------------------- verify: numpy forward vs OpenCV DNN
rng = np.random.default_rng(0)
inp = rng.random((1, 3, 24, 20), dtype=np.float32)


def np_forward(t):
    a = t[0]
    for idx in keys:
        w = sd.get(f"body.{idx}.weight")
        b = sd.get(f"body.{idx}.bias")
        if w.ndim == 4:
            cin, h, wd = a.shape
            pad = np.pad(a, ((0, 0), (1, 1), (1, 1)))
            cols = np.stack([pad[:, i:i + h, j:j + wd] for i in range(3) for j in range(3)], axis=1)  # cin,9,h,w
            a = np.einsum("oikl,iklhw->ohw", w.reshape(w.shape[0], cin, 3, 3), cols.reshape(cin, 3, 3, h, wd)) + b[:, None, None]
        else:
            a = np.where(a >= 0, a, a * w[:, None, None])
    c, h, wd = a.shape
    a = a.reshape(3, 4, 4, h, wd).transpose(0, 3, 1, 4, 2).reshape(3, h * 4, wd * 4)
    return a + np.repeat(np.repeat(t[0], 4, axis=1), 4, axis=2)


import cv2
net = cv2.dnn.readNetFromONNX(OUT)
net.setInput(inp)
out_cv = net.forward()[0]
ref = np_forward(inp)
print("max |opencv - numpy| =", float(np.abs(out_cv - ref).max()), "shape", out_cv.shape)
