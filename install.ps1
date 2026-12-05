<#
website-qa 安装脚本（Windows / PowerShell）
用法：
  .\install.ps1            仅安装依赖
  .\install.ps1 -Link      安装依赖并链接到 $env:USERPROFILE\.dsh\skills\website-qa
#>
param([switch]$Link)

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

Write-Host "== 检查环境 =="
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw "缺少 Node.js 18+（https://nodejs.org）" }
$major = [int]((node -p "process.versions.node.split('.')[0]"))
if ($major -lt 18) { throw "Node.js 版本需 >=18，当前 $(node -v)" }

$py = Get-Command python -ErrorAction SilentlyContinue
if (-not $py) { $py = Get-Command python3 -ErrorAction SilentlyContinue }
if (-not $py) { throw "缺少 Python 3.10+" }
Write-Host "node $(node -v) / $($py.Source)"

$chrome = @(
  "C:\Program Files\Google\Chrome\Application\chrome.exe",
  "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($chrome) { Write-Host "chrome: $chrome" } else { Write-Host "提示：未找到 Chrome，请在 config.json 里填写 chrome 路径" }

Write-Host "== 安装 Node 依赖 =="
if (Test-Path package-lock.json) { npm ci } else { npm install }

Write-Host "== 安装 Python 依赖 =="
& $py.Source -m pip install --quiet -r requirements.txt

if ($Link) {
  $dest = Join-Path $env:USERPROFILE ".dsh\skills\website-qa"
  $parent = Split-Path -Parent $dest
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent | Out-Null }
  if (Test-Path $dest) {
    $item = Get-Item $dest
    if ($item.LinkType -eq "Junction" -or $item.LinkType -eq "SymbolicLink") { Remove-Item $dest -Force }
    else { throw "目标已存在且不是链接：$dest" }
  }
  New-Item -ItemType Junction -Path $dest -Target $here | Out-Null
  Write-Host "已链接到 $dest"
}

Write-Host ""
Write-Host "完成。下一步："
Write-Host "  copy config.example.json config.json   # 修改 site / proxy"
Write-Host "  node scripts/run.js --config config.json"
Write-Host "  python scripts/report.py --input output/result.json --out output"
