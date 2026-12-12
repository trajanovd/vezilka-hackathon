"""Modelling and light-baking kit for the sandbox's environments. Runs inside Blender.

A world is a few Parts. Each Part is one mesh that becomes one draw call: its light is baked in Cycles to one
texture, and it ships without normals or materials. Units are metres, Z up, the frame of the simulator.
"""
import math
import os

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector


def linear(hex_color):
    c = [int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c]


def start(samples):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    for d in prefs.devices:
        d.use = d.type == "METAL"
    scene.cycles.device = "GPU"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.max_bounces = scene.cycles.diffuse_bounces = 6
    scene.cycles.sample_clamp_indirect = 4
    world = bpy.data.worlds.new("sky")
    world.use_nodes = True
    scene.world = world


def light(to_sun, sun, sun_color="#fff3dc", sky=1.0, sky_color="#eef4fb", softness_deg=1.6):
    bg = bpy.context.scene.world.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (*linear(sky_color), 1)
    bg.inputs[1].default_value = sky
    lamp = bpy.data.lights.new("sun", "SUN")
    lamp.energy, lamp.angle, lamp.color = sun, math.radians(softness_deg), linear(sun_color)
    ob = bpy.data.objects.new("sun", lamp)
    ob.rotation_euler = Vector(to_sun).to_track_quat("Z", "Y").to_euler()
    bpy.context.collection.objects.link(ob)


def paint(name, color=None, image=None, weight=1.0):
    """A matte surface. weight is its share of the baked texture: more for what is read, less for what is not."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out, bsdf = nt.nodes.new("ShaderNodeOutputMaterial"), nt.nodes.new("ShaderNodeBsdfDiffuse")
    nt.links.new(bsdf.outputs[0], out.inputs[0])
    if image:
        tex, uv = nt.nodes.new("ShaderNodeTexImage"), nt.nodes.new("ShaderNodeUVMap")
        tex.image, uv.uv_map = bpy.data.images.load(os.path.abspath(image)), "print"
        nt.links.new(uv.outputs[0], tex.inputs[0])
        nt.links.new(tex.outputs[0], bsdf.inputs[0])
    else:
        bsdf.inputs[0].default_value = (*linear(color), 1)
    target, uv = nt.nodes.new("ShaderNodeTexImage"), nt.nodes.new("ShaderNodeUVMap")
    target.name, uv.uv_map = "bake", "bake"
    nt.links.new(uv.outputs[0], target.inputs[0])
    nt.nodes.active = target
    m["weight"] = weight
    return m


class Part:
    def __init__(self, name):
        self.name, self.bm, self.mats = name, bmesh.new(), []
        self.uv = self.bm.loops.layers.uv.new("print")
        self.bm.loops.layers.uv.new("bake")
        self.at = Matrix()  # everything added next is placed by this

    def face(self, mat, points, smooth=False, uvs=None):
        if mat not in self.mats:
            self.mats.append(mat)
        f = self.bm.faces.new([p if isinstance(p, bmesh.types.BMVert) else self.bm.verts.new(self.at @ Vector(p)) for p in points])
        f.material_index, f.smooth = self.mats.index(mat), smooth
        for loop, uv in zip(f.loops, uvs or ()):
            loop[self.uv].uv = uv
        return f

    def picture(self, mat, a, b, c, d):
        """A print on a rectangle: lower left, lower right, upper right, upper left as the reader sees it."""
        self.face(mat, [a, b, c, d], uvs=[(0, 0), (1, 0), (1, 1), (0, 1)])

    def box(self, mat, x0, x1, y0, y1, z0, z1, skip="", taper=0.0):
        """skip names faces that are never seen: l r (x), f b (y), d u (z)."""
        t = taper
        v = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0 + t, y0 + t, z1), (x1 - t, y0 + t, z1), (x1 - t, y1 - t, z1), (x0 + t, y1 - t, z1)]
        for key, ids in (("d", (3, 2, 1, 0)), ("u", (4, 5, 6, 7)), ("f", (0, 1, 5, 4)), ("b", (2, 3, 7, 6)), ("l", (3, 0, 4, 7)), ("r", (1, 2, 6, 5))):
            if key not in skip:
                self.face(mat, [v[i] for i in ids])

    def rounded(self, mat, x0, x1, y0, y1, z0, z1, r, seg=3):
        """A soft box: cushions, bags, books with rounded spines."""
        tmp = bmesh.new()
        bmesh.ops.create_cube(tmp, size=1, matrix=Matrix.Translation(((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)) @ Matrix.Diagonal((x1 - x0, y1 - y0, z1 - z0, 1)))
        bmesh.ops.bevel(tmp, geom=tmp.edges[:], offset=r, segments=seg, profile=0.5, affect="EDGES")
        self._take(tmp, mat)

    def _take(self, tmp, mat, smooth=True):
        verts = {v: self.bm.verts.new(self.at @ v.co) for v in tmp.verts}
        for f in tmp.faces:
            self.face(mat, [verts[v] for v in f.verts], smooth)
        tmp.free()

    def skin(self, mat, rings, closed_ring=True, caps=True, smooth=True, uvs=False):
        """A surface through a list of equally long rings of points."""
        vs = [[self.bm.verts.new(self.at @ Vector(p)) for p in ring] for ring in rings]
        n = len(rings[0])
        for i in range(len(vs) - 1):
            for j in range(n if closed_ring else n - 1):
                k = (j + 1) % n
                t = [(j / n, i / (len(vs) - 1)), ((j + 1) / n, i / (len(vs) - 1)), ((j + 1) / n, (i + 1) / (len(vs) - 1)), (j / n, (i + 1) / (len(vs) - 1))]
                self.face(mat, [vs[i][j], vs[i][k], vs[i + 1][k], vs[i + 1][j]], smooth, t if uvs else None)
        if caps and closed_ring:
            self.face(mat, vs[0][::-1])
            self.face(mat, vs[-1])

    def lathe(self, mat, center, profile, seg=20, axis="z", smooth=True, uvs=False):
        """profile: (radius, height) pairs from bottom to top."""
        turn = {"z": Matrix(), "y": Matrix.Rotation(math.pi / 2, 4, "X"), "x": Matrix.Rotation(math.pi / 2, 4, "Y")}[axis]
        m = Matrix.Translation(center) @ turn
        self.skin(mat, [[m @ Vector((max(r, 1e-4) * math.cos(a), max(r, 1e-4) * math.sin(a), z)) for a in (2 * math.pi * k / seg for k in range(seg))] for r, z in profile], smooth=smooth, uvs=uvs)

    def tube(self, mat, points, r, seg=8, bend=0.0, closed=False):
        """A bent rod. r may be a number or one radius per point."""
        pts = [Vector(p) for p in points]
        radii = list(r) if isinstance(r, (list, tuple)) else [r] * len(pts)
        if bend:
            out, rr = ([] if closed else [pts[0]]), ([] if closed else [radii[0]])
            for i in range(0 if closed else 1, len(pts) if closed else len(pts) - 1):
                p, a, b = pts[i], pts[i - 1], pts[(i + 1) % len(pts)]
                s, e = p + (a - p).normalized() * bend, p + (b - p).normalized() * bend
                for t in (0, 0.33, 0.67, 1):
                    out.append(s.lerp(p, t).lerp(p.lerp(e, t), t))
                    rr.append(radii[i])
            if not closed:
                out.append(pts[-1])
                rr.append(radii[-1])
            pts, radii = out, rr
        rings, side = [], None
        for i, p in enumerate(pts):
            if closed:
                d = (pts[(i + 1) % len(pts)] - pts[i - 1]).normalized()
            else:
                d = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
            side = (side - d * side.dot(d)).normalized() if side else d.orthogonal().normalized()
            up = d.cross(side)
            rings.append([p + (side * math.cos(a) + up * math.sin(a)) * radii[i] for a in (2 * math.pi * k / seg for k in range(seg))])
        if closed:
            rings.append(rings[0])
        self.skin(mat, rings, caps=not closed)

    def plate(self, mat, outline, axis, at, thick, holes=()):
        """A flat shape cut from board, drawn in 2D and stood on an axis: 'y' maps (u, v) to (x, z)."""
        def lift(p, w):
            return (p[0], w, p[1]) if axis == "y" else (w, p[0], p[1]) if axis == "x" else (p[0], p[1], w)
        tmp = bmesh.new()
        edges = []
        for ring in (outline, *holes):
            vs = [tmp.verts.new(lift(p, at)) for p in ring]
            edges += [tmp.edges.new((vs[i - 1], vs[i])) for i in range(len(vs))]
        got = bmesh.ops.triangle_fill(tmp, use_beauty=True, edges=edges)
        faces = [g for g in got["geom"] if isinstance(g, bmesh.types.BMFace)]
        ext = bmesh.ops.extrude_face_region(tmp, geom=faces, use_keep_orig=True)
        step = Vector(lift((0, 0), thick)) - Vector(lift((0, 0), 0))
        bmesh.ops.translate(tmp, vec=step, verts=[g for g in ext["geom"] if isinstance(g, bmesh.types.BMVert)])
        bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces[:])
        self._take(tmp, mat, smooth=False)

    def blade(self, mat, base, heading, lean, length, width, droop, steps=5):
        """One leaf: rises at lean from vertical toward heading, then droops."""
        p, rings, tilt = Vector(base), [], lean
        out = Vector((math.cos(heading), math.sin(heading), 0))
        side = Vector((-out.y, out.x, 0))
        for i in range(steps + 1):
            t = i / steps
            w = width * (0.55 + 0.9 * t - 1.45 * t ** 3) if t < 1 else width * 0.02
            rings.append([p - side * w / 2, p + (out * -math.cos(tilt) + Vector((0, 0, math.sin(tilt)))) * -w * 0.12, p + side * w / 2])
            p = p + (out * math.sin(tilt) + Vector((0, 0, math.cos(tilt)))) * length / steps
            tilt += droop / steps
        self.skin(mat, rings, closed_ring=False)
        self.skin(mat, [r[::-1] for r in rings], closed_ring=False)

    def build(self):
        me = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(me)
        self.bm.free()
        for m in self.mats:
            me.materials.append(m)
        self.ob = bpy.data.objects.new(self.name, me)
        bpy.context.collection.objects.link(self.ob)
        return self.ob


def only(ob):
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob


def unwrap(ob, margin=0.0025):
    only(ob)
    ob.data.uv_layers["bake"].active = True
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode="OBJECT")
    uv = ob.data.uv_layers["bake"].data
    for poly in ob.data.polygons:
        w = ob.data.materials[poly.material_index]["weight"]
        for i in poly.loop_indices:
            uv[i].uv = uv[i].uv * w
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, margin=margin, shape_method="AABB")
    bpy.ops.object.mode_set(mode="OBJECT")


def uvs(ob, put=None):
    """Reads or restores the unwrap. Packing differs from run to run, so light is only valid with the unwrap it was baked on."""
    data = ob.data.uv_layers["bake"].data
    if put is not None:
        assert len(put) == len(data) * 2, f"{ob.name} changed: bake it again"
        data.foreach_set("uv", put)
        return put
    out = np.empty(len(data) * 2, np.float32)
    data.foreach_get("uv", out)
    return out


def bake(ob, width, height, color=True):
    """Returns the light on ob as linear float pixels, rows from the bottom. color=False leaves the paint out."""
    img = bpy.data.images.new("bake-" + ob.name, width, height, float_buffer=True, is_data=True)
    for m in ob.data.materials:
        m.node_tree.nodes["bake"].image = img
        m.node_tree.nodes.active = m.node_tree.nodes["bake"]
    only(ob)
    ob.data.uv_layers["bake"].active = True
    passes = {"DIRECT", "INDIRECT"} | ({"COLOR"} if color else set())
    bpy.ops.object.bake(type="DIFFUSE", pass_filter=passes, margin=6, use_clear=True)
    px = np.empty(width * height * 4, np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(height, width, 4)[..., :3]


def grade(px, exposure, shoulder=0.72, saturation=1.0):
    """Linear light to display: a straight line that bends softly above shoulder, so white paint keeps its shape in the sun."""
    x = px * exposure
    grey = (x @ np.array([0.2126, 0.7152, 0.0722], np.float32))[..., None]
    x = np.maximum(grey + (x - grey) * saturation, 0)
    room = 1 - shoulder
    x = np.where(x > shoulder, shoulder + room * (1 - np.exp(-(x - shoulder) / room)), x)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(np.maximum(x, 1e-6), 1 / 2.4) - 0.055)


def save(px, path, quality):
    """px: display values, rows from the bottom."""
    h, w = px.shape[:2]
    img = bpy.data.images.new("out", w, h)
    img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(np.concatenate([px, np.ones((h, w, 1), px.dtype)], 2).astype(np.float32).ravel())
    img.filepath_raw, img.file_format = path, "WEBP"
    img.save(quality=quality)
    bpy.data.images.remove(img)


def export(obs, path):
    for ob in obs:
        ob.data.materials.clear()
        if "print" in ob.data.uv_layers:
            ob.data.uv_layers.remove(ob.data.uv_layers["print"])
    bpy.ops.object.select_all(action="DESELECT")
    for ob in obs:
        ob.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, use_selection=True, export_yup=False, export_normals=False, export_materials="NONE", export_animations=False)
