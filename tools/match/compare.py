"""照片 ↔ 3D 算圖的剪影比對（OpenCV + numpy，不需要 GPU、不連網）

用法：python compare.py --photo <照片> --render <剪影算圖.png> --normal <一般算圖.png> --meta <meta.json> --out <資料夾>
      [--axles x1,y1,x2,y2]（照片的後輪、前輪軸心像素；不給就自動偵測輪子圓形）

1. 照片去背：PNG 有透明通道就直接用（排除半透明的地面陰影）；否則以四周背景色做差＋形態學整理
2. 以前後輪軸心兩點對齊（縮放＋旋轉＋平移），把照片轉到算圖的座標
3. 剪影 IoU；輸出 a) 並排 b) 疊圖（照片 50%）c) 差異熱圖（紅＝照片有模型沒有、藍＝模型多出來）
4. 依區域（頭管、上管…）列出差異百分比，由大到小
"""
import argparse, json, os, sys
import cv2
import numpy as np

def imread(path, flags=cv2.IMREAD_UNCHANGED):
    """cv2.imread 讀不了含中文的路徑（Windows）→ 用 numpy 讀檔再解碼"""
    data = np.fromfile(path, dtype=np.uint8)
    return cv2.imdecode(data, flags) if data.size else None


def imwrite(path, img, params=()):
    ok, buf = cv2.imencode(os.path.splitext(path)[1], img, list(params))
    if not ok:
        raise RuntimeError(f'無法編碼 {path}')
    buf.tofile(path)


REGIONS = ['頭管', '上管', '下管', '座管', '後上叉', '後下叉', '前叉', '把手', '輪組', '傳動', '坐墊']
REGIONS_EN = {'五通': 'bb', '頭管': 'head tube', '上管': 'top tube', '下管': 'down tube', '座管': 'seat tube', '後上叉': 'seatstay', '後下叉': 'chainstay',
              '前叉': 'fork', '把手': 'cockpit', '輪組': 'wheels', '傳動': 'drivetrain', '坐墊': 'saddle'}


def photo_mask(img):
    """回傳 (BGR 影像, 0/255 遮罩)"""
    if img.ndim == 3 and img.shape[2] == 4:
        a = img[:, :, 3]
        rgb = img[:, :, :3].copy()
        bg = np.full_like(rgb, 255)
        al = (a.astype(np.float32) / 255)[..., None]
        rgb = (rgb * al + bg * (1 - al)).astype(np.uint8)
        # 透明 PNG 的地面陰影是半透明的暗色：只取不透明度高的部分
        mask = (a > 200).astype(np.uint8) * 255
        return rgb, mask
    rgb = img[:, :, :3]
    h, w = rgb.shape[:2]
    border = np.concatenate([rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]]).astype(np.float32)
    bg = np.median(border, axis=0)
    diff = np.linalg.norm(rgb.astype(np.float32) - bg, axis=2)
    mask = (diff > 30).astype(np.uint8) * 255
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    return rgb, mask


def fit_circle(pts):
    """最小平方圓擬合（Kåsa）：回傳 (cx, cy, r)"""
    x, y = pts[:, 0].astype(float), pts[:, 1].astype(float)
    A = np.column_stack([x, y, np.ones_like(x)])
    c, *_ = np.linalg.lstsq(A, x * x + y * y, rcond=None)
    cx, cy = c[0] / 2, c[1] / 2
    return cx, cy, float(np.sqrt(c[2] + cx * cx + cy * cy))


def detect_axles(mask):
    """兩個輪子的軸心：後輪左側、前輪右側的外輪廓只會是輪胎 → 各自擬合圓，圓心＝軸心。
    回傳 [(x,y) 後, (x,y) 前]（左＝後、右＝前）與兩個半徑"""
    cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    pts = max(cnts, key=cv2.contourArea)[:, 0, :]
    x0, x1 = pts[:, 0].min(), pts[:, 0].max()
    y0, y1 = pts[:, 1].min(), pts[:, 1].max()
    bw, bh = x1 - x0, y1 - y0
    low = pts[:, 1] > y0 + bh * 0.4                         # 下半部（避開坐墊、把手）
    rear = pts[low & (pts[:, 0] < x0 + bw * 0.12)]           # 最左側一段＝後輪胎外緣
    front = pts[low & (pts[:, 0] > x1 - bw * 0.12)]          # 最右側一段＝前輪胎外緣
    if len(rear) < 30 or len(front) < 30:
        raise RuntimeError('輪胎外緣點太少，請用 --axles 指定軸心')
    rx, ry, rr = fit_circle(rear)
    fx, fy, fr = fit_circle(front)
    if abs(rr - fr) / max(rr, fr) > 0.08:
        raise RuntimeError(f'兩個輪子擬合出的半徑差太多（{rr:.0f}／{fr:.0f} px），請用 --axles 指定軸心')
    return [(rx, ry), (fx, fy)], (rr, fr)


def similarity(src, dst):
    """兩點對應 → 2×3 相似轉換（縮放＋旋轉＋平移）"""
    (sx1, sy1), (sx2, sy2) = src
    (dx1, dy1), (dx2, dy2) = dst
    vs, vd = complex(sx2 - sx1, sy2 - sy1), complex(dx2 - dx1, dy2 - dy1)
    k = vd / vs                                   # 縮放＋旋轉
    t = complex(dx1, dy1) - k * complex(sx1, sy1)
    return np.array([[k.real, -k.imag, t.real], [k.imag, k.real, t.imag]], np.float32), abs(k), np.degrees(np.angle(k))


def seg_dist(px, py, a, b):
    ax, ay = a; bx, by = b
    dx, dy = bx - ax, by - ay
    t = np.clip(((px - ax) * dx + (py - ay) * dy) / max(dx * dx + dy * dy, 1e-9), 0, 1)
    return np.hypot(px - (ax + t * dx), py - (ay + t * dy))


def region_map(shape, keys, mm_per_px, frame=False):
    """每個像素歸到最接近的區域（以車架關鍵點的線段＋半徑判斷；都不屬於 → -1）"""
    h, w = shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    mm = lambda v: v / mm_per_px
    k = {n: np.array(v, np.float32) for n, v in keys.items()}
    ht_dir = (k['htBot'] - k['htTop']) / max(np.linalg.norm(k['htBot'] - k['htTop']), 1)
    ss_start = k['bb'] + (k['seatJ'] - k['bb']) * 0.82                         # 後上叉約從座管上段開始
    wheel_r = mm(345)
    scores = []
    def tube(a, b, r): return seg_dist(xx, yy, a, b) / mm(r)
    def blob(c, r): return np.hypot(xx - c[0], yy - c[1]) / mm(r)
    scores.append(tube(k['htTop'] - ht_dir * mm(20), k['htBot'] + ht_dir * mm(15), 55))        # 頭管
    scores.append(tube(k['htTop'], k['seatJ'], 45))                                            # 上管
    scores.append(tube(k['htBot'], k['bb'], 60))                                               # 下管
    scores.append(np.minimum(tube(k['bb'], k['seatJ'], 45), tube(k['seatJ'], k['postTop'], 40)))  # 座管＋座桿
    scores.append(tube(ss_start, k['rear'], 35))                                               # 後上叉
    scores.append(tube(k['bb'], k['rear'], 40))                                                # 後下叉
    scores.append(tube(k['htBot'], k['front'], 45))                                            # 前叉
    cockpit_c = k['htTop'] + np.array([mm(110), -mm(30)], np.float32)
    s = blob(cockpit_c, 190) * 1.0
    s[yy > k['htTop'][1] + mm(170)] = 9                                                        # 把手不會低於頭管上緣太多
    scores.append(s)                                                                           # 把手
    inside = np.minimum(np.hypot(xx - k['rear'][0], yy - k['rear'][1]), np.hypot(xx - k['front'][0], yy - k['front'][1]))
    scores.append(np.where(inside < wheel_r, 0.97, 9))                                         # 輪組（輪圈範圍；管件在範圍內會優先）
    scores.append(np.minimum(blob(k['bb'], 125) * 0.95, blob(k['rear'], 90) * 0.95))           # 傳動（大盤、飛輪＋後變）
    scores.append(blob(k['postTop'] + np.array([0, -mm(40)], np.float32), 150))                # 坐墊
    if frame:   # 只有車架：沒有輪組、坐墊、把手；「傳動」改成五通區
        scores[7] = np.full_like(xx, 9); scores[8] = np.full_like(xx, 9); scores[10] = np.full_like(xx, 9)
        scores[9] = blob(k['bb'], 70)
    st = np.stack(scores)
    best = st.argmin(axis=0)
    best[st.min(axis=0) >= 1] = -1
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--photo', required=True); ap.add_argument('--render', required=True); ap.add_argument('--normal', required=True)
    ap.add_argument('--meta', required=True); ap.add_argument('--out', required=True); ap.add_argument('--axles')
    ap.add_argument('--view', default='side')
    ap.add_argument('--frame', action='store_true', help='只有車架的照片：排除座桿頂與頭管上方（照片有座桿、豎管，模型沒有）')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    meta = json.load(open(a.meta, encoding='utf-8'))
    photo = imread(a.photo, cv2.IMREAD_UNCHANGED)
    if photo is None:
        sys.exit(f'讀不到照片：{a.photo}')
    p_rgb, p_mask = photo_mask(photo)
    sil = imread(a.render, cv2.IMREAD_GRAYSCALE)
    normal = imread(a.normal, cv2.IMREAD_COLOR)
    r_mask = (sil < 128).astype(np.uint8) * 255
    H, W = sil.shape

    if a.view == 'side':
        if a.axles:
            v = [float(x) for x in a.axles.split(',')]
            p_ax = [(v[0], v[1]), (v[2], v[3])]
            radii = None
        else:
            p_ax, radii = detect_axles(p_mask)
        r_ax = [tuple(meta['keys']['rear']), tuple(meta['keys']['front'])]
        M, scale, rot = similarity(p_ax, r_ax)
    else:
        # 正面：沒有軸心可對齊 → 以剪影外框的高度與中心對齊
        def bbox(m):
            ys, xs = np.nonzero(m); return xs.min(), ys.min(), xs.max(), ys.max()
        px0, py0, px1, py1 = bbox(p_mask); rx0, ry0, rx1, ry1 = bbox(r_mask)
        scale = (ry1 - ry0) / max(py1 - py0, 1); rot = 0.0
        M = np.array([[scale, 0, (rx0 + rx1) / 2 - scale * (px0 + px1) / 2], [0, scale, ry1 - scale * py1]], np.float32)
        p_ax, radii = None, None
    # 照片遮罩的小孔洞（五通的 BB 孔、螺絲孔、後勾軸孔）填滿：模型是實心的，這些不是外型差異；車架三角形的大內部不受影響
    #（只在車架組照片做：整車照片裡輪胎、座管、後下叉圍出的空隙也是封閉區域，不能填）
    hole_max = (35 / (meta['mmPerPx'] * scale)) ** 2 * np.pi            # 直徑約 70mm 以下的洞
    cnts, hier = cv2.findContours(p_mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if hier is not None and a.frame:
        for c, h in zip(cnts, hier[0]):
            if h[3] >= 0 and cv2.contourArea(c) < hole_max:
                cv2.drawContours(p_mask, [c], -1, 255, -1)
    pw_mask = cv2.warpAffine(p_mask, M, (W, H), flags=cv2.INTER_NEAREST, borderValue=0)
    pw_rgb = cv2.warpAffine(p_rgb, M, (W, H), flags=cv2.INTER_LINEAR, borderValue=(255, 255, 255))

    P, R = pw_mask > 0, r_mask > 0
    if a.frame:
        k = meta['keys']; mmpx = meta['mmPerPx']
        yy, xx = np.mgrid[0:H, 0:W]
        mid = (k['seatJ'][0] + k['htTop'][0]) / 2
        cut = np.where(xx < mid, k['seatJ'][1] - 30 / mmpx, k['htTop'][1] - 15 / mmpx)   # 座管頂以上＝座桿、頭管頂以上＝墊圈與豎管
        keep = yy >= cut
        P, R = P & keep, R & keep
    inter, union = np.logical_and(P, R).sum(), np.logical_or(P, R).sum()
    iou_raw = inter / max(union, 1)
    # 粗剪影：兩邊都去掉 3mm 以下的細線（輻條、鏈條、線材——這些由法線貼圖／細節步驟處理），再算 IoU 與各區域差異
    k = max(3, int(round(3.0 / meta['mmPerPx'])) | 1)
    ker = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    P = cv2.morphologyEx(P.astype(np.uint8), cv2.MORPH_OPEN, ker) > 0
    R = cv2.morphologyEx(R.astype(np.uint8), cv2.MORPH_OPEN, ker) > 0
    inter, union = np.logical_and(P, R).sum(), np.logical_or(P, R).sum()
    iou = inter / max(union, 1)

    # 熱圖：白底、兩者都有＝淺灰、照片有模型沒有＝紅、模型多＝藍
    heat = np.full((H, W, 3), 255, np.uint8)
    heat[P & R] = (200, 200, 200)
    heat[P & ~R] = (40, 40, 230)
    heat[R & ~P] = (230, 120, 30)
    over = cv2.addWeighted(normal, 0.5, pw_rgb, 0.5, 0)
    side = np.hstack([pw_rgb, np.full((H, 12, 3), 255, np.uint8), normal])
    # 標出軸心
    for img in (heat, over):
        for c in meta['keys'].values():
            cv2.circle(img, (int(c[0]), int(c[1])), 6, (0, 160, 0), -1)

    rows = []
    if a.view == 'side':
        reg = region_map((H, W), meta['keys'], meta['mmPerPx'], frame=a.frame)
        for i, name in enumerate(REGIONS):
            if a.frame and name == '傳動': name = '五通'
            m = reg == i
            u = np.logical_or(P, R)[m].sum()
            if u < 50:
                continue
            miss = (P & ~R)[m].sum(); extra = (R & ~P)[m].sum()
            rows.append({'region': name, 'en': REGIONS_EN[name], 'diff': round(float((miss + extra) / u) * 100, 1),
                         'missing': round(float(miss / u) * 100, 1), 'extra': round(float(extra / u) * 100, 1), 'pixels': int(u)})
        rows.sort(key=lambda r: -r['diff'])
        # 熱圖上寫區域名稱的位置（英文，OpenCV 不支援中文字型）
        for i, name in enumerate(REGIONS):
            ys, xs = np.nonzero(reg == i)
            if a.frame and name == '傳動': name = '五通'
            if len(xs):
                cv2.putText(heat, REGIONS_EN[name], (int(np.median(xs)) - 30, int(np.median(ys))), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 2)
    cv2.putText(heat, f'IoU {iou:.3f} (raw {iou_raw:.3f})', (30, 60), cv2.FONT_HERSHEY_SIMPLEX, 1.8, (0, 0, 0), 4)

    imwrite(os.path.join(a.out, 'a_side_by_side.jpg'), side, [cv2.IMWRITE_JPEG_QUALITY, 88])
    imwrite(os.path.join(a.out, 'b_overlay.jpg'), over, [cv2.IMWRITE_JPEG_QUALITY, 88])
    imwrite(os.path.join(a.out, 'c_heatmap.png'), heat)
    result = {'iou': round(float(iou), 4), 'iou_raw': round(float(iou_raw), 4), 'view': a.view, 'photo_axles': p_ax, 'render_axles': meta['keys'] if a.view == 'side' else None,
              'scale': round(float(scale), 4), 'rotation_deg': round(float(rot), 2), 'regions': rows}
    json.dump(result, open(os.path.join(a.out, 'result.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f"IoU {iou:.4f}（粗剪影，去掉 3mm 以下細線；原始 {iou_raw:.4f}）（對齊：縮放 {scale:.3f}、旋轉 {rot:.2f}°{'、照片輪徑 %.0f/%.0f px' % radii if radii else ''}）")
    for r in rows:
        print(f"  {r['region']:<4} 差異 {r['diff']:5.1f}%（照片有模型沒有 {r['missing']:4.1f}%、模型多 {r['extra']:4.1f}%）")


if __name__ == '__main__':
    main()
