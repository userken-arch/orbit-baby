""" dancer3d.py — Moonie in 3D (OpenGL 3.3 in a Gtk.GLArea; numpy + PyOpenGL from the .venv).

Moonie is a little AI robot: a violet glass orb for a head with a glowing face on a dark visor,
a floating halo (the hat moves tip, lift and spin it), white shell plates over graphite limbs,
glowing joints and a chest core. The glow takes the colour of his mood (GLOW).

The body is built from rounded pieces (spheres, cylinders, a torus) placed on the same skeleton
the 2D drawing uses (dancer.skeleton), so every pose, dance, gag and copied video move drives him
unchanged. The look is cel-shaded: two-tone light with a soft edge, a glossy highlight, a violet
rim light and a dark cartoon outline (each piece pushed out along its normals and drawn flat
without depth first; the body then covers all of it but his silhouette). He is seen three-quarter
on through a perspective camera and turns round through facing you instead of flipping.

All the pieces of a frame are collected first and drawn instanced: one draw call per mesh and
pass, so the Python side stays cheap however detailed he is.

World units are the 2D drawing units (dancer.UW × dancer.UH box, feet at FOOT_X, FOOT_Y), with
y up; the camera shows the plane z=0 exactly like the 2D drawing, so the 2D extras (bubble,
sign, stars, symbols) line up with him.
"""
import ctypes, math, os

import numpy as np
from OpenGL.GL import (
    GL_ARRAY_BUFFER, GL_BACK, GL_BLEND, GL_COLOR_ATTACHMENT0, GL_COLOR_BUFFER_BIT, GL_COMPILE_STATUS, GL_CULL_FACE,
    GL_DEPTH24_STENCIL8, GL_DEPTH_BUFFER_BIT, GL_DEPTH_STENCIL_ATTACHMENT, GL_DEPTH_TEST, GL_DRAW_FRAMEBUFFER,
    GL_DRAW_FRAMEBUFFER_BINDING, GL_FLOAT, GL_FRAGMENT_SHADER, GL_FRAMEBUFFER, GL_FRONT, GL_LEQUAL, GL_LINK_STATUS,
    GL_NEAREST, GL_READ_FRAMEBUFFER, GL_RENDERBUFFER, GL_RGBA8, GL_STATIC_DRAW, GL_STREAM_DRAW, GL_TRIANGLES,
    GL_VERTEX_SHADER, GL_VIEWPORT,
    glAttachShader, glBindBuffer, glBindFramebuffer, glBindRenderbuffer, glBindVertexArray, glBlitFramebuffer,
    glBufferData, glClear, glClearColor, glCompileShader, glCreateProgram, glCreateShader, glCullFace, glDepthMask,
    glDeleteFramebuffers, glDeleteRenderbuffers, glDepthFunc, glDisable, glDrawArraysInstanced, glEnable,
    glEnableVertexAttribArray, glFramebufferRenderbuffer, glGenBuffers, glGenFramebuffers, glGenRenderbuffers,
    glGenVertexArrays, glGetIntegerv, glGetProgramInfoLog, glGetProgramiv, glGetShaderInfoLog, glGetShaderiv,
    glGetUniformLocation, glLinkProgram, glRenderbufferStorageMultisample, glShaderSource, glUniform1f,
    glUniformMatrix4fv, glUseProgram, glVertexAttribDivisor, glVertexAttribPointer, glViewport,
)

VS = """#version 330 core
layout(location = 0) in vec3 pos;
layout(location = 1) in vec3 nrm;
layout(location = 2) in vec4 m0;      // per piece: model matrix (columns)
layout(location = 3) in vec4 m1;
layout(location = 4) in vec4 m2;
layout(location = 5) in vec4 m3;
layout(location = 6) in vec3 n0;      // normal matrix (columns)
layout(location = 7) in vec3 n1;
layout(location = 8) in vec3 n2;
layout(location = 9) in vec3 col;
layout(location = 10) in vec3 mat;    // gloss, glow, outline weight
uniform mat4 proj;
uniform float outline;                // > 0: the outline pass, this thick
out vec3 N;
out vec3 C;
out vec2 G;
void main() {
    vec3 wn = normalize(mat3(n0, n1, n2) * nrm);
    vec4 wp = mat4(m0, m1, m2, m3) * vec4(pos, 1.0);
    N = wn; C = col; G = mat.xy;
    if (outline > 0.0) {
        if (mat.z <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }   // no outline: off screen
        wp.xyz += wn * outline * mat.z;
    }
    gl_Position = proj * wp;
}
"""

FS = """#version 330 core
in vec3 N;
in vec3 C;
in vec2 G;
out vec4 frag;
uniform float alpha;
uniform float outline;
const vec3 L = normalize(vec3(-0.45, 0.75, 0.55));
const vec3 FILL = normalize(vec3(0.8, -0.2, 0.35));
const vec3 V = vec3(0.0, 0.0, 1.0);
const vec3 RIM = vec3(0.62, 0.50, 1.0);
const vec3 INKLINE = vec3(0.05, 0.04, 0.10);
void main() {
    if (outline > 0.0) { frag = vec4(INKLINE * alpha, alpha); return; }
    vec3 n = normalize(N);
    float d = dot(n, L);
    float cel = 0.55 * smoothstep(-0.02, 0.08, d) + 0.45 * smoothstep(-0.35, 0.65, d);   // two-tone, soft edge
    float sky = 0.5 + 0.5 * n.y;                                                          // hemisphere ambient
    vec3 amb = mix(vec3(0.30, 0.24, 0.26), vec3(0.36, 0.36, 0.50), sky);
    float fill = max(dot(n, FILL), 0.0) * 0.14;
    vec3 h = normalize(L + V);
    float spec = smoothstep(0.55, 0.62, pow(max(dot(n, h), 0.0), 40.0)) * G.x * 0.85;    // a crisp toy highlight
    float rim = smoothstep(0.55, 0.85, 1.0 - max(dot(n, V), 0.0)) * 0.55;
    vec3 c = C * (amb + 0.78 * cel + fill) + vec3(spec) + RIM * rim * (0.25 + 0.75 * (1.0 - cel));
    c = mix(c, C * 1.1 + vec3(0.12), G.y);                    // self-lit: its own colour, glowing
    frag = vec4(c * alpha, alpha);                              // premultiplied, as GTK wants
}
"""


# ------------------------------------------------------------------ meshes (CCW = outward)
def _outward(tris):
    """Flip any triangle whose winding does not face along its normals (for face culling)."""
    out = []
    for a, b, c in tris:
        pa, pb, pc = np.array(a[:3]), np.array(b[:3]), np.array(c[:3])
        n = np.cross(pb - pa, pc - pa)
        if np.dot(n, n) < 1e-12:
            continue                                   # degenerate (sphere poles)
        if np.dot(n, np.array(a[3:]) + np.array(b[3:]) + np.array(c[3:])) < 0:
            b, c = c, b
        out += [*a, *b, *c]
    return np.array(out, np.float32)


def _sphere(n=16):
    def pt(a, b):
        t, f = math.pi * a / n, math.pi * b / n
        x, y, z = math.sin(t) * math.cos(f), math.cos(t), math.sin(t) * math.sin(f)
        return (x, y, z, x, y, z)
    tris = []
    for i in range(n):
        for j in range(2 * n):
            tris += [(pt(i, j), pt(i + 1, j), pt(i + 1, j + 1)), (pt(i, j), pt(i + 1, j + 1), pt(i, j + 1))]
    return _outward(tris)


def _cylinder(n=24):
    """Radius 1, y from 0 to 1, with caps."""
    tris = []
    for j in range(n):
        a0, a1 = 2 * math.pi * j / n, 2 * math.pi * (j + 1) / n
        c0, s0, c1, s1 = math.cos(a0), math.sin(a0), math.cos(a1), math.sin(a1)
        q = [(c0, 0, s0, c0, 0, s0), (c1, 0, s1, c1, 0, s1), (c1, 1, s1, c1, 0, s1), (c0, 1, s0, c0, 0, s0)]
        tris += [(q[0], q[1], q[2]), (q[0], q[2], q[3])]
        for y, ny in ((0, -1), (1, 1)):
            tris.append(((0, y, 0, 0, ny, 0), (c0, y, s0, 0, ny, 0), (c1, y, s1, 0, ny, 0)))
    return _outward(tris)


def _torus(n=40, m=10, r=0.13):
    """Ring of radius 1 in the xz plane, tube radius r."""
    def pt(i, j):
        u, v = 2 * math.pi * i / n, 2 * math.pi * j / m
        cx, cz = math.cos(u), math.sin(u)
        nx, ny, nz = cx * math.cos(v), math.sin(v), cz * math.cos(v)
        return ((1 + r * math.cos(v)) * cx, r * math.sin(v), (1 + r * math.cos(v)) * cz, nx, ny, nz)
    tris = []
    for i in range(n):
        for j in range(m):
            tris += [(pt(i, j), pt(i + 1, j), pt(i + 1, j + 1)), (pt(i, j), pt(i + 1, j + 1), pt(i, j + 1))]
    return _outward(tris)


# ------------------------------------------------------------------ matrices (column vectors)
# Built straight from lists: these run a few hundred times a frame, so no np.eye + item writes.
_A = np.array
_F = np.float32


def T(x, y, z):
    return _A([[1, 0, 0, x], [0, 1, 0, y], [0, 0, 1, z], [0, 0, 0, 1]], _F)


def S(x, y, z):
    return _A([[x, 0, 0, 0], [0, y, 0, 0], [0, 0, z, 0], [0, 0, 0, 1]], _F)


def Rz(a):
    c, s = math.cos(a), math.sin(a)
    return _A([[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], _F)


def Ry(a):
    c, s = math.cos(a), math.sin(a)
    return _A([[c, 0, s, 0], [0, 1, 0, 0], [-s, 0, c, 0], [0, 0, 0, 1]], _F)


def Rx(a):
    c, s = math.cos(a), math.sin(a)
    return _A([[1, 0, 0, 0], [0, c, -s, 0], [0, s, c, 0], [0, 0, 0, 1]], _F)


def segment(a, b, r):
    """Cylinder from a to b (3D points) with radius r."""
    dx, dy, dz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    L = math.sqrt(dx * dx + dy * dy + dz * dz) or 1e-3
    yx, yy, yz = dx / L, dy / L, dz / L
    if abs(yz) < 0.9:                                  # x = y × (0, 0, 1)
        xx, xy, xz = yy, -yx, 0.0
    else:                                              # x = y × (1, 0, 0)
        xx, xy, xz = 0.0, yz, -yy
    n = math.sqrt(xx * xx + xy * xy + xz * xz)
    xx, xy, xz = xx / n, xy / n, xz / n
    zx, zy, zz = xy * yz - xz * yy, xz * yx - xx * yz, xx * yy - xy * yx   # z = x × y
    return _A([[xx * r, yx * L, zx * r, a[0]], [xy * r, yy * L, zy * r, a[1]],
               [xz * r, yz * L, zz * r, a[2]], [0, 0, 0, 1]], _F)


def lerp(a, b, k):
    return tuple(a[i] + (b[i] - a[i]) * k for i in range(3))


# ------------------------------------------------------------------ colours
SHELL = (0.93, 0.93, 0.98)        # pearl-white plates
LIMB = (0.20, 0.21, 0.28)         # graphite under the plates
ORB = (0.50, 0.40, 0.98)          # the glass head: Orbit's violet
ORB_DEEP = (0.30, 0.22, 0.75)
VISOR = (0.04, 0.04, 0.09)
HALO = (0.82, 0.78, 1.00)
# his glow follows his mood (eyes, joints, chest core, soles)
GLOW = {"open": (0.35, 0.95, 1.00), "happy": (1.00, 0.45, 0.80), "annoyed": (1.00, 0.28, 0.25),
        "wide": (1.00, 0.85, 0.30), "closed": (0.50, 0.55, 0.95)}

OUTLINE = 1.25                    # cartoon line, in drawing units
HEAD = 1.18                       # head scale: a big glass orb


# ORBIT_BABY_AVATAR=path/to/model.vrm draws a VRM model in his place (dancer_vrm.py); relative
# paths are from the project folder. Unset, or if the model will not load: the robot.
MODEL = os.environ.get("ORBIT_BABY_AVATAR", "").strip()


class Renderer:
    """Draws Moonie's body; Moonie's state comes from dancer.Moonie each frame."""

    def __init__(self, uw, uh, foot_x, foot_y, model=MODEL):
        self.uw, self.uh, self.fx, self.fy = uw, uh, foot_x, foot_y
        self.model_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), model) if model else ""
        self.model = None               # dancer_vrm.Model once realized
        self.ready = False
        self.msaa = None
        self.proj = self.camera()
        self.inst = {"sphere": [], "cyl": [], "torus": []}

    # ---- GL setup (inside the GLArea's realize, context current)
    def realize(self):
        prog = glCreateProgram()
        for src, kind in ((VS, GL_VERTEX_SHADER), (FS, GL_FRAGMENT_SHADER)):
            sh = glCreateShader(kind); glShaderSource(sh, src); glCompileShader(sh)
            if not glGetShaderiv(sh, GL_COMPILE_STATUS):
                raise RuntimeError(glGetShaderInfoLog(sh).decode())
            glAttachShader(prog, sh)
        glLinkProgram(prog)
        if not glGetProgramiv(prog, GL_LINK_STATUS):
            raise RuntimeError(glGetProgramInfoLog(prog).decode())
        self.prog = prog
        self.u = {k: glGetUniformLocation(prog, k) for k in ("proj", "alpha", "outline")}
        self.meshes = {}
        for name, data in (("sphere", _sphere()), ("cyl", _cylinder()), ("torus", _torus())):
            vao = glGenVertexArrays(1); glBindVertexArray(vao)
            buf = glGenBuffers(1); glBindBuffer(GL_ARRAY_BUFFER, buf)
            glBufferData(GL_ARRAY_BUFFER, data.nbytes, data, GL_STATIC_DRAW)
            glVertexAttribPointer(0, 3, GL_FLOAT, False, 24, ctypes.c_void_p(0)); glEnableVertexAttribArray(0)
            glVertexAttribPointer(1, 3, GL_FLOAT, False, 24, ctypes.c_void_p(12)); glEnableVertexAttribArray(1)
            ibuf = glGenBuffers(1); glBindBuffer(GL_ARRAY_BUFFER, ibuf)
            stride = 34 * 4
            layout = [(2, 4, 0), (3, 4, 4), (4, 4, 8), (5, 4, 12), (6, 3, 16), (7, 3, 19), (8, 3, 22), (9, 3, 25), (10, 3, 28)]
            for loc, size, off in layout:
                glVertexAttribPointer(loc, size, GL_FLOAT, False, stride, ctypes.c_void_p(off * 4))
                glEnableVertexAttribArray(loc); glVertexAttribDivisor(loc, 1)
            self.meshes[name] = (vao, len(data) // 6, ibuf)
        if self.model_path:
            try:
                import dancer_vrm
                m = dancer_vrm.Model(self.model_path)
                m.realize()
                self.model = m
                print(f"dancer: drawing {m.name} ({os.path.basename(self.model_path)})"
                      + (f", model by {m.credit}" if m.credit else ""), flush=True)
            except Exception as e:                  # a bad or missing model: the robot instead
                print("dancer: model not loaded, drawing the robot:", e, flush=True)
                self.model = None
        self.ready = True

    def camera(self, dist=700.0):
        """A perspective camera that shows the plane z=0 exactly like the 2D drawing (so his feet,
        bubble and extras line up), while what is nearer looks a little bigger: depth you can see."""
        cx, cy = self.uw / 2, -self.uh / 2
        f = dist / (self.uh / 2)                 # = 1 / tan(fov / 2)
        n, fa = 100.0, 2000.0
        P = np.array([[f * self.uh / self.uw, 0, 0, 0], [0, f, 0, 0],
                      [0, 0, (fa + n) / (n - fa), 2 * fa * n / (n - fa)], [0, 0, -1, 0]], np.float32)
        return P @ T(-cx, -cy, -dist)

    def project(self, M, p3):
        """A point in his local space → drawing units (x right, y down), as the camera sees it."""
        v = self.proj @ M @ np.array([p3[0], p3[1], p3[2], 1.0], np.float32)
        x, y = v[0] / v[3], v[1] / v[3]
        return float((x + 1) / 2 * self.uw), float((1 - y) / 2 * self.uh)

    def _ensure_msaa(self, w, h):
        if self.msaa and self.msaa[0] == (w, h):
            return
        if self.msaa:
            _, fbo, rbs = self.msaa
            glDeleteFramebuffers(1, [fbo]); glDeleteRenderbuffers(2, rbs)
        fbo = glGenFramebuffers(1); glBindFramebuffer(GL_FRAMEBUFFER, fbo)
        rbs = glGenRenderbuffers(2)
        glBindRenderbuffer(GL_RENDERBUFFER, rbs[0]); glRenderbufferStorageMultisample(GL_RENDERBUFFER, 4, GL_RGBA8, w, h)
        glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, rbs[0])
        glBindRenderbuffer(GL_RENDERBUFFER, rbs[1]); glRenderbufferStorageMultisample(GL_RENDERBUFFER, 4, GL_DEPTH24_STENCIL8, w, h)
        glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_STENCIL_ATTACHMENT, GL_RENDERBUFFER, rbs[1])
        self.msaa = ((w, h), fbo, list(rbs))

    # ---- pieces: collected, then drawn all at once
    def _put(self, mesh, m, color, gloss=0.25, glow=0.0, line=1.0):
        self.inst[mesh].append((m, color, gloss, glow, line))

    def ball(self, M, c, r, color, **kw):
        rx, ry, rz = (r, r, r) if np.isscalar(r) else r
        self._put("sphere", M @ T(*c) @ S(rx, ry, rz), color, **kw)

    def capsule(self, M, a, b, r, color, **kw):
        self._put("cyl", M @ segment(a, b, r), color, **kw)
        self.ball(M, a, r, color, **kw); self.ball(M, b, r, color, **kw)

    def _pack(self, items):
        n = len(items)
        mats = np.stack([it[0] for it in items])                          # (n, 4, 4)
        nm = np.linalg.inv(mats[:, :3, :3]).transpose(0, 2, 1)             # inverse-transpose
        buf = np.empty((n, 34), np.float32)
        buf[:, 0:16] = mats.transpose(0, 2, 1).reshape(n, 16)              # columns
        buf[:, 16:25] = nm.transpose(0, 2, 1).reshape(n, 9)
        buf[:, 25:28] = [it[1] for it in items]
        buf[:, 28] = [it[2] for it in items]
        buf[:, 29] = [it[3] for it in items]
        buf[:, 30] = [it[4] for it in items]
        buf[:, 31:] = 0
        return buf

    def _flush(self, alpha):
        packed = {}
        for mesh, items in self.inst.items():
            if items:
                vao, count, ibuf = self.meshes[mesh]
                data = self._pack(items)
                glBindBuffer(GL_ARRAY_BUFFER, ibuf)
                glBufferData(GL_ARRAY_BUFFER, data.nbytes, data, GL_STREAM_DRAW)
                packed[mesh] = (vao, count, len(items))
        glUniform1f(self.u["alpha"], float(alpha))
        glEnable(GL_CULL_FACE)
        # 1) the outline: every piece pushed out along its normals, drawn as a flat dark shape
        #    without touching depth, so the body drawn next covers all of it but a rim round his
        #    outside: one clean silhouette line, no rings at every joint.
        glCullFace(GL_FRONT); glUniform1f(self.u["outline"], OUTLINE); glDepthMask(False)
        for vao, count, n in packed.values():
            glBindVertexArray(vao); glDrawArraysInstanced(GL_TRIANGLES, 0, count, n)
        glDepthMask(True)
        # 2) the body itself
        glCullFace(GL_BACK); glUniform1f(self.u["outline"], 0.0)
        for vao, count, n in packed.values():
            glBindVertexArray(vao); glDrawArraysInstanced(GL_TRIANGLES, 0, count, n)
        glDisable(GL_CULL_FACE)
        for v in self.inst.values():
            v.clear()

    # ---- the whole body
    def body_matrix(self, me, g):
        """Local skeleton space (y up, facing +x, z toward his front side) → world."""
        p = me.pose
        f = me.facing
        return (T(self.fx, -self.fy, 0) @ Rz(-me.rot) @ T(p["dx"] * f, -p["bob"], 0)
                @ Rz(-p["tilt"] * f) @ Ry(me.yaw + me.sway + p.get("spin", 0.0)) @ T(0, g, 0))

    def render(self, me, skeleton, ground_of, stand, alpha, t):
        self.face, self.look, self.mouth = me.face, me.look, me.mouth
        self.head_turn, self.head_nod = me.head_turn, me.head_nod
        vp = (ctypes.c_int * 4)(); glGetIntegerv(GL_VIEWPORT, vp)
        w, h = vp[2], vp[3]
        target = (ctypes.c_int * 1)(); glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, target)
        self._ensure_msaa(w, h)
        glBindFramebuffer(GL_FRAMEBUFFER, self.msaa[1])
        glViewport(0, 0, w, h)
        glClearColor(0, 0, 0, 0); glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT)
        if alpha > 0.01:
            glEnable(GL_DEPTH_TEST); glDepthFunc(GL_LEQUAL); glDisable(GL_BLEND)
            glUseProgram(self.prog)
            if self.model:
                J = skeleton(me.pose)
                g = stand + 3 if me.airborne else ground_of(J)
                self.model.draw(self.proj, self.body_matrix(me, g), me, J, stand + 3, alpha, t)
            else:
                glUniformMatrix4fv(self.u["proj"], 1, True, self.proj)
                self._body(me, skeleton, ground_of, stand, t)
                self._flush(alpha)
        glBindFramebuffer(GL_READ_FRAMEBUFFER, self.msaa[1])
        glBindFramebuffer(GL_DRAW_FRAMEBUFFER, target[0])
        glBlitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_NEAREST)
        glBindFramebuffer(GL_FRAMEBUFFER, target[0])

    def _body(self, me, skeleton, ground_of, stand, t):
        p = me.pose
        J = skeleton(p)
        g = stand + 3 if me.airborne else ground_of(J)
        M = self.body_matrix(me, g)
        sp = p.get("spread", 0.0)
        Z = {"f": 11.5 * (1 - sp), "b": -11.5 * (1 - sp)}     # side by side in depth (flat when copying)
        ZL = {"f": 6.5 * (1 - sp), "b": -6.5 * (1 - sp)}
        P = lambda k, z=0.0: (J[k][0], -J[k][1], z)
        glow = GLOW.get(self.face, GLOW["open"])
        pulse = 0.45 + 0.55 * me.pulse if getattr(me, "pulse", None) is not None else 0.55 + 0.25 * math.sin(t * 3.2)
        joint = lambda F, c, r: self.ball(F, c, r, glow, gloss=0.2, glow=0.75, line=0)

        for s in ("b", "f"):                                    # legs: graphite with white plates, glowing knees
            hip, knee, ankle = P(s + "hip", ZL[s]), P(s + "knee", ZL[s]), P(s + "ankle", ZL[s])
            self.capsule(M, hip, knee, 4.6, LIMB, gloss=0.3)
            self.capsule(M, knee, ankle, 4.2, LIMB, gloss=0.3)
            self._put("cyl", M @ segment(lerp(hip, knee, 0.12), lerp(hip, knee, 0.78), 6.6), SHELL, gloss=0.8)   # thigh plate
            self.ball(M, lerp(hip, knee, 0.12), 6.6, SHELL, gloss=0.8)
            self.ball(M, lerp(hip, knee, 0.78), 6.6, SHELL, gloss=0.8)
            self._put("cyl", M @ segment(lerp(knee, ankle, 0.22), lerp(knee, ankle, 0.72), 5.9), SHELL, gloss=0.8)  # shin plate
            self.ball(M, lerp(knee, ankle, 0.22), 5.9, SHELL, gloss=0.8)
            self.ball(M, lerp(knee, ankle, 0.72), 5.9, SHELL, gloss=0.8)
            joint(M, knee, 4.2)
            toe, heel = P(s + "toe", ZL[s]), P(s + "heel", ZL[s])
            ang = math.atan2(toe[1] - heel[1], toe[0] - heel[0])
            L = math.hypot(toe[0] - heel[0], toe[1] - heel[1])
            mid = ((toe[0] + heel[0]) / 2, (toe[1] + heel[1]) / 2, ZL[s])
            F = M @ T(*mid) @ Rz(ang)
            self._put("sphere", F @ T(0.8, 3.0, 0) @ S(L / 2 + 4.2, 5.2, 6.0), SHELL, gloss=0.9)      # boot
            self._put("cyl", F @ T(0.8, -0.2, 0) @ S(L / 2 + 3.6, 1.3, 5.2), glow, gloss=0.1, glow=0.8, line=0)  # glowing sole

        hip, neck = P("hip"), P("neck")                         # torso: a white shell with a glowing core
        lean = p["lean"]
        up = (math.sin(lean), math.cos(lean))
        fwd = (math.cos(lean), -math.sin(lean))
        at = lambda k, f=0.0, u=0.0, z=0.0: (hip[0] + (neck[0] - hip[0]) * k + fwd[0] * f + up[0] * u,
                                             hip[1] + (neck[1] - hip[1]) * k + fwd[1] * f + up[1] * u, z)
        B = lambda c: M @ T(*c) @ Rz(-lean)
        self._put("sphere", B(at(0.06)) @ S(11.5, 8.5, 13.0), SHELL, gloss=0.85)                 # hip plate
        self._put("cyl", M @ segment(at(0.1), at(0.45), 7.5), LIMB, gloss=0.3, line=0)            # waist
        self._put("sphere", B(at(0.66)) @ S(14.0, 17.5, 16.0), SHELL, gloss=0.85)                 # chest shell
        self._put("sphere", B(at(0.64, f=12.2)) @ S(3.4, 6.0, 6.0), VISOR, gloss=1.0, line=0)     # core window
        self._put("sphere", B(at(0.64, f=13.4)) @ S(2.6, 3.6, 3.6), glow, glow=pulse, line=0)    # the core
        for z in (-1, 1):                                       # vents on his sides
            self._put("cyl", B(at(0.5, f=2, z=z * 15.2)) @ Rx(math.pi / 2) @ S(5, 0.6, 0.8), LIMB, gloss=0.2, line=0)
        self._put("cyl", M @ segment(at(0.9), P("neck"), 3.6), LIMB, gloss=0.3, line=0)          # neck
        joint(M, at(0.99), 3.0)

        self._head(M, J, p, t)

        for s in ("b", "f"):                                    # arms: shoulder pod, glowing elbows, mitten hands
            sh, el, ha = P(s + "sho", Z[s]), P(s + "elbow", Z[s]), P(s + "hand", Z[s])
            self.ball(M, sh, 6.2, SHELL, gloss=0.85)
            self.capsule(M, sh, el, 3.6, LIMB, gloss=0.3)
            self.capsule(M, el, ha, 3.4, LIMB, gloss=0.3)
            self._put("cyl", M @ segment(lerp(el, ha, 0.3), lerp(el, ha, 0.78), 5.0), SHELL, gloss=0.8)   # forearm plate
            self.ball(M, lerp(el, ha, 0.3), 5.0, SHELL, gloss=0.8)
            self.ball(M, lerp(el, ha, 0.78), 5.0, SHELL, gloss=0.8)
            joint(M, el, 3.6)
            d = (ha[0] - el[0], ha[1] - el[1])
            Hn = M @ T(*ha) @ Rz(math.atan2(d[1], d[0]))
            self._put("sphere", Hn @ T(2.2, 0, 0) @ S(6.4, 5.2, 5.6), SHELL, gloss=0.9)            # mitten
            self._put("sphere", Hn @ T(1.0, 3.8, 2.4) @ Rz(0.6) @ S(3.0, 2.0, 2.0), SHELL, gloss=0.9)  # thumb
            if s == "f":
                self._put("sphere", Hn @ T(5.0, 0, 3.0) @ S(1.4, 1.4, 1.4), glow, glow=pulse, line=0)  # palm light

    def _head(self, M, J, p, t):
        me_ang = p["lean"] + p["head"]
        hx, hy = J["head"][0], -J["head"][1]
        H = (M @ T(hx, hy + 2.0, 0) @ Rz(-me_ang) @ Ry(self.head_turn) @ Rz(-self.head_nod)
             @ S(HEAD, HEAD, HEAD))                              # +x his face, y up
        R = 18.0
        glow = GLOW.get(self.face, GLOW["open"])
        self._put("sphere", H @ S(R, R, R), ORB, gloss=1.0)                                    # the glass orb
        self._put("sphere", H @ T(-1.5, -2.0, 0) @ S(R * 0.9, R * 0.9, R * 0.9), ORB_DEEP, gloss=0.0, line=0)  # depth inside
        for z in (-1, 1):                                       # ear pods
            self._put("cyl", H @ T(0, 0, z * R * 0.92) @ Rx(z * math.pi / 2) @ S(5.2, 3.0, 5.2), SHELL, gloss=0.8)
            self.ball(H, (0, 0, z * (R * 0.92 + 3.0)), (3.0, 3.0, 1.2), glow, glow=0.7, line=0)
        V = H @ T(R * 0.52, -1.0, 0) @ S(R * 0.52, R * 0.6, R * 0.86)                          # the visor
        self._put("sphere", V, VISOR, gloss=1.0)
        on = lambda y, z: H @ T(R * 0.52 + R * 0.52 * math.sqrt(max(0.0, 1 - (y / (R * 0.6)) ** 2 - (z / (R * 0.86)) ** 2)) + 0.2, y, z)
        face, m = self.face, self.mouth
        lx, ly = max(-1.0, min(1.0, self.look[0])), max(-1.0, min(1.0, self.look[1]))
        ey, ez = 1.5 + ly * 1.5, lx * 2.0
        bl = 1.0 if (t % 4.0) > 0.12 else 0.15                  # blink now and then
        for side in (-1, 1):
            z = side * 6.0 + ez
            if face == "closed":
                self._put("cyl", on(ey - 1, z) @ Rx(math.pi / 2) @ T(0, -2.8, 0) @ S(0.9, 5.6, 0.9), glow, glow=0.9, line=0)
            elif face == "happy":                               # ^ ^
                for k in (-1, 1):
                    self._put("cyl", on(ey, z + k * 1.3) @ Rx(-k * 0.85) @ T(0, -0.3, 0) @ S(0.9, 3.4, 0.9), glow, glow=0.95, line=0)
            elif face == "annoyed":                             # flat, slanted
                self._put("cyl", on(ey, z) @ Rx(math.pi / 2 + side * 0.35) @ T(0, -2.8, 0) @ S(1.1, 5.6, 1.1), glow, glow=0.95, line=0)
            else:
                big = 1.25 if face == "wide" else 1.0
                self._put("sphere", on(ey, z) @ S(1.2, 4.2 * big * bl, 2.6 * big), glow, glow=0.95, line=0)
        if m > 0.08 or face == "wide":                          # mouth: a little light that opens
            o = max(m, 0.3 if face == "wide" else 0)
            self._put("sphere", on(-7.5, ez * 0.5) @ S(0.9, 0.9 + 2.4 * o, 3.0), glow, glow=0.9, line=0)
        elif face != "closed":
            curve = 0.0 if face == "annoyed" else 1.0
            pts = [(-7.0 - curve * 1.4 * (1 - (k / 2) ** 2), k * 1.8 + ez * 0.5) for k in (-2, -1, 0, 1, 2)]
            for (y0, z0), (y1, z1) in zip(pts, pts[1:]):
                a, b = on(y0, z0), on(y1, z1)
                self._put("cyl", H @ segment(_local(H, a), _local(H, b), 0.6), glow, glow=0.9, line=0)
        self._put("sphere", H @ T(R * 0.45, R * 0.55, -R * 0.35) @ S(3.2, 2.0, 3.6), (1, 1, 1), glow=0.85, line=0)   # glass shine
        # the halo (his "hat": tips, lifts and spins with the hat moves)
        Hh = H @ T(0, R + 7 + p["hat_lift"], 0) @ Rz(-(p["hat"] * 1.4 - 0.18)) @ Ry(t * 1.5)
        self._put("torus", Hh @ S(13.5, 13.5, 13.5), HALO, gloss=0.6, glow=0.35)
        for k in range(3):                                      # three little lights riding round it
            a = t * 2.2 + k * 2 * math.pi / 3
            self.ball(Hh, (13.5 * math.cos(a), 0, 13.5 * math.sin(a)), 1.6, glow, glow=0.9, line=0)


def _local(H, F):
    """The origin of frame F, in H's local coordinates."""
    return tuple((np.linalg.inv(H) @ F[:, 3])[:3])
