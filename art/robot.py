"""ROBOTIS's grey STL meshes -> small coloured GLBs with baked ambient occlusion.

nice -n 10 blender -b --factory-startup -P art/robot.py -- <folder with the 11 .stl> public/robot-model/meshes

STL has no colour, but every mesh falls apart into its real parts (plates, boards, servos, screws),
so a part's place and size say what it is. Colour is stored linear in COLOR_0.rgb; COLOR_0.a holds
roughness, which src/web/robot.ts reads. Positions stay in the STL's millimetres: the URDF scales them.
"""
import bpy, bmesh, json, math, os, struct, sys
import numpy as np
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

SRC, OUT = sys.argv[-2:]

def paint(hex_, rough):
    c = [int(hex_[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c] + [rough]

# the pack's #F2B134, so the robot is the loudest thing in the room
MARIGOLD = paint("#F2B134", 0.42)
GRAPHITE = paint("#3A4149", 0.62)
PLATE = paint("#515A66", 0.66)
SERVO = paint("#23272C", 0.5)
BLACK = paint("#17191C", 0.38)
TYRE = paint("#1E2023", 0.92)
RUBBER = paint("#2B2E32", 0.95)
STEEL = paint("#B9C0C7", 0.3)
BRASS = paint("#C9A24A", 0.32)
PCB_GREEN = paint("#1F7A4D", 0.5)
PCB_BLUE = paint("#1F5FA8", 0.5)
WHITE = paint("#E8ECEF", 0.5)

# How each mesh sits on the robot, in mm from base_link, for occlusion between meshes (from the URDF).
BODY = {"base": (-64, 0, 0), "ladar": (-24, 0, 122), "left_tire": (0, 144, 23), "right_tire": (0, -144, 23), "link1": (-92, 0, 91)}

def base(n, lo, hi):
    """-> (paint, triangle budget)"""
    sx, sy, sz = (hi[i] - lo[i] for i in range(3))
    if n > 22000: return "pi", 1500
    if sx > 260: return PLATE, plate
    if 11 < lo[0] < 12 and sx > 100: return "opencr", 420
    if lo[0] > 108 and sz > 20 and sx < 33 and sy > 24: return BLACK, 260          # camera
    if lo[0] > 130 and sz > 20: return WHITE, 160                                  # its face plate
    if n == 1220: return SERVO, 320                                               # wheel motors
    if n == 1878: return STEEL, 160                                               # casters
    if n in (2424, 3275, 1176, 832, 744): return BLACK, hull
    if n == 386: return PLATE, 80                                                 # brackets
    if n == 1156: return GRAPHITE, 240
    if sz > 18 and sx < 14: return BRASS, 36                                      # standoffs between the plates
    if sx < 14 and sy < 14: return STEEL, 26 if hi[2] > 91 else 0                  # screws; only the top plate's are ever seen
    return GRAPHITE, 120

def ladar(n, lo, hi):
    if n > 10000: return BLACK, 3000
    return (SERVO, 100) if n > 100 else (STEEL, 24)

def tyre(n, lo, hi):
    return (TYRE, tyre_ring) if hi[0] > 32 else (MARIGOLD, 2600)                        # rubber, then the rim

def arm(servo_at):
    def rule(n, lo, hi):
        if n == 1382: return STEEL, 520                                           # servo horns
        if n == 188 or n < 20: return STEEL, 28
        if servo_at(lo, hi): return SERVO, 1200
        return MARIGOLD, 1400
    return rule

def palm(n, lo, hi):
    return (RUBBER, 44) if n == 44 else (MARIGOLD, 900)

RULES = {
    "base": base, "ladar": ladar, "left_tire": tyre, "right_tire": tyre,
    "link1": lambda n, lo, hi: (SERVO, 1500),
    "link2": arm(lambda lo, hi: hi[2] > 60),
    "link3": arm(lambda lo, hi: lo[2] > 100),
    "link4": arm(lambda lo, hi: lo[0] > 80),
    "link5": arm(lambda lo, hi: lo[0] > 27 and hi[1] < 20),
    "gripper_left_palm": palm, "gripper_right_palm": palm,
}

def plate(mesh):
    """The plates hide thousands of triangles of threads inside 9 mm. Keep the top sheet, rebuild the slab."""
    bm = bmesh.new(); bm.from_mesh(mesh)
    top = max(v.co.z for v in bm.verts)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z < 0.99 or f.calc_center_median().z < top - 0.2], context="FACES")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    rim, used = {e for e in bm.edges if e.is_boundary}, set()
    for e0 in rim:                                                                 # close the screw holes
        if e0 in used: continue
        ring, todo = [], [e0]
        while todo:
            e = todo.pop()
            if e in used: continue
            used.add(e); ring.append(e)
            todo += [x for v in e.verts for x in v.link_edges if x in rim and x not in used]
        xs = [v.co.x for e in ring for v in e.verts]
        if max(xs) - min(xs) < 12: bmesh.ops.contextual_create(bm, geom=ring)
    for v in bm.verts: v.co.z = top
    for f in bm.faces:
        f.normal_update()
        if f.normal.z < 0: f.normal_flip()
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(5), verts=bm.verts, edges=bm.edges)
    bmesh.ops.dissolve_degenerate(bm, dist=0.9, edges=bm.edges)
    for axis in ((1, 0, 0), (0, 1, 0)):                                            # occlusion needs points to live on
        for at in range(-120, 121, 20):
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=Vector(axis) * at, plane_no=axis)
    under = bmesh.ops.extrude_face_region(bm, geom=bm.faces[:])
    for v in under["geom"]:
        if isinstance(v, bmesh.types.BMVert): v.co.z = top - 9
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    low = [e for e in bm.edges if max(v.co.z for v in e.verts) < top - 8 and e.calc_face_angle(0) < 0.1]
    bmesh.ops.dissolve_edges(bm, edges=low, use_verts=False)
    if top > 90:                                                                   # only this rim catches light
        edge = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > 1.2 and min(v.co.z for v in e.verts) > top - 1]
        bmesh.ops.bevel(bm, geom=edge, offset=0.7, segments=1, affect="EDGES", clamp_overlap=True)
    return bm

def tyre_ring(mesh):
    """The tread does not survive reduction: turn the tyre's own profile and cut plain grooves."""
    bm = bmesh.new()
    prof = [(27.6, -9.0), (31.2, -9.0), (32.6, -7.2), (33.0, -5.4), (33.0, 5.4), (32.6, 7.2), (31.2, 9.0), (27.6, 9.0)]
    n, rings = 120, []
    for i in range(n):
        a = 2 * math.pi * i / n
        groove = 0.9 if i % 4 == 3 else 0
        rings.append([bm.verts.new(((r - (groove if r > 32 else 0)) * math.cos(a), y, (r - (groove if r > 32 else 0)) * math.sin(a))) for r, y in prof])
    for i in range(n):
        for k in range(len(prof)):
            j = (k + 1) % len(prof)
            bm.faces.new((rings[i][k], rings[i][j], rings[(i + 1) % n][j], rings[(i + 1) % n][k]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm

def hull(mesh):
    """Small boxes with engraved text: the text is most of the triangles and none of the shape."""
    bm = bmesh.new(); bm.from_mesh(mesh)
    out = bmesh.ops.convex_hull(bm, input=bm.verts)
    bmesh.ops.delete(bm, geom=[g for g in out["geom_interior"] + out["geom_unused"] if isinstance(g, bmesh.types.BMVert)], context="VERTS")
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f not in set(out["geom"])], context="FACES")
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(8), verts=bm.verts, edges=bm.edges)
    return bm

def load(name):
    """The mesh as bmeshes, one per real part, each with its paint, reduced to its budget."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.wm.stl_import(filepath=os.path.join(SRC, name + ".stl"))
    o = bpy.context.object
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.remove_doubles(threshold=0.01)
    bpy.ops.mesh.separate(type="LOOSE")
    bpy.ops.object.mode_set(mode="OBJECT")
    parts = []
    for p in list(bpy.context.scene.objects):
        co = np.empty(len(p.data.vertices) * 3)
        p.data.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        n = len(p.data.polygons)
        colour, budget = RULES[name](n, co.min(0), co.max(0))
        if budget == 0: continue
        if callable(budget):
            bm = budget(p.data)
            bmesh.ops.triangulate(bm, faces=bm.faces)
            bm.normal_update()
            parts.append((bm, colour)); continue
        # Flat faces first (free), then collapse what is still over budget.
        m = p.modifiers.new("flat", "DECIMATE"); m.decimate_type = "DISSOLVE"; m.angle_limit = math.radians(4)
        p.modifiers.new("tri", "TRIANGULATE")
        p.data = bpy.data.meshes.new_from_object(p.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        p.modifiers.clear()
        if len(p.data.polygons) > budget:
            m = p.modifiers.new("less", "DECIMATE"); m.ratio = budget / len(p.data.polygons)
            p.data = bpy.data.meshes.new_from_object(p.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        bm = bmesh.new(); bm.from_mesh(p.data)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.normal_update()
        parts.append((bm, colour))
    return parts

def shade(colour, co, no):
    """Boards are one part in the STL: the board by height, what is soldered on it by colour."""
    if colour == "pi":
        if co.z < 57: return PCB_GREEN
        return STEEL if co.x > -48 else BLACK if co.z < 62 else WHITE if (int(co.y) // 9) % 3 == 0 else STEEL
    if colour == "opencr":
        return PCB_BLUE if co.z < 56.5 else BLACK
    return colour

def corners(parts):
    """Split vertices where faces meet sharply: position, normal, paint per vertex, and the triangles."""
    P, N, C, I, seen = [], [], [], [], {}
    for k, (bm, colour) in enumerate(parts):
        for f in bm.faces:
            fc = shade(colour, f.calc_center_median(), f.normal)
            for v in f.verts:
                n = Vector((0, 0, 0))
                for g in v.link_faces:
                    if g is f or g.normal.dot(f.normal) > 0.78: n += g.normal * g.calc_area()
                n = n.normalized() if n.length > 1e-9 else f.normal
                key = (k, v.index, round(n.x * 7), round(n.y * 7), round(n.z * 7), id(fc))
                if key not in seen:
                    seen[key] = len(P); P.append(v.co.copy()); N.append(n.copy()); C.append(fc)
                I.append(seen[key])
    return P, N, C, I

def tree(sets):
    V, F = [], []
    for P, I, off in sets:
        b = len(V); V += [p + off for p in P]
        F += [(b + I[i], b + I[i + 1], b + I[i + 2]) for i in range(0, len(I), 3)]
    return BVHTree.FromPolygons(V, F)

RAYS = []
for i in range(56):                                                               # cosine-weighted
    r, a = math.sqrt((i + 0.5) / 56), i * 2.399963
    RAYS.append(Vector((r * math.cos(a), r * math.sin(a), math.sqrt(1 - r * r))))

def occlusion(bvh, p, n, reach):
    q = n.to_track_quat("Z", "Y")
    o, open_ = p + n * 0.25, 0.0
    for r in RAYS:
        hit = bvh.ray_cast(o, q @ r, reach)
        open_ += 1 if hit[0] is None else min(1, hit[3] / reach) ** 1.5 * 0.8
    return open_ / len(RAYS)

def write(name, P, N, C, I):
    P, N, C = np.array([tuple(p) for p in P]), np.array([tuple(n) for n in N]), np.array(C)
    s = np.abs(P).max() / 32767
    nv = len(P)
    vb = np.zeros(nv, dtype=[("p", "<i2", 3), ("_", "<i2"), ("n", "i1", 3), ("__", "i1"), ("c", "<u2", 4)])
    vb["p"] = np.round(P / s); vb["n"] = np.round(N * 127); vb["c"] = np.round(np.clip(C, 0, 1) * 65535)
    ib = np.array(I, dtype="<u2" if nv < 65536 else "<u4")
    blob = vb.tobytes() + ib.tobytes(); blob += b"\0" * (-len(blob) % 4)
    acc = lambda off, ct, typ, norm, **k: dict(bufferView=0, byteOffset=off, componentType=ct, count=nv, type=typ, normalized=norm, **k)
    g = {
        "asset": {"version": "2.0", "generator": "art/robot.py", "copyright": "ROBOTIS CO., LTD., Apache-2.0, simplified and coloured"},
        "extensionsUsed": ["KHR_mesh_quantization"], "extensionsRequired": ["KHR_mesh_quantization"],
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": name, "scale": [s] * 3}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "COLOR_0": 2}, "indices": 3}]}],
        "accessors": [
            acc(0, 5122, "VEC3", False, min=vb["p"].min(0).tolist(), max=vb["p"].max(0).tolist()),
            acc(8, 5120, "VEC3", True), acc(12, 5123, "VEC4", True),
            dict(bufferView=1, componentType=5123 if ib.itemsize == 2 else 5125, count=len(ib), type="SCALAR")],
        "bufferViews": [
            dict(buffer=0, byteOffset=0, byteLength=vb.nbytes, byteStride=vb.itemsize, target=34962),
            dict(buffer=0, byteOffset=vb.nbytes, byteLength=ib.nbytes, target=34963)],
        "buffers": [{"byteLength": len(blob)}],
    }
    j = json.dumps(g, separators=(",", ":")).encode(); j += b" " * (-len(j) % 4)
    with open(os.path.join(OUT, name + ".glb"), "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(j) + len(blob)))
        f.write(struct.pack("<I4s", len(j), b"JSON") + j + struct.pack("<I4s", len(blob), b"BIN\0") + blob)

os.makedirs(OUT, exist_ok=True)
meshes = {name: corners(load(name)) for name in RULES}
floor = ([Vector(p) for p in ((-900, -900, -10), (900, -900, -10), (900, 900, -10), (-900, 900, -10))], [0, 1, 2, 0, 2, 3], Vector((0, 0, 0)))
body = tree([(meshes[k][0], meshes[k][3], Vector(v)) for k, v in BODY.items()] + [floor])
total = 0
for name, (P, N, C, I) in meshes.items():
    off = Vector(BODY.get(name, (0, 0, 0)))
    bvh, reach = (body, 45) if name in BODY else (tree([(P, I, off)]), 30)
    lit = []
    for p, n, c in zip(P, N, C):
        a = 0.28 + 0.72 * occlusion(bvh, p + off, n, reach)
        # Upward faces catch the room's light; a little of it is baked so the plates separate from their undersides.
        a *= 0.92 + 0.12 * max(0, n.z)
        lit.append([x * a for x in c[:3]] + [c[3]])
    write(name, P, N, lit, I)
    total += len(I) // 3
    print("@", name, len(I) // 3, "tris", len(P), "verts")
print("@ total", total, "tris", sum(os.path.getsize(os.path.join(OUT, f)) for f in os.listdir(OUT) if f.endswith(".glb")) // 1024, "KB")
