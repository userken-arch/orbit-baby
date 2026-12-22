"""python3 -m unittest discover -s test -p 'test_*.py'  (needs numpy: run with .venv/bin/python)"""
import json, math, os, struct, sys, tempfile, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
try:
    import numpy as np
    import dancer_vrm as V
except ImportError:                                    # system python without numpy
    V = None

# a minimal skeleton (VRM 1.0: faces +z, y up, metres); leftUpperLeg has its own bone axes
# (turned a quarter about x), as rigs from Blender do, to show aiming does not care
QX90 = [math.sin(math.pi / 4), 0, 0, math.cos(math.pi / 4)]
BONES = [  # name, parent, translation, rotation
    ("hips", None, (0, 0.95, 0), None), ("spine", "hips", (0, 0.15, 0), None), ("chest", "spine", (0, 0.15, 0), None),
    ("neck", "chest", (0, 0.2, 0), None), ("head", "neck", (0, 0.1, 0), None),
    ("leftUpperLeg", "hips", (0.1, -0.05, 0), QX90), ("leftLowerLeg", "leftUpperLeg", (0, 0, 0.42), None),
    ("leftFoot", "leftLowerLeg", (0, 0, 0.42), None), ("leftToes", "leftFoot", (0, -0.06, 0.12), None),
    ("rightUpperLeg", "hips", (-0.1, -0.05, 0), None), ("rightLowerLeg", "rightUpperLeg", (0, -0.42, 0), None),
    ("rightFoot", "rightLowerLeg", (0, -0.42, 0), None), ("rightToes", "rightFoot", (0, -0.06, 0.12), None),
    ("leftUpperArm", "chest", (0.18, 0.15, 0), None), ("leftLowerArm", "leftUpperArm", (0.25, 0, 0), None),
    ("leftHand", "leftLowerArm", (0.22, 0, 0), None),
    ("rightUpperArm", "chest", (-0.18, 0.15, 0), None), ("rightLowerArm", "rightUpperArm", (-0.25, 0, 0), None),
    ("rightHand", "rightLowerArm", (-0.22, 0, 0), None),
    ("hair", "head", (0, 0.1, -0.08), None), ("hair_end", "hair", (0, -0.2, 0), None),
]


def make_vrm(path):
    names = [b[0] for b in BONES]
    nodes = []
    for name, parent, t, r in BONES:
        nd = {"name": name, "translation": list(t)}
        if r:
            nd["rotation"] = r
        nodes.append(nd)
    for i, (name, parent, *_ ) in enumerate(BONES):
        if parent:
            nodes[names.index(parent)].setdefault("children", []).append(i)
    # one triangle at the hips, skinned to them, with one morph target that lifts it
    pos = np.array([[0, 1, 0.1], [0.1, 1, 0.1], [0, 1.1, 0.1]], np.float32)
    nrm = np.tile([0, 0, 1], (3, 1)).astype(np.float32)
    jnt = np.zeros((3, 4), np.uint16)
    wgt = np.tile([1, 0, 0, 0], (3, 1)).astype(np.float32)
    idx = np.array([0, 1, 2], np.uint32)
    dpos = np.tile([0, 0.05, 0], (3, 1)).astype(np.float32)
    ib = np.eye(4, dtype=np.float32); ib[1, 3] = -0.95
    blobs = [pos, nrm, jnt, wgt, idx, dpos, ib.T.copy()]
    bin_, views = b"", []
    for a in blobs:
        while len(bin_) % 4:
            bin_ += b"\0"
        views.append({"buffer": 0, "byteOffset": len(bin_), "byteLength": a.nbytes})
        bin_ += a.tobytes()
    acc = lambda v, ct, typ, n, **kw: {"bufferView": v, "componentType": ct, "type": typ, "count": n, **kw}
    mesh_node = len(nodes)
    nodes.append({"name": "body", "mesh": 0, "skin": 0})
    g = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0, mesh_node]}], "nodes": nodes,
         "buffers": [{"byteLength": len(bin_)}], "bufferViews": views,
         "accessors": [acc(0, 5126, "VEC3", 3), acc(1, 5126, "VEC3", 3), acc(2, 5123, "VEC4", 3),
                       acc(3, 5126, "VEC4", 3), acc(4, 5125, "SCALAR", 3), acc(5, 5126, "VEC3", 3),
                       acc(6, 5126, "MAT4", 1)],
         "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "JOINTS_0": 2, "WEIGHTS_0": 3},
                                     "indices": 4, "targets": [{"POSITION": 5}]}]}],
         "skins": [{"joints": [0], "inverseBindMatrices": 6}],
         "materials": [{"name": "skin"}],
         "extensionsUsed": ["VRMC_vrm", "VRMC_springBone"],
         "extensions": {
             "VRMC_vrm": {"specVersion": "1.0", "meta": {"name": "Testy", "authors": ["Test"]},
                          "humanoid": {"humanBones": {n: {"node": i} for i, n in enumerate(names) if n not in ("hair", "hair_end")}},
                          "expressions": {"preset": {"aa": {"morphTargetBinds": [{"node": mesh_node, "index": 0, "weight": 1}]},
                                                     "happy": {"isBinary": True, "overrideMouth": "block",
                                                               "morphTargetBinds": []}}}},
             "VRMC_springBone": {"springs": [{"joints": [{"node": names.index("hair"), "stiffness": 1.0, "dragForce": 0.4,
                                                          "gravityPower": 0, "hitRadius": 0.01},
                                                         {"node": names.index("hair_end")}]}]}}}
    js = json.dumps(g).encode()
    js += b" " * (-len(js) % 4)
    bin_ += b"\0" * (-len(bin_) % 4)
    out = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(bin_))
    out += struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(bin_), b"BIN\0") + bin_
    with open(path, "wb") as f:
        f.write(out)


def skeleton(kick=0.0):
    """dancer.skeleton's joint names, without importing GTK: hip at 0, y down, facing +x."""
    J = {"hip": (0.0, 0.0), "neck": (0.0, -46.0), "head": (0.0, -68.0)}
    for s in ("f", "b"):
        k = kick if s == "f" else 0.0
        J[s + "hip"] = (0.0, 0.0)
        J[s + "knee"] = (34 * math.sin(k), 34 * math.cos(k))
        J[s + "ankle"] = (J[s + "knee"][0], J[s + "knee"][1] + 34)
        J[s + "toe"] = (J[s + "ankle"][0] + 15, J[s + "ankle"][1] + 4)
        J[s + "heel"] = (J[s + "ankle"][0] - 4, J[s + "ankle"][1] + 5)
        J[s + "sho"] = (0.0, -40.0)
        J[s + "elbow"] = (8.0, -16.0)
        J[s + "hand"] = (24.0, -4.0)
    return J


def dir_of(a, b):
    v = np.array((b[0] - a[0], -(b[1] - a[1]), 0.0))
    return v / np.linalg.norm(v)


@unittest.skipIf(V is None, "needs numpy (run with .venv/bin/python)")
class VrmTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.path = os.path.join(cls.tmp.name, "testy.vrm")
        make_vrm(cls.path)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def setUp(self):
        self.m = V.Model(self.path)

    def body(self, name, frontal=False):
        """Where a bone is in his body space (x forward, y up, z toward you)."""
        return V._pt(self.m.root(76, frontal) @ self.m.W(self.m.bones[name]), np.zeros(3))

    def test_loads_humanoid_expressions_and_meta(self):
        self.assertEqual(self.m.name, "Testy")
        self.assertEqual(self.m.credit, "Test")
        self.assertIn("leftUpperLeg", self.m.bones)
        self.assertIn("aa", self.m.expr)
        self.assertEqual(len(self.m.prims), 1)
        self.assertEqual(len(self.m.springs), 1)

    def test_rest_pose_stands_hips_at_origin_feet_down(self):
        self.m.pose(skeleton())
        np.testing.assert_allclose(self.body("hips"), 0, atol=1e-6)
        self.assertLess(self.body("leftFoot")[1], -60)

    def test_limbs_point_where_the_drawing_says(self):
        J = skeleton(kick=1.0)
        self.m.pose(J)
        for bone, kid, a, b in (("rightUpperLeg", "rightLowerLeg", "fhip", "fknee"),
                                ("leftUpperLeg", "leftLowerLeg", "bhip", "bknee"),
                                ("leftLowerLeg", "leftFoot", "bknee", "bankle"),
                                ("rightUpperArm", "rightLowerArm", "fsho", "felbow"),
                                ("rightLowerArm", "rightHand", "felbow", "fhand")):
            d = self.body(kid) - self.body(bone)
            np.testing.assert_allclose(d / np.linalg.norm(d), dir_of(J[a], J[b]), atol=1e-6, err_msg=bone)

    def test_front_side_is_her_right_and_toward_you(self):
        self.m.pose(skeleton())
        self.assertGreater(self.body("rightUpperLeg")[2], 0)
        self.assertLess(self.body("leftUpperLeg")[2], 0)
        self.assertGreater(self.body("rightToes")[0], self.body("rightFoot")[0])   # toes forward

    def test_copying_a_video_faces_you(self):
        frontal = self.m.pose(skeleton(), spread=1.0)
        self.assertTrue(frontal)
        self.assertGreater(self.body("rightToes", True)[2], self.body("rightFoot", True)[2])

    def test_head_turns_toward_you(self):
        self.m.pose(skeleton(), head_turn=-0.8)
        nose = self.m.W(self.m.bones["head"])[:3, :3] @ (0, 0, 1)       # model forward through the head
        self.assertGreater((self.m.R0 @ nose)[2], 0.5)

    def test_mouth_opens_the_morph_and_happy_blocks_it(self):
        self.m.set_expressions(self.m.face("open", 1.0, (0, 0), 1, 0.5))
        p = self.m.prims[0]
        self.assertAlmostEqual(float(self.m.morph_w[0][0]), 1.0)
        pos, _ = self.m.morphed(p)
        self.assertAlmostEqual(float(pos[0, 1] - p["pos"][0, 1]), 0.05, places=5)
        self.m.set_expressions(self.m.face("happy", 1.0, (0, 0), 1, 0.5))
        self.assertEqual(float(self.m.morph_w[0][0]), 0.0)

    def test_blinks_now_and_then(self):
        w = [self.m.face("open", 0, (0, 0), 1, t / 50).get("blink", 0) for t in range(500)]
        self.assertTrue(any(v > 0.5 for v in w))
        self.assertGreater(sum(v == 0 for v in w), 400)

    def test_hair_keeps_its_length_and_trails_when_he_moves(self):
        m = self.m
        hair = m.springs[0]
        X = np.eye(4)
        for k in range(30):                            # settle
            m.pose(skeleton()); m.spring(X @ m.root(76), k / 60)
        root = lambda X: V._pt(X @ m.root(76) @ m.W(hair["node"]), np.zeros(3))
        rest_off = hair["cur"][0] - root(X)[0]
        for k in range(30, 36):                        # dash forward (+x)
            X = np.eye(4); X[0, 3] = (k - 29) * 6.0
            m.pose(skeleton()); m.spring(X @ m.root(76), k / 60)
        head = root(X)
        self.assertAlmostEqual(float(np.linalg.norm(hair["cur"] - head)), hair["len"] * m.scale, places=3)
        self.assertLess(hair["cur"][0] - head[0], rest_off - 1.0)   # the tail swings back behind

    def test_not_a_vrm_is_refused(self):
        path = os.path.join(self.tmp.name, "junk.vrm")
        with open(path, "wb") as f:
            f.write(b"not a model at all")
        with self.assertRaises(ValueError):
            V.Model(path)


if __name__ == "__main__":
    unittest.main()
