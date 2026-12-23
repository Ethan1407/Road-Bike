// 狀態容器＋訂閱。純邏輯（相容性、價格、重量、指標、尺寸推薦、hash）在 src/logic/，這裡轉出方便既有程式引用。

/** 狀態容器：設定頁用一個（mainStore），比較頁左右各一個 */
export function createStore(init = {}) {
  const state = {
    bikeId: null,
    sizeLabel: null,
    colorIndex: 0,
    finishId: 'paint', // bikes.json finishes[].id
    build: {},         // { groupset, wheels, cockpit, tires, saddle, pedals } → part id
    tireWidth: 28,     // 輪胎寬度（c）
    saved: [],         // 組合比較（最多 2 組）
    lightsOn: false,   // 車燈開關（不存進網址）
    shoesOn: false,    // 卡鞋開關（預設隱藏、不存進網址）
    ...init,
  };
  const listeners = new Set();
  return {
    get: () => state,
    set(patch) {
      const prev = { ...state, build: { ...state.build } };
      Object.assign(state, patch);
      listeners.forEach((fn) => fn(state, prev));
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
export const mainStore = createStore();
export const getState = mainStore.get;
export const setState = mainStore.set;
export const subscribe = mainStore.subscribe;

export * from './logic/data.js';
export * from './logic/rules.js';
export * from './logic/summary.js';
export * from './logic/sizing.js';
export * from './logic/hash.js';
export * from './logic/qr.js';
