"""The classroom: a Macedonian primary school as an architect's section model.

1. Prints: copy art/classroom-prints.html to a folder as index.html with four fonts beside it (caveat and rubik,
   cyrillic and latin .woff2), open it and save every [data-print] as <name>.png in that folder.
2. Bake:   nice -n 10 blender -b --factory-startup -P art/classroom.py -- <prints folder> <work folder> [samples] [part ...]
   Light goes to the work folder as .npy; naming parts bakes only those.
3. Grade:  the same command with samples 0 only re-colours the last bake and writes public/env/classroom.

What must hold: nothing solid stands on the drivable floor (the geofence is 0.25 to 3.75 by 0.25 to 2.75) except what
worlds/classroom.yaml lists as an obstacle. The teacher's desk stands inside the no-go zone and is the reason for it.
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
from mathutils import Matrix, Vector
from lib import Part, bake, bpy, export, grade, light, only, paint, save, start, unwrap, uvs

prints, work, *rest = sys.argv[sys.argv.index("--") + 1:]
samples = int(rest[0]) if rest else 64
wanted = rest[1:]
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "env", "classroom")
os.makedirs(out, exist_ok=True)
os.makedirs(work, exist_ok=True)

X, Y, H, T = 4.0, 3.0, 2.4, 0.16  # T is WALL in src/web/env/room.ts
TO_SUN = (-0.80, 0.28, 0.55)      # and this is SUN in src/web/env/classroom.ts
rnd = random.Random(4)
start(max(samples, 1))
light(TO_SUN, sun=2.3, sun_color="#fff6e6", sky=1.0)

pic = lambda n, w=2.0: paint(n, image=f"{prints}/{n}.png", weight=w)
chalk, celadon, band = paint("chalk", "#eef0ee"), paint("celadon", "#b0c4ba"), paint("band", "#6d8b80")
skirting, card = paint("skirting", "#98ada4"), paint("card", "#dfe3e6", weight=0.3)
shade = paint("shade", "#aab4bd", weight=0.3)  # the one outside the sun falls on
white, steel, alu = paint("white", "#e9ebe8"), paint("steel", "#8e979f"), paint("alu", "#c3c9cd", weight=1.3)
oak, beech, dark = paint("oak", "#c6b592"), paint("beech", "#d6c8a8"), paint("dark", "#39444f")
iron, pot, potblue, soil = paint("iron", "#dde0dc", weight=0.8), paint("pot", "#e4e6e3"), paint("potblue", "#7c97ac"), paint("soil", "#5b5048")
leaf, leaf2, leaf3 = paint("leaf", "#6f9472", weight=0.7), paint("leaf2", "#587f65", weight=0.7), paint("leaf3", "#93b08a", weight=0.7)
cloth, cloth2, bag, bag2 = paint("cloth", "#7189a3"), paint("cloth2", "#54708d"), paint("bag", "#4f7a78"), paint("bag2", "#86a5a0")
paper, sponge, terrazzo = paint("paper", "#f1f3f2"), paint("sponge", "#c9bd8f"), paint("terrazzo", "#d3d7d6")
spines = [paint(f"book{i}", c) for i, c in enumerate(("#5d7a92", "#8ba39a", "#c2bda8", "#6c7f6e", "#9a8fa6", "#45586b", "#b7a982", "#a9bac4"))]

LEVELS = [(0, 1.30, celadon), (1.30, 1.325, band), (1.325, H, chalk)]


# ---------------------------------------------------------------- north: the blackboard wall
n = Part("n")
for z0, z1, m in LEVELS:
    n.face(m, [(0, Y, z0), (X, Y, z0), (X, Y, z1), (0, Y, z1)])
n.box(card, -T, X + T, Y, Y + T, 0, H, skip="fdu")
n.box(skirting, 0, X, Y - 0.014, Y, 0, 0.08, skip="bdlr")

bx0, bx1, bz0, bz1 = 1.04, 2.96, 0.88, 1.931
n.picture(pic("board", 2.3), (bx0, Y - 0.022, bz0), (bx1, Y - 0.022, bz0), (bx1, Y - 0.022, bz1), (bx0, Y - 0.022, bz1))
for a, b, c, d in ((bx0 - 0.028, bx1 + 0.028, bz1, bz1 + 0.028), (bx0 - 0.028, bx1 + 0.028, bz0 - 0.028, bz0), (bx0 - 0.028, bx0, bz0, bz1), (bx1, bx1 + 0.028, bz0, bz1)):
    n.box(alu, a, b, Y - 0.032, Y, c, d, skip="b")
n.box(alu, bx0 - 0.028, bx1 + 0.028, Y - 0.095, Y - 0.032, bz0 - 0.034, bz0 - 0.028)
n.box(alu, bx0 - 0.028, bx1 + 0.028, Y - 0.099, Y - 0.095, bz0 - 0.034, bz0 - 0.012)
chalks = [paper, paper, paint("chalkblue", "#a9c3d6"), paper, paint("chalkgreen", "#b3cdb4")]
for i, m in enumerate(chalks):
    x = 1.62 + i * 0.085 + rnd.random() * 0.03
    n.tube(m, [(x, Y - 0.066, bz0 - 0.021), (x + 0.05 + rnd.random() * 0.02, Y - 0.062 - rnd.random() * 0.012, bz0 - 0.021)], 0.0062)
n.box(oak, 2.42, 2.55, Y - 0.088, Y - 0.046, bz0 - 0.027, bz0 + 0.004)
n.box(dark, 2.42, 2.55, Y - 0.088, Y - 0.046, bz0 - 0.028, bz0 - 0.012)
# The sponge hangs from the rail on its string, as it does in every classroom.
n.tube(paper, [(2.86, Y - 0.1, bz0 - 0.02), (2.862, Y - 0.102, 0.66)], 0.0022, seg=5)
n.rounded(sponge, 2.815, 2.91, Y - 0.125, Y - 0.075, 0.59, 0.665, 0.014)

n.box(oak, 0.905, 3.095, Y - 0.008, Y, 2.035, 2.175, skip="b")
n.picture(pic("frieze", 2.2), (0.915, Y - 0.009, 2.045), (3.085, Y - 0.009, 2.045), (3.085, Y - 0.009, 2.165), (0.915, Y - 0.009, 2.165))

n.lathe(dark, (3.52, Y, 2.1), [(0.150, 0), (0.150, 0.035), (0.146, 0.04), (0.138, 0.04), (0.136, 0.03)], seg=40, axis="y")
face = [(3.52 + 0.1365 * math.cos(a), Y - 0.031, 2.1 + 0.1365 * math.sin(a)) for a in (2 * math.pi * k / 40 for k in range(40))]
n.face(pic("clock", 1.8), face, uvs=[(0.5 + (p[0] - 3.52) / 0.28, 0.5 + (p[2] - 2.1) / 0.28) for p in face])

# The pull-down map: cloth between two rods, a cord over a nail.
mx0, mx1, mz0, mz1 = 0.10, 0.90, 1.12, 1.806
n.picture(pic("map", 2.3), (mx0, Y - 0.018, mz0), (mx1, Y - 0.018, mz0), (mx1, Y - 0.018, mz1), (mx0, Y - 0.018, mz1))
for z in (mz0, mz1):
    n.tube(oak, [(mx0 - 0.035, Y - 0.018, z), (mx1 + 0.035, Y - 0.018, z)], 0.0125, seg=10)
    for x in (mx0 - 0.035, mx1 + 0.035):
        n.lathe(dark, (x, Y - 0.018, z), [(0.001, -0.016), (0.016, -0.008), (0.016, 0.008), (0.001, 0.016)], seg=10, axis="x")
n.tube(dark, [(mx0 + 0.02, Y - 0.018, mz1 + 0.01), (0.5, Y - 0.012, 1.93), (mx1 - 0.02, Y - 0.018, mz1 + 0.01)], 0.0022, seg=5)
n.lathe(steel, (0.5, Y, 1.93), [(0.004, 0), (0.004, 0.02), (0.009, 0.022), (0.001, 0.026)], seg=10, axis="y")

# The teacher's drawing instruments for the board: the same tools the sketch on the floor is drawn with.
tri = [(3.16, 1.47), (3.52, 1.47), (3.16, 1.86)]
hole = [(3.215, 1.525), (3.395, 1.525), (3.215, 1.72)]
n.plate(beech, tri, "y", Y - 0.024, 0.01, holes=[hole])
n.lathe(steel, (3.185, Y, 1.80), [(0.004, 0), (0.004, 0.03), (0.008, 0.032), (0.001, 0.036)], seg=8, axis="y")
arc = [(3.72 + 0.17 * math.cos(math.pi * k / 24), 1.50 + 0.17 * math.sin(math.pi * k / 24)) for k in range(25)]
inner = [(3.72 + 0.105 * math.cos(math.pi * k / 20), 1.53 + 0.105 * math.sin(math.pi * k / 20)) for k in range(21)]
n.plate(beech, arc, "y", Y - 0.024, 0.01, holes=[inner])
apex = (3.72, 1.95)
for s in (-1, 1):
    n.tube(beech, [(apex[0] + s * 0.006, Y - 0.02, apex[1] - 0.02), (apex[0] + s * 0.095, Y - 0.02, apex[1] - 0.245)], [0.012, 0.007], seg=8)
n.lathe(steel, (apex[0], Y - 0.004, apex[1] - 0.012), [(0.018, 0), (0.018, 0.03), (0.012, 0.034), (0.001, 0.034)], seg=14, axis="y")
n.tube(beech, [(apex[0], Y - 0.02, apex[1]), (apex[0], Y - 0.02, apex[1] + 0.04)], 0.007)

# Coat hooks at a child's height.
hz = 1.13
n.box(oak, 3.12, 3.92, Y - 0.018, Y, hz - 0.035, hz + 0.035, skip="b")
hooks = [3.2 + i * 0.16 for i in range(5)]
for x in hooks:
    n.tube(steel, [(x, Y - 0.018, hz + 0.012), (x, Y - 0.062, hz + 0.004), (x, Y - 0.07, hz + 0.03)], 0.0045, seg=6, bend=0.008)
    n.tube(steel, [(x, Y - 0.018, hz - 0.008), (x, Y - 0.048, hz - 0.022), (x, Y - 0.054, hz - 0.004)], 0.0045, seg=6, bend=0.006)
bxm = hooks[1]
n.tube(bag2, [(bxm - 0.02, Y - 0.06, hz - 0.055), (bxm, Y - 0.052, hz + 0.004), (bxm + 0.02, Y - 0.06, hz - 0.055)], 0.005, seg=6)
n.rounded(bag, bxm - 0.125, bxm + 0.125, Y - 0.135, Y - 0.012, hz - 0.385, hz - 0.045, 0.042, seg=4)
n.rounded(bag2, bxm - 0.092, bxm + 0.092, Y - 0.168, Y - 0.12, hz - 0.36, hz - 0.2, 0.02, seg=3)
n.box(paper, bxm - 0.03, bxm + 0.03, Y - 0.1695, Y - 0.168, hz - 0.275, hz - 0.255, skip="b")
n.tube(bag2, [(bxm - 0.1, Y - 0.138, hz - 0.14), (bxm + 0.1, Y - 0.138, hz - 0.14)], 0.004, seg=6)
jx = hooks[3] + 0.03
body = [(0.028, 0.02, -0.012), (0.05, 0.03, -0.035), (0.098, 0.036, -0.065), (0.122, 0.042, -0.11), (0.118, 0.046, -0.2), (0.126, 0.05, -0.32), (0.132, 0.052, -0.43), (0.128, 0.048, -0.435)]
n.skin(cloth, [[(jx + a * math.cos(t) * (1 + 0.03 * math.sin(5 * t + z * 20)), Y - 0.06 + b * math.sin(t), hz + z) for t in (2 * math.pi * k / 28 for k in range(28))] for a, b, z in body][::-1])
n.tube(cloth2, [(jx + 0.03 * math.cos(t), Y - 0.062 + 0.022 * math.sin(t), hz - 0.006) for t in (2 * math.pi * k / 12 for k in range(12))], 0.011, seg=6, closed=True)
n.tube(white, [(jx, Y - 0.094, hz - 0.04), (jx, Y - 0.107, hz - 0.12), (jx, Y - 0.114, hz - 0.43)], 0.0022, seg=5)
for s in (-1, 1):
    n.tube(cloth, [(jx + s * 0.088, Y - 0.06, hz - 0.075), (jx + s * 0.135, Y - 0.062, hz - 0.14), (jx + s * 0.155, Y - 0.066, hz - 0.26), (jx + s * 0.158, Y - 0.072, hz - 0.36)], [0.03, 0.036, 0.032, 0.029], seg=10)
    n.tube(cloth2, [(jx + s * 0.158, Y - 0.072, hz - 0.355), (jx + s * 0.158, Y - 0.073, hz - 0.385)], 0.0305, seg=10)
    n.box(cloth2, jx + s * 0.07 - 0.034, jx + s * 0.07 + 0.034, Y - 0.116, Y - 0.1, hz - 0.36, hz - 0.35)

# ---------------------------------------------------------------- west: the windows
w = Part("w")
glass = Part("glass")
pane = paint("pane", "#ffffff")
SILL, TOP = 0.88, 2.22
opens = [(c - 0.37, c + 0.37) for c in (0.55, 1.5, 2.45)]
ys = sorted({0.0, Y, *[v for o in opens for v in o]})
zs = [0, SILL, 1.30, 1.325, TOP, H]
for y0, y1 in zip(ys, ys[1:]):
    for z0, z1 in zip(zs, zs[1:]):
        if (y0, y1) in opens and SILL <= z0 < TOP:
            continue
        m = next(m for a, b, m in LEVELS if a <= z0 < b)
        w.face(m, [(0, y1, z0), (0, y0, z0), (0, y0, z1), (0, y1, z1)][::-1])
        w.face(shade, [(-T, y0, z0), (-T, y1, z0), (-T, y1, z1), (-T, y0, z1)][::-1])
w.box(skirting, 0, 0.014, 0, Y, 0, 0.08, skip="ldfb")
for y0, y1 in opens:
    c = (y0 + y1) / 2
    w.face(chalk, [(-T, y0, SILL), (-T, y0, TOP), (0, y0, TOP), (0, y0, SILL)])
    w.face(chalk, [(0, y1, SILL), (0, y1, TOP), (-T, y1, TOP), (-T, y1, SILL)])
    w.face(chalk, [(-T, y0, TOP), (-T, y1, TOP), (0, y1, TOP), (0, y0, TOP)])
    w.box(terrazzo, -0.07, 0.13, y0 - 0.035, y1 + 0.035, SILL - 0.028, SILL)
    w.box(card, -T - 0.03, -0.11, y0 - 0.01, y1 + 0.01, SILL - 0.02, SILL + 0.004)
    f0, f1 = -0.115, -0.068
    for a, b, p, q in ((y0, y0 + 0.042, SILL, TOP), (y1 - 0.042, y1, SILL, TOP), (y0, y1, SILL, SILL + 0.045), (y0, y1, TOP - 0.042, TOP), (c - 0.026, c + 0.026, SILL, TOP), (y0, y1, 1.80, 1.85)):
        w.box(white, f0, f1, a, b, p, q)
    for a, b in ((y0 + 0.042, c - 0.026), (c + 0.026, y1 - 0.042)):
        for p, q in ((SILL + 0.045, 1.80), (1.85, TOP - 0.042)):
            for e in ((a, a + 0.026, p, q), (b - 0.026, b, p, q), (a, b, p, p + 0.026), (a, b, q - 0.026, q)):
                w.box(white, f0 + 0.008, f1 + 0.008, *e)
            glass.face(pane, [(-0.088, b, p), (-0.088, a, p), (-0.088, a, q), (-0.088, b, q)][::-1])
    w.box(steel, f1 + 0.008, f1 + 0.02, c - 0.008, c + 0.008, 1.27, 1.33)
    w.tube(steel, [(f1 + 0.02, c, 1.30), (f1 + 0.034, c, 1.30), (f1 + 0.034, c, 1.215)], 0.0052, seg=6, bend=0.008)

# Cast-iron radiators, one loop of pipe per rib.
for c in (0.55, 1.5):
    count, pitch = 11, 0.056
    for i in range(count):
        y = c + (i - (count - 1) / 2) * pitch
        w.tube(iron, [(0.048, y, 0.15), (0.048, y, 0.70), (0.116, y, 0.70), (0.116, y, 0.15)], 0.0205, seg=8, bend=0.03, closed=True)
        w.box(iron, 0.05, 0.114, y - 0.006, y + 0.006, 0.17, 0.68, skip="ud")
    reach = pitch * count / 2
    for z in (0.17, 0.68):
        w.tube(iron, [(0.082, c - reach - 0.01, z), (0.082, c + reach + 0.01, z)], 0.017, seg=8)
    for s in (-1, 1):
        w.box(iron, 0.0, 0.05, c + s * 0.2 - 0.008, c + s * 0.2 + 0.008, 0.2, 0.215)
    w.tube(white, [(0.082, c + reach + 0.01, 0.17), (0.082, c + reach + 0.07, 0.17), (0.0, c + reach + 0.07, 0.17)], 0.009, seg=8, bend=0.02)
    w.lathe(dark, (0.082, c + reach + 0.055, 0.175), [(0.012, 0), (0.017, 0.008), (0.017, 0.034), (0.012, 0.04)], seg=12)

def planter(y, m, size=1.0):
    w.lathe(m, (0.03, y, SILL), [(0.052 * size, 0), (0.068 * size, 0.105 * size), (0.074 * size, 0.105 * size), (0.074 * size, 0.125 * size), (0.066 * size, 0.125 * size), (0.064 * size, 0.105 * size)], seg=20)
    w.lathe(soil, (0.03, y, SILL + 0.104 * size), [(0.065 * size, 0), (0.02, 0.006)], seg=14)
    return SILL + 0.106 * size

z = planter(0.40, pot)
for i in range(13):  # mother-in-law's tongue
    a = i * 2.4
    w.blade(leaf2 if i % 3 else leaf, (0.03 + 0.03 * math.cos(a), 0.40 + 0.03 * math.sin(a), z), a, 0.06 + 0.16 * rnd.random(), rnd.uniform(0.24, 0.42), 0.036, rnd.uniform(-0.1, 0.12))
z = planter(1.36, potblue, 0.92)
for i in range(30):  # spider plant
    a = i * 2.39996
    w.blade((leaf3, leaf)[i % 2], (0.03, 1.36, z), a, 0.25 + 0.5 * rnd.random(), rnd.uniform(0.2, 0.32), 0.015, rnd.uniform(1.5, 2.3), steps=7)
z = planter(2.60, pot, 0.95)
for i in range(46):  # pelargonium, round leaves on short stems
    a, t = i * 2.39996, math.sqrt((i + 0.5) / 46)
    q = (0.03 + 0.11 * t * math.cos(a), 2.60 + 0.12 * t * math.sin(a), z + 0.2 - 0.11 * t * t + 0.02 * rnd.random())
    if i % 4 == 0:
        w.tube(leaf3, [(0.03, 2.60, z), (q[0] * 0.6 + 0.012, (q[1] - 2.6) * 0.6 + 2.6, z + 0.08), q], 0.003, seg=5)
    n_ = Matrix.Translation(q) @ Matrix.Rotation(a, 4, "Z") @ Matrix.Rotation(0.25 + 0.7 * t, 4, "Y")
    pts = [n_ @ Vector((0.034 * math.cos(b), 0.034 * math.sin(b), 0.006 * math.cos(2 * b))) for b in (2 * math.pi * k / 10 for k in range(10))]
    w.face((leaf, leaf2, leaf3)[i % 3], pts, smooth=True)
bloom = paint("bloom", "#d9a9b6")
for a in (0.4, 2.2, 4.1):
    top = (0.03 + 0.05 * math.cos(a), 2.60 + 0.06 * math.sin(a), z + 0.27)
    w.tube(leaf3, [(0.03, 2.60, z + 0.12), top], 0.0028, seg=5)
    for k in range(9):
        b = k * 2.4
        w.lathe(bloom, (top[0] + 0.015 * math.cos(b) * (k / 9), top[1] + 0.02 * math.sin(b), top[2] + 0.012 * math.cos(k)), [(0.002, -0.007), (0.011, 0), (0.002, 0.008)], seg=6)
# A pile of notebooks waiting to be handed back.
for i in range(6):
    w.box((spines[0], spines[1], spines[7])[i % 3], 0.0 + 0.004 * (i % 2), 0.11 + 0.004 * (i % 2), 0.66 + 0.003 * i, 0.82 + 0.002 * i, SILL + i * 0.008, SILL + i * 0.008 + 0.0072)

# ---------------------------------------------------------------- east: the door
e = Part("e")
for z0, z1, m in LEVELS:
    e.face(m, [(X, Y, z0), (X, 0, z0), (X, 0, z1), (X, Y, z1)])
e.box(card, X, X + T, 0, Y, 0, H, skip="lfbdu")
e.box(skirting, X - 0.014, X, 1.2, Y, 0, 0.08, skip="rd")
d0, d1, dt = 0.28, 1.12, 2.03
for a, b, p, q in ((d0 - 0.07, d0, 0, dt + 0.07), (d1, d1 + 0.07, 0, dt + 0.07), (d0, d1, dt, dt + 0.07)):
    e.box(white, X - 0.03, X, a, b, p, q, skip="r")
e.box(white, X - 0.014, X, d0 + 0.004, d1 - 0.004, 0.006, dt - 0.004, skip="r")
frost = paint("frost", "#c9d8dc")
for p, q, m in ((0.16, 0.86, paint("door", "#d3dbd6")), (1.06, 1.88, frost)):
    e.face(m, [(X - 0.0145, d1 - 0.12, p), (X - 0.0145, d0 + 0.12, p), (X - 0.0145, d0 + 0.12, q), (X - 0.0145, d1 - 0.12, q)])
    for a, b, g, h_ in ((d0 + 0.1, d0 + 0.12, p, q), (d1 - 0.12, d1 - 0.1, p, q), (d0 + 0.1, d1 - 0.1, p - 0.02, p), (d0 + 0.1, d1 - 0.1, q, q + 0.02)):
        e.box(white, X - 0.022, X - 0.014, a, b, g, h_, skip="r")
e.box(steel, X - 0.019, X - 0.014, d1 - 0.075, d1 - 0.035, 0.94, 1.12, skip="r")
e.tube(steel, [(X - 0.019, d1 - 0.055, 1.05), (X - 0.055, d1 - 0.055, 1.05), (X - 0.055, d1 - 0.17, 1.05)], 0.0075, seg=8, bend=0.012)
e.box(white, X - 0.011, X, 1.26, 1.34, 1.08, 1.16, skip="r")
e.box(card, X - 0.015, X - 0.011, 1.28, 1.32, 1.095, 1.145, skip="r")
cork = paint("cork", "#c4b491")
e.box(oak, X - 0.02, X, 1.46, 2.86, 1.40, 2.06, skip="r")
e.box(cork, X - 0.021, X - 0.02, 1.485, 2.835, 1.425, 2.035, skip="r")
for i, name in enumerate(("drawing1", "drawing3", "drawing2")):
    y, zc, t = 2.60 - i * 0.44, 1.73 + (0.02, -0.025, 0.015)[i], (0.03, -0.02, 0.025)[i]
    cs = [(y + u * math.cos(t) * 0.195 - v * math.sin(t) * 0.14, zc + u * -math.sin(t) * 0.195 + v * math.cos(t) * 0.14) for u, v in ((1, -1), (-1, -1), (-1, 1), (1, 1))]
    e.picture(pic(name, 1.8), *[(X - 0.023, a, b) for a, b in cs])
    e.lathe(cloth2, (X - 0.023, y, zc + 0.125), [(0.001, -0.012), (0.009, -0.008), (0.005, 0)], seg=10, axis="x")

# ---------------------------------------------------------------- south: mostly seen as a cut line
s = Part("s")
for z0, z1, m in LEVELS:
    s.face(m, [(X, 0, z0), (0, 0, z0), (0, 0, z1), (X, 0, z1)])
s.box(card, -T, X + T, -T, 0, 0, H, skip="bdu")
s.box(skirting, 0, X, 0, 0.014, 0, 0.08, skip="fdlr")
s.box(oak, 1.49, 2.51, 0, 0.014, 1.32, 2.06, skip="f")
s.picture(pic("measures", 2.0), (2.49, 0.015, 1.335), (1.51, 0.015, 1.335), (1.51, 0.015, 2.045), (2.49, 0.015, 2.045))

# ---------------------------------------------------------------- the teacher's desk, inside the no-go zone
k = Part("desk")
top, side, front = paint("ktop", "#cdbd9b", weight=1.2), paint("kside", "#b7a580"), paint("kfront", "#c2b08a")
kx0, kx1, ky0, ky1, kh = 1.54, 2.46, 2.40, 2.74, 0.75
k.box(top, kx0 - 0.02, kx1 + 0.02, ky0 - 0.02, ky1 + 0.01, kh - 0.026, kh)
k.box(front, kx0 + 0.02, kx1 - 0.02, ky0 + 0.02, ky0 + 0.036, 0.16, kh - 0.026)
for i in range(3):
    x0 = kx0 + 0.06 + i * 0.275
    for a, b, p, q in ((x0, x0 + 0.25, 0.2, 0.212), (x0, x0 + 0.25, 0.658, 0.67), (x0, x0 + 0.012, 0.212, 0.658), (x0 + 0.238, x0 + 0.25, 0.212, 0.658)):
        k.box(side, a, b, ky0 + 0.012, ky0 + 0.02, p, q, skip="b")
for x0, x1 in ((kx0, kx0 + 0.24), (kx1 - 0.24, kx1)):
    k.box(side, x0, x1, ky0 + 0.036, ky1 - 0.012, 0.1, kh - 0.026, skip="u")
    for i in range(3):
        z0 = 0.115 + i * 0.2
        k.box(front, x0 + 0.01, x1 - 0.01, ky1 - 0.012, ky1 - 0.004, z0, z0 + 0.19, skip="f")
        k.tube(steel, [((x0 + x1) / 2 - 0.035, ky1 - 0.004, z0 + 0.12), ((x0 + x1) / 2 - 0.035, ky1 + 0.012, z0 + 0.12), ((x0 + x1) / 2 + 0.035, ky1 + 0.012, z0 + 0.12), ((x0 + x1) / 2 + 0.035, ky1 - 0.004, z0 + 0.12)], 0.0035, seg=6, bend=0.005)
    for x in (x0 + 0.018, x1 - 0.018):
        for y in (ky0 + 0.055, ky1 - 0.03):
            k.lathe(dark, (x, y, 0), [(0.011, 0), (0.016, 0.1)], seg=10)
# on it: the class register, notebooks to mark, pencils, a green apple
k.at = Matrix.Translation((1.93, 2.56, kh)) @ Matrix.Rotation(0.12, 4, "Z")
k.box(spines[5], -0.11, 0.11, -0.085, 0.085, 0, 0.004)
k.box(paper, -0.105, 0.105, -0.08, 0.08, 0.004, 0.016)
k.box(spines[5], -0.11, 0.11, -0.085, 0.085, 0.016, 0.02)
k.box(paper, -0.05, 0.05, -0.01, 0.035, 0.02, 0.0204)
k.at = Matrix()
for i in range(7):
    k.at = Matrix.Translation((1.66, 2.57, kh + i * 0.007)) @ Matrix.Rotation(rnd.uniform(-0.09, 0.09), 4, "Z")
    k.box((spines[0], spines[7], spines[1])[i % 3], -0.075, 0.075, -0.1, 0.1, 0, 0.0065)
k.at = Matrix()
k.lathe(potblue, (2.33, 2.62, kh), [(0.032, 0), (0.035, 0.09), (0.032, 0.09), (0.03, 0.02)], seg=18)
for i, m in enumerate((oak, cloth2, leaf2, oak, dark)):
    a = i * 1.35
    k.tube(m, [(2.33 + 0.01 * math.cos(a), 2.62 + 0.01 * math.sin(a), kh + 0.015), (2.33 + 0.034 * math.cos(a), 2.62 + 0.034 * math.sin(a), kh + 0.145 + 0.015 * math.sin(i * 2))], 0.0036, seg=6)
k.lathe(leaf3, (2.2, 2.49, kh), [(0.004, 0.004), (0.02, 0.0), (0.035, 0.018), (0.036, 0.038), (0.026, 0.058), (0.01, 0.062), (0.002, 0.055)], seg=18)
k.tube(soil, [(2.2, 2.49, kh + 0.054), (2.206, 2.491, kh + 0.078)], 0.0018, seg=5)
# the chair, pushed in
for x in (1.86, 2.14):
    k.tube(dark, [(x, 2.66, 0), (x, 2.66, 0.43)], 0.01)
    k.tube(dark, [(x, 2.955, 0), (x, 2.93, 0.43), (x, 2.955, 0.84)], 0.01)
    k.tube(dark, [(x, 2.66, 0.2), (x, 2.94, 0.2)], 0.007)
k.rounded(beech, 1.845, 2.155, 2.645, 2.945, 0.43, 0.452, 0.008, seg=2)
k.rounded(beech, 1.85, 2.15, 2.935, 2.952, 0.64, 0.82, 0.007, seg=2)

# The low bookshelf under the map, at the wall line. It stands by itself, so it stays when the wall is cut down.
sx0, sx1, sy0, sh = 0.09, 0.97, 2.825, 0.66
for x in (sx0, (sx0 + sx1) / 2 - 0.009, sx1 - 0.018):
    k.box(beech, x, x + 0.018, sy0, Y, 0, sh, skip="b")
for z in (0.05, 0.345, sh):
    k.box(beech, sx0 - (0.012 if z == sh else 0), sx1 + (0.012 if z == sh else 0), sy0 - (0.01 if z == sh else 0), Y, z, z + 0.018, skip="b")
k.box(oak, sx0, sx1, sy0 + 0.012, sy0 + 0.02, 0, 0.05, skip="bud")
k.box(oak, sx0, sx1, Y - 0.006, Y - 0.002, 0.0, sh, skip="udlr")
for z in (0.068, 0.363):
    for a, b in ((sx0 + 0.02, (sx0 + sx1) / 2 - 0.012), ((sx0 + sx1) / 2 + 0.012, sx1 - 0.02)):
        x = a
        stop = b - rnd.choice((0.0, 0.05, 0.11))
        while x < stop - 0.012:
            wide, tall = rnd.uniform(0.012, 0.034), rnd.uniform(0.17, 0.245)
            k.box(rnd.choice(spines), x, min(x + wide, b), sy0 + rnd.uniform(0.012, 0.03), Y - 0.02, z, z + tall, skip="bd")
            x += wide + 0.0012
gx, gy, gz = 0.27, 2.905, sh + 0.018
k.lathe(oak, (gx, gy, gz), [(0.062, 0), (0.062, 0.01), (0.05, 0.018), (0.012, 0.024), (0.009, 0.05)], seg=24)
tilt = math.radians(23)
k.tube(steel, [(gx + 0.098 * math.sin(a + tilt), gy, gz + 0.145 - 0.098 * math.cos(a + tilt)) for a in (math.pi * k / 14 for k in range(15))], 0.0035, seg=6)
k.at = Matrix.Translation((gx, gy, gz + 0.145)) @ Matrix.Rotation(-tilt, 4, "Y") @ Matrix.Rotation(math.radians(160), 4, "Z")
r = 0.09
k.skin(pic("globe", 2.0), [[(r * math.sin(math.pi * i / 14) * math.cos(2 * math.pi * j / 28) if 0 < i < 14 else 1e-4 * math.cos(2 * math.pi * j / 28), r * math.sin(math.pi * i / 14) * math.sin(2 * math.pi * j / 28) if 0 < i < 14 else 1e-4 * math.sin(2 * math.pi * j / 28), -r * math.cos(math.pi * i / 14)) for j in range(28)] for i in range(15)], caps=False, uvs=True)
k.at = Matrix()
for i, (wide, d, m) in enumerate(((0.19, 0.135, spines[5]), (0.18, 0.13, spines[2]), (0.165, 0.12, spines[0]))):
    k.box(m, 0.5 - wide / 2 + i * 0.006, 0.5 + wide / 2 + i * 0.006, 2.85, 2.85 + d, gz + i * 0.022, gz + (i + 1) * 0.022 - 0.001)
k.lathe(potblue, (0.78, 2.91, gz), [(0.034, 0), (0.037, 0.095), (0.034, 0.095), (0.032, 0.03)], seg=18)
for i, m in enumerate((oak, cloth2, leaf2, spines[6], dark, oak)):
    a = i * 1.1
    k.tube(m, [(0.78 + 0.012 * math.cos(a), 2.91 + 0.012 * math.sin(a), gz + 0.02), (0.78 + 0.036 * math.cos(a), 2.91 + 0.036 * math.sin(a), gz + 0.15 + 0.02 * math.sin(i * 2.3))], 0.0036, seg=6)

# ---------------------------------------------------------------- floor, unwrapped as its own plan
f = Part("floor")
bare = paint("bare", "#d9d2c4")
f.face(bare, [(0, 0, 0), (X, 0, 0), (X, Y, 0), (0, Y, 0)])
# The parquet is laid on after the bake, so it stays crisp; the bake sees its average colour and bounces that.

SIZES = {"floor": (1024, 768), "n": (2048, 2048), "w": (2048, 2048), "e": (1024, 1024), "s": (1024, 1024), "desk": (1536, 1536)}
parts = {p.name: p.build() for p in (n, w, e, s, k, f)}
glass_ob = glass.build()
glass_ob.hide_render = True
# Keeps the sun from coming over the wall: the model has no ceiling, the school does.
bpy.ops.mesh.primitive_plane_add(size=1, location=(-0.3, 1.5, H + 3), rotation=(0, math.pi / 2, 0))
lid = bpy.context.object
lid.scale = (6, 14, 1)
lid.data.materials.append(chalk)

# Light comes in where the model is cut open, as it does on an architect's table: each part is lit without the walls
# that are down whenever it is seen.
DOWN = {"n": "se", "w": "se", "floor": "se", "desk": "sen", "e": "ns", "s": "ne"}

for name, ob in parts.items():
    if name == "floor":
        uv = ob.data.uv_layers["bake"].data
        for i, c in enumerate(((0, 0), (1, 0), (1, 1), (0, 1))):
            uv[i].uv = c
    else:
        unwrap(ob)
    if samples and (not wanted or name in wanted):
        for other, o in parts.items():
            o.hide_render = other in DOWN[name]
        np.save(f"{work}/{name}.npy", bake(ob, *SIZES[name], color=name != "floor"))
        np.save(f"{work}/{name}-uv.npy", uvs(ob))
        print("BAKED", name, len(ob.data.polygons))
    else:
        uvs(ob, np.load(f"{work}/{name}-uv.npy"))  # fails loudly when the model changed since its light was baked

EXPOSURE = float(os.environ.get("EXPOSURE", 1.12))
total = 0
for name in parts:
    path = f"{work}/{name}.npy"
    if not os.path.exists(path):
        continue
    px = np.load(path)
    if name == "floor":
        img = bpy.data.images.load(f"{prints}/parquet.png")
        img.colorspace_settings.name = "Non-Color"
        wood = np.empty(4096 * 3072 * 4, np.float32)
        img.pixels.foreach_get(wood)
        wood = wood.reshape(3072, 4096, 4)[..., :3]
        wood = np.where(wood <= 0.04045, wood / 12.92, ((wood + 0.055) / 1.055) ** 2.4)
        wood = wood.reshape(1536, 2, 2048, 2, 3).mean((1, 3))
        # Light is smooth, so it is baked small and enlarged.
        yy, xx = (np.arange(1536) + 0.5) / 2 - 0.5, (np.arange(2048) + 0.5) / 2 - 0.5
        y0, x0 = np.clip(np.floor(yy).astype(int), 0, 766), np.clip(np.floor(xx).astype(int), 0, 1022)
        fy, fx = np.clip(yy - y0, 0, 1)[:, None, None], np.clip(xx - x0, 0, 1)[None, :, None]
        px = (px[y0][:, x0] * (1 - fx) + px[y0][:, x0 + 1] * fx) * (1 - fy) + (px[y0 + 1][:, x0] * (1 - fx) + px[y0 + 1][:, x0 + 1] * fx) * fy
        # The plan is drawn on this floor, so its light is evened out: corners stay readable, the sun stays soft.
        px = 1.16 * np.power(np.maximum(px, 1e-4), 0.72) * wood
    shown = grade(px, EXPOSURE)
    file = f"{out}/{name}.webp"
    save(shown, file, 82 if name in ("n", "floor") else 78)
    total += os.path.getsize(file)
    print("GRADED", name, "mean", shown.reshape(-1, 3).mean(0).round(3), os.path.getsize(file) // 1024, "kB")
export([*parts.values(), glass_ob], f"{out}/room.glb")
print("TOTAL", (total + os.path.getsize(f"{out}/room.glb")) // 1024, "kB, room.glb", os.path.getsize(f"{out}/room.glb") // 1024)
