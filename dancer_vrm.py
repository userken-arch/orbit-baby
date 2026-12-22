""" dancer_vrm.py — the dancer drawn as a VRM model instead of the built-in robot.

VRM is the open avatar format (a glTF binary with a humanoid skeleton, face expressions and
toon materials) that VRoid Studio exports and that VRM desktop companions like AIRI load.
Point ORBIT_BABY_AVATAR at a .vrm file (VRM 1.0 or 0.x) and dancer3d draws it in place of Moonie.

How it moves: nothing here knows any dance. Every frame the 2D skeleton (dancer.skeleton, the
one every pose, gag and copied video move already drives) says which way each limb points, and
the model's matching bones are turned, from the hips outwards, to point the same way (world-space
aiming, so the rig's own bone axes never matter). The head then turns toward the pointer, and the
face is set from Moonie's mood: blinks, mouth open while talking, happy / angry / surprised, eyes
following the pointer.

Drawing: skinned on the GPU, morph targets (the face) blended in numpy for the meshes that have
them, and a simplified MToon shader (lit colour / shade colour with a toony edge, emission, the
same violet rim and dark outline as the robot), so the model sits in the same style.

The loading and posing half has no GL in it, so tests can run it headless.
"""
import ctypes, json, math, struct

import numpy as np

# ------------------------------------------------------------------ glTF binary
CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}
MAX_TEX = 512          # he is ~170 px tall on screen: bigger textures only cost memory


def read_glb(path):
    """(json, binary chunk) of a .glb / .vrm file."""
    with open(path, "rb") as f:
        b = f.read()
    magic, ver, length = struct.unpack_from("<4sII", b, 0)
    if magic != b"glTF" or ver != 2:
        raise ValueError(f"{path}: not a glTF 2 binary (.vrm / .glb)")
    off, js, bin_ = 12, None, b""
    while off + 8 <= min(length, len(b)):
        cl, ct = struct.unpack_from("<I4s", b, off)
        off += 8
        if ct == b"JSON":
            js = json.loads(b[off:off + cl])
        elif ct == b"BIN\x00":
            bin_ = b[off:off + cl]
        off += cl
    if js is None:
        raise ValueError(f"{path}: no JSON chunk")
    return js, bin_


def _view(g, bin_, bv, dtype, count, ncomp, extra_off=0):
    v = g["bufferViews"][bv]
    dt = np.dtype(dtype)
    start = v.get("byteOffset", 0) + extra_off
    elem = dt.itemsize * ncomp
    stride = v.get("byteStride") or elem
    if count == 0:
        return np.zeros((0, ncomp), dt)
    if stride == elem:
        return np.frombuffer(bin_, dt, count * ncomp, start).reshape(count, ncomp).copy()
    raw = np.frombuffer(bin_, np.uint8, stride * (count - 1) + elem, start)
    rows = np.lib.stride_tricks.as_strided(raw, (count, elem), (stride, 1))
    return np.ascontiguousarray(rows).view(dt).reshape(count, ncomp)


def accessor(g, bin_, i):
    """Accessor i as a (count, components) array; normalized integers come back as floats."""
    a = g["accessors"][i]
    dt, n, cnt = CT[a["componentType"]], NC[a["type"]], a["count"]
    if "bufferView" in a:
        out = _view(g, bin_, a["bufferView"], dt, cnt, n, a.get("byteOffset", 0))
    else:
        out = np.zeros((cnt, n), dt)
    sp = a.get("sparse")
    if sp:
        idx = _view(g, bin_, sp["indices"]["bufferView"], CT[sp["indices"]["componentType"]], sp["count"], 1,
                    sp["indices"].get("byteOffset", 0))[:, 0]
        val = _view(g, bin_, sp["values"]["bufferView"], dt, sp["count"], n, sp["values"].get("byteOffset", 0))
        out = out.copy()
        out[idx.astype(np.int64)] = val
    if a.get("normalized") and dt != np.float32:
        out = out.astype(np.float32) / float(np.iinfo(dt).max)
    return out


# ------------------------------------------------------------------ small maths
def quat_mat(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]], np.float64)


def _cross(a, b):
    return np.array((a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]))


def arc(a, b):
    """The shortest rotation (3×3) taking unit vector a onto unit vector b."""
    v = _cross(a, b)
    c = float(a[0] * b[0] + a[1] * b[1] + a[2] * b[2])
    if c < -0.99999:                               # opposite: half a turn about any perpendicular
        p = _cross(a, (1.0, 0.0, 0.0))
        if np.dot(p, p) < 1e-6:
            p = _cross(a, (0.0, 1.0, 0.0))
        p /= np.linalg.norm(p)
        return 2 * np.outer(p, p) - np.eye(3)
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return _I3 + K + K @ K / (1 + c)


_I3 = np.eye(3)


def _pt(M, v):
    """Point v through the 4×4 M."""
    return M[:3, :3] @ v + M[:3, 3]


def rot_y(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def rot_z(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def _unit(v):
    n = math.sqrt(float(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]))
    return v / n if n > 1e-9 else v


def _mat_quat(R):
    """3×3 rotation → quaternion (x, y, z, w)."""
    w = math.sqrt(max(0.0, 1 + R[0, 0] + R[1, 1] + R[2, 2])) / 2
    x = math.copysign(math.sqrt(max(0.0, 1 + R[0, 0] - R[1, 1] - R[2, 2])) / 2, R[2, 1] - R[1, 2])
    y = math.copysign(math.sqrt(max(0.0, 1 - R[0, 0] + R[1, 1] - R[2, 2])) / 2, R[0, 2] - R[2, 0])
    z = math.copysign(math.sqrt(max(0.0, 1 - R[0, 0] - R[1, 1] + R[2, 2])) / 2, R[1, 0] - R[0, 1])
    return np.array((x, y, z, w))


def _axis_angle(ax, a):
    ax = _unit(np.asarray(ax, float))
    K = np.array([[0, -ax[2], ax[1]], [ax[2], 0, -ax[0]], [-ax[1], ax[0], 0]])
    return np.eye(3) + math.sin(a) * K + (1 - math.cos(a)) * K @ K


def _rot_pow(R, w):
    """R turned only a fraction w of the way (slerp from identity)."""
    if w >= 0.999:
        return R
    q = _mat_quat(R)
    ang = 2 * math.atan2(float(np.linalg.norm(q[:3])), q[3])
    return _axis_angle(q[:3], ang * w) if ang > 1e-6 else np.eye(3)


# ------------------------------------------------------------------ VRM names
# VRM 0.x preset names → the VRM 1.0 ones used here
V0_EXPR = {"a": "aa", "i": "ih", "u": "ou", "e": "ee", "o": "oh", "joy": "happy", "sorrow": "sad", "fun": "relaxed",
           "blink_l": "blinkLeft", "blink_r": "blinkRight", "lookup": "lookUp", "lookdown": "lookDown",
           "lookleft": "lookLeft", "lookright": "lookRight"}
# each bone is aimed at the next one along its chain (first that the model has)
CHAINS = [
    ("spine", ("chest", "upperChest", "neck")), ("chest", ("upperChest", "neck")), ("upperChest", ("neck",)),
    ("neck", ("head",)),
    ("{s}UpperLeg", ("{s}LowerLeg",)), ("{s}LowerLeg", ("{s}Foot",)), ("{s}Foot", ("{s}Toes",)),
    ("{s}UpperArm", ("{s}LowerArm",)), ("{s}LowerArm", ("{s}Hand",)), ("{s}Hand", ("{s}MiddleProximal",)),
]
FACE = {"happy": {"happy": 1.0}, "annoyed": {"angry": 0.85}, "wide": {"surprised": 1.0}, "closed": {"blink": 1.0}}


class Model:
    """A VRM model: loaded from disk, posed from the dancer's 2D skeleton, drawn with GL."""

    def __init__(self, path):
        g, b = read_glb(path)
        self.g = g
        ext = g.get("extensions", {})
        if "VRMC_vrm" in ext:
            self.version, vrm = 1, ext["VRMC_vrm"]
            self.bones = {k: v["node"] for k, v in vrm["humanoid"]["humanBones"].items()}
            fwd = 1.0                                  # VRM 1.0 faces +z
        elif "VRM" in ext:
            self.version, vrm = 0, ext["VRM"]
            self.bones = {h["bone"]: h["node"] for h in vrm["humanoid"]["humanBones"] if "node" in h}
            fwd = -1.0                                 # VRM 0.x faces -z
        else:
            raise ValueError(f"{path}: a glTF but not a VRM (no humanoid)")
        meta = vrm.get("meta", {})
        self.name = meta.get("name") or meta.get("title") or "model"
        self.credit = ", ".join(meta.get("authors") or [meta.get("author", "")]).strip(", ")
        # model space → body space: his forward is +x, y up
        self.R0 = rot_y(math.pi / 2 * fwd)

        # nodes: rest transforms, hierarchy
        nodes = g["nodes"]
        n = len(nodes)
        self.parent = [-1] * n
        for i, nd in enumerate(nodes):
            for c in nd.get("children", []):
                self.parent[c] = i
        self.rest_t, self.rest_r, self.rest_s = [], [], []
        for nd in nodes:
            if "matrix" in nd:
                m = np.array(nd["matrix"], np.float64).reshape(4, 4).T
                t = m[:3, 3].copy()
                sc = np.linalg.norm(m[:3, :3], axis=0)
                r = m[:3, :3] / sc
            else:
                t = np.array(nd.get("translation", (0, 0, 0)), np.float64)
                r = quat_mat(nd.get("rotation", (0, 0, 0, 1)))
                sc = np.array(nd.get("scale", (1, 1, 1)), np.float64)
            self.rest_t.append(t); self.rest_r.append(r); self.rest_s.append(sc)
        self.desc = [[] for _ in range(n)]
        for i in range(n):
            p = self.parent[i]
            while p >= 0:
                self.desc[p].append(i)
                p = self.parent[p]
        self._base = []
        for t in self.rest_t:
            m = np.eye(4); m[:3, 3] = t
            self._base.append(m)
        self.reset()
        self.hips_rest = self.W(self.bones["hips"])[:3, 3].copy()

        # skins
        self.skins = []
        for sk in g.get("skins", []):
            ib = accessor(g, b, sk["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1).astype(np.float64) \
                if "inverseBindMatrices" in sk else np.tile(np.eye(4), (len(sk["joints"]), 1, 1))
            self.skins.append((list(sk["joints"]), ib))

        # materials
        self.materials = [self._material(m) for m in g.get("materials", [])] or [self._material({})]

        # meshes: one draw per primitive
        self.prims = []
        self.morph_w = {}                              # mesh index → weights in use
        for ni, nd in enumerate(nodes):
            if "mesh" not in nd:
                continue
            mi = nd["mesh"]
            mesh = g["meshes"][mi]
            for pr in mesh["primitives"]:
                if pr.get("mode", 4) != 4:
                    continue                           # triangles only
                at = pr["attributes"]
                pos = accessor(g, b, at["POSITION"]).astype(np.float32)
                cnt = len(pos)
                nrm = accessor(g, b, at["NORMAL"]).astype(np.float32) if "NORMAL" in at else np.tile((0, 1, 0), (cnt, 1)).astype(np.float32)
                uv = accessor(g, b, at["TEXCOORD_0"]).astype(np.float32) if "TEXCOORD_0" in at else np.zeros((cnt, 2), np.float32)
                if "JOINTS_0" in at and "skin" in nd:
                    jnt = accessor(g, b, at["JOINTS_0"]).astype(np.float32)
                    wgt = accessor(g, b, at["WEIGHTS_0"]).astype(np.float32)
                    s = wgt.sum(1, keepdims=True)
                    wgt = np.where(s > 0, wgt / np.maximum(s, 1e-9), (1, 0, 0, 0)).astype(np.float32)
                    skin = nd["skin"]
                else:                                  # rigid: one "bone", the node itself
                    jnt = np.zeros((cnt, 4), np.float32)
                    wgt = np.tile((1, 0, 0, 0), (cnt, 1)).astype(np.float32)
                    skin = None
                idx = (accessor(g, b, pr["indices"])[:, 0] if "indices" in pr else np.arange(cnt)).astype(np.uint32)
                targets = pr.get("targets", [])
                dpos = np.stack([accessor(g, b, t["POSITION"]) if "POSITION" in t else np.zeros((cnt, 3))
                                 for t in targets]).astype(np.float32) if targets else None
                dnrm = np.stack([accessor(g, b, t["NORMAL"]) if "NORMAL" in t else np.zeros((cnt, 3))
                                 for t in targets]).astype(np.float32) if targets else None
                if targets:
                    w0 = mesh.get("weights") or [0.0] * len(targets)
                    self.morph_w[mi] = np.array(w0, np.float32)
                self.prims.append({"node": ni, "mesh": mi, "skin": skin, "mat": pr.get("material", 0) or 0,
                                   "pos": pos, "nrm": nrm, "uv": uv, "jnt": jnt, "wgt": wgt, "idx": idx,
                                   "dpos": dpos, "dnrm": dnrm, "dirty": False})
        if not self.prims:
            raise ValueError("the model has no triangle meshes")
        self.mat_order = sorted(range(len(self.prims)), key=lambda k: self.materials[self.prims[k]["mat"]]["queue"])

        # expressions: name → (binary, morph binds [(mesh, morph, weight)], uv binds [(material, offset, scale)], overrides)
        self.expr = {}
        if self.version == 1:
            ex = vrm.get("expressions", {})
            for name, e in {**ex.get("custom", {}), **ex.get("preset", {})}.items():
                binds = [(nodes[mb["node"]].get("mesh"), mb["index"], mb.get("weight", 1.0))
                         for mb in e.get("morphTargetBinds", []) if "mesh" in nodes[mb["node"]]]
                uvb = [(tb["material"], tb.get("offset", (0, 0)), tb.get("scale", (1, 1)))
                       for tb in e.get("textureTransformBinds", [])]
                self.expr[name] = (e.get("isBinary", False), binds, uvb,
                                   e.get("overrideBlink", "none"), e.get("overrideMouth", "none"))
        else:
            for grp in vrm.get("blendShapeMaster", {}).get("blendShapeGroups", []):
                pn = (grp.get("presetName") or "unknown").lower()
                name = V0_EXPR.get(pn, pn) if pn != "unknown" else grp.get("name", "")
                binds = [(bd["mesh"], bd["index"], bd.get("weight", 100) / 100.0) for bd in grp.get("binds", [])]
                self.expr[name] = (grp.get("isBinary", False), binds, [], "none", "none")
        self.bin = b
        self.gl = None
        self.scale = 1.0
        self.uv = {}
        self._constraints(nodes)
        self._springs(nodes, ext)

    # ---------------------------------------------------------------- constraints & springs (setup)
    def _constraints(self, nodes):
        """VRMC_node_constraint rotation / roll: a node copies another's turn from rest (in order)."""
        self.cons = []
        for i, nd in enumerate(nodes):
            c = nd.get("extensions", {}).get("VRMC_node_constraint", {}).get("constraint", {})
            for kind in ("rotation", "roll"):
                if kind in c and "source" in c[kind]:
                    self.cons.append((i, kind, c[kind]["source"], float(c[kind].get("weight", 1.0)),
                                      c[kind].get("rollAxis", "X")))
        # sources first, so a constraint on a constrained node sees its turn
        rank = {i: k for k, (i, *_ ) in enumerate(self.cons)}
        self.cons.sort(key=lambda c: rank.get(c[2], -1))

    def _springs(self, nodes, ext):
        """Spring bones (hair, cables, ears): (node, child, settings, collider list), parents first."""
        shapes, groups, chains = [], [], []
        if "VRMC_springBone" in ext:
            sb = ext["VRMC_springBone"]
            for c in sb.get("colliders", []):
                sh = c.get("shape", {})
                if "sphere" in sh:
                    shapes.append((c["node"], np.array(sh["sphere"].get("offset", (0, 0, 0)), float), None,
                                   sh["sphere"].get("radius", 0.0)))
                elif "capsule" in sh:
                    cp = sh["capsule"]
                    shapes.append((c["node"], np.array(cp.get("offset", (0, 0, 0)), float),
                                   np.array(cp.get("tail", (0, 0, 0)), float), cp.get("radius", 0.0)))
                else:
                    shapes.append(None)
            groups = [[k for k in gr.get("colliders", []) if k < len(shapes) and shapes[k]]
                      for gr in sb.get("colliderGroups", [])]
            for s in sb.get("springs", []):
                js = s.get("joints", [])
                cols = [k for gi in s.get("colliderGroups", []) if gi < len(groups) for k in groups[gi]]
                for a, b in zip(js, js[1:]):
                    chains.append((a["node"], b["node"], a, cols))
        elif "VRM" in ext:
            sa = ext["VRM"].get("secondaryAnimation", {})
            for gr in sa.get("colliderGroups", []):
                ids = []
                for c in gr.get("colliders", []):
                    o = c.get("offset", {})
                    shapes.append((gr["node"], np.array((o.get("x", 0), o.get("y", 0), -o.get("z", 0)), float),
                                   None, c.get("radius", 0.0)))          # z is flipped in VRM 0.x
                    ids.append(len(shapes) - 1)
                groups.append(ids)
            for bg in sa.get("boneGroups", []):
                gd = bg.get("gravityDir", {"x": 0, "y": -1, "z": 0})
                st = {"stiffness": bg.get("stiffiness", 1.0), "dragForce": bg.get("dragForce", 0.4),
                      "gravityPower": bg.get("gravityPower", 0.0), "hitRadius": bg.get("hitRadius", 0.02),
                      "gravityDir": (gd.get("x", 0), gd.get("y", -1), gd.get("z", 0))}
                cols = [k for gi in bg.get("colliderGroups", []) if gi < len(groups) for k in groups[gi]]
                todo = list(bg.get("bones", []))
                while todo:                                 # every bone under a root, to its first child
                    n = todo.pop(0)
                    kids = nodes[n].get("children", [])
                    if kids:
                        chains.append((n, kids[0], st, cols))
                    todo += kids
        depth = lambda i: 0 if self.parent[i] < 0 else 1 + depth(self.parent[i])
        chains.sort(key=lambda c: depth(c[0]))
        self.colliders = shapes
        self.springs = []
        self._rest_locals = {}
        for n, child, st, cols in chains:
            m = np.eye(4); m[:3, :3] = self.rest_r[n] * self.rest_s[n]; m[:3, 3] = self.rest_t[n]
            self._rest_locals[n] = m
            axis = self.rest_t[child] * 1.0
            if np.linalg.norm(axis) < 1e-6:
                continue
            self.springs.append({"node": n, "child": child, "axis": axis / np.linalg.norm(axis),
                                 "len": float(np.linalg.norm(axis * self.rest_s[n])),
                                 "stiff": float(st.get("stiffness", 1.0)), "drag": float(st.get("dragForce", 0.5)),
                                 "grav": float(st.get("gravityPower", 0.0)),
                                 "gdir": _unit(np.array(st.get("gravityDir", (0, -1, 0)), float)),
                                 "hit": float(st.get("hitRadius", 0.0)), "cols": cols, "cur": None, "prev": None})
        self.spring_t = None

    def _material(self, m):
        pbr = m.get("pbrMetallicRoughness", {})
        ext = m.get("extensions", {})
        mt = ext.get("VRMC_materials_mtoon")
        mode = {"OPAQUE": 0, "MASK": 1, "BLEND": 2}.get(m.get("alphaMode", "OPAQUE"), 0)
        tex = lambda d: d["index"] if d and "index" in d else None
        out = {"base": tuple(pbr.get("baseColorFactor", (1, 1, 1, 1))), "base_tex": tex(pbr.get("baseColorTexture")),
               "emit": tuple(m.get("emissiveFactor", (0, 0, 0))), "emit_tex": tex(m.get("emissiveTexture")),
               "mode": mode, "cutoff": m.get("alphaCutoff", 0.5), "double": m.get("doubleSided", False),
               "mtoon": False, "shade": (1, 1, 1), "shade_tex": None, "toony": 0.9, "shift": 0.0,
               "line": 0.0, "line_col": (0.05, 0.04, 0.10), "queue": mode * 1000, "name": m.get("name", "")}
        es = ext.get("KHR_materials_emissive_strength", {}).get("emissiveStrength")
        if es:
            out["emit"] = tuple(min(1.0, c * es) for c in out["emit"])
        if mt:
            out.update(mtoon=True, shade=tuple(mt.get("shadeColorFactor", (1, 1, 1))),
                       shade_tex=tex(mt.get("shadeMultiplyTexture")), toony=mt.get("shadingToonyFactor", 0.9),
                       shift=mt.get("shadingShiftFactor", 0.0),
                       line=mt.get("outlineWidthFactor", 0.0) if mt.get("outlineWidthMode", "none") != "none" else 0.0,
                       line_col=tuple(mt.get("outlineColorFactor", (0, 0, 0))))
            out["queue"] += mt.get("renderQueueOffsetNumber", 0)
        return out

    # ---------------------------------------------------------------- posing (no GL)
    def reset(self):
        self.R = [r.copy() for r in self.rest_r]
        self.cache = {}

    def local(self, i):
        m = self._base[i].copy()
        m[:3, :3] = self.R[i] * self.rest_s[i]
        return m

    def W(self, i):
        """World (model space) matrix of node i in the current pose."""
        m = self.cache.get(i)
        if m is None:
            p = self.parent[i]
            m = self.local(i) if p < 0 else self.W(p) @ self.local(i)
            self.cache[i] = m
        return m

    def _set_world_rot(self, i, Rw):
        """Give node i the world rotation Rw (3×3, no scale), keeping its place."""
        p = self.parent[i]
        Pw = self.W(p)[:3, :3] if p >= 0 else np.eye(3)
        self.R[i] = np.linalg.solve(Pw, Rw)
        self.cache.pop(i, None)
        for d in self.desc[i]:
            self.cache.pop(d, None)

    def _world_rot(self, i):
        M = self.W(i)[:3, :3]
        return M / np.linalg.norm(M, axis=0)

    def aim(self, bone, child, want):
        """Turn bone so that the line to child points along want (model space)."""
        a, c = self.W(bone)[:3, 3], self.W(child)[:3, 3]
        d = _unit(c - a)
        w = _unit(np.asarray(want, np.float64))
        if np.dot(d, d) < 1e-12 or np.dot(w, w) < 1e-12:
            return
        self._set_world_rot(bone, arc(d, w) @ self._world_rot(bone))

    def turn(self, bone, Rm):
        """Rotate bone by Rm (model space) about its own pivot."""
        self._set_world_rot(bone, Rm @ self._world_rot(bone))

    def pose(self, J, spread=0.0, head_turn=0.0, head_nod=0.0):
        """Pose from the 2D skeleton J (dancer.skeleton: y down, facing +x, side 'f' toward you)."""
        self.reset()
        frontal = spread > 0.5                 # copying a video: the drawing's plane is her front
        # body dir (x, y up, 0) → model space; frontal: she faces you, the drawing's x is her side
        to_m = self.R0.T if not frontal else (rot_y(-math.pi / 2) @ self.R0).T
        side = {"f": "right", "b": "left"} if not frontal else {"f": "left", "b": "right"}
        vec = lambda a, b: to_m @ np.array((J[b][0] - J[a][0], -(J[b][1] - J[a][1]), 0.0))
        want = {"spine": vec("hip", "neck"), "chest": vec("hip", "neck"), "upperChest": vec("hip", "neck"),
                "neck": vec("neck", "head")}
        for s, nm in side.items():
            want[nm + "UpperLeg"] = vec(s + "hip", s + "knee")
            want[nm + "LowerLeg"] = vec(s + "knee", s + "ankle")
            want[nm + "Foot"] = vec(s + "ankle", s + "toe")
            want[nm + "UpperArm"] = vec(s + "sho", s + "elbow")
            want[nm + "LowerArm"] = vec(s + "elbow", s + "hand")
            want[nm + "Hand"] = vec(s + "elbow", s + "hand")
        for bone, kids in CHAINS:
            for nm in (("left", "right") if "{s}" in bone else ("",)):
                b = bone.format(s=nm)
                if b not in self.bones or b not in want:
                    continue
                kid = next((self.bones[k.format(s=nm)] for k in kids if k.format(s=nm) in self.bones), None)
                if kid is not None:
                    self.aim(self.bones[b], kid, want[b])
        if "head" in self.bones and (head_turn or head_nod):
            Rb = rot_y(head_turn) @ rot_z(-head_nod)
            R0 = self.R0 if not frontal else rot_y(-math.pi / 2) @ self.R0
            self.turn(self.bones["head"], R0.T @ Rb @ R0)
        return frontal

    def constrain(self):
        """Apply node constraints after the pose: the copy turns as its source turned from rest."""
        for dst, kind, src, w, axis in self.cons:
            d = self.rest_r[src].T @ self.R[src]
            if kind == "roll":                         # only the twist about one axis (swing-twist)
                ax = np.eye(3)["XYZ".index(axis.upper()[0])]
                q = _mat_quat(d)
                d = _axis_angle(ax, 2 * math.atan2(float(np.dot(q[:3], ax)), q[3]))
            self.R[dst] = self.rest_r[dst] @ _rot_pow(d, w)
            self.cache.pop(dst, None)
            for k in self.desc[dst]:
                self.cache.pop(k, None)

    def spring(self, X, t):
        """Step the spring bones (verlet, as UniVRM / three-vrm do) in the space X maps model space
        to (his body on screen, so walking, jumping and turning swing the hair), then turn each
        bone toward its simulated tail."""
        if not self.springs:
            return
        dt = 0.0 if self.spring_t is None else t - self.spring_t
        self.spring_t = t
        fresh = dt < 0 or dt > 0.5
        dt = min(max(dt, 0.0), 1 / 30)
        s = float(np.linalg.norm(X[:3, 0]))            # model metres → screen units
        cols = {}                                      # colliders sit on the body: place them once
        for k, c in enumerate(self.colliders):
            if c:
                Cw = X @ self.W(c[0])
                cols[k] = (_pt(Cw, c[1]), None if c[2] is None else _pt(Cw, c[2]), c[3])
        for sp in self.springs:
            n, p = sp["node"], self.parent[sp["node"]]
            Pw = X @ (self.W(p) if p >= 0 else np.eye(4))
            init = Pw @ self._rest_locals[n]
            head = init[:3, 3]
            axis_w = _unit(init[:3, :3] @ sp["axis"])
            L = sp["len"] * s
            if fresh or sp["cur"] is None:
                sp["cur"] = sp["prev"] = head + axis_w * L
            nxt = sp["cur"] + (sp["cur"] - sp["prev"]) * (1 - sp["drag"]) \
                + axis_w * sp["stiff"] * dt * s + sp["gdir"] * sp["grav"] * dt * s
            nxt = head + _unit(nxt - head) * L
            for k in sp["cols"]:
                a, b, rad = cols[k]
                if b is not None:                      # capsule: nearest point on its axis
                    ab = b - a
                    a = a + ab * min(1.0, max(0.0, np.dot(nxt - a, ab) / max(np.dot(ab, ab), 1e-12)))
                r = (sp["hit"] + rad) * s
                d = nxt - a
                dl = math.sqrt(float(d @ d))
                if dl < r:
                    nxt = head + _unit(a + d / max(dl, 1e-9) * r - head) * L
            sp["prev"], sp["cur"] = sp["cur"], nxt
            Ri = init[:3, :3]
            to = _unit(np.linalg.solve(Ri, nxt - head))
            self.R[n] = self.rest_r[n] @ arc(sp["axis"], to)
            self.cache.pop(n, None)
            for k in self.desc[n]:
                self.cache.pop(k, None)

    def root(self, stand, frontal=False):
        """Model space → his local body space (4×4): hips at the origin, scaled so the legs
        are as long as the drawing's (stand: hip height above the ground, standing)."""
        self.scale = stand / max(self.hips_rest[1], 1e-3)
        R0 = self.R0 if not frontal else rot_y(-math.pi / 2) @ self.R0
        G = np.eye(4)
        G[:3, :3] = R0 * self.scale
        G[:3, 3] = -(R0 @ self.hips_rest) * self.scale
        return G

    def face(self, mood, mouth, look, facing, t):
        """Expression weights for this frame: mood, talking mouth, blinking, eyes on the pointer."""
        w = dict(FACE.get(mood, {}))
        if mood != "closed":
            ph = (t + 0.37 * math.floor(t / 3.7)) % 3.7     # a blink every ~4 s, a little irregular
            if ph < 0.16:
                w["blink"] = math.sin(ph / 0.16 * math.pi)
        if mouth > 0.02:
            w["aa"] = min(1.0, mouth)
            w["oh"] = 0.35 * mouth * (0.5 + 0.5 * math.sin(t * 9.0))
        lx = max(-1.0, min(1.0, look[0] * facing))          # + = toward the right of the screen
        ly = max(-1.0, min(1.0, look[1]))
        if lx > 0: w["lookLeft"] = 0.7 * lx                  # three-quarter on, screen right is her left
        if lx < 0: w["lookRight"] = -0.7 * lx
        if ly > 0: w["lookDown"] = 0.6 * ly
        if ly < 0: w["lookUp"] = -0.6 * ly
        return w

    def set_expressions(self, w):
        """Apply expression weights: morph weights per mesh, texture offsets per material."""
        for name, (binary, _, _, ob, om) in self.expr.items():
            v = w.get(name, 0.0)
            if not v:
                continue
            for target, mode in (("blink", ob), ("aa", om)):
                kill = ("blink", "blinkLeft", "blinkRight") if target == "blink" else ("aa", "ih", "ou", "ee", "oh")
                for k in kill:
                    if k in w and k != name:
                        if mode == "block":
                            w[k] = 0.0
                        elif mode == "blend":
                            w[k] *= max(0.0, 1.0 - v)
        new = {m: np.zeros_like(v) for m, v in self.morph_w.items()}
        uv = {}
        for name, v in w.items():
            e = self.expr.get(name)
            if not e or v <= 0:
                continue
            binary, binds, uvb = e[0], e[1], e[2]
            if binary:
                v = 1.0 if v > 0.5 else 0.0
            for mesh, idx, wt in binds:
                if mesh in new and idx < len(new[mesh]):
                    new[mesh][idx] += v * wt
            for mat, off, sc in uvb:
                o, s = uv.get(mat, ((0.0, 0.0), (1.0, 1.0)))
                uv[mat] = ((o[0] + off[0] * v, o[1] + off[1] * v), (s[0] + (sc[0] - 1) * v, s[1] + (sc[1] - 1) * v))
        for m, v in new.items():
            np.clip(v, 0.0, 1.0, out=v)
            if not np.array_equal(v, self.morph_w[m]):
                self.morph_w[m] = v
                for p in self.prims:
                    if p["mesh"] == m:
                        p["dirty"] = True
        self.uv = uv

    def morphed(self, p):
        """(positions, normals) of a primitive with its mesh's morph weights applied."""
        w = self.morph_w.get(p["mesh"])
        if w is None or p["dpos"] is None:
            return p["pos"], p["nrm"]
        on = np.nonzero(w > 1e-4)[0]
        on = on[on < len(p["dpos"])]
        if not len(on):
            return p["pos"], p["nrm"]
        pos = p["pos"] + np.tensordot(w[on], p["dpos"][on], 1)
        nrm = p["nrm"] + np.tensordot(w[on], p["dnrm"][on], 1)
        return pos.astype(np.float32), nrm.astype(np.float32)

    def bone_mats(self, p):
        """Skinning matrices (model space) for a primitive."""
        if p["skin"] is None:
            return self.W(p["node"])[None]
        joints, ib = self.skins[p["skin"]]
        return np.stack([self.W(j) for j in joints]) @ ib

    # ---------------------------------------------------------------- GL
    def realize(self):
        from OpenGL import GL as gl
        self.gl = gl
        prog = gl.glCreateProgram()
        for src, kind in ((VS, gl.GL_VERTEX_SHADER), (FS, gl.GL_FRAGMENT_SHADER)):
            sh = gl.glCreateShader(kind); gl.glShaderSource(sh, src); gl.glCompileShader(sh)
            if not gl.glGetShaderiv(sh, gl.GL_COMPILE_STATUS):
                raise RuntimeError(gl.glGetShaderInfoLog(sh).decode())
            gl.glAttachShader(prog, sh)
        gl.glLinkProgram(prog)
        if not gl.glGetProgramiv(prog, gl.GL_LINK_STATUS):
            raise RuntimeError(gl.glGetProgramInfoLog(prog).decode())
        self.prog = prog
        names = ("proj", "model", "bones", "outline", "alpha", "base_tex", "shade_tex", "emit_tex", "base_col",
                 "shade_col", "emit_col", "toony", "shift", "mtoon", "mode", "cutoff", "uv_off", "uv_scl", "line_col")
        self.u = {k: gl.glGetUniformLocation(prog, k) for k in names}
        if max(len(j) for j, _ in self.skins or [([0], None)]) > MAX_BONES:
            raise RuntimeError(f"a skin has more than {MAX_BONES} joints")
        self.textures = self._textures()
        self.white = self._tex_from(np.full((1, 1, 4), 255, np.uint8))
        for p in self.prims:
            vao = gl.glGenVertexArrays(1); gl.glBindVertexArray(vao)
            vb = gl.glGenBuffers(2)
            pn = np.hstack([p["pos"], p["nrm"]]).astype(np.float32)
            gl.glBindBuffer(gl.GL_ARRAY_BUFFER, vb[0])
            gl.glBufferData(gl.GL_ARRAY_BUFFER, pn.nbytes, pn,
                            gl.GL_DYNAMIC_DRAW if p["dpos"] is not None else gl.GL_STATIC_DRAW)
            for loc, size, off in ((0, 3, 0), (1, 3, 3)):
                gl.glVertexAttribPointer(loc, size, gl.GL_FLOAT, False, 24, ctypes.c_void_p(off * 4))
                gl.glEnableVertexAttribArray(loc)
            rest = np.hstack([p["uv"], p["jnt"], p["wgt"]]).astype(np.float32)
            gl.glBindBuffer(gl.GL_ARRAY_BUFFER, vb[1])
            gl.glBufferData(gl.GL_ARRAY_BUFFER, rest.nbytes, rest, gl.GL_STATIC_DRAW)
            for loc, size, off in ((2, 2, 0), (3, 4, 2), (4, 4, 6)):
                gl.glVertexAttribPointer(loc, size, gl.GL_FLOAT, False, 40, ctypes.c_void_p(off * 4))
                gl.glEnableVertexAttribArray(loc)
            eb = gl.glGenBuffers(1)
            gl.glBindBuffer(gl.GL_ELEMENT_ARRAY_BUFFER, eb)
            gl.glBufferData(gl.GL_ELEMENT_ARRAY_BUFFER, p["idx"].nbytes, p["idx"], gl.GL_STATIC_DRAW)
            p["gl"] = (vao, vb[0], len(p["idx"]))
            del p["uv"], p["jnt"], p["wgt"], p["idx"]
        gl.glBindVertexArray(0)
        self.bin = None                                    # textures are on the GPU now

    def _textures(self):
        import gi
        gi.require_version("GdkPixbuf", "2.0")
        from gi.repository import GdkPixbuf
        g = self.g
        out = []
        for t in g.get("textures", []):
            src = t.get("source")
            if src is None:
                src = next((e.get("source") for e in t.get("extensions", {}).values() if "source" in e), None)
            img = g["images"][src] if src is not None else None
            try:
                bv = g["bufferViews"][img["bufferView"]]
                data = self.bin[bv.get("byteOffset", 0): bv.get("byteOffset", 0) + bv["byteLength"]]
                ld = GdkPixbuf.PixbufLoader()
                ld.write(data); ld.close()
                pb = ld.get_pixbuf()
                w, h = pb.get_width(), pb.get_height()
                k = MAX_TEX / max(w, h)
                if k < 1:
                    pb = pb.scale_simple(max(1, int(w * k)), max(1, int(h * k)), GdkPixbuf.InterpType.BILINEAR)
                if not pb.get_has_alpha():
                    pb = pb.add_alpha(False, 0, 0, 0)
                w, h, rs = pb.get_width(), pb.get_height(), pb.get_rowstride()
                raw = np.frombuffer(pb.get_pixels(), np.uint8)
                px = np.lib.stride_tricks.as_strided(raw, (h, w * 4), (rs, 1)).reshape(h, w, 4)
                out.append(self._tex_from(np.ascontiguousarray(px)))
            except Exception as e:                         # a texture we cannot read: plain white
                print("dancer: model texture skipped:", e, flush=True)
                out.append(None)
        return out

    def _tex_from(self, px):
        gl = self.gl
        tid = gl.glGenTextures(1)
        gl.glBindTexture(gl.GL_TEXTURE_2D, tid)
        gl.glPixelStorei(gl.GL_UNPACK_ALIGNMENT, 1)
        gl.glTexImage2D(gl.GL_TEXTURE_2D, 0, gl.GL_RGBA8, px.shape[1], px.shape[0], 0, gl.GL_RGBA, gl.GL_UNSIGNED_BYTE, px)
        gl.glGenerateMipmap(gl.GL_TEXTURE_2D)
        gl.glTexParameteri(gl.GL_TEXTURE_2D, gl.GL_TEXTURE_MIN_FILTER, gl.GL_LINEAR_MIPMAP_LINEAR)
        gl.glTexParameteri(gl.GL_TEXTURE_2D, gl.GL_TEXTURE_MAG_FILTER, gl.GL_LINEAR)
        gl.glTexParameteri(gl.GL_TEXTURE_2D, gl.GL_TEXTURE_WRAP_S, gl.GL_REPEAT)
        gl.glTexParameteri(gl.GL_TEXTURE_2D, gl.GL_TEXTURE_WRAP_T, gl.GL_REPEAT)
        return tid

    def _tex(self, i):
        t = self.textures[i] if i is not None and i < len(self.textures) else None
        return t or self.white

    def draw(self, proj, M, me, J, stand, alpha, t):
        """Draw the model posed from J under his body matrix M (inside dancer3d's frame)."""
        gl = self.gl
        frontal = self.pose(J, me.pose.get("spread", 0.0), me.head_turn, me.head_nod)
        self.constrain()
        X = M.astype(np.float64) @ self.root(stand, frontal)
        self.spring(X, t)
        self.set_expressions(self.face(me.face, me.mouth, me.look, me.facing, t))
        model = X.astype(np.float32)
        gl.glUseProgram(self.prog)
        u = self.u
        gl.glUniformMatrix4fv(u["proj"], 1, True, proj)
        gl.glUniformMatrix4fv(u["model"], 1, True, model)
        gl.glUniform1f(u["alpha"], float(alpha))
        for k, unit in (("base_tex", 0), ("shade_tex", 1), ("emit_tex", 2)):
            gl.glUniform1i(u[k], unit)
        skins = {}
        for p in self.prims:
            if p["dirty"]:
                pos, nrm = self.morphed(p)
                data = np.hstack([pos, nrm]).astype(np.float32)
                gl.glBindBuffer(gl.GL_ARRAY_BUFFER, p["gl"][1])
                gl.glBufferSubData(gl.GL_ARRAY_BUFFER, 0, data.nbytes, data)
                p["dirty"] = False
            key = p["skin"] if p["skin"] is not None else ("n", p["node"])
            if key not in skins:
                skins[key] = self.bone_mats(p).astype(np.float32)
        gl.glEnable(gl.GL_DEPTH_TEST); gl.glDepthFunc(gl.GL_LEQUAL)
        # 1) the outline, as the robot's: hulls pushed out along the normals, no depth writes
        gl.glEnable(gl.GL_CULL_FACE); gl.glCullFace(gl.GL_FRONT); gl.glDepthMask(False)
        for k in self.mat_order:
            p = self.prims[k]; m = self.materials[p["mat"]]
            if m["mode"] != 2 and m["line"] > 0:
                self._draw_prim(p, m, skins, OUTLINE)
        gl.glDepthMask(True); gl.glCullFace(gl.GL_BACK)
        # 2) opaque and cut-out, then 3) see-through, blended, without depth writes
        for k in self.mat_order:
            p = self.prims[k]; m = self.materials[p["mat"]]
            if m["mode"] == 2:
                continue
            gl.glEnable(gl.GL_CULL_FACE) if not m["double"] else gl.glDisable(gl.GL_CULL_FACE)
            self._draw_prim(p, m, skins, 0.0)
        gl.glEnable(gl.GL_BLEND); gl.glBlendFunc(gl.GL_ONE, gl.GL_ONE_MINUS_SRC_ALPHA); gl.glDepthMask(False)
        gl.glDisable(gl.GL_CULL_FACE)
        for k in self.mat_order:
            p = self.prims[k]; m = self.materials[p["mat"]]
            if m["mode"] == 2:
                self._draw_prim(p, m, skins, 0.0)
        gl.glDepthMask(True); gl.glDisable(gl.GL_BLEND); gl.glDisable(gl.GL_CULL_FACE)
        gl.glBindVertexArray(0)

    def _draw_prim(self, p, m, skins, outline):
        gl, u = self.gl, self.u
        bones = skins[p["skin"] if p["skin"] is not None else ("n", p["node"])]
        gl.glUniformMatrix4fv(u["bones"], len(bones), True, bones)
        gl.glUniform1f(u["outline"], outline)
        gl.glUniform4f(u["base_col"], *m["base"])
        gl.glUniform3f(u["shade_col"], *m["shade"])
        gl.glUniform3f(u["emit_col"], *m["emit"])
        gl.glUniform3f(u["line_col"], *(c * 0.6 for c in m["line_col"]))
        gl.glUniform1f(u["toony"], float(m["toony"]))
        gl.glUniform1f(u["shift"], float(m["shift"]))
        gl.glUniform1f(u["mtoon"], 1.0 if m["mtoon"] else 0.0)
        gl.glUniform1i(u["mode"], m["mode"])
        gl.glUniform1f(u["cutoff"], float(m["cutoff"]))
        off, scl = getattr(self, "uv", {}).get(p["mat"], ((0.0, 0.0), (1.0, 1.0)))
        gl.glUniform2f(u["uv_off"], *off); gl.glUniform2f(u["uv_scl"], *scl)
        for unit, tex in ((0, m["base_tex"]), (1, m["shade_tex"] if m["shade_tex"] is not None else m["base_tex"]),
                          (2, m["emit_tex"])):
            gl.glActiveTexture(gl.GL_TEXTURE0 + unit)
            gl.glBindTexture(gl.GL_TEXTURE_2D, self._tex(tex))
        gl.glActiveTexture(gl.GL_TEXTURE0)
        vao, _, count = p["gl"]
        gl.glBindVertexArray(vao)
        gl.glDrawElements(gl.GL_TRIANGLES, count, gl.GL_UNSIGNED_INT, None)


MAX_BONES = 128
OUTLINE = 1.0                     # drawing units, a little finer than the robot's

VS = """#version 330 core
layout(location = 0) in vec3 pos;
layout(location = 1) in vec3 nrm;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 jnt;
layout(location = 4) in vec4 wgt;
uniform mat4 proj;
uniform mat4 model;
uniform mat4 bones[%d];
uniform float outline;
out vec3 N;
out vec2 UV;
void main() {
    mat4 sk = wgt.x * bones[int(jnt.x)] + wgt.y * bones[int(jnt.y)]
            + wgt.z * bones[int(jnt.z)] + wgt.w * bones[int(jnt.w)];
    mat4 m = model * sk;
    vec4 wp = m * vec4(pos, 1.0);
    vec3 wn = normalize(mat3(m) * nrm);
    if (outline > 0.0) wp.xyz += wn * outline;
    N = wn; UV = uv;
    gl_Position = proj * wp;
}
""" % MAX_BONES

FS = """#version 330 core
in vec3 N;
in vec2 UV;
out vec4 frag;
uniform sampler2D base_tex, shade_tex, emit_tex;
uniform vec4 base_col;
uniform vec3 shade_col, emit_col, line_col;
uniform float toony, shift, mtoon, cutoff, alpha, outline;
uniform int mode;                 // 0 opaque, 1 cut-out, 2 blended
uniform vec2 uv_off, uv_scl;
const vec3 L = normalize(vec3(-0.45, 0.75, 0.55));
const vec3 V = vec3(0.0, 0.0, 1.0);
const vec3 RIM = vec3(0.62, 0.50, 1.0);
void main() {
    vec2 t = UV * uv_scl + uv_off;
    vec4 b = texture(base_tex, t) * base_col;
    if (mode == 1 && b.a < cutoff) discard;
    float a = mode == 2 ? b.a : 1.0;
    if (outline > 0.0) { frag = vec4(line_col * alpha, alpha); return; }
    vec3 n = normalize(N);
    if (!gl_FrontFacing) n = -n;
    float d = dot(n, L);
    vec3 c;
    if (mtoon > 0.5) {            // MToon: shade colour to lit colour across a toony edge
        float s = clamp((d + shift - (-1.0 + toony)) / max((1.0 - toony) - (-1.0 + toony), 1e-4), 0.0, 1.0);
        vec3 shade = texture(shade_tex, t).rgb * shade_col;
        c = mix(shade, b.rgb, s);
    } else {                      // anything else: the robot's two-tone cel light
        float cel = 0.55 * smoothstep(-0.02, 0.08, d) + 0.45 * smoothstep(-0.35, 0.65, d);
        c = b.rgb * (0.42 + 0.62 * cel);
    }
    float rim = smoothstep(0.6, 0.9, 1.0 - max(dot(n, V), 0.0)) * 0.22;
    c += RIM * rim + texture(emit_tex, t).rgb * emit_col;
    frag = vec4(c * a * alpha, a * alpha);   // premultiplied, as GTK wants
}
"""
