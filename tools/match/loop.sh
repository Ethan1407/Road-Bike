#!/usr/bin/env bash
# 比對迴圈一輪：照片量輪廓 → Blender 生成 56 號車架 → 壓縮 glb → 車架剪影比對＋整車比對
#   bash tools/match/loop.sh tarmac-sl8 56
set -e
BIKE=${1:-tarmac-sl8}; SIZE=${2:-56}
cd "$(dirname "$0")/../.."
PY=$(command -v py >/dev/null 2>&1 && echo "py -3" || echo python3)
AX=$(node -e "const c=require('./tools/match/config.json')['$BIKE'];console.log(c.views.frame.axles.join(','))")
PYTHONIOENCODING=utf-8 $PY tools/match/autotrace.py --bike "$BIKE" --size "$SIZE" --photo "tools/refs/$BIKE/side-frame.png" --axles "$AX" --params "tools/match/params/$BIKE.json" --debug "tools/match/out/$BIKE-autotrace.png"
BLENDER=${BLENDER:-$(ls -d "/c/Program Files/Blender Foundation"/*/blender.exe 2>/dev/null | tail -1)}
"$BLENDER" -b --factory-startup -P tools/blender/build_frame.py -- "$BIKE" --size "$SIZE" --ao 0 2>&1 | grep -E "build_frame|Error" || true
node tools/compress-models.mjs 2>&1 | tail -1
npm run --silent match -- "$BIKE" frame 2>&1 | grep -vE "^\[頁面\]|^算圖|^輸出"
