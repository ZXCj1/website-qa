# website-qa-skill

按 SOP 对网站执行巡检，输出「四态结论 + 红框标注截图 + Excel 明细」。

## 能力概览

| 模块 | 项数 | 内容 |
|---|---|---|
| 首页 | 16 | 访问、速度、直连、排版、乱码、错别字、字号、导航、下拉菜单、下拉目标页、图片、广告关闭、重复、分类入口、移动端 |
| 分类页 | 20 + 4 | 访问、URL、空数据、内容匹配、时间排序、重复（ID/标题/图片）、图片加载、标签、分页、排序；列表图片专项 |
| 详情页 | 22 | 访问、跳转、标题、发布时间、分类一致性、正文乱码/标题/段落重复、图片失败/重复、视频播放、视频源、评论、链接、排版、正文长度、图片数量、标签重复 |
| 交互巡检 | 8 | 返回顶部、加载更多、分页器、搜索联想、收藏点赞反馈、分享、图片查看器、播放器控件（免登录） |
| 移动端 H5 | 11 | viewport、触控目标、移动排版、吸顶遮挡、折叠菜单、分类、正文可读性、图片超宽、横屏、播放、全屏（iPhone UA + 375 视口） |
| 敏感内容 | 4 | 未成年、性暴力、人兽/奸尸、学生校园低龄（性语境）；政治仅记录 |
| 全站检查 | 4 | sitemap 有效性、死链抽样、404 页面、跳转链 |
| 其他 | — | 文章重复发布（跨文章）、正文配图水印、分类重复只计可见实例 |

单站常见产出 400–2300 条结论。

## 目录

```
website-qa/
├── SKILL.md              # 入口：强制要求、流程、判定、优先级
├── rules/                # 各模块判定细则
│   ├── home.md
│   ├── category.md
│   ├── category-images.md
│   ├── detail.md
│   ├── video.md
│   ├── minor.md
│   ├── special.md
│   ├── search.md
│   ├── ads.md
│   ├── exclusion.md
│   ├── screenshots.md
│   ├── mobile.md
│   └── interaction.md
├── scripts/
│   ├── run.js            # 采集器（Puppeteer）
│   ├── report.py         # 出 Excel + 截图标注
│   ├── watermark_shots.js
│   ├── watermark_sheet.py
│   └── watermark_apply.py
├── config.example.json
└── README.md
```

## 安装

```bash
git clone https://github.com/ZXCj1/website-qa.git
cd website-qa
./install.sh --link
```

- `install.sh` 会检查 Node/Python/Chrome，安装 `puppeteer-core` 与 `openpyxl/pillow`
- `--link` 会把目录链接到 `~/.dsh/skills/website-qa`，这样 DSH 能直接通过 `skill` 工具加载
- 不用 DSH 的话去掉 `--link` 即可，按下面「使用」直接跑脚本

### Windows

```powershell
git clone https://github.com/ZXCj1/website-qa.git
cd website-qa
.\install.ps1 -Link
```

- 自动探测 `C:\Program Files\Google\Chrome\Application\chrome.exe`
- `-Link` 用 Junction 链接到 `%USERPROFILE%\.dsh\skills\website-qa`
- 不要链接就省略 `-Link`

运行脚本时把 `python3` 换成 `python`，其余命令相同。

## 依赖

- Node.js 18+，`puppeteer-core`（使用系统 Chrome）
- Python 3.10+，`openpyxl`、`Pillow`
- macOS / Linux；直连不通时需本地代理（如 `http://127.0.0.1:7897`）

```bash
npm i puppeteer-core
pip install openpyxl pillow
```

## 使用

```bash
cp config.example.json config.json
# 只改 site（必填）和 proxy（直连不通时）
node scripts/run.js --config config.json
python3 scripts/report.py --input output/result.json --out output
```

选择器可以不填：采集器会按首页结构自动识别模板并套用：

| 模板 | 识别特征 |
|---|---|
| cms | `article` + `/archives/` + `li.next`（常见 CMS 主题） |
| vue | `article.post-card-item` 或 `/post/`（自定义 Vue 单页） |
| rank | 年龄确认弹窗或 `a.rank-card[title]`（排行榜式 + 年龄门） |

需要覆盖时再在 `selectors` 里写，显式配置优先于自动识别。

可选：正文配图水印取证

```bash
node scripts/watermark_shots.js --config config.json --out output
python3 scripts/watermark_sheet.py --in output/wm --out output
python3 scripts/watermark_apply.py output/result.json output
```

## 主要配置

| 键 | 说明 |
|---|---|
| `site` | 站点入口 |
| `proxy` | 代理地址 |
| `selectors` | 卡片/标题/链接/分页/弹窗/正文/视频/搜索等选择器 |
| `coverage.details` | `yesterday-video` 自动筛昨日文章；或用 `detailUrls` 指定 |
| `coverage.skipDropdownLinks` | 关闭下拉目标页点击（部分站会把浏览器拖死） |
| `coverage.interactionDetails` | 交互巡检覆盖的详情篇数，默认 3 |
| `thresholds` | 慢页阈值、视频播放秒数、分类陈旧天数、溢出容差 |

## 判定口径（摘要）

- 四态：正常 / 异常 / 待复核 / 不适用
- 横向溢出 ≤16px 视为通过
- 视频 `play()` 推进 ≥5 秒视为正常
- 破图只查正文；懒加载声明的图或源 HEAD 200 不算破图
- 正文重复排除模板推广句（地址/APP/邮箱）
- 标签重复：链接标签 + `#黑丝` 样式标签，去 `#` 归一化后同篇 ≥2 次判异常
- 列表重复只统计可见实例，隐藏副本不计
- 敏感命中只记录词与 URL，不复述正文

## 输出

```
output/
├── <站点>_巡检明细_<日期>.xlsx     # 10 列 + 结论汇总 + 敏感内容命中
├── <站点>巡检截图_<日期>/           # 异常/待复核截图（红框）
├── scan-log.json                   # 敏感命中明细
├── checklist.json                  # 待人工/模型复核项
└── wm/                             # 正文配图水印取证
```

## 站点适配参考

| 站点类型 | 关键配置 |
|---|---|
| 传统 CMS 主题 | `card: article`、`cardLink: a[href*="/archives/"]`、`pagerNext: li.next a` |
| 自定义 Vue 单页 | 列表无日期，用详情 `datePublished` 反查昨日；弹窗 `.van-popup` |
| 带年龄门站点 | 确认按钮 `#ageWarningConfirm`、用 `a[href][title]` 作卡片、`z-image-loader-url` 懒加载封面 |

## License

内部使用。
