# BikeLab 車架離線建模（Blender Python API）
# 用法：blender -b -P tools/blender/build_frame.py -- <bike-id> [--size 54|all] [--voxel 0.0016] [--tris 30000] [--ao 512|0]
#
# 流程：讀 public/data/bikes/<id>.json 的幾何與 shape 參數 → 用和網頁相同的公式算出車架關鍵點
#       → 每根管件用「截面沿曲線掃掠」生成（圓管 / 截尾翼型 / 扁形 / 鼻錐刀形，管徑沿長度漸變）
#       → 全部合併後 Voxel Remesh（接點自然融成一體，像碳纖維一體成型）→ 平滑 → 減面
#       → UV 展開、烘焙 AO 貼圖 → 匯出 glb（Y-up、公尺、BB 為原點、+x 朝車頭、+z 為傳動側；與網頁座標一致）
# 招牌造型：IsoFlow 開孔（seatTubeCutout）、Onda 波浪前叉（onda）、鼻錐（noseCone）、ISP（isp）、Beam（beam）等，
#           直接用曲線與管件組合表現，Remesh 之後會自然融合。
import bpy, bmesh, json, math, os, sys, time, struct
from mathutils import Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
MM = 0.001

# ---------------------------------------------------------------- 參數
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
if not argv:
    print('用法：blender -b -P tools/blender/build_frame.py -- <bike-id> [--size <label>|all]'); sys.exit(1)
BIKE_ID = argv[0]
opt = {k.lstrip('-'): v for k, v in zip(argv[1::2], argv[2::2])}
SIZE = opt.get('size', 'all')
VOXEL = float(opt.get('voxel', 0.0016))
TRIS = int(opt.get('tris', 30000))
AO = int(opt.get('ao', 512))
OUT = os.path.join(ROOT, 'public', 'models', 'frames', BIKE_ID)

with open(os.path.join(ROOT, 'public', 'data', 'bikes', BIKE_ID + '.json'), encoding='utf-8') as f:
    BIKE = json.load(f)
S = BIKE['shape']

def V(x, y, z=0.0):
    return Vector((x, y, z))

def lerp(a, b, t):
    return a + (b - a) * t

# ---------------------------------------------------------------- 幾何關鍵點（同 src/scene/buildBike.js computePoints）
def compute_points(size):
    g = size['geometry']
    ha, sa = math.radians(g['headAngle']), math.radians(g['seatAngle'])
    stack, reach, drop, rake = g['stack'] * MM, g['reach'] * MM, g['bbDrop'] * MM, g['forkRake'] * MM
    rear = V(-math.sqrt((g['chainstay'] * MM) ** 2 - drop ** 2), drop)
    ht_top = V(reach, stack)
    steer = V(math.cos(ha), -math.sin(ha))
    steer_n = V(math.sin(ha), math.cos(ha))
    ht_bot = ht_top + steer * (g['headTube'] * MM)
    t = (stack - drop + math.cos(ha) * rake) / math.sin(ha)
    front = ht_top + steer * t + steer_n * rake
    seat_dir = V(-math.cos(sa), math.sin(sa))
    seat_len = g['seatTube'] * MM - 0.015
    seat_j = seat_dir * seat_len
    r = size['rider']
    saddle_h = (r['inseamMin'] + r['inseamMax']) / 2 * 10 * 0.883 * MM
    post_top = seat_dir * (saddle_h - 0.045)
    return dict(g=g, ha=ha, sa=sa, rear=rear, front=front, ht_top=ht_top, ht_bot=ht_bot, steer=steer, steer_n=steer_n,
                seat_dir=seat_dir, seat_len=seat_len, seat_j=seat_j, saddle_h=saddle_h, post_top=post_top, drop=drop)

def shaped(a, b, offsets):
    d = b - a
    n = V(-d.y, d.x).normalized()
    pts = [a.copy()]
    for t, off in offsets:
        pts.append(a.lerp(b, t) + n * off)
    pts.append(b.copy())
    return pts

# ---------------------------------------------------------------- 曲線（centripetal Catmull-Rom＋弧長取樣）
def catmull(pts, samples=200):
    if len(pts) == 2:
        return [pts[0].lerp(pts[1], i / samples) for i in range(samples + 1)], (pts[1] - pts[0]).length
    P = [pts[0] * 2 - pts[1]] + list(pts) + [pts[-1] * 2 - pts[-2]]
    out = []
    per = max(8, samples // (len(pts) - 1))
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        def tj(ti, a, b):
            return ti + max((b - a).length, 1e-6) ** 0.5
        t0 = 0.0; t1 = tj(t0, p0, p1); t2 = tj(t1, p1, p2); t3 = tj(t2, p2, p3)
        for k in range(per + (1 if i == len(P) - 3 else 0)):
            t = t1 + (t2 - t1) * k / per
            a1 = p0 * ((t1 - t) / (t1 - t0)) + p1 * ((t - t0) / (t1 - t0))
            a2 = p1 * ((t2 - t) / (t2 - t1)) + p2 * ((t - t1) / (t2 - t1))
            a3 = p2 * ((t3 - t) / (t3 - t2)) + p3 * ((t - t2) / (t3 - t2))
            b1 = a1 * ((t2 - t) / (t2 - t0)) + a2 * ((t - t0) / (t2 - t0))
            b2 = a2 * ((t3 - t) / (t3 - t1)) + a3 * ((t - t1) / (t3 - t1))
            out.append(b1 * ((t2 - t) / (t2 - t1)) + b2 * ((t - t1) / (t2 - t1)))
    # 依弧長重新取樣
    cum = [0.0]
    for i in range(1, len(out)):
        cum.append(cum[-1] + (out[i] - out[i - 1]).length)
    L = cum[-1]
    res, j = [], 0
    for i in range(samples + 1):
        s = L * i / samples
        while j < len(cum) - 2 and cum[j + 1] < s:
            j += 1
        seg = max(cum[j + 1] - cum[j], 1e-9)
        res.append(out[j].lerp(out[j + 1], (s - cum[j]) / seg))
    return res, L

# ---------------------------------------------------------------- 截面（同 parts.js profilePoint）
def profile(kind, phi):
    c, s = math.cos(phi), math.sin(phi)
    if kind == 'aero':      # 截尾翼型：前緣 +u、後緣截平
        v = s * (1 - 0.42 * c * c) if c < 0 else s
        return max(c, -0.8), v
    if kind == 'blade':     # 前緣尖銳（鼻錐）
        return c, s * ((1 - c) / 2) ** 0.55 * 1.25
    if kind == 'flat':      # 方圓
        return math.copysign(abs(c) ** 0.5, c), math.copysign(abs(s) ** 0.5, s)
    return c, s

def val(v, t):
    if not isinstance(v, (list, tuple)):
        return v
    if len(v) == 3:
        return lerp(v[0], v[1], t * 2) if t < 0.5 else lerp(v[1], v[2], t * 2 - 1)
    return lerp(v[0], v[1], t)

def to_blender(p):
    # 網頁座標（x 前、y 上、z 傳動側）→ Blender（Z-up）；glTF 匯出時 Blender (x, y, z) → (x, z, -y)
    return Vector((p.x, -p.z, p.y))

MESH = bmesh.new()

def sweep(pts, depth, width, kind='round', seg=48, rad=28, flare=None, flip=False, caps=True, bm=None):
    """截面沿曲線掃掠，管端圓頂封口（Remesh 前每根管件都是封閉體）。bm：寫到其他網格（例如布林切割用的刀具）"""
    bm = bm or MESH
    path, L = catmull(pts, seg)
    Z = V(0, 0, 1)
    tm = (path[len(path) // 2 + 1] - path[len(path) // 2 - 1]).normalized()
    Bm = (Z - tm * tm.dot(Z)).normalized()
    Nm = Bm.cross(tm)
    sign = (-1 if flip else 1) * (1 if Nm.x + Nm.y * 0.01 >= 0 else -1)
    base = [profile(kind, i / rad * math.tau) for i in range(rad)]
    rings = []
    for i, P in enumerate(path):
        t = i / (len(path) - 1)
        T = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
        B = Z - T * T.dot(Z)
        if B.length < 1e-6:
            B = V(0, 1, 0) - T * T.y
        B.normalize()
        N = B.cross(T) * sign
        fl = 1.0
        if flare and flare.get('start'):
            k, l = flare['start']
            if t < l: fl += (k - 1) * (1 - t / l) ** 2
        if flare and flare.get('end'):
            k, l = flare['end']
            if t > 1 - l: fl += (k - 1) * (1 - (1 - t) / l) ** 2
        d, w = val(depth, t) / 2 * fl, val(width, t) / 2 * fl
        rings.append((P, T, [N * (u * d) + B * (v * w) for u, v in base], min(d, w)))
    verts = []
    for P, T, offs, _ in rings:
        verts.append([bm.verts.new(to_blender(P + o)) for o in offs])
    for a, b in zip(verts, verts[1:]):
        for j in range(rad):
            bm.faces.new((a[j], a[(j + 1) % rad], b[(j + 1) % rad], b[j]))
    if caps:   # 圓頂封口：1/4 圓弧收成一點
        for ring, vs, sgn in ((rings[0], verts[0], -1), (rings[-1], verts[-1], 1)):
            P, T, offs, r = ring
            prev = vs
            K = 5
            for k in range(1, K):
                th = k / K * math.pi / 2
                cur = [bm.verts.new(to_blender(P + T * (sgn * math.sin(th) * r * 0.55) + o * math.cos(th))) for o in offs]
                for j in range(rad):
                    q = (prev[j], prev[(j + 1) % rad], cur[(j + 1) % rad], cur[j])
                    bm.faces.new(q if sgn > 0 else q[::-1])
                prev = cur
            tip = bm.verts.new(to_blender(P + T * (sgn * r * 0.55)))
            for j in range(rad):
                tri = (prev[j], prev[(j + 1) % rad], tip)
                bm.faces.new(tri if sgn > 0 else tri[::-1])

CUTTERS = []   # 布林切割刀具（bmesh），Remesh 之後從車架減去

def prism(poly, half, bm=None):
    """平面多邊形（網頁座標 x/y）沿側向（z）擠出成實心體，用來做補強板或切割刀具。"""
    bm = bm or MESH
    a = [bm.verts.new(to_blender(V(p.x, p.y, -half))) for p in poly]
    b = [bm.verts.new(to_blender(V(p.x, p.y, half))) for p in poly]
    n = len(poly)
    bm.faces.new(a[::-1]); bm.faces.new(b)
    for i in range(n):
        bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))

def obox(center, ax_u, ax_v, ax_w, su, sv, sw, bm):
    """任意方向的長方體（布林刀具用）：中心、三個正交軸（網頁座標）、三個邊長。"""
    u, v, w = ax_u.normalized() * (su / 2), ax_v.normalized() * (sv / 2), ax_w.normalized() * (sw / 2)
    cs = [center + u * a + v * b + w * c for a in (-1, 1) for b in (-1, 1) for c in (-1, 1)]
    vs = [bm.verts.new(to_blender(p)) for p in cs]
    for q in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
        bm.faces.new([vs[i] for i in q])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])

def flank_cut(a, b, half_w, depth, R=0.16, t0=0.18, t1=0.8):
    """從管件兩側削出微凹的側面：大圓柱沿管件中段、側向偏移到只吃進表面 depth。"""
    for side in (1, -1):
        cut = bmesh.new()
        off = V(0, 0, side * (half_w + R - depth))
        sweep([a.lerp(b, t0) + off, a.lerp(b, t1) + off], 2 * R, 2 * R, 'round', seg=8, rad=48, bm=cut)
        CUTTERS.append(cut)

def rounded_inset(tri, inset, r, steps=8):
    """三角形往內縮 inset 後，三個角以半徑 r 倒圓（IsoFlow 開孔的形狀）。"""
    c = (tri[0] + tri[1] + tri[2]) / 3
    pts = [c + (p - c) * (1 - inset) for p in tri]
    out = []
    for i in range(3):
        p, a, b = pts[i], pts[i - 1], pts[(i + 1) % 3]
        da, db = (a - p).normalized(), (b - p).normalized()
        ang = math.acos(max(-1, min(1, da.dot(db))))
        t = r / math.tan(ang / 2)
        p1, p2 = p + da * t, p + db * t
        bis = (da + db).normalized()
        center = p + bis * (r / math.sin(ang / 2))
        a1 = math.atan2(p1.y - center.y, p1.x - center.x); a2 = math.atan2(p2.y - center.y, p2.x - center.x)
        d = (a2 - a1 + math.pi) % math.tau - math.pi
        for k in range(steps + 1):
            th = a1 + d * k / steps
            out.append(V(center.x + r * math.cos(th), center.y + r * math.sin(th)))
    return out

def box(center, sx, sy, sz, rot=0.0):
    """圓角方塊的近似（後勾、叉尾）：用短的扁形掃掠代替，Remesh 後自然圓滑。"""
    d = V(math.cos(rot), math.sin(rot)) * (sx / 2)
    sweep([center - d, center + d], sy, sz, kind='flat', seg=4, rad=20)

# ---------------------------------------------------------------- 車架（同 buildProceduralFrame 的管件配置）
def build_frame(p):
    aero = S.get('tubeProfile') != 'round'
    prof = S.get('tubeProfile', 'round')
    K = 1.15
    dtw, ttw = S['downTubeWidth'] * MM * K, S['topTubeWidth'] * MM * K
    TD = (1.32 if S.get('tri') else 1) * S.get('depthScale', 1)
    TW = (0.8 if S.get('tri') else 1) * S.get('widthScale', 1)
    dep = lambda a: [x * TD for x in a]
    lat = lambda a: [x * TW for x in a]
    st, stn = p['steer'], p['steer_n']

    # 頭管（錐形）
    htA, htB = p['ht_top'] + st * -0.012, p['ht_bot'] + st * 0.012
    sweep([htA, htA.lerp(htB, 0.5), htB], [0.082, 0.11] if S.get('tri') else ([0.058, 0.074] if aero else [0.046, 0.058]),
          [0.040, 0.050] if aero else [0.044, 0.056], 'aero' if aero else 'round', seg=24, flare={'start': (1.08, 0.2), 'end': (1.14, 0.25)})
    if S.get('noseCone'):
        nA = p['ht_top'] + st * 0.004 + stn * 0.022
        nB = p['ht_bot'] + st * -0.006 + stn * 0.034
        sweep([nA, nA.lerp(nB, 0.5) + stn * 0.004, nB], [0.05, 0.068, 0.074], [0.034, 0.042, 0.05], 'blade', seg=24)
    if S.get('noseCone') and S.get('noseFacets', True):
        # 鼻錐刻面（Blender 專屬）：兩個斜切平面把鼻錐兩側切平，交會成銳利的前緣
        for side in (1, -1):
            n = (stn * math.sin(math.radians(28)) + V(0, 0, side * math.cos(math.radians(28)))).normalized()
            edge = p['ht_top'].lerp(p['ht_bot'], 0.5) + stn * 0.05 + V(0, 0, side * 0.006)
            cut = bmesh.new()
            obox(edge + n * 0.03 + st * -0.006, st, n.cross(st), n, (p['g']['headTube'] * MM) * 0.82, 0.12, 0.06, cut)  # 只切頭管段，不切到叉肩
            CUTTERS.append(cut)
    if S.get('integratedFork'):
        sweep([p['ht_bot'] + st * -0.03, p['ht_bot'] + st * 0.028], [0.078, 0.07], [0.056, 0.09], 'aero' if aero else 'round', seg=12)

    # 上管
    ttA = p['ht_top'] + st * 0.024 + stn * -0.008
    if S.get('seatTubeCutout'):
        ttEnd = p['seat_j'] + V(-0.085, -0.02)
    elif S.get('compactRear'):
        ttEnd = p['seat_dir'] * (p['seat_len'] * 0.8)
    else:
        ttEnd = p['seat_j'].copy()
    sweep(shaped(ttA, ttEnd, [(0.5, 0.01 if S.get('beam') else 0.006)]),
          dep([ttw * 1.15, ttw * 1.05, ttw * 1.25] if S.get('beam') else ([ttw * 1.3, ttw * 0.95, ttw * 0.8] if aero else [ttw * 1.2, ttw * 0.88, ttw * 0.8])),
          lat([ttw * 0.85, ttw * 0.7, ttw * 0.62] if aero else [ttw, ttw * 0.85, ttw * 0.8]), 'aero' if aero else 'round', seg=64,
          flare={'start': (1.55, 0.16), 'end': (1.0, 0.1) if S.get('beam') else (1.35, 0.14)})
    ttDir = (ttEnd - ttA).normalized()
    if S.get('beam'):
        sweep([ttEnd + ttDir * -0.04, ttEnd + ttDir * 0.035], [ttw * 1.25 * TD, ttw * 0.85 * TD], [ttw * 0.6 * TW, ttw * 0.5 * TW], 'aero', seg=12)

    # 下管
    dtA = p['ht_top'] + st * (p['g']['headTube'] * MM * 0.72) + stn * -0.01
    dtB = V(0.005, 0.012)
    dp = S.get('downTubeProfile', prof)
    wide = S.get('downTubeWide', 1)
    sweep(shaped(dtA, dtB, [(0.45, -0.01)]),
          dep([dtw * 0.95, dtw * 0.9, dtw] if dp == 'aero' else ([dtw * 0.75, dtw * 0.72, dtw * 0.8] if dp == 'flat' else [dtw * 0.82, dtw * 0.86, dtw * 0.95])),
          [x * wide for x in lat([dtw * 0.62, dtw * 0.6, dtw * 0.75] if dp == 'aero' else ([dtw * 0.82, dtw * 0.85, dtw * 0.95] if dp == 'flat' else [dtw * 0.8, dtw * 0.85, dtw]))],
          dp, seg=64, flare={'start': (1.5, 0.17), 'end': (1.3, 0.12)})

    # 雕刻側面（Blender 專屬）：sculptFlanks: true 或 { "tube": "down"|"beam", "depth": 0.0035 }
    sf = S.get('sculptFlanks')
    if sf:
        cfg = sf if isinstance(sf, dict) else {}
        depth = cfg.get('depth', 0.0035)
        if cfg.get('tube', 'down') == 'beam':
            flank_cut(ttA, ttEnd, val(lat([ttw * 0.85, ttw * 0.7, ttw * 0.62]), 0.5) / 2, depth, t0=0.22, t1=0.85)
        else:
            half_w = val(lat([dtw * 0.62, dtw * 0.6, dtw * 0.75] if dp == 'aero' else [dtw * 0.82, dtw * 0.85, dtw * 0.95]), 0.5) * wide / 2
            flank_cut(dtA, dtB, half_w, depth)

    # 座管（ISP 延伸到坐墊下方；Beam 沒有座管）
    stTop = p['post_top'] + p['seat_dir'] * -0.07 if S.get('isp') else p['seat_j'] + p['seat_dir'] * 0.01
    sts = S.get('seatTubeScale', 1)
    if not S.get('beam'):
        offs = [(0.3, -0.022), (0.68, -0.01)] if S.get('tri') else ([(0.32, -0.012), (0.7, -0.004)] if aero else [(0.5, -0.002)])
        sweep(shaped(V(0, 0), stTop, offs),
              [x * sts for x in ([0.078, 0.064, 0.056] if S.get('tri') else ([0.05, 0.042, 0.04] if aero else [0.042, 0.036, 0.034]))],
              [x * sts for x in ([0.036, 0.028, 0.03] if aero else [0.04, 0.034, 0.033])], 'aero' if aero else 'round', seg=56,
              flare={'start': (1.45, 0.16), 'end': (1.18, 0.1)})
    if S.get('isp'):   # ISP 座管帽（車架的一部分，同色）
        sweep([stTop + p['seat_dir'] * -0.03, p['post_top']], [0.04, 0.034], [0.03, 0.026], 'aero', seg=6)
        # 座管帽接縫（Blender 專屬）：在座管帽與一體式座管交界切一道細縫，看得出是可調高度的分離件
        cut = bmesh.new()
        sd = p['seat_dir']
        obox(stTop + sd * -0.012, V(-sd.y, sd.x), V(0, 0, 1), sd, 0.1, 0.1, 0.0032, cut)
        CUTTERS.append(cut)
    if S.get('integratedClamp') and not S.get('beam') and not S.get('isp'):
        # 整合式座管束（Blender 專屬）：上管頂面、座管前方的楔形螺絲凹槽
        sd = p['seat_dir']
        at = p['seat_j'] + ttDir * -0.035 + V(-ttDir.y, ttDir.x) * (ttw * 0.62)
        cut = bmesh.new()
        obox(at, ttDir, V(0, 0, 1), V(-ttDir.y, ttDir.x), 0.026, 0.011, 0.012, cut)
        CUTTERS.append(cut)

    # IsoFlow：上管尾端往後延伸、往下接回座管中段，中間是大開孔；後上叉接在下方連桿
    if S.get('seatTubeCutout'):
        link = p['seat_dir'] * (p['seat_len'] * 0.56)
        sweep(shaped(ttEnd, link, [(0.5, 0.016)]), [0.03, 0.026, 0.03], 0.026, 'aero', seg=24, flare={'start': (1.2, 0.2), 'end': (1.6, 0.25)})
        sweep([ttEnd + ttDir * -0.03, ttEnd + V(-0.008, -0.004), ttEnd.lerp(link, 0.18)], [ttw * 0.85, 0.034, 0.028], [ttw * 0.62, 0.028, 0.025], 'aero', seg=18)
        ssStart = link + V(-0.01, 0.004)
        # Blender 加強：三角區先填成實心板，再挖出倒圓角的水滴形孔 → 孔周圍是有厚度、一體成型的框（不是管子圍出的空隙）
        tri = [p['seat_j'] + p['seat_dir'] * -0.01, ttEnd + V(-0.004, 0.006), link + V(0.004, -0.004)]
        prism(tri, 0.013)
        cut = bmesh.new()
        prism(rounded_inset(tri, 0.32, 0.016), 0.05, bm=cut)
        CUTTERS.append(cut)
    elif S.get('compactRear'):
        ssStart = ttEnd + V(-0.012, -0.004)
    else:
        f = S.get('seatstayDrop', 0.7) if S.get('droppedSeatstay') else 0.97
        ssStart = p['seat_dir'] * (p['seat_len'] * f) + V(-0.008, 0)

    # 後上叉、後下叉
    amp = S.get('ondaAmp', 0.013)
    wave = (amp if S.get('onda') else 0.006) if S.get('wavyForks') else 0
    for side in (1, -1):
        heavy = (1.22 if S.get('asymmetric') and side == 1 else 1) * (1.35 if S.get('beam') else 1)
        drop = p['rear'] + V(0.008, 0.012, 0.064 * side)
        ssA = ssStart + V(0, 0, 0.012 * side)
        ssPts = shaped(ssA, drop, [(0.35, wave * 0.6), (0.7, -wave * 0.6)] if S.get('wavyForks') else [(0.5, 0.004)])
        if S.get('horizontalStays'):
            cx = drop.x + 0.05
            ssPts = [ssA, V(lerp(ssA.x, cx, 0.5), ssA.y - 0.004), V(cx + 0.01, ssA.y - 0.012), V(cx - 0.012, ssA.y - 0.05), V(drop.x + 0.012, lerp(ssA.y, drop.y, 0.6)), drop]
        n = len(ssPts)
        for i in range(1, n - 1):
            ssPts[i].z = side * lerp(0.012, 0.064, i / (n - 1)) * 1.15
        k = (0.78 if S.get('slimStays') else 1) * (1.15 if S.get('asymmetric') and side == 1 else 1)
        if not S.get('beam'):
            sweep(ssPts, [0.02 * k, 0.016 * k, 0.013 * k], [0.016 * k, 0.013 * k, 0.011], 'aero' if aero else 'round', seg=56, flare={'start': (1.55, 0.2), 'end': (1.3, 0.12)})
        csA = V(-0.02, 0.008, 0.04 * side)
        csPts = shaped(csA, drop + V(0, -0.012), [(0.3, -wave), (0.62, wave)] if S.get('wavyForks') else [(0.45, 0.006)])
        for i in range(1, len(csPts) - 1):
            csPts[i].z = side * 0.066
        sweep(csPts, [0.032 * heavy, 0.024 * heavy, 0.017], [0.024 * heavy, 0.017 * heavy, 0.012], 'round', seg=56, flare={'start': (1.35, 0.2), 'end': (1.3, 0.12)})
        box(p['rear'] + V(0.006, 0.004, 0.066 * side), 0.036, 0.032, 0.012, -0.35)   # 後勾

    # 五通＋整流
    sweep([V(0, 0, -0.043), V(0, 0, 0.043)], 0.05, 0.05, 'round', seg=6)
    dtDir = (dtA - dtB).normalized()
    sweep([dtB + dtDir * 0.07, V(0.004, 0.006), V(-0.03, 0.01), V(-0.07, 0.017)], [dtw * 0.95, 0.056, 0.044, 0.034], [dtw * 0.95, 0.078, 0.084, 0.088], 'round', seg=40, flare={'start': (0.95, 0.25)})
    if S.get('bbKeel'):   # Dogma F Aero-Keel
        sweep([V(-0.02, -0.004), V(0.03, -0.012), V(0.09, 0.0), V(0.15, 0.03)], [0.07, 0.074, 0.06, 0.05], [0.09, 0.08, 0.06, 0.05], 'aero', seg=32, flare={'end': (0.9, 0.3)})
    if not S.get('beam'):
        sweep([V(-0.006, 0.004), p['seat_dir'] * 0.07], [0.06, 0.046], [0.07, 0.04], 'aero' if aero else 'round', seg=16, flare={'end': (0.9, 0.4)})

    # 前叉（Onda：明顯 S 形）
    crown = p['ht_bot'] + st * -0.03
    for side in (1, -1):
        tip = p['front'] + V(0, 0, 0.054 * side)
        a = crown + V(0, 0, 0.012 * side)
        if S.get('wavyForks'):
            k = S.get('ondaAmp', 0.013) / 0.013
            offs = [(0.12, 0), (0.36, 0.013 * k), (0.64, -0.012 * k), (0.87, 0.006 * k)] if S.get('onda') else [(0.12, 0), (0.4, 0.005), (0.68, -0.004), (0.88, 0.002)]
        else:
            offs = [(0.12, 0), (0.55, -0.004), (0.85, 0.002)]
        pts = shaped(a, tip, offs)
        for i in range(1, len(pts) - 1):
            pts[i].z = side * (0.03 if i == 1 else lerp(0.042, 0.054, (i - 1) / (len(pts) - 2)))
        sweep(pts, [0.078, 0.054, 0.032] if S.get('tri') else ([0.05, 0.034, 0.022] if aero else [0.042, 0.028, 0.02]), [0.03, 0.02, 0.014], 'aero' if aero else 'round', seg=56, flare={'start': (1.3, 0.16), 'end': (1.25, 0.1)})
        if S.get('dropoutCovers'):
            sweep([tip + V(0.024, 0.012, 0.004 * side), tip + V(-0.026, -0.006, 0.006 * side)], [0.03, 0.05], [0.016, 0.02], 'aero', seg=12)
        else:
            box(tip, 0.026, 0.028, 0.012)

    # 三鐵：補給盒、收納盒、後方整流罩
    if S.get('tri'):
        up = V(-ttDir.y, ttDir.x)
        b0 = ttA + ttDir * 0.05 + up * (ttw * 0.62)
        sweep([b0, b0 + ttDir * 0.07 + up * 0.004, b0 + ttDir * 0.15], [0.034, 0.04, 0.03], [0.04, 0.046, 0.04], 'flat', seg=24, flare={'start': (0.85, 0.2), 'end': (0.85, 0.2)})
        back = V(-math.sin(p['sa']), -math.cos(p['sa']))
        k0, k1 = p['seat_dir'] * 0.05 + back * 0.03, p['seat_dir'] * 0.19 + back * 0.022
        sweep([k0, k0.lerp(k1, 0.5) + back * 0.006, k1], [0.05, 0.062, 0.04], [0.05, 0.054, 0.04], 'aero', seg=24, flip=True, flare={'start': (0.9, 0.25), 'end': (0.85, 0.3)})
    if S.get('storage'):
        back = V(-dtDir.y, dtDir.x)
        k0 = dtB + dtDir * 0.09 + back * (dtw * 0.5)
        sweep([k0, k0 + dtDir * 0.11 + back * 0.02, k0 + dtDir * 0.24 + back * 0.004], [0.05, 0.07, 0.04], [0.05, 0.056, 0.044], 'aero', seg=32, flare={'start': (0.9, 0.2), 'end': (0.9, 0.25)})

# ---------------------------------------------------------------- Blender 處理：Remesh → 平滑 → 減面 → UV → AO → 匯出
def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)

def make_object(name):
    me = bpy.data.meshes.new(name)
    MESH.to_mesh(me)
    MESH.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    return obj

def apply_mod(obj, kind, **kw):
    m = obj.modifiers.new(kind.lower(), kind)
    for k, v in kw.items():
        setattr(m, k, v)
    bpy.ops.object.modifier_apply(modifier=m.name)

def bake_ao(obj, res, path):
    """烘焙 AO 到貼圖並存成 JPEG（灰階）。"""
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 48
    scene.render.bake.margin = 6
    if not scene.world:
        scene.world = bpy.data.worlds.new('w')
    img = bpy.data.images.new('frame_ao', res, res, alpha=False)
    mat = bpy.data.materials.new('frame')
    mat.use_nodes = True
    tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image = img
    mat.node_tree.nodes.active = tex
    obj.data.materials.append(mat)
    bpy.ops.object.bake(type='AO')
    scene.render.image_settings.file_format = 'JPEG'
    scene.render.image_settings.quality = 82
    scene.render.image_settings.color_mode = 'BW'
    img.save_render(path)

def write_mesh(obj, base):
    """把網格寫成二進位（網頁座標 x 前、y 上、z 傳動側；float32 位置／法線／UV＋uint32 索引）＋ meta.json。
    （本機的 Smart App Control 擋住 Blender 內建 Python 的 ctypes，glTF 匯出器無法使用，所以改由 tools/compress-models.mjs 組成 glb）"""
    me = obj.data
    me.calc_loop_triangles()
    uv = me.uv_layers.active.data
    pos, nor, uvs, idx = [], [], [], []
    for tri in me.loop_triangles:
        for li, vi in zip(tri.loops, tri.vertices):
            v = me.vertices[vi]
            co, n = v.co, v.normal
            pos += [co.x, co.z, -co.y]
            nor += [n.x, n.z, -n.y]
            u = uv[li].uv
            uvs += [u.x, u.y]
            idx.append(len(idx))
    with open(base + '.mesh.bin', 'wb') as f:
        f.write(struct.pack(f'<{len(pos)}f', *pos))
        f.write(struct.pack(f'<{len(nor)}f', *nor))
        f.write(struct.pack(f'<{len(uvs)}f', *uvs))
        f.write(struct.pack(f'<{len(idx)}I', *idx))
    return len(idx) // 3

def build_size(size):
    t0 = time.time()
    reset_scene()
    global MESH
    MESH = bmesh.new()
    CUTTERS.clear()
    p = compute_points(size)
    build_frame(p)
    obj = make_object(f"{BIKE_ID}-{size['label']}")
    raw = len(obj.data.polygons)
    # 一體成型：所有管件融成一個表面（接點自然圓滑，沒有交叉的管子）
    apply_mod(obj, 'REMESH', mode='VOXEL', voxel_size=VOXEL, adaptivity=0.0)
    apply_mod(obj, 'CORRECTIVE_SMOOTH', iterations=6, smooth_type='LENGTH_WEIGHTED', use_only_smooth=True)
    if CUTTERS:
        # 布林切割（開孔、削面），再以較細的 Remesh＋平滑把切口邊緣修圓
        for i, cbm in enumerate(CUTTERS):
            cme = bpy.data.meshes.new(f'cutter{i}'); cbm.to_mesh(cme); cbm.free()
            cobj = bpy.data.objects.new(f'cutter{i}', cme); bpy.context.scene.collection.objects.link(cobj)
            bpy.context.view_layer.objects.active = obj
            m = obj.modifiers.new(f'bool{i}', 'BOOLEAN'); m.operation = 'DIFFERENCE'; m.solver = 'EXACT'; m.object = cobj
            bpy.ops.object.modifier_apply(modifier=m.name)
            bpy.data.objects.remove(cobj)
        apply_mod(obj, 'REMESH', mode='VOXEL', voxel_size=VOXEL * 0.85, adaptivity=0.0)
        apply_mod(obj, 'CORRECTIVE_SMOOTH', iterations=8, smooth_type='LENGTH_WEIGHTED', use_only_smooth=True)
        print(f"[build_frame] 布林切割 {len(CUTTERS)} 個（開孔／削面）")
    tris_now = sum(len(f.vertices) - 2 for f in obj.data.polygons)
    if tris_now > TRIS:
        apply_mod(obj, 'DECIMATE', decimate_type='COLLAPSE', ratio=TRIS / tris_now)
    for f in obj.data.polygons:
        f.use_smooth = True
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.004)
    bpy.ops.object.mode_set(mode='OBJECT')
    os.makedirs(OUT, exist_ok=True)
    base = os.path.join(OUT, size['label'])
    if AO:
        bake_ao(obj, AO, base + '.ao.jpg')
    # UV 每單位對應的實際長度（網頁端用來設定碳纖維紋路的重複次數）
    me = obj.data
    area3d = sum(f.area for f in me.polygons)
    uvl = me.uv_layers.active.data
    area_uv = 0.0
    for f in me.polygons:
        pts = [uvl[i].uv for i in f.loop_indices]
        for i in range(1, len(pts) - 1):
            a, b, c = pts[0], pts[i], pts[i + 1]
            area_uv += abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2
    tris = write_mesh(obj, base)
    meta = {'bike': BIKE_ID, 'size': size['label'], 'triangles': tris, 'uvMeters': math.sqrt(area3d / max(area_uv, 1e-9)), 'ao': bool(AO), 'voxel': VOXEL}
    with open(base + '.meta.json', 'w', encoding='utf-8') as f:
        json.dump(meta, f)
    print(f"[build_frame] {BIKE_ID} {size['label']}: 管件 {raw} 面 → {tris} 三角形，{time.time() - t0:.1f}s")

sizes = BIKE['sizes'] if SIZE == 'all' else [z for z in BIKE['sizes'] if z['label'] == SIZE]
if not sizes:
    print(f'找不到尺寸 {SIZE}'); sys.exit(1)
for z in sizes:
    build_size(z)
