"""從「只有車架」的去背正側面照片自動量出車架輪廓 → src/data/profiles/<bike>.json（給 Blender 放樣）

用法：python autotrace.py --bike tarmac-sl8 --size 56 --photo tools/refs/tarmac-sl8/side-frame.png --axles x1,y1,x2,y2
  [--params tools/match/params/<bike>.json]（各管件的取樣區段／寬度限制等微調，比對迴圈時改這個檔）
  [--debug out.png]（把量到的上下緣畫在照片上）

做法（和描圖工具 tools/trace/cv.js 相同）：
  1. 後輪、前輪軸心兩點 → 照片像素 ↔ 真實 mm（BB 原點、+x 車頭、+y 上）
  2. 依車款幾何算出每根管件的預測中心線；沿中心線取樣，往兩側法線方向找照片遮罩裡的「車架段」→ 上下緣距離
  3. 去除離群值（碰到別根管件的地方）→ 局部線性擬合 → 貝茲曲線
  4. 頭管、前叉輸出封閉外輪廓；五通以放射狀量測外形
座標與 src/data/profiles 格式相同（tools/trace-server.mjs 的 sanitize 規格）
"""
import argparse, json, math, os
import cv2
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))


def imread(path):
    return cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_UNCHANGED)


def compute_points(size):
    g = size['geometry']
    ha, sa = math.radians(g['headAngle']), math.radians(g['seatAngle'])
    rear = np.array([-math.sqrt(g['chainstay'] ** 2 - g['bbDrop'] ** 2), g['bbDrop']])
    ht_top = np.array([g['reach'], g['stack']], float)
    steer = np.array([math.cos(ha), -math.sin(ha)])
    steer_n = np.array([math.sin(ha), math.cos(ha)])
    ht_bot = ht_top + steer * g['headTube']
    t = (g['stack'] - g['bbDrop'] + math.cos(ha) * g['forkRake']) / math.sin(ha)
    front = ht_top + steer * t + steer_n * g['forkRake']
    seat_dir = np.array([-math.cos(sa), math.sin(sa)])
    seat_j = seat_dir * (g['seatTube'] - 15)
    r = size['rider']
    post_top = seat_dir * (((r['inseamMin'] + r['inseamMax']) / 2) * 10 * 0.883 - 45)
    return dict(g=g, rear=rear, front=front, htTop=ht_top, htBot=ht_bot, steer=steer, steerN=steer_n, seatDir=seat_dir, seatJ=seat_j, postTop=post_top)


def perp(v):
    return np.array([-v[1], v[0]])


def part_defs(bike, p, P):
    """預測中心線 a→b、可接受的管徑 w、取樣區段 t（P = params 微調）"""
    S = bike.get('shape', {})
    tt_a = p['htTop'] + p['steer'] * 24 + p['steerN'] * -8
    dt_a = p['htTop'] + p['steer'] * (p['g']['headTube'] * 0.72)
    ss_start = p['seatDir'] * ((p['g']['seatTube'] - 15) * (S.get('seatstayDrop', 0.7) if S.get('droppedSeatstay') else 0.97))
    d = {
        'headTube': dict(kind='outline', a=p['htTop'] + p['steer'] * -14, b=p['htBot'] + p['steer'] * 14, w=[30, 110], t=[0.04, 0.96]),
        'topTube': dict(kind='tube', a=tt_a, b=p['seatJ'], w=[18, 75], t=[0.08, 0.93]),
        'downTube': dict(kind='tube', a=dt_a, b=np.array([5.0, 12.0]), w=[30, 95], t=[0.06, 0.86]),
        'seatTube': dict(kind='tube', a=np.array([0.0, 0.0]), b=p['seatJ'], w=[22, 85], t=[0.14, 0.94]),
        'seatstay': dict(kind='tube', a=ss_start, b=p['rear'], w=[8, 45], t=[0.06, 0.9]),
        'chainstay': dict(kind='tube', a=np.array([-20.0, 8.0]), b=p['rear'], w=[10, 55], t=[0.14, 0.88]),
        'fork': dict(kind='outline', a=p['htBot'] + p['steer'] * -20, b=p['front'], w=[12, 75], t=[0.06, 0.94]),
    }
    for name, o in (P.get('parts') or {}).items():   # 比對迴圈的微調：中心線端點偏移（mm）、取樣區段、管徑範圍
        if name not in d:
            continue
        for k in ('w', 't'):
            if k in o:
                d[name][k] = o[k]
        if 'aOffset' in o: d[name]['a'] = d[name]['a'] + np.array(o['aOffset'], float)
        if 'bOffset' in o: d[name]['b'] = d[name]['b'] + np.array(o['bOffset'], float)
    return d


class Cal:
    """照片像素 ↔ mm（用兩個軸心：後輪、前輪）"""
    def __init__(self, rear_px, front_px, rear_mm, front_mm):
        self.r_px = np.array(rear_px, float)
        dpx = np.array(front_px, float) - self.r_px
        dmm = front_mm - rear_mm
        self.s = np.linalg.norm(dmm) / np.linalg.norm(dpx)             # mm / px
        ang_px = math.atan2(-dpx[1], dpx[0])                            # 影像 y 向下 → 取負
        ang_mm = math.atan2(dmm[1], dmm[0])
        self.rot = ang_mm - ang_px
        self.r_mm = rear_mm

    def to_mm(self, q):
        d = (np.asarray(q, float) - self.r_px) * self.s
        d = np.array([d[..., 0], -d[..., 1]]) if d.ndim > 1 else np.array([d[0], -d[1]])
        c, s = math.cos(self.rot), math.sin(self.rot)
        return self.r_mm + np.array([c * d[0] - s * d[1], s * d[0] + c * d[1]])

    def to_px(self, m):
        d = np.asarray(m, float) - self.r_mm
        c, s = math.cos(-self.rot), math.sin(-self.rot)
        x, y = c * d[..., 0] - s * d[..., 1], s * d[..., 0] + c * d[..., 1]
        return np.stack([self.r_px[0] + x / self.s, self.r_px[1] - y / self.s], -1)


def probe(mask, cal, c, n, w):
    R = w[1] * 0.75 + 25
    step = cal.s * 0.6
    offs = np.arange(-R, R + step, step)
    pts = cal.to_px(c[None, :] + offs[:, None] * n[None, :])
    xi, yi = np.round(pts[:, 0]).astype(int), np.round(pts[:, 1]).astype(int)
    ok = (xi >= 0) & (yi >= 0) & (xi < mask.shape[1]) & (yi < mask.shape[0])
    v = np.zeros(len(offs), bool)
    v[ok] = mask[yi[ok], xi[ok]] > 0
    runs, start = [], None
    for i, on in enumerate(v):
        if on and start is None: start = offs[i]
        if (not on or i == len(v) - 1) and start is not None:
            runs.append([start, offs[i] if on else offs[i - 1]]); start = None
    best, score = None, 1e9
    for lo, hi in runs:
        if not (w[0] <= hi - lo <= w[1]): continue
        sc = abs((lo + hi) / 2) + (0 if lo <= 0 <= hi else 15)
        if sc < score: best, score = (lo, hi), sc
    if best: return best
    wide = [r for r in runs if r[0] <= 0 <= r[1] and r[1] - r[0] > w[1]]   # 和其他管件連成一片：只留一側
    if not wide: return None
    lo, hi = wide[0]
    lim = w[1] * 0.6
    clip = lambda o: abs(abs(o) - R) < step * 2
    return (lo if abs(lo) <= lim and not clip(lo) else None, hi if abs(hi) <= lim and not clip(hi) else None)


def clean(vals, tol):
    v = np.array([np.nan if x is None else x for x in vals], float)
    keep = ~np.isnan(v)
    if keep.sum() < 4: return np.zeros(len(v), bool)
    res = np.full(len(v), np.nan)
    for i in range(len(v)):
        if np.isnan(v[i]): continue
        near = v[max(0, i - 3):i + 4]
        res[i] = v[i] - np.nanmedian(near)
    mad = np.nanmedian(np.abs(res)) * 1.48
    return keep & (np.abs(np.nan_to_num(res, nan=1e9)) <= max(tol, 3 * mad))


def local_fit(ts, vs, keep, t, t0, t1):
    tc = min(t1, max(t0, t))
    w = np.exp(-(((ts - tc) / 0.08) ** 2)) * keep
    if w.sum() < 1e-6: return None
    A = np.vstack([np.ones_like(ts), ts]).T
    W = np.diag(w)
    try:
        coef = np.linalg.solve(A.T @ W @ A, A.T @ W @ np.nan_to_num(vs))
    except np.linalg.LinAlgError:
        return float((w * np.nan_to_num(vs)).sum() / w.sum())
    return float(coef[0] + coef[1] * tc)


def from_points(pts, closed=False, tension=1.0):
    pts = [np.asarray(q, float) for q in pts]
    n = len(pts)
    P = (lambda i: pts[i % n]) if closed else (lambda i: pts[max(0, min(n - 1, i))])
    out = [pts[0]]
    for i in range(n if closed else n - 1):
        p0, p1, p2, p3 = P(i - 1), P(i), P(i + 1), P(i + 2)
        out += [p1 + (p2 - p0) * tension / 6, p2 - (p3 - p1) * tension / 6, p2]
    return [[round(float(q[0]), 1), round(float(q[1]), 1)] for q in out]


def recenter(mask, cal, d, passes=2):
    """用量到的上下緣中點重新擬合中心線（中心偏移 = c0 + c1·t），讓預測中心線貼齊照片上的管件"""
    for _ in range(passes):
        a, b = d['a'], d['b']
        dirv = (b - a) / np.linalg.norm(b - a); n = perp(dirv)
        ts, mids = [], []
        for t in np.linspace(d['t'][0], d['t'][1], 40):
            r = probe(mask, cal, a + (b - a) * t, n, d['w'])
            if r and r[0] is not None and r[1] is not None:
                ts.append(t); mids.append((r[0] + r[1]) / 2)
        if len(ts) < 8:
            return d
        ts, mids = np.array(ts), np.array(mids)
        med = np.median(mids); keep = np.abs(mids - med) < max(4, 3 * np.median(np.abs(mids - med)) * 1.48)
        c1, c0 = np.polyfit(ts[keep], mids[keep], 1)
        d = dict(d, a=a + n * c0, b=b + n * (c0 + c1))
    return d


def trace_tube(mask, cal, d, anchors=None):
    d = recenter(mask, cal, d)
    a, b = d['a'], d['b']
    dirv = (b - a) / np.linalg.norm(b - a); n = perp(dirv)
    ts = np.linspace(d['t'][0], d['t'][1], 90)
    lo, hi = [], []
    for t in ts:
        r = probe(mask, cal, a + (b - a) * t, n, d['w'])
        lo.append(r[0] if r else None); hi.append(r[1] if r else None)
    tol = max(1.5, cal.s * 1.6)
    kl, kh = clean(lo, tol), clean(hi, tol)
    q = (kl.mean() + kh.mean()) / 2
    lo_a = np.array([np.nan if x is None else x for x in lo]); hi_a = np.array([np.nan if x is None else x for x in hi])
    anchors = anchors or d.get('anchors') or max(7, min(15, int(np.linalg.norm(b - a) / 45)))   # 長管件多放錨點（約每 45mm 一個）
    at = np.linspace(0, 1, anchors)
    def offs(vs, keep, other, okeep, side):
        out = []
        for t in at:
            v = local_fit(ts, vs, keep, t, d['t'][0], d['t'][1]) if keep.mean() >= 0.12 else None
            if v is None:
                o = local_fit(ts, other, okeep, t, d['t'][0], d['t'][1])
                v = (side * 15) if o is None else o - side * 30
            out.append(v)
        return out
    up, dn = offs(hi_a, kh, lo_a, kl, 1), offs(lo_a, kl, hi_a, kh, -1)
    upper = [a + (b - a) * t + n * o for t, o in zip(at, up)]
    lower = [a + (b - a) * t + n * o for t, o in zip(at, dn)]
    return upper, lower, float(q)


def trace_radial(mask, cal, center, rmax=58, rmin=18, n=36):
    """以 center（mm）為中心放射狀量外形（五通、後勾＋吊耳）；碰到其他管件就停在 rmax"""
    pts = []
    center = np.asarray(center, float)
    for ang in np.linspace(0, 2 * math.pi, n, endpoint=False):
        u = np.array([math.cos(ang), math.sin(ang)])
        r_hit = rmax
        for r in np.arange(4, rmax, cal.s * 0.8):
            px = cal.to_px(center + u * r)
            x, y = int(round(px[0])), int(round(px[1]))
            if not (0 <= y < mask.shape[0] and 0 <= x < mask.shape[1]) or mask[y, x] == 0:
                r_hit = r; break
        pts.append(center + u * max(r_hit, rmin))
    return pts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--bike', required=True); ap.add_argument('--size', required=True)
    ap.add_argument('--photo', required=True); ap.add_argument('--axles', required=True)
    ap.add_argument('--params'); ap.add_argument('--debug'); ap.add_argument('--out')
    a = ap.parse_args()
    bike = json.load(open(os.path.join(ROOT, 'public/data/bikes', a.bike + '.json'), encoding='utf-8'))
    size = next(z for z in bike['sizes'] if z['label'] == a.size)
    p = compute_points(size)
    P = json.load(open(a.params, encoding='utf-8')) if a.params and os.path.exists(a.params) else {}
    img = imread(a.photo)
    mask = ((img[:, :, 3] > 200) if img.shape[2] == 4 else (cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) < 240)).astype(np.uint8) * 255
    ax = [float(v) for v in a.axles.split(',')]
    cal = Cal(ax[0:2], ax[2:4], p['rear'], p['front'])
    # 小孔洞（BB 孔、軸孔、螺絲孔）填滿：模型是實心的
    cnts, hier = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if hier is not None:
        for c, h in zip(cnts, hier[0]):
            if h[3] >= 0 and cv2.contourArea(c) < (35 / cal.s) ** 2 * np.pi:
                cv2.drawContours(mask, [c], -1, 255, -1)
    defs = part_defs(bike, p, P)
    parts, report = {}, []
    for name, d in defs.items():
        upper, lower, q = trace_tube(mask, cal, d)
        report.append(f'{name}:{q:.0%}')
        if d['kind'] == 'outline':
            parts[name] = {'kind': 'outline', 'path': from_points(upper + lower[::-1], closed=True), 'auto': True}
        else:
            parts[name] = {'kind': 'tube', 'upper': from_points(upper), 'lower': from_points(lower), 'auto': True}
    bbP = P.get('bb', {})
    parts['bb'] = {'kind': 'outline', 'path': from_points(trace_radial(mask, cal, [0, 0], bbP.get('rmax', 34), bbP.get('rmin', 18)), closed=True, tension=0.5), 'auto': True}
    # 後勾：範本（放射狀量測會沿後上叉／後下叉延伸成凸塊，比對分數反而變差）；dropout.trace=true 才改用照片量測
    doP = P.get('dropout', {})
    if doP.get('trace'):
        parts['dropout'] = {'kind': 'outline', 'path': from_points(trace_radial(mask, cal, p['rear'], doP.get('rmax', 30), doP.get('rmin', 10), 48), closed=True, tension=0.5), 'auto': True}
    else:
        c0 = p['rear'] + np.array([6, 4]); rot = -0.35
        dro = [c0 + np.array([24 * math.cos(t) * math.cos(rot) - 18 * math.sin(t) * math.sin(rot), 24 * math.cos(t) * math.sin(rot) + 18 * math.sin(t) * math.cos(rot)]) for t in np.linspace(0, 2 * math.pi, 8, endpoint=False)]
        parts['dropout'] = {'kind': 'outline', 'path': from_points(dro, closed=True)}
    out = a.out or os.path.join(ROOT, 'src/data/profiles', a.bike + '.json')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    prof = {'bike': a.bike, 'size': a.size, 'version': 1, 'units': 'mm', 'origin': 'BB',
            'axes': '+x 車頭、+y 上（與網頁座標相同）；upper = 由起點往終點看的左側（+法線）',
            'source': {'file': os.path.basename(a.photo), 'width': int(img.shape[1]), 'height': int(img.shape[0]),
                       'rearAxlePx': ax[0:2], 'frontAxlePx': ax[2:4], 'mmPerPx': round(cal.s, 4), 'mirrored': False, 'auto': 'tools/match/autotrace.py'},
            'parts': parts}
    json.dump(prof, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('輪廓已寫入', os.path.relpath(out, ROOT), '｜取樣命中率', ' '.join(report), f'｜比例 {cal.s:.3f} mm/px')
    if a.debug:
        dbg = cv2.cvtColor(mask, cv2.COLOR_GRAY2BGR) // 3 + 160
        colors = [(0, 0, 255), (0, 160, 0), (255, 0, 0), (0, 140, 255), (200, 0, 200), (0, 200, 200), (90, 90, 0), (0, 0, 0), (120, 60, 200)]
        for i, (name, part) in enumerate(parts.items()):
            for key in ('upper', 'lower', 'path'):
                if key not in part: continue
                pts = np.array(part[key])[::3]
                px = cal.to_px(pts).astype(np.int32)
                cv2.polylines(dbg, [px], key == 'path', colors[i % len(colors)], 4)
        cv2.imencode('.png', dbg)[1].tofile(a.debug)


if __name__ == '__main__':
    main()
