#!/usr/bin/env bash
set -euo pipefail

# website-qa 安装脚本
# 用法：./install.sh [--link]
#   --link  安装依赖后，把当前目录链接到 ~/.dsh/skills/website-qa

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LINK=0
for a in "$@"; do [ "$a" = "--link" ] && LINK=1; done

echo "== 检查环境 =="
command -v node >/dev/null || { echo "缺少 Node.js 18+"; exit 1; }
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
[ "$NODE_MAJOR" -ge 18 ] || { echo "Node.js 版本需 >=18，当前 $(node -v)"; exit 1; }
command -v python3 >/dev/null || { echo "缺少 Python 3.10+"; exit 1; }
echo "node $(node -v) / python $(python3 -V 2>&1 | awk '{print $2}')"

if [ -z "${CHROME_PATH:-}" ]; then
  for p in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" "/usr/bin/google-chrome" "/usr/bin/chromium"; do
    [ -x "$p" ] && CHROME_PATH="$p" && break
  done
fi
[ -n "${CHROME_PATH:-}" ] || echo "提示：未找到 Chrome，可在 config.json 里指定 chrome 路径"
[ -n "${CHROME_PATH:-}" ] && echo "chrome: $CHROME_PATH"

echo "== 安装 Node 依赖 =="
cd "$HERE"
if [ -f package-lock.json ]; then npm ci; else npm install; fi

echo "== 安装 Python 依赖 =="
python3 -m pip install --quiet -r requirements.txt

if [ "$LINK" = "1" ]; then
  DEST="$HOME/.dsh/skills/website-qa"
  mkdir -p "$(dirname "$DEST")"
  if [ -e "$DEST" ] && [ ! -L "$DEST" ]; then
    echo "目标已存在且不是链接：$DEST（请先备份/删除）"; exit 1
  fi
  ln -sfn "$HERE" "$DEST"
  echo "已链接到 $DEST"
fi

echo
echo "完成。下一步："
echo "  cp config.example.json config.json   # 修改 site / proxy / selectors"
echo "  node scripts/run.js --config config.json"
echo "  python3 scripts/report.py --input output/result.json --out output"
