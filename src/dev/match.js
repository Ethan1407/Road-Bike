// 開發用：照片比對模式（只在 npm run dev 有效：main.js 以 import.meta.env.DEV 動態載入，正式版不會打包進來）
//   ?match=<bike-id>&view=side|front&size=<尺寸>&parts=<id,id>
//   正交相機、純白背景、關閉陰影與地面；各算一張「剪影（純黑）」與「一般材質」；
//   結果放在 window.__match（PNG dataURL＋軸心與車架關鍵點的像素座標），給 tools/match/run.mjs 讀取
import * as THREE from 'three';
import { setCrankPhi } from '../scene/parts.js';
import { bikeById } from '../state.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** 只算「看得到」的 mesh 的包圍盒（glb 被零件取代而隱藏的插槽不算） */
function visibleBox(root) {
  const box = new THREE.Box3(), tmp = new THREE.Box3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (let p = o; p; p = p.parent) if (!p.visible) return;
    o.geometry.computeBoundingBox();
    tmp.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
    if (o.isInstancedMesh) tmp.expandByScalar(0.02);
    box.union(tmp);
  });
  return box;
}

export async function startMatch({ view, q, setState, getState, bikePatch, partById, loadBike }) {
  const id = q.get('match'), mode = q.get('view') === 'front' ? 'front' : 'side';
  await loadBike(id);
  // 姿勢：和照片一樣的曲柄角度、坐墊高度（不是車的外型，只影響比對）
  if (q.get('crankPhi')) setCrankPhi(+q.get('crankPhi'));
  const sizeObj = bikeById(id).sizes.find((z) => z.label === (q.get('size') || bikeById(id).defaultSize));
  if (q.get('saddleMm') && sizeObj) { const d = +q.get('saddleMm') / 8.83; sizeObj.rider = { ...sizeObj.rider, inseamMin: sizeObj.rider.inseamMin + d, inseamMax: sizeObj.rider.inseamMax + d }; }
  const base = bikePatch(id);
  const build = { ...base.build };
  for (const pid of (q.get('parts') ?? '').split(',').filter(Boolean)) { const p = partById(pid); if (p) build[p.category] = p.id; }
  setState({ ...base, sizeLabel: q.get('size') || base.sizeLabel, build, shoesOn: false, lightsOn: false });
  // 等車子建好（換車是非同步，換零件有拆裝動畫）
  for (let i = 0; i < 200 && view.current?.group.name !== id; i++) await wait(100);
  await wait(2500);

  const { renderer, scene, ground } = view;
  const group = view.current.group;
  const partsRoot = group.getObjectByName('parts');
  if (q.get('frameOnly')) partsRoot.visible = false;   // 只比對車架（對應官網的車架組照片）
  const box = visibleBox(group);
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  // 畫面範圍：側面 = x（車長）× y；正面 = z（側向）× y；留 4% 邊
  const spanW = (mode === 'side' ? size.x : size.z) * 1.08, spanH = size.y * 1.08;
  const W = 2400, H = Math.round((W * spanH) / spanW);
  const cam = new THREE.OrthographicCamera(-spanW / 2, spanW / 2, spanH / 2, -spanH / 2, 0.01, 50);
  if (mode === 'side') cam.position.set(center.x, center.y, box.max.z + 5);     // 從驅動側（+z）看
  else cam.position.set(box.max.x + 5, center.y, center.z);                    // 從車頭正前方看
  cam.lookAt(center.x, center.y, mode === 'side' ? center.z : center.z);
  if (mode === 'front') cam.lookAt(center.x - 1, center.y, center.z);
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();

  const saved = { bg: scene.background, ov: scene.overrideMaterial, ground: ground.visible, shadow: renderer.shadowMap.enabled, size: renderer.getSize(new THREE.Vector2()), pr: renderer.getPixelRatio(), tone: renderer.toneMapping };
  ground.visible = false;
  renderer.shadowMap.enabled = false;
  scene.background = new THREE.Color('#ffffff');
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  const shot = (sil) => {
    scene.overrideMaterial = sil ? new THREE.MeshBasicMaterial({ color: '#000000' }) : null;
    renderer.toneMapping = sil ? THREE.NoToneMapping : saved.tone;
    renderer.render(scene, cam);
    return renderer.domElement.toDataURL('image/png');
  };
  const silhouette = shot(true), normal = shot(false);

  // 關鍵點（BB 座標 → 世界 → 像素）
  const parts = partsRoot;
  const p = view.current.points;
  const toPx = (v2) => {
    const w = parts.localToWorld(new THREE.Vector3(v2.x, v2.y, 0)).project(cam);
    return [Math.round(((w.x + 1) / 2) * W * 10) / 10, Math.round(((1 - w.y) / 2) * H * 10) / 10];
  };
  const keys = { bb: toPx(new THREE.Vector2(0, 0)), rear: toPx(p.rear), front: toPx(p.front), htTop: toPx(p.htTop), htBot: toPx(p.htBot), seatJ: toPx(p.seatJ), postTop: toPx(p.postTop) };

  // 還原
  scene.background = saved.bg; scene.overrideMaterial = saved.ov; ground.visible = saved.ground;
  renderer.shadowMap.enabled = saved.shadow; renderer.toneMapping = saved.tone;
  renderer.setPixelRatio(saved.pr); renderer.setSize(saved.size.x, saved.size.y, false);
  view.wake(true);

  const s = getState();
  window.__match = {
    ready: true, bike: id, view: mode, size: s.sizeLabel, build: s.build,
    width: W, height: H, mmPerPx: (spanW * 1000) / W, keys,
    fromModel: !!view.current.fromModel,
    silhouette, normal,
  };
  console.info('[match] 完成', id, mode, `${W}×${H}`);
}
