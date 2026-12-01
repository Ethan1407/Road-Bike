# BikeLab — 公路車 3D 選購模擬
Vite + 原生 JS + three（僅此兩依賴，勿加框架）。使用者向說明見 README.md。規格書：bike-configurator-prompt.md（依第 7 節分階段做）
指令：npm install ｜ npm run dev ｜ npm run build（固定 vite@6：本機 Smart App Control 會擋 Vite 8 的 rolldown 原生檔）
結構：
- src/main.js 進入點；config.js 開關（SHOW_BRAND_LOGOS）；state.js 狀態/訂閱＋computeSummary/blockReason/recommendSize
- src/scene/setupScene.js 場景（x 車長、y 上、z 側向，公尺，地面 y=0）；buildBike.js 載入 .glb 或程式生成車架+零件插槽；parts.js 零件生成（PART_BUILDERS；煞變把 buildShifters 依套件＋把手，cockpitLayout 共用）＋共用 sweep/revolve；textures.js Canvas 貼圖快取（不隨車款 dispose）
- src/ui/bikePicker.js、sizePicker.js（尺寸/適合身高/推薦）、partsPanel.js、summary.js（總結、價格明細、Stack/Reach 說明、組合＋幾何比較 dialog）
- src/data/bikes.json、parts.json：所有資料，改價格只動 JSON；public/models/*.glb、public/logos/<brand>.svg 由使用者放入
資料重點：
- bikes.json：{finishes[], bikes[]}；bike：id, model(車型名), modelFile(.glb 路徑|null), basePrice(NT$), frameWeight(g), tireClearance(c), sizes[{label, geometry{stack,reach,headAngle,seatAngle,seatTube,topTube,chainstay,wheelbase,bbDrop,forkRake,headTube}, rider{heightMin/Max,inseamMin/Max}}], defaultSize, shape{}, colors[{primary,secondary,pattern solid|fade,metallic 0-1,pearl}], stats{aero,comfort,climbing}, defaultBuild, defaultTireWidth
- parts.json：{categories[], parts[], tireWidths[], rules[]}；輪胎 part 用 sizes[{width,weight}]，寬度存在 state.tireWidth；part：id(全域唯一、短，用於 hash), category(groupset|wheels|cockpit|tires|saddle|pedals), price, weight, visual{}, effect{-3~+3}
- rules：type "disallow"（when.bike/when.part → disallow[]）或 "tireClearance"；reason 為顯示文字；近似值標 "approx": true
互動：點 3D 零件 → built.pick(raycaster) → main.setFocus（shader 降彩度 FOCUS/uDim，見 buildBike enableDim）＋partsPanel.focusCategory；OrbitControls 可平移（clamp 在車身範圍）；左右欄 body.l-/r-collapsed。
規則：零件生成後經 mergeByMaterial 合併（約 60 draw calls，勿退化）；換零件只換該插槽 mesh；換車款整台重建並 dispose()（geometry/material/texture）。hash：#bikeId/size/groupset/wheels/cockpit/tires-寬度/saddle/pedals/配色+塗裝(p|g|m)（state.encodeHash/decodeHash）
開發用網址參數：?bike=<id>&finish=<id>&parts=<id,id>&color=n&click=<selector,…>&cam=x,y,z[,tx,ty]&still、?perf、?pickat=x,y（模擬點擊）（效能/記憶體輪換測試）（截圖：headless Chrome --use-angle=swiftshader）
