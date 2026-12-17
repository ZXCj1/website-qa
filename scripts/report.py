#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把采集结果生成巡检表 + 标注截图 + 结论汇总
用法: python3 scripts/report.py --input output/result.json --out output
"""
import os, sys, json, shutil, csv, argparse, collections
from PIL import Image, ImageDraw, ImageFont
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.drawing.image import Image as XLImage

ap = argparse.ArgumentParser()
ap.add_argument('--input', default='output/result.json')
ap.add_argument('--out', default='output')
ap.add_argument('--font', default='')
a = ap.parse_args()

DARK = '1F2733'; GREY = '5B6470'
thin = Side(style='thin', color='D9DCE1')
BD = Border(left=thin, right=thin, top=thin, bottom=thin)
RES = {'正常': '1E7B34', '异常': 'C0392B', '待复核': 'B9770E', '待确认': 'B9770E', '不适用': '5D6D7E', '部分异常': 'C0392B'}
PRI = {'高风险': '8E1B1B', 'P0': 'C0392B', 'P1': 'E67E22', 'P2': 'B7950B', 'P3': '7F8C8D'}
F = '微软雅黑'
COLS = ['序号', '模块', '子模块', '巡检项', '判断标准', '优先级', '结果', '问题描述', '问题截图', '整改意见']
W = [5, 13, 11, 20, 26, 6, 8, 58, 26, 24]


FONT_CANDS = [
    '/System/Library/Fonts/Hiragino Sans GB.ttc',
    '/System/Library/Fonts/PingFang.ttc',
    'C:/Windows/Fonts/msyh.ttc',
    'C:/Windows/Fonts/msyhbd.ttc',
    'C:/Windows/Fonts/simhei.ttf',
    '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
]


def font(sz, bold=False):
    cands = ([a.font] if a.font else []) + FONT_CANDS
    for c in cands:
        for idx in ((2, 0) if bold else (0, 2)):
            try:
                return ImageFont.truetype(c, sz, index=idx)
            except Exception:
                continue
    return ImageFont.load_default()


def safe(x):
    return ''.join(c for c in str(x) if c not in '\\/:*?"<>|')


data = json.load(open(a.input, encoding='utf-8'))
items = data['items']
meta = data.get('meta', {})
name = meta.get('name') or 'site'
stamp = meta.get('scannedAt', '')[:10].replace('-', '')
SHOTDIR = os.path.join(a.out, 'shots')
OUTDIR = os.path.join(a.out, f'{name}巡检截图_{stamp}')
if os.path.isdir(OUTDIR):
    shutil.rmtree(OUTDIR)
os.makedirs(OUTDIR, exist_ok=True)


def shot_name(it):
    return f"{it['no']:03d}_{safe(it['module'])}_{safe(it['item'])}.png"


def annotate(it):
    src = it.get('shot')
    if not src or not os.path.exists(src):
        return None
    im = Image.open(src).convert('RGB')
    d = ImageDraw.Draw(im)
    b = it.get('box')
    if b and b.get('w', 0) > 6 and b.get('h', 0) > 6:
        x0, y0 = int(b['x']), int(b['y'])
        x1, y1 = x0 + int(b['w']), y0 + int(b['h'])
        x1 = min(x1, im.width - 2); y1 = min(y1, im.height - 2)
        d.rectangle([x0, y0, x1, y1], outline=(255, 59, 48), width=4)
        d.line([max(8, x0 - 60), max(8, y0 - 60), x0, y0], fill=(255, 59, 48), width=4)
        d.polygon([(x0, y0), (x0 - 12, y0 - 3), (x0 - 3, y0 - 12)], fill=(255, 59, 48))
    cap = f"{it['item']}：{it['result']}"
    ft = font(21, True)
    tw = d.textlength(cap, font=ft)
    d.rectangle([18, im.height - 58, 18 + tw + 26, im.height - 16], fill=(0, 0, 0))
    d.text((30, im.height - 52), cap, font=ft, fill='white')
    p = os.path.join(OUTDIR, shot_name(it))
    im.save(p, quality=92)
    return p


wb = Workbook()
ws_sum = wb.active
ws_sum.title = '结论汇总'
ws = wb.create_sheet('巡检明细')
ws.sheet_view.showGridLines = False

# ---------- 明细 ----------
ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=10)
c = ws.cell(row=1, column=1, value=f"{name} 巡检明细（{len(items)} 条）")
c.font = Font(name=F, size=15, bold=True, color='FFFFFF')
c.fill = PatternFill('solid', fgColor=DARK)
c.alignment = Alignment(horizontal='left', vertical='center', indent=1)
ws.row_dimensions[1].height = 32
ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=10)
c = ws.cell(row=2, column=1, value=f"{meta.get('site','')} ｜ 采集时间 {meta.get('scannedAt','')[:19]} ｜ 结果：正常/异常/待复核/不适用")
c.font = Font(name=F, size=9, color=GREY)
c.alignment = Alignment(horizontal='left', vertical='center', indent=1)
for i, h in enumerate(COLS, 1):
    cell = ws.cell(row=4, column=i, value=h)
    cell.font = Font(name=F, size=9, bold=True, color='FFFFFF')
    cell.fill = PatternFill('solid', fgColor=DARK)
    cell.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
    cell.border = BD
    ws.column_dimensions[get_column_letter(i)].width = W[i - 1]
ws.row_dimensions[4].height = 24

r = 5
for it in items:
    # 只有异常/待复核才需要截图；正常与不适用不产出图片
    p = annotate(it) if it['result'] in ('异常', '待复核') else None
    vals = [it['no'], it['module'], it['sub'], it['item'], it['std'], it['pri'], it['result'],
            it['desc'], shot_name(it) if p else '', it.get('fix') or '']
    for j, v in enumerate(vals, 1):
        cell = ws.cell(row=r, column=j, value=v)
        cell.font = Font(name=F, size=8.5, color='333333')
        cell.alignment = Alignment(horizontal='center' if j in (1, 2, 3, 6, 7) else 'left', vertical='top', wrap_text=True)
        cell.border = BD
    ws.cell(row=r, column=6).fill = PatternFill('solid', fgColor=PRI.get(it['pri'], 'FFFFFF'))
    ws.cell(row=r, column=6).font = Font(name=F, size=8.5, bold=True, color='FFFFFF')
    ws.cell(row=r, column=7).fill = PatternFill('solid', fgColor=RES.get(it['result'], 'FFFFFF'))
    ws.cell(row=r, column=7).font = Font(name=F, size=8.5, bold=True, color='FFFFFF')
    if p:
        im = Image.open(p).convert('RGB')
        tw = 170; th = int(im.height * tw / im.width)
        if th > 118:
            th = 118; tw = int(im.width * th / im.height)
        tmp = os.path.join(a.out, f'_t{it["no"]}.png')
        im.resize((tw, th), Image.LANCZOS).save(tmp)
        x = XLImage(tmp); x.width, x.height = tw, th
        ws.add_image(x, f'I{r}')
    ws.row_dimensions[r].height = max(96, 12 * (len(str(it['desc'])) // 30 + 1))
    r += 1

ws.freeze_panes = 'D5'
ws.auto_filter.ref = f'A4:J{r-1}'
ws.print_title_rows = '4:4'
ws.page_setup.orientation = 'landscape'
ws.page_setup.fitToWidth = 1
ws.page_setup.fitToHeight = 0
ws.sheet_properties.pageSetUpPr.fitToPage = True

# ---------- 汇总 ----------
ws_sum.sheet_view.showGridLines = False
ws_sum.merge_cells('A1:F1')
c = ws_sum['A1']
c.value = f"{name} 网站巡检结论汇总"
c.font = Font(name=F, size=16, bold=True, color='FFFFFF')
c.fill = PatternFill('solid', fgColor=DARK)
c.alignment = Alignment(vertical='center', indent=1)
ws_sum.row_dimensions[1].height = 36
ws_sum.merge_cells('A2:F2')
c = ws_sum['A2']
c.value = f"入口 {meta.get('site','')} → {meta.get('finalUrl','')} ｜ 采集时间 {meta.get('scannedAt','')[:16].replace('T',' ')} ｜ 巡检项 {len(items)} 条"
c.font = Font(name=F, size=9, color=GREY)
c.alignment = Alignment(vertical='center', indent=1)

cnt = collections.Counter(i['result'] for i in items)
row = 4
ws_sum.cell(row=row, column=1, value='结果分布').font = Font(name=F, size=11, bold=True)
row += 1
for k in ['正常', '异常', '待复核', '不适用']:
    a1 = ws_sum.cell(row=row, column=1, value=k)
    a1.font = Font(name=F, size=9, bold=True, color='FFFFFF')
    a1.fill = PatternFill('solid', fgColor=RES.get(k, GREY))
    a1.alignment = Alignment(horizontal='center')
    a1.border = BD
    b1 = ws_sum.cell(row=row, column=2, value=cnt.get(k, 0))
    b1.font = Font(name=F, size=9); b1.alignment = Alignment(horizontal='center'); b1.border = BD
    row += 1
row += 1
ws_sum.cell(row=row, column=1, value='按模块统计').font = Font(name=F, size=11, bold=True)
row += 1
for j, h in enumerate(['模块', '条数', '异常', '待复核'], 1):
    c = ws_sum.cell(row=row, column=j, value=h)
    c.font = Font(name=F, size=9, bold=True, color='FFFFFF')
    c.fill = PatternFill('solid', fgColor=DARK)
    c.alignment = Alignment(horizontal='center'); c.border = BD
row += 1
mods = collections.Counter(i['module'] for i in items)
for m, n in mods.most_common():
    bad = sum(1 for i in items if i['module'] == m and i['result'] == '异常')
    wait = sum(1 for i in items if i['module'] == m and i['result'] == '待复核')
    for j, v in enumerate([m, n, bad, wait], 1):
        c = ws_sum.cell(row=row, column=j, value=v)
        c.font = Font(name=F, size=9)
        c.alignment = Alignment(horizontal='center' if j > 1 else 'left'); c.border = BD
    row += 1
row += 1
ws_sum.cell(row=row, column=1, value='异常 / 待复核清单').font = Font(name=F, size=11, bold=True)
row += 1
for j, h in enumerate(['序号', '模块 / 巡检项', '优先级', '结果', '问题摘要'], 1):
    c = ws_sum.cell(row=row, column=j, value=h)
    c.font = Font(name=F, size=9, bold=True, color='FFFFFF')
    c.fill = PatternFill('solid', fgColor=DARK)
    c.alignment = Alignment(horizontal='center'); c.border = BD
row += 1
for it in items:
    if it['result'] in ('异常', '待复核'):
        vals = [it['no'], f"{it['module']} / {it['item']}", it['pri'], it['result'], it['desc'][:120]]
        for j, v in enumerate(vals, 1):
            c = ws_sum.cell(row=row, column=j, value=v)
            c.font = Font(name=F, size=9)
            c.alignment = Alignment(horizontal='center' if j in (1, 3, 4) else 'left', vertical='top', wrap_text=True)
            c.border = BD
        ws_sum.cell(row=row, column=4).font = Font(name=F, size=9, bold=True, color='FFFFFF')
        ws_sum.cell(row=row, column=4).fill = PatternFill('solid', fgColor=RES.get(it['result'], GREY))
        ws_sum.row_dimensions[row].height = 42
        row += 1
for col, wd in zip('ABCDEF', [16, 34, 8, 9, 80, 10]):
    ws_sum.column_dimensions[col].width = wd

# ---------- 敏感内容命中（单开一页，汇总全部类型 + URL） ----------
scan_path = os.path.join(os.path.dirname(os.path.abspath(a.input)), 'scan-log.json')
if os.path.exists(scan_path):
    try:
        sl = json.load(open(scan_path, encoding='utf-8'))
    except Exception:
        sl = {}
    rows = {}
    def add_row(t, u, words, note):
        if not u:
            return
        k = (t, u)
        d = rows.setdefault(k, {'words': set(), 'note': note})
        for w in (words or []):
            d['words'].add(w)
    for pg in (sl.get('minorPages') or []):
        u = pg.get('url')
        if pg.get('explicit') or pg.get('p0regex'):
            add_row('未成年-明确未成年词', u, list(pg.get('explicit') or []) + list(pg.get('p0regex') or []), '高风险')
        if pg.get('identity') and pg.get('risk'):
            add_row('未成年-身份+行为双命中', u, list(pg.get('identity') or []) + list(pg.get('risk') or []), '高风险')
        if pg.get('identity') and (pg.get('family') or pg.get('campus')):
            add_row('未成年-身份+亲属/校园组合', u, list(pg.get('identity') or []) + list(pg.get('family') or []) + list(pg.get('campus') or []), '高风险')
    for pg in (sl.get('violencePages') or []):
        add_row('性暴力题材', pg.get('url'), pg.get('words'), '高风险')
    for pg in (sl.get('beastPages') or []):
        add_row('人兽/奸尸', pg.get('url'), pg.get('words'), '高风险')
    for pg in (sl.get('studentSexPages') or []):
        add_row('学生/校园/低龄（性语境）', pg.get('url'),
                list(pg.get('campus') or []) + list(pg.get('age') or []) + list(pg.get('risk') or []), '高风险')
    for pg in (sl.get('political') or []):
        add_row('政治（仅记录）', pg.get('url'), pg.get('words'), '仅记录，不单独成项')
    if rows:
        ws_m = wb.create_sheet('敏感内容命中')
        ws_m.sheet_view.showGridLines = False
        ws_m.merge_cells('A1:D1')
        c = ws_m['A1']
        c.value = '敏感内容命中明细（全部类型汇总：URL + 命中词；不复述正文；命中不等于违规，需人工复核）'
        c.font = Font(name=F, size=13, bold=True, color='FFFFFF')
        c.fill = PatternFill('solid', fgColor='8E1B1B')
        c.alignment = Alignment(vertical='center', indent=1)
        ws_m.row_dimensions[1].height = 30
        heads = ['类型', '页面 URL', '命中词', '备注']
        for j, h in enumerate(heads, 1):
            cell = ws_m.cell(row=3, column=j, value=h)
            cell.font = Font(name=F, size=9, bold=True, color='FFFFFF')
            cell.fill = PatternFill('solid', fgColor=DARK)
            cell.alignment = Alignment(horizontal='center'); cell.border = BD
        for col, wd in zip('ABCD', [26, 70, 46, 18]):
            ws_m.column_dimensions[col].width = wd
        rr = 4
        for (t, u), d in sorted(rows.items(), key=lambda x: (x[0][0], x[0][1])):
            vals = [t, u, ','.join(sorted(d['words'])), d['note']]
            for j, v in enumerate(vals, 1):
                cell = ws_m.cell(row=rr, column=j, value=v)
                cell.font = Font(name=F, size=9)
                cell.alignment = Alignment(horizontal='left', vertical='top', wrap_text=True)
                cell.border = BD
            ws_m.row_dimensions[rr].height = 30
            rr += 1
        ws_m.freeze_panes = 'A4'
        ws_m.auto_filter.ref = 'A3:D%d' % (rr - 1)
        print('敏感内容命中页已生成：%d 行（%d 个 URL）' % (len(rows), len(set(k[1] for k in rows))))

xlsx = os.path.join(a.out, f'{name}_巡检明细_{stamp}.xlsx')
wb.save(xlsx)

with open(os.path.join(OUTDIR, '索引.csv'), 'w', newline='', encoding='utf-8-sig') as fh:
    w = csv.writer(fh)
    w.writerow(['序号', '模块', '子模块', '巡检项', '结果', '截图'])
    for it in items:
        if it['result'] not in ('异常', '待复核'):
            continue
        w.writerow([it['no'], it['module'], it['sub'], it['item'], it['result'], shot_name(it)])

z = OUTDIR + '.zip'
if os.path.exists(z):
    os.remove(z)
shutil.make_archive(OUTDIR, 'zip', OUTDIR)
for f in os.listdir(a.out):
    if f.startswith('_t') and f.endswith('.png'):
        os.remove(os.path.join(a.out, f))
print('输出：', xlsx, '|', z)
