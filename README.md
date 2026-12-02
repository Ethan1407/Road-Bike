# BikeLab — 公路車 3D 模擬選購

選一台車、換零件，即時看到 3D 外觀、整車重量與價格。純前端（Vite + Three.js），全部 3D 模型與貼圖都用程式生成。

```bash
npm install
npm run dev      # 開發
npm run build    # 輸出到 dist/（會先跑 validate-data）
npm run validate-data  # 檢查 public/data/ 的資料並更新車款清單
npm test         # 單元測試（src/logic/）
npm run test:e2e # Playwright 冒煙測試
```

## 操作

- 左鍵拖曳旋轉；右鍵或 Shift＋拖曳平移（水平 / 垂直）；滾輪朝游標位置縮放；「重設視角」回到預設角度。
- 點擊 3D 上的零件（輪組、套件、把手、輪胎、坐墊、卡踏或地上的卡鞋）→ 右側直接打開該分類，其他部分降低彩度；按 Esc、再點一次或點聚焦標籤上的 × 取消。點車架 → 左側打開車款清單。
- 換零件時會播放拆裝動畫（舊零件拆下 → 新零件裝上 → 六角扳手鎖螺絲）；系統設定「減少動態效果」時直接替換。
- 地上的卡鞋扣片跟著卡踏系統變（SPD-SL 黃色、Look Keo 灰色、Speedplay 四孔）。
- 左右欄可用頂端的箭頭整欄收合，總結卡（在左欄）點標題列可收合，偏好會記住。
- 總結卡的「查看總覽・分享圖卡」：大圖、指標＋參考數據（齒比、框高、胎寬、Stack/Reach）、「想提升哪一項？」換件建議（可一鍵換上），以及 1080×1350 的 IG 貼文圖卡（分享／下載）。
- 車款搜尋框：輸入型號篩選；資料庫沒有的型號可按「產生 3D 車架」，程式依名稱判斷類型（空力 / 爬坡 / 耐力 / 全能 / 三鐵）推估外型、幾何與價格，會標示「程式推估」，不是原廠資料。

## 車款比較（compare.html）

導覽列「車款比較」：左右各選一台車（按中間的「＋ 選擇車款」，選好後按鈕移到車子上方變成「更換車款」），中間的零件欄共用，編輯目前選取（橘色標示）的那台；點哪一側的 3D 或上方分頁就切換。下方表格比較價格、重量、指標與幾何，網址可分享。

## 改裝零件

零件面板分成「主要零件」與四個可展開的群組（預設收合）：

| 群組 | 分類（★ 3D 會變、☆ 只影響數據） |
|---|---|
| 性能 / 傳動 | ★ 曲柄長度、★ 大盤齒比、★ 功率計、☆ 飛輪齒比、★ 大導輪（OSPW）、☆ 陶瓷培林、☆ 鏈條處理 |
| Fit / 操控 | ★ 座管（原廠／避震／偏移 20mm）、★ 把手寬度、★ 龍頭長度、★ 把帶顏色、★ 把帶厚度 |
| 煞車 / 輪胎 | ★ 碟盤尺寸、☆ 內胎（丁基／TPU／無內胎） |
| 配件 | ★ 水壺架與水壺、★ 車燈（3D 畫面右上角可開關）、★ 車表 |

- 三鐵休息把 8 款＋公路車夾式延伸把（`cockpit` 分類），外觀由 `visual` 決定：`extensionShape`（straight | s-bend | ski | mantis | monocoque | wrap）、`base`（standard | integrated）、`riserHeight`、`extensionAngle`、`padType`（flat | cup | deep-cup | wrap）、`padWidth`、`hydration`；另有「休息把堆高」0／40／80mm。
- 零件選項會直接標出換上後各指標的變化（綠＝變好、橘＝變差），以換上後的實際總結計算。
- 新指標「效率」：陶瓷培林、大導輪、打蠟鏈條、TPU／無內胎會加分。
- 「原廠」選項標 `default: true`，價格 0；改裝零件價格皆為估算（approx）。
- 軟規則（`"soft": true`）：選觸發零件時不擋，而是自動把受影響的零件換成可用選項，例如換 SRAM 套件 → 飛輪自動改回原廠、雙邊功率計 → 曲柄自動改成 170mm。
- 依車架停用：`"when": { "shape": ["isp"] }` 可依車架特徵停用（ISP 車款不能換座管、整合收納盒的車架只能裝一組水壺）。

## 自己調整資料（不用改程式）

| 想改什麼 | 檔案 | 欄位 |
|---|---|---|
| 車架組價格 / 重量 | `public/data/bikes/<id>.json` | `basePrice`（NT$）、`priceRef`（價格來源，顯示在價格明細）、`frameWeight`（g） |
| 零件價格 / 重量 | `public/data/parts.json` | `price`、`weight`、`priceRef`（價格來源說明）；輪胎 `price` 為前後一對、重量改 `sizes[].weight`（依寬度） |
| 指標（空力/舒適/爬坡） | 車款 `stats`（0–10）、零件 `effect`（-3～+3）、輪胎寬度 `tireWidths[].effect` | 結果會限制在 0–10 |
| 配色 | 車款 `colors[]` | `primary`、`secondary`（hex）、`pattern`：`solid` 單色 / `fade` 漸層、`metallic` 0–1、`pearl` 珍珠虹彩 |
| 預設組合 | 車款 `defaultBuild`、`defaultTireWidth` | 值為 parts.json 的 `id` |
| 尺寸與適合身高 | 車款 `sizes[]` | `geometry`（mm、度）、`rider`（身高 / 跨下長 cm） |
| 輪胎間隙 | 車款 `tireClearance` | 超過的寬度會自動停用 |
| 相容性規則 | parts.json `rules[]` | 見下方 |
| 自訂車款原型 | `public/data/templates.json` | 各類型的關鍵字、幾何、外型、價格、預設組合 |
| 換尺寸的重量調整 | `src/state.js` | `SIZE_STEP_G`（預設每號 ±40g） |
| 品牌 Logo | `src/config.js` | `SHOW_BRAND_LOGOS = true`，並把 `public/logos/<品牌小寫>.svg`（或 .png）放進去 |

所有數字目前都是近似值（`"approx": true`），確認過的可以把該旗標拿掉。

### 相容性規則

```json
{ "id": "aeroad-cockpit", "type": "disallow",
  "when": { "bike": ["aeroad-cfr"] },        // 或 "part": ["零件 id"]、"kind": ["road" | "tri"]
  "disallow": ["split"],
  "reason": "顯示在停用選項下的說明" }
```
`type: "tireClearance"` 是內建規則（用車款的 `tireClearance` 判斷），`reason` 可用 `{max}` 代入最大胎寬。

## 新增一台車

1. 在 `public/data/bikes/` 複製一個車款檔（檔名＝`<id>.json`）再改：`id`（小寫英數加 `-`，會出現在分享網址）、`brand`、`model`、`type`、價格重量、`sizes`、`defaultSize`；三鐵 / 計時車加 `"kind": "tri"`（只能裝休息把）。
2. 外型用 `shape` 調整：
   - `tubeProfile`：`round` 圓管 / `aero` 水滴 / `flat` 方圓
   - `downTubeWidth`、`topTubeWidth`（mm）
   - `droppedSeatstay` + `seatstayDrop`（0–1，後上叉接在座管的高度比例）
   - `seatTubeCutout`（座管後方開孔）、`wavyForks`（波浪前叉 / 後下叉）、`asymmetric`（傳動側後下叉加粗）、`integratedCockpit`
   - 管型比例：`depthScale`（前後深度，爬坡車 0.8、空力車 1.1–1.15）、`widthScale`、`seatTubeScale`、`downTubeProfile`（下管另用 `flat` 等）、`downTubeWide`（下管寬扁倍率）、`slimStays`（細後上叉）
   - 招牌特徵：`noseCone`（頭管鼻錐，Tarmac SL8）、`seatTubeCutout`（IsoFlow 開孔，Madone）、`integratedFork`（一體式前叉）、`compactRear`（傾斜上管小後三角）、`isp`（一體式座管＋座管帽）、`dSpacer`（D 形墊圈）、`dropoutCovers`（前叉後勾護蓋）、`onda`（明顯 S 形波浪前叉／後叉，搭配 `wavyForks`）、`bbKeel`（五通前伸龍骨）、`integratedClamp`（整合式座管束，否則顯示座管束環）、`cockpitStyle: "pace"`（一體把中央凹槽）
   - 三鐵：`tri`（上管補給盒、前後很深而側向窄的管型）、`storage`（五通上方收納盒）、`beam`（無座管、無後上叉，上管當主樑撐座桿）、`horizontalStays`（水平後上叉）
3. 有 `.glb` 模型就放進 `public/models/`，把路徑填在 `modelFile`；沒有就填 `null`，會用程式生成車架。
4. 執行 `npm run validate-data`：檢查格式、零件引用、尺寸範圍、相容性，並重新產生車款清單 `public/data/index.json`（`npm run dev`／`build` 前也會自動執行）。

## 預先建好的車架模型（Blender）

`npm run build-models -- dogma-f madone-gen8`：用 Blender 依車款 JSON 生成車架（管件掃掠 → Voxel Remesh 融成一體 → 平滑、減面 → 烘焙 AO），再用 Meshopt 壓縮成 `public/models/frames/<id>/<尺寸>.glb`（每個約 230 KB），並更新 `manifest.json`。網頁有模型就載入，沒有就用程式生成。不指定車款則全部生成。
- 需要安裝 Blender（`winget install --id BlenderFoundation.Blender -e`）；找不到時可設環境變數 `BLENDER=<blender.exe 路徑>`。
- Blender 專屬的造型加強（程式生成版沒有）：`seatTubeCutout` 的車款會把開孔區做成實心板再用布林運算挖出倒圓角的孔（Madone IsoFlow）；`sculptFlanks: true` 會從下管兩側削出微凹的側面（Dogma F）；`ondaAmp` 調整 Onda 波浪幅度（網頁與 Blender 共用）。
- 參數：`--tris 30000`（三角形數）、`--ao 512`（AO 貼圖大小，0 = 不烘焙）、`--voxel 0.0016`（融合精細度，公尺）、`--size <尺寸>`（只做一個尺寸）。
- 本機 Windows 的 Smart App Control 會擋 Blender 內建 Python 的 ctypes，所以不用 Blender 的 glTF 匯出器：Blender 先輸出網格與 AO 圖，再由 `tools/compress-models.mjs` 組成 glb。

## 新增零件

在 `parts.json` 的 `parts` 加一筆，`category` 填 `groupset | wheels | cockpit | tires | saddle | pedals | computer`，`visual` 照同類零件的欄位填（例如輪組的 `rimDepth`、套件的 `chainrings` / `cassette` / `style`），3D 會自動依參數生成。

## 分享網址格式

`#車款/尺寸?只記錄和預設不同的欄位`。短鍵：`g` 套件、`w` 輪組、`c` 把手、`t` 輪胎-寬度、`s` 坐墊、`p` 卡踏、`pc` 車表、`k` 配色編號+塗裝（`p` 烤漆、`g` 裸碳亮面、`m` 裸碳霧面）；改裝分類直接用分類 id 當鍵。例：`#dogma-f/540?w=c60&t=gp5000-28&k=1g`。舊的 27 段格式連結仍可讀取。

## 效能

- 每個零件內材質相同的 mesh 會合併（`mergeByMaterial`），輻條與鏈條用 InstancedMesh；整車約 95–115 個 draw call（含陰影；鏈條、輪框貼紙、卡鞋、車表等細節加入後）。
- 換零件只重建該零件並釋放舊 geometry / material；貼圖由 `textures.js` 快取共用。
- 按需算圖：只有拖曳、動畫、換零件、縮放視窗時才算圖，閒置 1 秒後停止；陰影只在場景改變時重算。換過的車款與零件組合會快取 geometry，切回來不用重新生成。
- 加 `?debug` 顯示效能面板（FPS、draw calls、三角形、geometry／texture 數、上次換車耗時）。
- 開發時加 `?perf` 會自動輪換所有車款與零件，在 console 印出 draw call 與 GPU 記憶體，可用來檢查記憶體是否累積。

## 授權與聲明

價格與規格為參考值，實際以各品牌官方公告為準。本站與各品牌無任何合作關係，品牌名稱與商標屬各品牌所有。
若加入第三方 .glb 模型，請依其授權在頁尾標註作者與授權。
