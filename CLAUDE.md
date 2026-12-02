# BikeLab — 公路車 3D 選購模擬
Vite + 原生 JS + three（執行依賴僅此兩個，勿加框架；開發依賴另有 vitest、@playwright/test）。純前端靜態站（Vercel），無後端／資料庫／登入／金鑰。使用者向說明見 README.md。規格書：bike-configurator-prompt.md（依第 7 節分階段做）
指令：npm install ｜ npm run dev ｜ npm run build（prebuild 跑 validate-data）｜ npm run validate-data（檢查 public/data 並重產 index.json）｜ npm run build-models -- <id>（Blender 生成車架 glb＋Meshopt 壓縮，見 README）｜ npm test（vitest，tests/）｜ npm run test:e2e（Playwright，e2e/，用本機 Chrome）（固定 vite@6：Smart App Control 會擋 Vite 8 rolldown）
結構：
- 兩頁（vite.config.js 多入口）：index.html→src/main.js 單車配置；compare.html→src/compare.js 車款比較（左右各一 store＋3D，中間共用零件欄以代理 store 切換）
- src/logic/（純邏輯，不依賴 DOM／Three.js）：data（查詢）、rules（相容性/autoFix/bikePatch）、summary（價格重量指標）、sizing（尺寸推薦）、hash；state.js 只有 createStore/mainStore 並轉出 logic；customBike.js 依 templates.json 由型號名稱推估車款（id custom-<slug>，可由網址重建）；config.js SHOW_BRAND_LOGOS
- src/scene/bikeView.js 一個 3D 檢視器（重建/換零件/聚焦/點選）；setupScene.js 場景（x 車長、y 上、z 側向，公尺，地面 y=0）；buildBike.js（拆裝動畫 SWAP、卡鞋插槽隨卡踏） 載入 .glb 或程式生成車架+零件插槽；parts.js 零件生成（PART_BUILDERS；煞變把 buildShifters 依套件＋把手，cockpitLayout 共用）＋共用 sweep/revolve；textures.js Canvas 貼圖快取（不隨車款 dispose）
- src/ui/bikePicker.js、sizePicker.js（尺寸/適合身高/推薦）、partsPanel.js、summary.js（總結、價格明細、Stack/Reach 說明、組合＋幾何比較 dialog）、overview.js（總覽、換件建議、IG 圖卡）
- 資料在 public/data/（不打包進 JS）：index.json（自動產生的車款清單）、bikes/<id>.json（單一車款，選到才 fetch）、parts.json、finishes.json、templates.json；src/dataLoader.js 負責 fetch／快取／重試，src/ui/loadError.js 顯示錯誤；three.js 為獨立 chunk（manualChunks）；public/models/frames/<id>/<size>.glb＋manifest.json 由 build-models 產生（buildBike 有就載入、沒有退回程式生成）；public/logos/<brand>.svg 由使用者放入
資料重點：bike（bikes/<id>.json）：id, model(車型名), modelFile(.glb 路徑|null), basePrice(NT$), frameWeight(g), tireClearance(c), sizes[{label, geometry{stack,reach,headAngle,seatAngle,seatTube,topTube,chainstay,wheelbase,bbDrop,forkRake,headTube}, rider{heightMin/Max,inseamMin/Max}}], defaultSize, shape{}, colors[{primary,secondary,pattern solid|fade,metallic 0-1,pearl}], stats{aero,comfort,climbing}, defaultBuild, defaultTireWidth
- parts.json：{categories[], parts[], tireWidths[], rules[]}；輪胎 part 用 sizes[{width,weight}]，寬度存在 state.tireWidth；part：id(全域唯一、短，用於 hash), category(groupset|wheels|cockpit|tires|saddle|pedals|computer；車表與煞變把一樣依把手重建), price, weight, visual{}, effect{-3~+3}
- rules：type "disallow"（when.bike/part/kind[road|tri]/shape[isp…] → disallow[]；soft:true 則由 state.autoFix 自動換掉受影響零件）；categories 有 group（main/perf/fit/brake/acc），改裝零件經 p.mods 影響其他插槽（buildBike REBUILD）；零件價格附 priceRef 來源；新增車款後跑相容性檢查（每台 defaultBuild 不可被規則擋）或 "tireClearance"；reason 為顯示文字；近似值標 "approx": true
語言／貨幣：src/i18n.js（t('中文原文',{變數})，英文在 src/locales/en.js；資料 JSON 物件以 en:{name,spec,priceRef,reason,type,label} 對照，載入時 localize 套用；切換語言會重新載入頁面；tests/i18n.test.js 與 validate-data 會檢查缺翻譯）；src/currency.js（資料一律 NT$，money() 依目前貨幣顯示，USD 用 open.er-api.com 即時匯率、失敗用備用匯率）。車款清單依品牌分組（bikePicker）
互動：點零件 → bikeView onPick → setFocus（每台車 built.focus＋uDim shader）＋panel.focusCategory；點車架 → 左欄車款清單；OrbitControls 可平移（clamp 在車身範圍）；左右欄 body.l-/r-collapsed。
規則：零件生成後經 mergeByMaterial 合併（含陰影約 95–115 draw calls，勿再明顯增加）；換零件只換該插槽 mesh；換車款整台重建並 dispose()（geometry/material/texture）。hash：#bikeId/size?只寫與預設不同的欄位（g w c t=輪胎-寬度 s p pc k=配色+塗裝，改裝分類用分類 id）；舊 27 段格式仍可讀（logic/hash.js）。算圖：按需算圖（setupScene requestRender/wake，閒置 1 秒停止，陰影只在場景變動時更新）；各插槽 geometry 有 LRU 快取（buildBike cachedSlot），快取中的 geometry 不可 dispose
開發用網址參數：?debug（效能面板）、?bike=<id>&finish=<id>&parts=<id,id>&color=n&click=<selector,…>&cam=x,y,z[,tx,ty]&still、?perf、?pickat=x,y（模擬點擊）、clickdelay=ms；compare.html?a=<id>&b=<id>（效能/記憶體輪換測試）（截圖：headless Chrome --use-angle=swiftshader）
準則：
1. 不硬編碼金鑰；日後需要金鑰一律放 .env（已在 .gitignore）。
2. 使用者輸入（網址 hash、搜尋框、尺寸推薦）一律白名單驗證，只接受 bikes.json／parts.json 存在的 id；使用者可控的文字用 textContent，不用 innerHTML 插入（必要時先 esc()）。
3. 分層：data/*.json → src/logic/（純邏輯）→ src/scene/（3D）→ src/ui/（介面）；logic 不可 import DOM、Three.js 或 store。
4. 韌性：.glb、字型、貼圖載入失敗要退回程式生成或預設樣式，並 console.warn 說明原因；不要寫空的 catch 吞錯（真的可忽略時註明理由）。
5. 完成定義：改 src/logic/ 必須 npm test 全過；3D／UI 改動用截圖確認。
