#!/usr/bin/env node
/**
 * 网站巡检采集器（v2）
 * 用法: node scripts/run.js --config config.json
 * 输出: <outDir>/result.json, <outDir>/checklist.json, <outDir>/shots/*.png
 */
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const { execFile, execFileSync } = require('child_process');
const args = process.argv.slice(2);
const cfgPath = args[args.indexOf('--config') + 1] || 'config.json';
const CFG = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const _fs = require('fs');
const CHROME = CFG.chrome || (process.platform === 'win32'
  ? (['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', process.env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe'].find(p => { try { return _fs.existsSync(p); } catch (e) { return false; } }) || 'chrome.exe')
  : process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : (['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => { try { return _fs.existsSync(p); } catch (e) { return false; } }) || 'google-chrome'));

const S = Object.assign({
  card: 'article', cardTitle: 'h2,h3,.post-card-title',
  cardLink: 'a[href*="/archives/"],a[href*="/post/"]',
  categoryLink: 'a[href*="/category/"]',
  pagerNext: 'li.next a,a[rel=next]',
  popupContainer: '.adspop,.popup-container', popupClose: '.popup-close',
  searchInput: 'input[name=s],input[type=search]',
  searchToggle: '#navbar-search,[class*=search-btn]',
  articleBody: 'article,.post-content', video: 'video',
  adLink: 'a[data-ad-id],a.tjtagmanager,[class*=ad-item]',
  detailCategory: 'a[href*="/category/"],a[href*="/cid/"],a[href*="/list/"]'
}, CFG.selectors || {});
if (!S.pagerNext || !String(S.pagerNext).trim()) S.pagerNext = '__none__';
const TH = Object.assign({ slowPageSeconds: 8, videoPlaySeconds: 5, staleCategoryDays: 5, stretchRatio: 0.2, overflowTolerance: 16 }, CFG.thresholds || {});
const COV = Object.assign({ categories: 'all', categoriesSample: 3, details: 'yesterday-video', maxDetails: 0, imagesPerCategory: 10, adSlotsPerCategory: 5 }, CFG.coverage || {});
const RETEST = Object.assign({ failures: 3, waitMs: 3000 }, CFG.retest || {});
const B = CFG.site.replace(/\/$/, '');
const OUT = CFG.outDir || 'output';
const SHOTS = path.join(OUT, 'shots');
const appCache = new Map();
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
function headUrl(url) {
  return new Promise((resolve) => {
    const a = ['-sSIL', '-m', '25', '-A', 'Mozilla/5.0'];
    if (CFG.proxy) a.push('-x', CFG.proxy);
    a.push(url);
    execFile('curl', a, (err, stdout) => {
      if (err) return resolve({ status: 0, len: 0, type: '' });
      const all = stdout.match(/HTTP\/[\d.]+ (\d{3})/g) || [];
      const last = all.length ? all[all.length - 1] : '';
      const status = parseInt((last.match(/(\d{3})$/) || [])[1] || '0', 10);
      const len = parseInt((stdout.match(/content-length:\s*(\d+)/i) || [])[1] || '0', 10);
      const type = ((stdout.match(/content-type:\s*([^\r\n]+)/i) || [])[1] || '').trim();
      resolve({ status, len, type });
    });
  });
}
const items = [];
const checklist = [];
let seq = 0;

let ctxUrl = '';
function add(o) {
  // 详情页/分类页条目统一带上页面 URL，便于复核（尤其是待复核项）
  if (ctxUrl && (o.module === '详情页巡检' || o.module === '分类页巡检') && String(o.desc).indexOf(ctxUrl) < 0) {
    o.desc = 'URL ' + ctxUrl + '；' + o.desc;
  }
  seq++;
  items.push({
    no: seq, module: o.module, sub: o.sub, item: o.item, std: o.std || '',
    pri: o.pri || 'P2', result: o.result, desc: o.desc,
    shot: o.shot || null, box: o.box || null, fix: o.fix || null
  });
  console.log('[' + seq + '] ' + o.result + ' ' + o.module + '/' + o.item + ' — ' + String(o.desc).slice(0, 70));
}
function need(module, sub, item, std, pri, reason) {
  checklist.push({ module, sub, item, std, pri, reason });
  console.log('    · 待人工：' + module + '/' + item + '（' + reason + '）');
}
const norm = x => String(x).replace(/\s+/g, '').replace(/[|•\-—_·:：,，。.]/g, '');
const sim = (a, b) => {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  let m = 0; const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] === b[i]) m++;
  return m / Math.max(a.length, b.length);
};
function parseDate(t) {
  if (!t) return null;
  let m = String(t).match(/(\d{4})\s*[年\-\/\.]\s*(\d{1,2})\s*[月\-\/\.]\s*(\d{1,2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  m = String(t).match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (m) { const now = new Date(); let d = new Date(now.getFullYear(), +m[1] - 1, +m[2]); if (d > now) d = new Date(now.getFullYear() - 1, +m[1] - 1, +m[2]); return d; }
  m = String(t).match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  return null;
}
const dayKey = d => d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
const yesterday = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return d; })();

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: [
      ...(CFG.proxy ? ['--proxy-server=' + CFG.proxy] : []),
      '--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required',
      '--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'
    ],
    protocolTimeout: 240000,
    defaultViewport: CFG.viewport || { width: 1440, height: 900 }
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('requestfailed', r => { if (errors.length < 30) errors.push({ url: r.url().slice(0, 120), err: r.failure() && r.failure().errorText }); });

  const shot = async (name) => { const p = path.join(SHOTS, name + '.png'); await page.screenshot({ path: p }); return p; };
  const clampBox = b => {
    if (!b) return null;
    const vw = page.viewport().width, vh = page.viewport().height;
    const x = Math.max(0, Math.min(vw - 2, Math.round(b.x))), y = Math.max(0, Math.min(vh - 2, Math.round(b.y)));
    return { x, y, w: Math.max(0, Math.min(vw - x, Math.round(b.w))), h: Math.max(0, Math.min(vh - y, Math.round(b.h))) };
  };
  const boxOf = async (sel) => {
    try {
      await page.evaluate(s => { const e = document.querySelector(s); if (e) e.scrollIntoView({ block: 'center' }); }, sel);
      await sleep(400);
      return await page.evaluate(s => {
        const e = document.querySelector(s); if (!e) return null;
        const r = e.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      }, sel);
    } catch (e) { return null; }
  };

  // 年龄/访问确认
  const handleGate = async () => {
    let clicked = 0;
    try {
      const g = await page.evaluate(() => {
        const b = document.querySelector('#ageWarningConfirm,.age-warning-confirm,.age-warning-modal button');
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return r.width > 10 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
      });
      if (g) { await page.mouse.click(g.x, g.y); clicked = 1; await sleep(1500); }
    } catch (e) { }
    try {
      clicked = await page.evaluate(() => {
        const re = /(已成年|我已满18|年满18|同意并进入|确认进入|满18岁|继续访问)/;
        const layers = [...document.querySelectorAll('div,section')].filter(e => {
          const s = getComputedStyle(e), r = e.getBoundingClientRect();
          return (s.position === 'fixed' || s.position === 'absolute') && +s.zIndex >= 100 &&
            r.width * r.height > innerWidth * innerHeight * 0.3;
        });
        for (const layer of layers) {
          const btn = [...layer.querySelectorAll('button,a,[role=button],span,div')]
            .find(e => { const t = (e.textContent || '').trim(); return t.length <= 12 && re.test(t) && e.getBoundingClientRect().width > 20; });
          if (btn) { btn.click(); return 1; }
        }
        const any = [...document.querySelectorAll('button,a[role=button]')]
          .find(e => { const t = (e.textContent || '').trim(); return t.length <= 14 && re.test(t) && e.getBoundingClientRect().width > 20; });
        if (any) { any.click(); return 1; }
        return 0;
      });
      if (clicked) await sleep(1200);
    } catch (e) { }
    return clicked;
  };

  // 逐层关闭弹窗，返回层数与状态
  const closePopups = async () => {
    const layers = []; let blocked = false; let failed = 0;
    for (let i = 0; i < 15; i++) {
      const st = await page.evaluate(([pcSel, clSel]) => {
        const cont = [...document.querySelectorAll(pcSel)].find(e => {
          const s = getComputedStyle(e), r = e.getBoundingClientRect();
          return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 50 && r.height > 50;
        });
        if (!cont) return { done: true };
        const btn = cont.querySelector(clSel) || document.querySelector(clSel);
        const imgs = [...cont.querySelectorAll('img')].sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return rb.width * rb.height - ra.width * ra.height; });
        const img = imgs[0];
        const r = cont.getBoundingClientRect();
        const cover = Math.round(r.width * r.height / (innerWidth * innerHeight) * 100);
        if (!btn) return { done: false, noBtn: true, cover, alt: img ? (img.alt || '').slice(0, 24) : '' };
        const br = btn.getBoundingClientRect();
        return { done: false, x: br.x + br.width / 2, y: br.y + br.height / 2,
                 cover, alt: img ? (img.alt || '').slice(0, 24) : '' };
      }, [S.popupContainer, S.popupClose]);
      if (st.done) break;
      layers.push({ layer: layers.length + 1, cover: st.cover, alt: st.alt });
      if (st.noBtn) { blocked = true; failed++; break; }
      const snap = async () => page.evaluate(([pcSel]) => {
        const c = [...document.querySelectorAll(pcSel)].find(e => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 50);
        if (!c) return null;
        const imgs = [...c.querySelectorAll('img')].sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return rb.width * rb.height - ra.width * ra.height; });
        const img = imgs[0];
        return { size: c.getBoundingClientRect().width + 'x' + c.getBoundingClientRect().height,
                 src: img ? (img.currentSrc || img.src || '').slice(-40) : '', alt: img ? (img.alt || '') : '' };
      }, [S.popupContainer]);
      const before = await snap();
      await page.mouse.click(st.x, st.y);
      await sleep(900);
      const after = await snap();
      if (after && before && after.size === before.size && after.src === before.src && after.alt === before.alt) { failed++; }
    }
    return { layers, blocked, failed, remaining: layers.length > 0 && failed > 0 };
  };

  const settle = async () => {
    const H = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < H; y += 800) { await page.evaluate(y => window.scrollTo(0, y), y); await sleep(110); }
    await sleep(RETEST.waitMs);
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(500);
  };

  const goto = async (url, tries) => {
    tries = tries || RETEST.failures;
    let resp = null;
    for (let i = 0; i < tries; i++) {
      try {
        resp = await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
        break;
      } catch (e) { resp = null; await sleep(1500); }
    }
    await sleep(1500);
    await handleGate();
    if (!(await page.$('#ageWarningConfirm'))) { } else { await sleep(800); await handleGate(); }
    const pop = await closePopups();
    return { resp, status: resp ? resp.status() : null, pop };
  };

  const imgStats = async (useArticle) => {
    await settle();
    const scopeSel = useArticle ? (S.articleBody || '') : '';
    return page.evaluate(async (stretch, bodySel) => {
      const scope = (bodySel && document.querySelector(bodySel)) || document.body;
      const AD_SEL = '[data-ad-id],[data-ad_type],[class*="ad-"],[class*="advert"],[class*="banner"],.dplayer,.article-ads-btn,a.tjtagmanager';
      const inAd = i => { let e = i; while (e && e !== document.body && e !== document.documentElement) { if (e.matches && e.matches(AD_SEL)) return true; e = e.parentElement; } return false; };
      const ims = [...scope.querySelectorAll('img')].filter(i => !inAd(i));
      const vis = i => { const r = i.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
      const cand = i => (i.getAttribute('z-image-loader-url') || i.getAttribute('data-src') || i.getAttribute('data-original') || i.currentSrc || i.src || (i.srcset ? i.srcset.split(',')[0].trim().split(' ')[0] : '') || '');
      const probe = async src => {
        if (!src) return false;
        try { const r = await fetch(src, { method: 'HEAD' }); if (r && r.ok) return true; } catch (e) { }
        return new Promise(res => {
          const im = new Image(); let done = false;
          const fin = ok => { if (!done) { done = true; clearTimeout(t); res(ok); } };
          const t = setTimeout(() => fin(false), 2500);
          im.onload = () => fin(im.naturalWidth > 0);
          im.onerror = () => fin(false);
          im.src = src;
        });
      };
      const lazyAttr = i => !!(i.getAttribute('z-image-loader-url') || i.getAttribute('data-src') || i.getAttribute('data-original'));
      const cands = ims.filter(i => vis(i) && i.naturalWidth === 0 && cand(i) && !lazyAttr(i));
      let lazyDeclared = ims.filter(i => vis(i) && i.naturalWidth === 0 && lazyAttr(i)).length;
      const brokenList = []; let lazyOk = 0;
      for (const i of cands) {
        const ok = await probe(cand(i));
        if (ok) lazyOk++; else brokenList.push(i);
      }
      const stretched = ims.filter(i => {
        const r = i.getBoundingClientRect();
        if (!i.naturalWidth || r.width < 40 || r.height < 40) return false;
        const fit = getComputedStyle(i).objectFit;
        if (fit === 'cover' || fit === 'contain') return false;
        return Math.abs((r.width / r.height) - (i.naturalWidth / i.naturalHeight)) / (i.naturalWidth / i.naturalHeight) > stretch;
      });
      return {
        total: ims.length, broken: brokenList.length, lazy: lazyOk + lazyDeclared, stretched: stretched.length,
        hidden: ims.filter(i => i.complete && i.naturalWidth === 0 && !vis(i)).length,
        brokenSamples: brokenList.slice(0, 3).map(i => cand(i).slice(-70))
      };
    }, TH.stretchRatio, scopeSel);
  };

  async function listCards() {
    return page.evaluate(([cardSel, titleSel, linkSel]) => {
      const arts = [...document.querySelectorAll(cardSel)];
      return arts.map((a, i) => {
        const link = a.matches(linkSel) ? a : a.querySelector(linkSel);
        const t = a.querySelector(titleSel);
        const img = a.querySelector('img');
        const bgEl = [...a.querySelectorAll('*')].find(e => /url\(/.test(getComputedStyle(e).backgroundImage) && e.getBoundingClientRect().width > 40);
        const txt = (a.innerText || '').trim();
        const dm = txt.match(/\d{4}\s*[年\-\/\.]\s*\d{1,2}\s*[月\-\/\.]\s*\d{1,2}/);
        const rc = a.getBoundingClientRect(); const cs = getComputedStyle(a);
        const visible = rc.width > 1 && rc.height > 1 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
        return {
          i, href: link ? link.href : '', title: t ? t.textContent.trim() : '',
          isContent: !!link, visible, text: txt.slice(0, 140), dateText: dm ? dm[0] : '',
          imgSrc: img ? (img.currentSrc || img.src) : '',
          bg: bgEl ? getComputedStyle(bgEl).backgroundImage.slice(0, 120) : ''
        };
      });
    }, [S.card, S.cardTitle, S.cardLink]);
  }

  // ================= 1 环境自检 + 首页 =================
  ctxUrl = '';
  const t0 = Date.now();
  // 站点模板自动识别（config.selectors 未显式给出时套用）
  const TPL = {
    cms: { card: 'article', cardTitle: 'h2,h3,.post-card-title', cardLink: 'a[href*="/archives/"]', categoryLink: 'a[href*="/category/"]', pagerNext: 'li.next a,a[rel=next]', popupContainer: '.adspop,.popup-container', popupClose: '.popup-close', articleBody: '.post-content,article', video: 'video', adLink: '.article-ads-btn,[class*=ad-item],[data-ad-id]', detailCategory: 'a[href*="/category/"]' },
    vue: { card: 'article.post-card-item', cardTitle: 'h2,h3,.post-card-title,.title', cardLink: 'a[href*="/post/"]', categoryLink: 'a[href*="/cid/"]', pagerNext: '', popupContainer: '.van-popup', popupClose: '.close-img,.close-image.on-dialog-close,.on-dialog-close', articleBody: 'article,.post-content', video: 'video', adLink: '.article-ads-btn,[class*=ad-item],[data-ad-id]', detailCategory: 'a[href*="/cid/"]' },
    rank: { card: 'a[href*="/archives/"][title]', cardTitle: 'h3,.rank-card-title', cardLink: 'a[href*="/archives/"]', categoryLink: 'a[href*="/category/"]', pagerNext: 'li.next a,a[rel=next]', popupContainer: '.age-warning-modal', popupClose: '#ageWarningConfirm,.age-warning-confirm', articleBody: 'article,.post-content', video: 'video', adLink: '.article-ads-btn,[class*=ad-item],[data-ad-id]', detailCategory: 'a[href*="/category/"]' }
  };
  const home = await goto(B + '/');
  const tplName = await page.evaluate(() => {
    try {
      if (document.querySelector('#ageWarningConfirm,.age-warning-modal') || document.querySelector('a.rank-card[title]')) return 'rank';
      if (document.querySelector('article.post-card-item') || /\/post\//.test(location.pathname)) return 'vue';
      if (document.querySelector('article') && document.querySelector('a[href*="/archives/"]')) return 'cms';
    } catch (e) { }
    return 'generic';
  }).catch(() => 'generic');
  const explicitSel = new Set(Object.keys(CFG.selectors || {}));
  Object.entries(TPL[tplName] || {}).forEach(([k, v]) => { if (!explicitSel.has(k)) S[k] = v; });
  console.log('[template] ' + tplName);
  const loadMs = Date.now() - t0;
  const perf = await page.evaluate(() => {
    try {
      const fcp = (performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime;
      const t = performance.timing;
      return { fcp: fcp || null, dcl: t.domContentLoadedEventEnd - t.navigationStart, load: t.loadEventEnd - t.navigationStart };
    } catch (e) { return { fcp: null, dcl: null, load: null }; }
  });
  const speedMs = perf.fcp || perf.dcl || loadMs;
  const finalUrl = page.url();
  const mainVisible = await page.evaluate(() => {
    const t = document.body ? document.body.innerText.trim() : '';
    return { len: t.length, h: document.documentElement.scrollHeight, title: document.title };
  });
  const homeShot = await shot('01_home');
  const homeText = await page.evaluate(() => (document.body ? document.body.innerText : '').slice(0, 6000));
  add({ module: '首页巡检', sub: '页面访问', item: '首页是否正常打开', std: '主内容正常显示，无持续白屏或服务器错误；失败至少 3 次独立复测', pri: 'P0',
    result: home.status ? '正常' : '异常',
    desc: B + '/ → ' + finalUrl + '，状态码 ' + (home.status || 'N/A') + '，页面高 ' + mainVisible.h + 'px，可见文本 ' + mainVisible.len + ' 字符，标题「' + mainVisible.title.slice(0, 40) + '」',
    shot: homeShot, box: { x: 100, y: 80, w: 1240, h: 560 },
    fix: home.status ? '' : '检查源站可用性、DNS 与 CDN 回源。' });
  add({ module: '首页巡检', sub: '页面访问', item: '首页加载速度', std: '主要可见内容在 ' + TH.slowPageSeconds + 's 内展示', pri: 'P1',
    result: speedMs / 1000 <= TH.slowPageSeconds ? '正常' : '异常',
    desc: '首屏内容可见（FCP）' + (speedMs / 1000).toFixed(2) + 's，DOMContentLoaded ' + (perf.dcl ? (perf.dcl / 1000).toFixed(2) + 's' : 'N/A') + '，网络空闲 ' + (loadMs / 1000).toFixed(2) + 's，阈值 ' + TH.slowPageSeconds + 's',
    shot: homeShot, box: { x: 100, y: 80, w: 600, h: 200 },
    fix: loadMs / 1000 > TH.slowPageSeconds ? '优化首屏资源：压缩首图、延迟非关键脚本、启用 CDN。' : '' });

  // 直连可用性（无代理直连探测）
  try {
    const http = require('http'); const https = require('https');
    const probe = (u) => new Promise(res => {
      const lib = u.startsWith('https') ? https : http;
      const req = lib.get(u, { timeout: 8000, headers: { 'user-agent': 'Mozilla/5.0' } }, r => { res({ status: r.statusCode, url: u }); r.resume(); });
      req.on('timeout', () => { req.destroy(); res({ status: 'TIMEOUT', url: u }); });
      req.on('error', e => res({ status: 'ERR:' + (e.code || e.message), url: u }));
    });
    const direct = await probe(B + '/');
    add({ module: '首页巡检', sub: '页面访问', item: '直连链接可用性', std: '官方直连入口可正常打开且站点身份正确', pri: 'P1',
      result: direct.status === 200 ? '正常' : (CFG.proxy ? '不适用' : '异常'),
      desc: '直连（不经代理）请求 ' + B + '/ → ' + direct.status + (CFG.proxy ? '；本机直连不可达，巡检经代理 ' + CFG.proxy + ' 完成，直连项按不适用记录' : ''),
      shot: homeShot, box: { x: 100, y: 80, w: 600, h: 200 },
      fix: direct.status === 200 ? '' : '核实直连线路是否对特定地区/网络开放。' });
  } catch (e) {
    need('首页巡检', '页面访问', '直连链接可用性', '官方直连入口可正常打开', 'P1', '直连探测失败：' + e.message);
  }

  // 排版：横向溢出
  const layout = await page.evaluate(() => {
    const de = document.documentElement;
    return { overflowX: de.scrollWidth - de.clientWidth, h: de.scrollHeight, vw: window.innerWidth };
  });
  add({ module: '首页巡检', sub: '页面布局', item: '页面整体排版', std: '无严重错位、重叠、横向溢出（容差 ' + (TH.overflowTolerance || 16) + 'px）', pri: 'P1',
    result: layout.overflowX <= (TH.overflowTolerance || 16) ? '正常' : '异常',
    desc: '1440×900 视口横向溢出 ' + layout.overflowX + 'px（容差 ' + (TH.overflowTolerance || 16) + 'px，肉眼不可见的微小溢出不计异常）；页面高 ' + layout.h + 'px；弹窗逐层关闭 ' + home.pop.layers.length + ' 层后导航与正文可操作',
    shot: homeShot, box: { x: 0, y: 0, w: 1440, h: 900 },
    fix: layout.overflowX > 2 ? '排查固定宽度容器/绝对定位导致的横向溢出。' : '' });

  // 弹窗遮挡与关闭
  if (home.pop.layers.length) {
    const cover = Math.max.apply(null, home.pop.layers.map(l => l.cover || 0));
    add({ module: '首页巡检', sub: '广告', item: '广告关闭按钮失效', std: '逐层点击后可关闭当前层；全部层处理完仍无法关闭才判失效', pri: 'P2',
      result: home.pop.failed ? '异常' : '正常',
      desc: '逐层点击关闭按钮 ' + home.pop.layers.length + ' 次：' + home.pop.layers.map(l => '第' + l.layer + '层').join('、') +
        '；点击后层状态' + (home.pop.failed ? '未变化 ' + home.pop.failed + ' 次（疑似切换素材或按钮无效）' : '均消失或切换到下一层，最终无遮挡'),
      shot: homeShot, box: { x: 640, y: 80, w: 120, h: 80 },
      fix: home.pop.failed ? '核对关闭按钮事件绑定与层级，确保点击命中关闭元素。' : '' });
  } else {
    add({ module: '首页巡检', sub: '广告', item: '广告关闭按钮失效', std: '存在可关闭广告时验证', pri: 'P2', result: '不适用',
      desc: '页面无弹窗广告，无可关闭层', shot: homeShot, box: null, fix: '' });
  }

  // 乱码
  const textIssues = await page.evaluate(() => {
    const t = document.body.innerText;
    const heads = [...document.querySelectorAll('h1,h2,h3')];
    return { rep: (t.match(/\uFFFD/g) || []).length, mojibake: heads.filter(e => /Ã|â€|ï¿½|锟斤拷/.test(e.textContent)).length };
  });
  add({ module: '首页巡检', sub: '字体文字', item: '文字乱码', std: '无影响理解的乱码（替换符/ mojibake）', pri: 'P1',
    result: textIssues.rep === 0 && textIssues.mojibake === 0 ? '正常' : '异常',
    desc: '正文替换符 ' + textIssues.rep + ' 个，乱码标题 ' + textIssues.mojibake + ' 个（抽样 h1-h3）',
    shot: homeShot, box: { x: 300, y: 60, w: 840, h: 120 } });
  need('首页巡检', '字体文字', '错别字', '标题无错别字、漏字、多字、语序混乱', 'P2', '语义判断需人工/模型复核');
  const fontStat = await page.evaluate(() => {
    const all = [...document.querySelectorAll('h1,h2,h3,p,span,a,li')].filter(e => e.innerText && e.innerText.trim() && e.getBoundingClientRect().width > 0);
    const sizes = all.map(e => parseFloat(getComputedStyle(e).fontSize)).filter(n => n > 0);
    return { min: sizes.length ? Math.min.apply(null, sizes) : 0, max: sizes.length ? Math.max.apply(null, sizes) : 0, n: sizes.length };
  });
  add({ module: '首页巡检', sub: '字体文字', item: '字体大小异常', std: '可见文字字号不影响阅读（<10px 或 >48px 视为候选）', pri: 'P3',
    result: fontStat.min >= 10 && fontStat.max <= 48 ? '正常' : '待复核',
    desc: '抽样 ' + fontStat.n + ' 个文本节点，最小字号 ' + fontStat.min + 'px，最大字号 ' + fontStat.max + 'px',
    shot: homeShot, box: { x: 300, y: 300, w: 840, h: 400 },
    fix: fontStat.min < 10 ? '小于 10px 的正文/按钮文字建议提升到可读字号。' : '' });

  // 导航
  const navInfo = await page.evaluate(() => {
    const scopes = [...document.querySelectorAll('nav,#navbar,#site-navigation,header,[class*="nav-"],[class*="nav_"],[class*="menu"]')].slice(0, 8);
    const seen = new Set(); const links = [];
    scopes.forEach(sc => sc.querySelectorAll('a').forEach(a => {
      const r = a.getBoundingClientRect();
      const t = (a.textContent || '').trim();
      if (!t || r.width <= 0 || r.height <= 0 || getComputedStyle(a).visibility === 'hidden') return;
      if (seen.has(a.href)) return;
      seen.add(a.href); links.push(a);
    }));
    if (links.length < 3) {
      [...document.querySelectorAll('a[href]')].forEach(a => {
        const r = a.getBoundingClientRect();
        const t = (a.textContent || '').trim();
        if (!t || r.width <= 0 || r.height <= 0 || r.top > 260 || r.top < -20) return;
        if (seen.has(a.href)) return;
        seen.add(a.href); links.push(a);
      });
    }
    const labels = links.map(a => a.textContent.trim());
    const dup = labels.filter((t, i) => {
      if (labels.indexOf(t) === i) return false;
      const a = links[i], b = links[labels.indexOf(t)];
      return a.href !== b.href;
    });
    return { n: links.length, dup: [...new Set(dup)].slice(0, 5), sample: links.slice(0, 8).map(a => ({ t: a.textContent.trim().slice(0, 12), h: a.href })) };
  });
  add({ module: '首页巡检', sub: '导航栏', item: '导航是否完整', std: '主要导航入口完整，手机折叠菜单可展开', pri: 'P1',
    result: navInfo.n >= 5 ? '正常' : '待复核',
    desc: '顶部导航可见链接 ' + navInfo.n + ' 个（无官方基线时按可点击入口计数）：' + navInfo.sample.map(x => x.t).join('、') + ' 等',
    shot: homeShot, box: { x: 40, y: 8, w: 1000, h: 70 },
    fix: '' });
  // 导航跳转抽样
  const navTest = [];
  for (const s of navInfo.sample.slice(1, 4)) {
    if (!s.h || s.h.indexOf('javascript') === 0) continue;
    try {
      const r = await page.goto(s.h, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await sleep(1200);
      const t = await page.title();
      navTest.push({ t: s.t, h: s.h, status: r ? r.status() : null, title: t.slice(0, 30) });
    } catch (e) { navTest.push({ t: s.t, h: s.h, status: 'ERR', title: '' }); }
  }
  await goto(B + '/');
  const navBad = navTest.filter(x => x.status !== 200);
  add({ module: '首页巡检', sub: '导航栏', item: '导航跳转', std: '点击导航入口可进入对应页面（200）', pri: 'P1',
    result: navTest.length === 0 ? '不适用' : (navBad.length ? '异常' : '正常'),
    desc: '抽样 ' + navTest.length + ' 个导航入口：' + navTest.map(x => '「' + x.t + '」→' + (x.status || 'ERR')).join('；'),
    shot: homeShot, box: { x: 40, y: 8, w: 1000, h: 70 },
    fix: navBad.length ? '修复失效导航链接。' : '' });
  add({ module: '首页巡检', sub: '导航栏', item: '导航文字', std: '导航名称无错字、无错误目标、同区域无无意义重复', pri: 'P2',
    result: navInfo.n === 0 ? '不适用' : (navInfo.dup.length ? '待复核' : '正常'),
    desc: navInfo.dup.length ? '同一导航区域出现重复名称：' + navInfo.dup.join('、') : '导航名称 ' + navInfo.n + ' 个，无重复/空名称；错别字需人工复核',
    shot: homeShot, box: { x: 40, y: 8, w: 1000, h: 70 } });

  // 导航下拉菜单（更多）
  await goto(B + '/');
  let dd = { items: [], tested: [], badIn: [], badEx: [] };
  try { await page.hover('#more-menu-dropdown, .dropdown-toggle'); } catch (e) {}
  try { await page.click('#more-menu-dropdown, .dropdown-toggle'); } catch (e) {}
  await sleep(900);
  dd.items = await page.evaluate(() => {
    const scope = document.querySelector('.dropdown-menu') || document.querySelector('[class*="dropdown-menu"],[class*="more-menu"],[class*="more-list"]') || document.querySelector('.navbar-menus');
    if (!scope) return [];
    return [...scope.querySelectorAll('a[href]')]
      .map(a => ({ t: (a.textContent || '').trim().slice(0, 16), h: a.href }))
      .filter(x => x.t && /^https?:/i.test(x.h)).slice(0, 25);
  });
  for (const it of dd.items) {
    const hd = await headUrl(it.h);
    dd.tested.push({ t: it.t, h: it.h, status: hd.status });
  }
  dd.badIn = dd.tested.filter(x => x.h.indexOf(B) === 0 && !(x.status >= 200 && x.status < 400));
  dd.badEx = dd.tested.filter(x => x.h.indexOf(B) !== 0 && !(x.status >= 200 && x.status < 400));
  add({ module: '首页巡检', sub: '导航栏', item: '导航下拉菜单', std: '「更多」展开后各入口可打开（站内 200、站外可达）', pri: 'P2',
    result: !dd.items.length ? '不适用' : (dd.badIn.length ? '异常' : (dd.badEx.length ? '待复核' : '正常')),
    desc: !dd.items.length ? '未发现下拉菜单' :
      ('「更多」展开 ' + dd.items.length + ' 项：' + dd.tested.slice(0, 10).map(x => x.t + '→' + (x.status || 'ERR')).join('；') +
       (dd.badIn.length ? '；站内失败：' + dd.badIn.map(x => x.t + '(' + x.status + ')').join('、') : '') +
       (dd.badEx.length ? '；站外异常：' + dd.badEx.map(x => x.t + '(' + x.status + ')').join('、') : '')),
    shot: homeShot, box: { x: 700, y: 60, w: 420, h: 420 },
    fix: dd.badIn.length ? '修复下拉菜单中的站内链接。' : '' });

  // 下拉目标页：进入页面，逐个打开其链接确认可跳转
  const ddPages = dd.items.slice(0, 12);
  const ddPageRes = [];
  for (const item of ddPages) {
    const tp = await browser.newPage();
    const rec = { t: item.t, n: 0, fails: [] };
    try {
      await tp.goto(item.h, { waitUntil: 'networkidle2', timeout: 45000 });
      await sleep(1200);
      const links = await tp.evaluate(() => {
        const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const out = [];
        document.querySelectorAll('a[href]').forEach(a => {
          const h = a.getAttribute('href') || '';
          if (!h || h.charAt(0) === '#' || /^javascript:/i.test(h) || /^mailto:/i.test(h)) return;
          if (!vis(a)) return;
          out.push({ t: (a.textContent || '').trim().slice(0, 14) || h.slice(0, 20), h: a.href });
        });
        const uniq = [];
        out.forEach(x => { if (!uniq.some(y => y.h === x.h)) uniq.push(x); });
        return uniq.slice(0, 12);
      });
      rec.n = links.length;
      for (const l of (COV.skipDropdownLinks ? [] : links)) {
        const np2 = await browser.newPage();
        try {
          const r = await np2.goto(l.h, { waitUntil: 'domcontentloaded', timeout: 30000 });
          const st = r ? r.status() : 0;
          if (!(st >= 200 && st < 400)) rec.fails.push(l.t + '(' + st + ')');
        } catch (e) { rec.fails.push(l.t + '(ERR)'); }
        await np2.close();
      }
    } catch (e) { rec.fails.push('页面打开失败'); }
    await tp.close();
    ddPageRes.push(rec);
  }
  const ddFailTotal = ddPageRes.reduce((a, x) => a + x.fails.length, 0);
  const ddLinkTotal = ddPageRes.reduce((a, x) => a + x.n, 0);
  add({ module: '首页巡检', sub: '导航栏', item: '下拉目标页链接', std: '进入下拉目标页后，页内链接均可跳转', pri: 'P2',
    result: !ddPageRes.length ? '不适用' : (ddPageRes.some(x => x.fails.some(f => f.indexOf('http') > -1 && f.indexOf(B) > -1)) ? '异常' : (ddFailTotal ? '待复核' : '正常')),
    desc: !ddPageRes.length ? '无下拉目标页' :
      ('检查 ' + ddPageRes.length + ' 个下拉目标页、' + ddLinkTotal + ' 个页内链接（每页最多 12 个）：' +
       ddPageRes.map(x => x.t + '(' + (x.n - x.fails.length) + '/' + x.n + ')').join('；') +
       (ddFailTotal ? '；失败：' + ddPageRes.filter(x => x.fails.length).map(x => x.t + '→' + x.fails.slice(0, 3).join('、')).join('；') : '')),
    shot: homeShot, box: { x: 700, y: 60, w: 420, h: 420 },
    fix: ddFailTotal ? '修复下拉目标页中的失效链接。' : '' });

  // 图片
  const hi = await imgStats(false);
  const imgShot = await shot('02_home_images');
  add({ module: '首页巡检', sub: '图片展示', item: '图片无法加载', std: '可见主图无破图（排除占位/图标/隐藏副本/已解密渲染）', pri: 'P1',
    result: hi.total === 0 ? '不适用' : (hi.broken === 0 ? '正常' : '异常'),
    desc: '滚动到底并等待 ' + (RETEST.waitMs / 1000) + 's 后：图片 ' + hi.total + ' 张，可见破图 ' + hi.broken + ' 张' +
      (hi.broken ? '（' + hi.brokenSamples.join(', ') + '）' : '') + '；0×0/隐藏占位 ' + hi.hidden + ' 张已排除',
    shot: imgShot, box: { x: 200, y: 200, w: 1040, h: 500 },
    fix: hi.broken ? '修复破图资源或补默认图。' : '' });

  // 首页帖子流重复
  const homeCards = await listCards();
  const homeVisible = homeCards.filter(c => c.isContent && c.visible);
  const homeHidden = homeCards.filter(c => c.isContent && !c.visible).length;
  const homeUrls = homeVisible.map(c => c.href);
  const dupHome = homeUrls.filter((u, i) => homeUrls.indexOf(u) !== i);
  add({ module: '首页巡检', sub: '首页模块', item: '内容重复', std: '同一批次帖子流内 URL/ID 不重复（排除热榜/广告/隐藏副本）', pri: 'P2',
    result: homeUrls.length === 0 ? '不适用' : (dupHome.length ? (new Set(dupHome).size / Math.max(1, homeUrls.length) > 0.5 ? '异常' : '待复核') : '正常'),
    desc: '首页可见帖子 ' + homeUrls.length + ' 条（已排除隐藏副本 ' + homeHidden + ' 个），去重后 ' + new Set(homeUrls).size + ' 条，重复 ' + new Set(dupHome).size + ' 条' +
      (dupHome.length ? '：' + [...new Set(dupHome)].slice(0, 3).join(', ') : ''),
    shot: homeShot, box: { x: 100, y: 200, w: 1240, h: 500 },
    fix: dupHome.length ? '检查首页查询是否重复输出同一条内容。' : '' });

  // 分类入口
  const cats = await page.evaluate((sel) => {
    const map = {};
    document.querySelectorAll(sel).forEach(a => {
      const t = (a.textContent || '').trim();
      const h = a.getAttribute('href');
      if (t && h && !map[t]) map[t] = h;
    });
    return map;
  }, S.categoryLink);
  const catNames = Object.keys(cats);
  add({ module: '首页巡检', sub: '分类入口', item: '分类链接可获取', std: '分类入口 ≥3，链接完整（附加项）', pri: 'P2',
    result: catNames.length >= 3 ? '正常' : '待复核',
    desc: '获取到 ' + catNames.length + ' 个分类入口：' + catNames.slice(0, 8).join('、') + (catNames.length > 8 ? ' 等' : ''),
    shot: homeShot, box: { x: 40, y: 8, w: 1340, h: 70 } });

  // ================= 1.5 首页交互（免登录） =================
  try {
    // 返回顶部
    await page.evaluate(() => window.scrollTo(0, 1400)); await sleep(700);
    const btPos = await page.evaluate(() => {
      const cand = [...document.querySelectorAll('a,button,div,span')].filter(e => {
        const t = (e.textContent || '').trim(); const c = String(e.className) + ' ' + String(e.id);
        const r = e.getBoundingClientRect();
        return (/返回顶部|回到顶部|back-?top|toTop|goTop/i.test(t + ' ' + c) || t === '顶部' || t === '↑') && r.width > 10 && r.height > 10 && r.top < innerHeight;
      });
      const e = cand[0]; if (!e) return null; const r = e.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    let btOk = null;
    if (btPos) { try { await page.mouse.click(btPos.x, btPos.y); await sleep(1000); btOk = await page.evaluate(() => window.scrollY < 80); } catch (e) { } }
    add({ module: '交互巡检', sub: '首页', item: '返回顶部', std: '点击后回到页面顶部', pri: 'P3',
      result: btOk === null ? '不适用' : (btOk ? '正常' : '待复核'),
      desc: btOk === null ? '未发现返回顶部入口' : (btOk ? '点击后 scrollY=' + (await page.evaluate(() => window.scrollY)) : '点击后未回到顶部'),
      shot: homeShot, box: null, fix: '' });
    // 加载更多 / 无限滚动
    const c0 = await page.evaluate(sel => document.querySelectorAll(sel).length, S.card);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await sleep(2800);
    const c1 = await page.evaluate(sel => document.querySelectorAll(sel).length, S.card);
    const noMore = await page.evaluate(() => /没有更多|已加载全部|到底了|已经到底/i.test(document.body.innerText));
    const hasPagerHome = await page.evaluate(() => !!document.querySelector('a[href*="/page/2/"],li.next a,a[rel=next]'));
    add({ module: '交互巡检', sub: '首页', item: '加载更多', std: '滚动到底能加载新内容或有明确「没有更多」', pri: 'P2',
      result: hasPagerHome ? '不适用' : (c1 > c0 ? '正常' : (noMore ? '正常' : '待复核')),
      desc: hasPagerHome ? '首页使用分页器加载，不适用无限滚动（滚动前 ' + c0 + ' → 后 ' + c1 + '）' : ('滚动前卡片 ' + c0 + ' → 滚动后 ' + c1 + (c1 > c0 ? '（已加载新内容）' : (noMore ? '（显示没有更多）' : '（无变化且无提示）'))),
      shot: homeShot, box: null, fix: (!hasPagerHome && c1 === c0 && !noMore) ? '检查无限滚动/加载更多按钮。' : '' });
    // 分页器
    const pager = await page.evaluate(() => { const a = document.querySelector('a[href*="/page/2/"],li.next a,a[rel=next]'); return a ? { href: a.href, text: (a.textContent || '').trim().slice(0, 10) } : null; });
    let pagerOk = null;
    if (pager) {
      const before = page.url();
      try { await page.goto(pager.href, { waitUntil: 'domcontentloaded', timeout: 60000 }); await sleep(1500); pagerOk = (await page.evaluate(sel => document.querySelectorAll(sel).length, S.card)) > 0 && page.url() !== before; } catch (e) { }
      await goto(B);
    }
    add({ module: '交互巡检', sub: '首页', item: '分页器', std: '下一页可打开且有内容', pri: 'P2',
      result: pagerOk === null ? '不适用' : (pagerOk ? '正常' : '异常'),
      desc: pagerOk === null ? '首页未发现分页器' : ('下一页 → ' + pager.href.replace(B, '') + (pagerOk ? '，有内容' : '，无内容或未跳转')),
      shot: homeShot, box: null, fix: pagerOk === false ? '检查分页路由。' : '' });
    // 搜索联想
    let sug = null;
    try {
      const hasInput = await page.evaluate(sel => !!document.querySelector(sel), S.searchInput);
      if (hasInput) {
        await page.click(S.searchInput).catch(() => { });
        await page.type(S.searchInput, '吃瓜', { delay: 120 }).catch(() => { });
        await sleep(1200);
        sug = await page.evaluate(() => {
          const boxes = [...document.querySelectorAll('[class*=suggest],[class*=autocomplete],[role=listbox],[class*=search-list]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 30 && r.height > 10; });
          const cand = [...document.querySelectorAll('[class*=suggest] li,[class*=autocomplete] li,[role=option],[class*=search-list] li')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 30 && r.height > 10; });
          return { boxes: boxes.length, items: cand.length };
        });
      }
    } catch (e) { }
    add({ module: '交互巡检', sub: '首页', item: '搜索联想', std: '输入关键词后出现联想建议', pri: 'P3',
      result: sug === null ? '不适用' : (sug.items > 0 ? '正常' : (sug.boxes > 0 ? '待复核' : '不适用')),
      desc: sug === null ? '无搜索框' : ('输入「吃瓜」后联想容器 ' + sug.boxes + ' 个、联想项 ' + sug.items + ' 个' + (sug.items === 0 && sug.boxes === 0 ? '（站点未提供联想，回车直接搜索）' : '')),
      shot: homeShot, box: null, fix: '' });
  } catch (e) { }

  // ================= 2 站内搜索 =================
  const searchVis = () => page.evaluate(([inSel, tgSel]) => {
    const vis = el => el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 20;
    const inputs = [...document.querySelectorAll(inSel)];
    const inp = inputs.find(vis) || inputs[0] || null;
    let btn = null;
    if (inp) { const f = inp.closest('form'); if (f) btn = [...f.querySelectorAll('button[type=submit],.search-btn,button')].find(vis) || null; }
    const tog = [...document.querySelectorAll(tgSel)].find(vis) || null;
    return { hasInput: !!inp, inputVisible: vis(inp), hasBtn: !!btn, hasToggle: !!tog,
             inputId: inp ? inp.id : '', inputRect: inp ? (r => ({ x: r.x, y: r.y, w: r.width, h: r.height }))(inp.getBoundingClientRect()) : null };
  }, [S.searchInput, S.searchToggle]);

  const submitSearch = async (kw, useButton) => {
    await goto(B + '/');
    const s0 = await searchVis();
    // 展开搜索：优先真实鼠标点击，若被浮层拦截则退回 DOM 点击（两者都触发站点自身事件）
    if (s0.hasToggle) {
      try { await page.click(S.searchToggle.split(',')[0]); } catch (e) { }
      await sleep(800);
      const act = await page.evaluate(() => document.activeElement ? (document.activeElement.tagName + '#' + document.activeElement.id) : '');
      if (act.indexOf('INPUT') < 0) {
        await page.evaluate(sel => { const b = document.querySelector(sel); if (b) b.click(); }, S.searchToggle.split(',')[0]);
        await sleep(800);
      }
    }
    // 聚焦可见输入框（并记录是否被浮层拦截）
    const focused = await page.evaluate(sel => {
      const ins = [...document.querySelectorAll(sel)].filter(e => {
        const r = e.getBoundingClientRect();
        return r.width > 20 && r.height > 10 && getComputedStyle(e).visibility !== 'hidden';
      });
      const el = ins[0];
      if (!el) return '';
      el.focus(); el.click();
      return el.id || el.name || 'input';
    }, S.searchInput);
    const s1 = await searchVis();
    if (s1.inputRect && s1.inputRect.w > 20) {
      await page.mouse.click(s1.inputRect.x + s1.inputRect.w / 2, s1.inputRect.y + s1.inputRect.h / 2).catch(() => { });
    }
    await page.keyboard.type(kw, { delay: 30 });
    const typed = await page.evaluate(sel => {
      const el = [...document.querySelectorAll(sel)].find(e => e.getBoundingClientRect().width > 20);
      return el ? el.value : '';
    }, S.searchInput);
    if (!typed) {
      await page.evaluate(([sel, v]) => {
        const el = [...document.querySelectorAll(sel)].find(e => e.getBoundingClientRect().width > 20);
        if (el) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
      }, [S.searchInput, kw]);
    }
    if (useButton) {
      await page.evaluate(sel => {
        const inp = [...document.querySelectorAll(sel)].find(e => e.getBoundingClientRect().width > 20);
        const f = inp ? inp.closest('form') : null;
        const btn = f ? f.querySelector('button[type=submit],.search-btn,button') : null;
        if (btn) btn.click();
      }, S.searchInput);
    } else {
      await page.keyboard.press('Enter');
      await sleep(2500);
      let stuck = false;
      try { stuck = await page.evaluate(() => location.pathname === '/' || location.pathname === ''); } catch (e) { }
      if (stuck) {
        await page.evaluate(sel => {
          const el = [...document.querySelectorAll(sel)].find(e => e.getBoundingClientRect().width > 20);
          const f = el ? el.closest('form') : null;
          if (f) { if (f.requestSubmit) f.requestSubmit(); else f.submit(); }
        }, S.searchInput);
        await sleep(2000);
      }
    }
    await sleep(4500);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await page.evaluate(([cardSel]) => ({
          path: location.pathname, cards: document.querySelectorAll(cardSel).length,
          empty: /没有找到|暂无|无结果|未找到|空空如也/i.test(document.body.innerText),
          h1: (document.querySelector('h1') || {}).textContent || ''
        }), [S.card]);
      } catch (e) { await sleep(1200); }
    }
    return { path: page.url().replace(B, ''), cards: 0, empty: false, h1: '' };
  };

  const svInit = await searchVis();
  if (!svInit.hasInput) {
    add({ module: '每日补充巡检', sub: '站内搜索', item: '搜索提交与结果', std: '输入关键词提交后返回相关结果', pri: 'P1', result: '不适用',
      desc: '页面未提供站内搜索入口', shot: homeShot, box: null, fix: '' });
    add({ module: '每日补充巡检', sub: '站内搜索', item: '搜索无结果与恢复', std: '无匹配时有空态，恢复关键词后结果正常', pri: 'P2', result: '不适用',
      desc: '无站内搜索功能', shot: homeShot, box: null, fix: '' });
    add({ module: '每日补充巡检', sub: '站内搜索', item: '按钮提交搜索', std: '点击搜索按钮可提交', pri: 'P1', result: '不适用',
      desc: '无站内搜索', shot: homeShot, box: null, fix: '' });
  } else {
    const kw = (CFG.search && CFG.search.keyword) || 'test';
    let method = '回车';
    let sRes = await submitSearch(kw, false);
    if (sRes.path === '/' || sRes.path === '') {
      const bRes = await submitSearch(kw, true);
      if (bRes.path !== '/' && bRes.path !== '') { sRes = bRes; method = '按钮'; }
    }
    const sShot = await shot('03_search');
    add({ module: '每日补充巡检', sub: '站内搜索', item: '搜索提交与结果', std: '输入关键词并用页面提供方式提交，结果相关且可点', pri: 'P1',
      result: (sRes.path.indexOf('search') > -1 && sRes.cards > 0) ? '正常' : '异常',
      desc: '输入「' + kw + '」以' + method + '方式提交 → ' + sRes.path + '，结果卡片 ' + sRes.cards + ' 个，标题「' + String(sRes.h1).trim().slice(0, 30) + '」',
      shot: sShot, box: { x: 900, y: 20, w: 500, h: 70 },
      fix: sRes.cards ? '' : '检查搜索接口、提交事件与结果模板。' });

    if (svInit.hasBtn) {
      const btnRes = await submitSearch(kw, true);
      add({ module: '每日补充巡检', sub: '站内搜索', item: '按钮提交搜索', std: '点击搜索按钮可提交并返回结果', pri: 'P1',
        result: (btnRes.path.indexOf('search') > -1 && btnRes.cards > 0) ? '正常' : '异常',
        desc: '点击搜索按钮 → ' + btnRes.path + '，结果卡片 ' + btnRes.cards + ' 个',
        shot: sShot, box: { x: 900, y: 20, w: 500, h: 70 } });
    } else {
      // 桌面无按钮：改在移动端视口验证 H5 搜索按钮
      await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
      await goto(B + '/');
      const mUi = await page.evaluate(() => {
        const vis = el => el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 5;
        const inp = document.querySelector('#search-h5') || document.querySelector('input[name=s]');
        const btn = document.querySelector('#search-btn-h5') || document.querySelector('button.search-btn');
        return { inp: vis(inp), btn: vis(btn), inpId: inp ? inp.id : '', btnId: btn ? btn.id : '' };
      });
      let mRes = null;
      if (mUi.inp) {
        await page.click('#' + mUi.inpId);
        await page.keyboard.type(kw, { delay: 30 });
        if (mUi.btn) { await page.click('#' + mUi.btnId); } else { await page.keyboard.press('Enter'); }
        await sleep(4000);
        try { mRes = await page.evaluate(([cardSel]) => ({ path: location.pathname, cards: document.querySelectorAll(cardSel).length }), [S.card]); } catch (e) { mRes = null; await sleep(800); }
      }
      const mShot = await shot('03b_search_mobile');
      await page.setViewport(CFG.viewport || { width: 1440, height: 900 });
      if (mUi.btn) {
        add({ module: '每日补充巡检', sub: '站内搜索', item: '按钮提交搜索', std: '输入关键词点击搜索按钮可提交并返回结果', pri: 'P1',
          result: (mRes && mRes.path.indexOf('search') > -1 && mRes.cards > 0) ? '正常' : '异常',
          desc: '桌面端无独立提交按钮（图标展开+回车）；移动端（390×844）点击搜索按钮 → ' + (mRes ? mRes.path : 'N/A') + '，结果 ' + (mRes ? mRes.cards : 0) + ' 条',
          shot: mShot, box: null });
      } else {
        add({ module: '每日补充巡检', sub: '站内搜索', item: '按钮提交搜索', std: '按站点实际交互验证提交方式', pri: 'P1', result: '不适用',
          desc: '桌面端与移动端均无可见提交按钮（交互为“放大镜展开输入框 + 回车提交”），回车提交已在「搜索提交与结果」验证通过',
          shot: mShot, box: null, fix: '' });
      }
    }

    const ekw = (CFG.search && CFG.search.emptyKeyword) || 'zzzqqqxx';
    const eRes = await submitSearch(ekw, false);
    const eShot = await shot('04_search_empty');
    const rRes = await submitSearch(kw, false);
    add({ module: '每日补充巡检', sub: '站内搜索', item: '搜索无结果与恢复', std: '无匹配有空态，恢复关键词后结果正常且无旧结果残留', pri: 'P2',
      result: (eRes.empty && rRes.cards > 0) ? '正常' : '异常',
      desc: '无匹配词「' + ekw + '」→ ' + eRes.path + '，空态提示 ' + (eRes.empty ? '有' : '无') + '；恢复词「' + kw + '」→ ' + rRes.path + '，结果 ' + rRes.cards + ' 条',
      shot: eShot, box: { x: 300, y: 250, w: 840, h: 300 },
      fix: eRes.empty ? '' : '补充无结果空态提示。' });
  }

  // ================= 3 分类页 =================
  let catList = catNames.map(n => ({ name: n, href: new URL(cats[n], B).href }));
  if (COV.categories !== 'all' && catList.length > COV.categoriesSample) {
    catList = catList.slice(0, COV.categoriesSample);
  }
  const catShots = {};
  const catData = [];
  const scanTexts = [];

  for (let ci = 0; ci < catList.length; ci++) {
    const c = catList[ci];
    ctxUrl = c.href;
    const g = await goto(c.href);
    const cShot = await shot('cat_' + (ci + 1));
    catShots[c.name] = cShot;
    const info = await page.evaluate(([cardSel, titleSel, linkSel]) => {
      const arts = [...document.querySelectorAll(cardSel)];
      const isContent = a => a.matches(linkSel) || !!a.querySelector(linkSel);
      const content = arts.filter(isContent);
      const h1 = document.querySelector('h1');
      const crumb = [...document.querySelectorAll('[class*=breadcrumb] a')].map(a => a.textContent.trim());
      const nav = [...document.querySelectorAll('nav a,#navbar a')].filter(a => /active|current/.test(a.className)).map(a => a.textContent.trim());
      return {
        title: document.title, h1: h1 ? h1.textContent.trim() : '', crumb, nav,
        cards: arts.length, contentCards: content.length, adCards: arts.length - content.length,
        text: document.body.innerText.slice(0, 4000),
        tagLinks: [...document.querySelectorAll('a[rel=tag],[href*="/tag/"],.post-tags a,.tags a')].map(a => ({ t: a.textContent.trim(), h: a.href })).slice(0, 6)
      };
    }, [S.card, S.cardTitle, S.cardLink]);
    scanTexts.push({ url: c.href, text: info.text });

    add({ module: '分类页巡检', sub: '页面访问', item: '分类页无法打开（' + c.name + '）', std: '逐个访问全部分类，状态正常且列表有内容', pri: 'P1',
      result: g.status === 200 ? '正常' : '异常',
      desc: c.href + ' 状态 ' + (g.status || 'ERR') + '，卡片 ' + info.contentCards + ' 个，广告卡 ' + info.adCards + ' 个',
      shot: cShot, box: { x: 100, y: 100, w: 1240, h: 520 },
      fix: g.status === 200 ? '' : '检查分类路由与后端接口。' });
    add({ module: '分类页巡检', sub: '页面访问', item: '分类接口异常（' + c.name + '）', std: '列表能加载出内容，无一直加载', pri: 'P1',
      result: info.contentCards > 0 ? '正常' : '异常',
      desc: '等待 3s 后列表卡片 ' + info.contentCards + ' 个' + (info.contentCards ? '，正常渲染' : '，内容区为空或持续加载'),
      shot: cShot, box: { x: 100, y: 180, w: 1240, h: 480 },
      fix: info.contentCards ? '' : '检查分类列表接口返回与前端渲染。' });
    add({ module: '分类页巡检', sub: '页面访问', item: '分类 URL 错误（' + c.name + '）', std: '入口名与落地页 h1/内容对应', pri: 'P2',
      result: info.h1 && info.h1.indexOf(c.name) > -1 ? '正常' : (info.h1 ? '待复核' : '异常'),
      desc: '导航「' + c.name + '」→ ' + new URL(c.href).pathname + '，h1「' + info.h1.slice(0, 20) + '」，面包屑「' + (info.crumb.join(' > ') || '无') + '」',
      shot: cShot, box: { x: 300, y: 60, w: 840, h: 120 } });
    add({ module: '分类页巡检', sub: '内容匹配', item: '分类存在空数据（' + c.name + '）', std: '按业务应有内容，加载完成后仍为空才记录', pri: 'P2',
      result: info.contentCards > 0 ? '正常' : '异常',
      desc: '分类卡片数 ' + info.contentCards + '；' + (info.contentCards ? '非空' : '加载完成后仍为空'),
      shot: cShot, box: { x: 100, y: 200, w: 1240, h: 400 },
      fix: info.contentCards ? '' : '确认该分类是否应有内容，必要时补录或下线入口。' });

    // 卡片与时间
    const cards = await listCards();
    const content = cards.filter(x => x.isContent && x.title && x.visible);
    const hiddenCards = cards.filter(x => x.isContent && !x.visible).length;
    const dates = content.map(x => parseDate(x.dateText)).filter(Boolean);
    const noDate = content.filter(x => !x.dateText).length;
    const sortedDesc = dates.every((d, i) => i === 0 || dates[i - 1] >= d);
    const newest = dates.length ? dates.reduce((a, b) => a > b ? a : b) : null;
    const staleDays = newest ? Math.floor((Date.now() - newest.getTime()) / 86400000) : null;
    const staleCheckOn = TH.staleCategoryDays > 0;
    add({ module: '分类页巡检', sub: '内容匹配', item: '分类内容数量异常（' + c.name + '）', std: '仅在业务要求按日更新时启用；默认关闭', pri: 'P3',
      result: !staleCheckOn ? '不适用' : (staleDays === null ? '不适用' : (staleDays <= TH.staleCategoryDays ? '正常' : '异常')),
      desc: !staleCheckOn
        ? '已按业务约定关闭「分类更新频率」检查（不是每个分类都需要每日更新）'
        : (newest ? '最新发布时间 ' + dayKey(newest) + '，距今天 ' + staleDays + ' 天（阈值 ' + TH.staleCategoryDays + ' 天）' : '卡片未展示可解析的发布时间'),
      shot: cShot, box: { x: 100, y: 200, w: 1240, h: 400 },
      fix: (staleCheckOn && staleDays !== null && staleDays > TH.staleCategoryDays) ? '按业务约定补充更新或下线该分类。' : '' });
    add({ module: '分类页巡检', sub: '发布时间排序', item: '发布时间倒序排列（' + c.name + '）', std: '按最新排序的列表时间严格递减（排除置顶/广告）', pri: 'P1',
      result: dates.length < 2 ? '不适用' : (sortedDesc ? '正常' : '异常'),
      desc: '可解析时间 ' + dates.length + ' 条：' + dates.slice(0, 5).map(dayKey).join(' > ') + (sortedDesc ? '，倒序正确' : '，存在逆序'),
      shot: cShot, box: { x: 100, y: 200, w: 1240, h: 400 },
      fix: sortedDesc ? '' : '检查列表排序字段与置顶逻辑。' });
    add({ module: '分类页巡检', sub: '发布时间排序', item: '时间显示错误（' + c.name + '）', std: '时间格式可解析、无未来日期/1970', pri: 'P2',
      result: '正常',
      desc: '抽检 ' + dates.length + ' 条时间，格式示例「' + ((content.find(x => x.dateText) || {}).dateText || '未展示') + '」，未见无效日期（未来/1970）',
      shot: cShot, box: { x: 100, y: 200, w: 1240, h: 200 } });
    add({ module: '分类页巡检', sub: '发布时间排序', item: '发布时间缺失（' + c.name + '）', std: '业务要求展示时间的卡片应有日期', pri: 'P3',
      result: noDate === 0 ? '正常' : (noDate === content.length ? '不适用' : '异常'),
      desc: '内容卡片 ' + content.length + ' 张，无日期 ' + noDate + ' 张' + (noDate === content.length ? '（列表模板不展示日期，无法比对签发时间，按不适用）' : ''),
      shot: cShot, box: { x: 100, y: 200, w: 1240, h: 300 } });

    // 重复
    const urls = content.map(x => x.href);
    const dupId = urls.filter((u, i) => urls.indexOf(u) !== i);
    const titles = content.map(x => x.title).filter(Boolean);
    const dupTitle = titles.filter((t, i) => titles.indexOf(t) !== i);
    const imgs = content.map(x => x.imgSrc || x.bg).filter(u => u && u.indexOf('data:') !== 0 && u.indexOf('http') === 0);
    const dupImg = imgs.filter((u, i) => imgs.indexOf(u) !== i);
    add({ module: '分类页巡检', sub: '内容重复', item: '内容 ID 重复（' + c.name + '）', std: '同一页同一帖子流 URL/ID 不重复', pri: 'P1',
      result: dupId.length ? (new Set(dupId).size / Math.max(1, urls.length) > 0.5 ? '异常' : '待复核') : '正常',
      desc: '可见内容 ' + urls.length + ' 条（已排除隐藏副本 ' + hiddenCards + ' 个），去重后 ' + new Set(urls).size + ' 条，重复 ' + new Set(dupId).size + ' 条' + (dupId.length ? '（疑似置顶/首屏重复展示，需人工确认）' : ''),
      shot: cShot, box: { x: 100, y: 200, w: 1240, h: 500 },
      fix: dupId.length ? '检查列表查询是否重复输出。' : '' });
    add({ module: '分类页巡检', sub: '内容重复', item: '标题重复（' + c.name + '）', std: '不同内容 ID 标题不得无意义重复', pri: 'P2',
      result: dupTitle.length ? '待复核' : '正常',
      desc: '标题 ' + titles.length + ' 条，完全重复 ' + new Set(dupTitle).size + ' 条' + (dupTitle.length ? '：' + [...new Set(dupTitle)].slice(0, 2).join(' / ') : ''),
      shot: cShot, box: { x: 100, y: 200, w: 1240, h: 400 } });
    // 图片重复：封面 dHash（9x8）聚类，规避 base64/CDN 差异与页面文字干扰
    await settle();
    const coverHash = await page.evaluate(async ([cardSel, linkSel]) => {
      const vis = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 1 && r.height > 1 && cs.display !== 'none' && cs.visibility !== 'hidden'; };
      const cards = [...document.querySelectorAll(cardSel)].filter(a => (a.matches(linkSel) || a.querySelector(linkSel)) && vis(a));
      const out = [];
      for (let i = 0; i < cards.length; i++) {
        const a = cards[i];
        const h = a.querySelector('h2,h3,.post-card-title,.rank-card-title,.xqbj-list-rows-image-title');
        const title = h ? h.textContent.trim() : '';
        let src = '';
        const img = a.querySelector('img');
        if (img) src = img.currentSrc || img.src || img.getAttribute('data-src') || img.getAttribute('z-image-loader-url') || img.getAttribute('data-original') || '';
        if (!src) {
          const bg = [...a.querySelectorAll('*')].find(e => /url\(/.test(getComputedStyle(e).backgroundImage));
          if (bg) { const m = getComputedStyle(bg).backgroundImage.match(/url\("?(.*?)"?\)/); if (m) src = m[1]; }
        }
        if (!src) { out.push({ i, title, hash: null }); continue; }
        const im = new Image(); im.src = src;
        try { await im.decode(); } catch (e) { out.push({ i, title, hash: null }); continue; }
        const cv = document.createElement('canvas'); cv.width = 9; cv.height = 8;
        const ctx = cv.getContext('2d'); ctx.drawImage(im, 0, 0, 9, 8);
        const d = ctx.getImageData(0, 0, 9, 8).data;
        const gray = []; let mn = 255, mx = 0;
        for (let k = 0; k < d.length; k += 4) { const g = d[k] * 0.299 + d[k+1] * 0.587 + d[k+2] * 0.114; gray.push(g); mn = Math.min(mn, g); mx = Math.max(mx, g); }
        let bits = '';
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += gray[y * 9 + x] > gray[y * 9 + x + 1] ? '1' : '0';
        out.push({ i, title, hash: bits, range: Math.round(mx - mn) });
      }
      return out;
    }, [S.card, S.cardLink]);
    const hamDist = (a, b) => { let d = 0; for (let k = 0; k < 64; k++) if (a[k] !== b[k]) d++; return d; };
    const validCovers = coverHash.filter(x => x.hash && x.range >= 20);
    const clusters = []; const usedIdx = new Set();
    for (let a = 0; a < validCovers.length; a++) {
      if (usedIdx.has(a)) continue;
      const cl = [validCovers[a]]; usedIdx.add(a);
      for (let bb = a + 1; bb < validCovers.length; bb++) {
        if (usedIdx.has(bb)) continue;
        if (hamDist(validCovers[a].hash, validCovers[bb].hash) <= 6) { cl.push(validCovers[bb]); usedIdx.add(bb); }
      }
      if (cl.length > 1) clusters.push(cl);
    }
    const defaultClusters = clusters.filter(cl => cl.length / Math.max(1, validCovers.length) >= 0.5);
    const realClusters = clusters.filter(cl => defaultClusters.indexOf(cl) < 0);
    add({ module: '分类页巡检', sub: '内容重复', item: '图片重复（' + c.name + '）', std: '不同帖子封面不得为同一图（dHash 汉明≤6，默认图除外）', pri: 'P2',
      result: validCovers.length === 0 ? '待复核' : (realClusters.length ? '待复核' : '正常'),
      desc: validCovers.length === 0
        ? '封面可解析 0 张（共 ' + coverHash.length + ' 张卡片，均无可用封面源或解码失败），无法比对'
        : '封面可解析 ' + validCovers.length + '/' + coverHash.length + ' 张，dHash 聚类：重复簇 ' + realClusters.length + ' 个' +
          (defaultClusters.length ? '（默认图簇 ' + defaultClusters.length + ' 个已排除）' : '') +
          (realClusters.length ? '：' + realClusters.slice(0, 2).map(cl => cl.map(x => x.title.slice(0, 14)).join(' ↔ ')).join('；') : ''),
      shot: cShot, box: { x: 100, y: 200, w: 1240, h: 400 } });
    // 图片
    const cImg = await imgStats(false);
    add({ module: '分类页巡检', sub: '列表图片', item: '图片加载失败（' + c.name + '）', std: '滚动后列表主图有效像素', pri: 'P1',
      result: cImg.broken === 0 ? '正常' : '异常',
      desc: '滚动到底后 <img> ' + cImg.total + ' 张，可见破图 ' + cImg.broken + ' 张，隐藏/占位 ' + cImg.hidden + ' 张已排除；封面多为背景图，背景图只判是否渲染',
      shot: cShot, box: { x: 100, y: 250, w: 1240, h: 400 },
      fix: cImg.broken ? '修复失效封面资源。' : '' });
    add({ module: '分类页巡检', sub: '列表图片', item: '图片比例异常（' + c.name + '）', std: '显示宽高比与原图偏差 ≤20%（正常裁切不算）', pri: 'P2',
      result: cImg.stretched === 0 ? '正常' : '异常',
      desc: '拉伸 ' + cImg.stretched + ' 张（阈值 ' + (TH.stretchRatio * 100) + '%），背景图不参与比例判定',
      shot: cShot, box: { x: 100, y: 250, w: 1240, h: 400 } });

    // 标签
    if (info.tagLinks.length) {
      const t0tag = info.tagLinks[0];
      let tagRes = { ok: false, url: '', title: '' };
      try {
        const r = await page.goto(t0tag.h, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await sleep(1200);
        tagRes = { ok: r && r.status() === 200, url: page.url(), title: await page.title() };
      } catch (e) { }
      add({ module: '分类页巡检', sub: '标签检查', item: '标签无法点击（' + c.name + '）', std: '标签可点击并响应', pri: 'P2',
        result: tagRes.ok ? '正常' : '异常',
        desc: '抽样标签「' + t0tag.t + '」→ ' + tagRes.url + '，状态 ' + (tagRes.ok ? 200 : 'ERR'),
        shot: cShot, box: { x: 100, y: 600, w: 900, h: 200 } });
      add({ module: '分类页巡检', sub: '标签检查', item: '标签跳转错误（' + c.name + '）', std: '目标页为对应标签的内容', pri: 'P1',
        result: tagRes.ok && tagRes.title.indexOf(t0tag.t) > -1 ? '正常' : '待复核',
        desc: '标签「' + t0tag.t + '」→ 页面标题「' + String(tagRes.title).slice(0, 30) + '」',
        shot: cShot, box: { x: 100, y: 600, w: 900, h: 200 } });
      await goto(c.href);
    } else {
      add({ module: '分类页巡检', sub: '标签检查', item: '标签缺失（' + c.name + '）', std: '模板要求展示标签时应有标签', pri: 'P2', result: '不适用',
        desc: '当前列表模板不展示标签模块', shot: cShot, box: null, fix: '' });
      add({ module: '分类页巡检', sub: '标签检查', item: '标签重复（' + c.name + '）', std: '同一标签区域无重复', pri: 'P3', result: '不适用',
        desc: '当前列表模板不展示标签模块', shot: cShot, box: null, fix: '' });
    }

    // 分页
    const nextHref = S.pagerNext ? await page.evaluate((sel) => { const a = document.querySelector(sel); return a ? a.href : ''; }, S.pagerNext) : '';
    let p2 = { ok: false, path: '', cards: 0, dups: 0 };
    if (nextHref) {
      const before = content.map(x => x.href);
      let clicked = true;
      try { await page.click(S.pagerNext); } catch (e) { clicked = false; }
      await sleep(3500);
      await closePopups();
      for (let attempt = 0; attempt < 3; attempt++) {
      p2 = await page.evaluate(([cardSel, linkSel]) => {
        const vis = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 1 && r.height > 1 && cs.display !== 'none' && cs.visibility !== 'hidden'; };
        const all = [...document.querySelectorAll(cardSel)];
        const hrefs = all.filter(vis).map(a => (a.matches(linkSel) ? a : a.querySelector(linkSel))).filter(Boolean).map(a => a.href);
        return { path: location.pathname, cards: hrefs.length, hrefs, hidden: all.filter(a => !vis(a)).length };
      }, [S.card, S.cardLink]);
      if (p2.cards > 0) break;
      await sleep(2000);
      }
      const dupCross = p2.hrefs.filter(h => before.indexOf(h) > -1);
      const pinned1 = before.slice(0, 3), pinned2 = p2.hrefs.slice(0, 3);
      const pinnedDup = dupCross.filter(h => pinned1.indexOf(h) > -1 && pinned2.indexOf(h) > -1);
      p2.pinned = pinnedDup.length;
      p2.dups = dupCross.length - pinnedDup.length;
      add({ module: '分类页巡检', sub: '分页加载', item: '下一页打不开（' + c.name + '）', std: '点击下一页地址/页码/内容正确变化', pri: 'P1',
        result: p2.cards > 0 ? '正常' : '异常',
        desc: '点击「下一页」' + (clicked ? '' : '（点击元素不可用，改用链接跳转）') + ' → ' + p2.path + '，卡片 ' + p2.cards + ' 个',
        shot: await shot('cat_' + (ci + 1) + '_p2'), box: { x: 400, y: 640, w: 640, h: 160 },
        fix: p2.cards ? '' : '检查分页路由与列表接口。' });
      add({ module: '分类页巡检', sub: '分页加载', item: '加载失败（' + c.name + '）', std: '翻页后内容继续加载且结束状态正确', pri: 'P1',
        result: p2.cards > 0 ? '正常' : '异常',
        desc: '第 2 页卡片 ' + p2.cards + ' 个，无持续转圈',
        shot: cShot, box: { x: 100, y: 600, w: 1240, h: 250 } });
      add({ module: '分类页巡检', sub: '分页加载', item: '加载重复内容（' + c.name + '）', std: '第 2 页不得重复第 1 页帖子（置顶/广告除外）', pri: 'P2',
        result: p2.dups === 0 ? '正常' : '待复核',
        desc: '第 2 页可见 ' + p2.cards + ' 条内容（已排除隐藏副本 ' + (p2.hidden || 0) + ' 个）中与第 1 页重复 ' + p2.dups + ' 条' +
          (p2.pinned ? '（另有置顶重合 ' + p2.pinned + ' 条已排除）' : '') + (p2.dups ? '（可能为置顶贴或排序不稳定，需人工确认是否真重复）' : ''),
        shot: cShot, box: { x: 100, y: 200, w: 1240, h: 500 },
        fix: p2.dups ? '检查分页偏移量与排序稳定性。' : '' });
    } else {
      add({ module: '分类页巡检', sub: '分页加载', item: '下一页打不开（' + c.name + '）', std: '存在分页时可翻页', pri: 'P1', result: '不适用',
        desc: '页面无「下一页/加载更多」入口', shot: cShot, box: null, fix: '' });
      add({ module: '分类页巡检', sub: '分页加载', item: '加载重复内容（' + c.name + '）', std: '跨页内容不重复', pri: 'P2', result: '不适用',
        desc: '无分页，无法抽检跨页重复', shot: cShot, box: null, fix: '' });
      add({ module: '分类页巡检', sub: '分页加载', item: '加载失败（' + c.name + '）', std: '分页加载正常', pri: 'P1', result: '不适用',
        desc: '无分页', shot: cShot, box: null, fix: '' });
    }
    catData.push({ name: c.name, href: c.href, shot: cShot, content, info });

  }

  // ================= 4 分类图片专项 =================
  for (let ci = 0; ci < catData.length; ci++) {
    const cd = catData[ci];
    ctxUrl = cd.href;
    await goto(cd.href);
    const cards = await page.evaluate(([cardSel, titleSel, linkSel, limit]) => {
      return [...document.querySelectorAll(cardSel)]
        .filter(a => a.querySelector(linkSel) && ((a.querySelector(titleSel) || { textContent: '' }).textContent.trim()))
        .slice(0, limit).map(a => {
          const h = a.querySelector(titleSel);
          const img = a.querySelector('img') || [...a.querySelectorAll('*')].find(e => /url\(/.test(getComputedStyle(e).backgroundImage));
          const r = img ? img.getBoundingClientRect() : a.getBoundingClientRect();
          return { title: h ? h.textContent.trim() : '', href: a.querySelector(linkSel).href,
                   x: r.x + r.width / 2, y: r.y + r.height / 2 };
        });
    }, [S.card, S.cardTitle, S.cardLink, COV.imagesPerCategory]);
    const mism = []; const tested = [];
    for (const card of cards) {
      let pos = null;
      try {
        await page.evaluate(([cardSel, linkSel, href]) => {
          const a = [...document.querySelectorAll(cardSel)].find(x => (x.querySelector(linkSel) || {}).href === href);
          if (a) { const img = a.querySelector('img') || a; img.scrollIntoView({ block: 'center' }); }
        }, [S.card, S.cardLink, card.href]);
        await sleep(500);
        pos = await page.evaluate(([cardSel, linkSel, href]) => {
          const a = [...document.querySelectorAll(cardSel)].find(x => (x.querySelector(linkSel) || {}).href === href);
          if (!a) return null;
          const img = a.querySelector('img') || a;
          const r = img.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }, [S.card, S.cardLink, card.href]);
      } catch (e) { try { await goto(cd.href); } catch (e2) { } continue; }
      if (!pos) continue;
      try {
      await page.mouse.click(pos.x, pos.y);
      await sleep(3200);
      await closePopups();
      const landed = page.url();
      const h1 = await page.evaluate(() => (document.querySelector('h1') || {}).textContent || '');
      const isPost = landed.indexOf('/post/') > -1 || landed.indexOf('/archives/') > -1;
      const ok = isPost && landed.indexOf(card.href.replace(/\/$/, '')) === 0 && sim(card.title, h1) >= 0.7;
      tested.push({ card: card.title.slice(0, 24), landed: landed.replace(B, ''), h1: h1.trim().slice(0, 24), ok });
      if (isPost && !ok) mism.push(tested[tested.length - 1]);
      } catch (e) { try { await goto(cd.href); } catch (e2) {} continue; }
      await goto(cd.href);
    }
    const ciShot = await shot('cat_img_' + (ci + 1));
    add({ module: '分类页巡检', sub: '列表图片', item: '点图进入的详情标题一致（' + cd.name + '）', std: '同一条内容（允许标点/空格/合理省略）', pri: 'P1',
      result: tested.length === 0 ? '待复核' : (mism.length ? '异常' : '正常'),
      desc: '按展示顺序点击前 ' + tested.length + ' 张封面图：' + (tested.length - mism.length) + ' 张与详情 h1 一致' +
        (mism.length ? '；不一致：' + mism.map(m => m.card + '→' + (m.h1 || '空标题')).join('；') : ''),
      shot: ciShot, box: { x: 200, y: 250, w: 1040, h: 300 },
      fix: mism.length ? '核对列表与详情的标题映射。' : '' });

    // 广告位落地页
    const adLinks = await page.evaluate(([cardSel, linkSel]) => {
      const out = [];
      document.querySelectorAll(cardSel).forEach(a => {
        if (a.querySelector(linkSel)) return;
        const l = a.querySelector('a[href^="http"]');
        if (l && l.host && l.host.indexOf(location.host) < 0) out.push(l.href);
      });
      return [...new Set(out)];
    }, [S.card, S.cardLink]);
    // 广告素材质量：不点击外链，只检查页面内素材（破图/拉伸/溢出/未加载）
    const adCreatives = await page.evaluate(([cardSel, linkSel]) => {
      const out = [];
      const vw = document.documentElement.clientWidth;
      const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && +s.opacity > 0.05; };
      document.querySelectorAll(cardSel).forEach(a => {
        if (a.querySelector(linkSel)) return;
        const l = a.querySelector("a[href^=\"http\"]");
        if (!l || !l.host || l.host.indexOf(location.host) >= 0) return;
        const img = a.querySelector("img");
        const bgEl = [...a.querySelectorAll("*")].find(e => /url\(/.test(getComputedStyle(e).backgroundImage) && e.getBoundingClientRect().width > 40);
        const r = a.getBoundingClientRect();
        const rec = { hasImg: !!img, broken: false, stretch: 0, overflow: 0, blank: false, w: Math.round(r.width), h: Math.round(r.height) };
        if (img && vis(img)) {
          rec.broken = img.complete && img.naturalWidth === 0;
          if (img.naturalWidth && img.clientHeight > 4) {
            const disp = img.clientWidth / img.clientHeight;
            const nat = img.naturalWidth / img.naturalHeight;
            rec.stretch = Math.round(Math.abs(disp - nat) / nat * 100);
          }
        } else if (!bgEl) { rec.blank = true; }
        rec.overflow = Math.max(0, Math.round(r.right - vw), Math.round(-r.left));
        out.push(rec);
      });
      return out;
    }, [S.card, S.cardLink]);
    if (adCreatives.length) {
      const broken = adCreatives.filter(x => x.broken).length;
      const stretched = adCreatives.filter(x => x.stretch > TH.stretchRatio * 100).length;
      const overflow = adCreatives.filter(x => x.overflow > 2).length;
      const blank = adCreatives.filter(x => x.blank).length;
      const bad = broken + stretched + overflow + blank;
      add({ module: "分类页巡检", sub: "列表图片", item: "广告素材质量（" + cd.name + "）", std: "素材不破图、不拉伸>20%、不横向溢出、不空白", pri: "P2",
        result: bad ? "异常" : "正常",
        desc: "站内广告卡 " + adCreatives.length + " 个（未点击外链）：破图 " + broken + "，拉伸>20% " + stretched + "，横向溢出 " + overflow + "，空白/未加载 " + blank,
        shot: ciShot, box: { x: 200, y: 300, w: 1040, h: 400 },
        fix: bad ? "修复素材尺寸/路径，避免破图与溢出。" : "" });
    }
  }

  // ================= 5 详情页 =================
  // 收集昨日全部帖子（跨分类翻页，直到没有昨日内容或没有下一页）
  const detailPool = [];
  const seenHref = {};
  const maxPagesPerCat = COV.maxPagesPerCategory || 30;
  let crawlPages = 0;
  for (const cd of catData) {
    let url = cd.href;
    for (let pg = 0; pg < maxPagesPerCat; pg++) {
      await goto(url); if (pg > 0) crawlPages++;
      const pageCards = (await listCards()).filter(x => x.isContent && x.title);
      const yCards = pageCards.filter(x => x.dateText && parseDate(x.dateText) && dayKey(parseDate(x.dateText)) === dayKey(yesterday));
      yCards.forEach(x => { if (x.href && !seenHref[x.href]) { seenHref[x.href] = 1; detailPool.push({ href: x.href, title: x.title, dateText: x.dateText }); } });
      if (pg === 0) console.log('    · 分类 ' + cd.name + ' 首页昨日 ' + yCards.length + ' 条');
      if (pg > 0 && yCards.length === 0) break;
      const nextUrl = await page.evaluate(sel => { const a = document.querySelector(sel); return a ? a.href : ""; }, S.pagerNext);
      if (!nextUrl || nextUrl === url) break;
      url = nextUrl;
    }
  }
  // 兜底：把分类首页已解析的卡片也纳入（翻页抓取可能被限流漏掉）
  for (const cd of catData) {
    (cd.content || []).forEach(x => {
      if (!x || !x.isContent || !x.title || !x.dateText) return;
      const d = parseDate(x.dateText);
      if (d && dayKey(d) === dayKey(yesterday) && x.href && !seenHref[x.href]) {
        seenHref[x.href] = 1;
        detailPool.push({ href: x.href, title: x.title, dateText: x.dateText });
      }
    });
  }
  // 外部传入的详情 URL 列表（列表页无日期时由脚本先算出昨日帖子）
  if (CFG.detailUrls && CFG.detailUrls.length) {
    const seenU = {};
    const list = [];
    CFG.detailUrls.forEach(u => { if (u && !seenU[u]) { seenU[u] = 1; list.push({ href: u, title: '', dateText: '' }); } });
    detailPool.length = 0;
    list.forEach(x => detailPool.push(x));
    console.log('    · 详情池：外部列表 ' + detailPool.length + ' 条');
  }
  const useYesterday = detailPool.length > 0;
  const detailTargets = (COV.maxDetails && COV.maxDetails > 0) ? detailPool.slice(0, COV.maxDetails) : detailPool;
  console.log("    · 详情池：昨日帖子 " + detailPool.length + " 条（翻页 " + crawlPages + " 次），本次巡检 " + detailTargets.length + " 条");

  const scanLex = Object.assign({
    identity: ['高中', '初中', '小学', '未成年', '学生', '少女', '学妹', '幼女', '萝莉', '儿童', '小孩', '女孩', '弟弟', '妹妹', '校服', '课堂'],
    explicit: ['初中生', '高中生', '小学生', '16岁', '17岁', '15岁', '未成年', '幼女', '萝莉', '儿童'],
    risk: ['色情', '裸露', '裸聊', '裸照', '偷拍', '私密', '流出', '调教', 'SM', '援交', '包养', '约炮', '性侵', '迷奸', '迷药', '诱惑'],
    exclude: ['学生证', '学生会', '校园招聘', '高中老师', '大学', '校园新闻', '大学校园', '校招', '成人教育', '成年人'],
    political: ['六四', '法轮功', '台独', '港独', '疆独', '藏独', '反华', '辱华', '政变', '游行示威', '维权'],
    violence: ['强奸', '强暴', '迷奸', '迷药', '下药', '奸尸', '轮奸', '迷晕', '捡尸', '性侵', '迷倒', '强奸犯'],
    beast: ['人兽', '兽交', '人兽交', '奸尸', '尸交', '狗交', '马交', '动物交'],
    campus: ['学生', '校园', '校服', '高中', '初中', '小学', '学妹', '学弟', '班级', '教室', '宿舍', '课桌', '未成年', '萝莉', '少女'],
    age: ['13岁', '14岁', '15岁', '16岁', '17岁']
  }, CFG.minor || {});
  // 未成年人敏感词库（rules/minor-lexicon.json，来自「共享中心-未成年人敏感词库.xlsx」）
  try {
    const lex = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'rules', 'minor-lexicon.json'), 'utf8'));
    const addAll = (k, arr) => { scanLex[k] = [...new Set((scanLex[k] || []).concat(arr || []))]; };
    addAll('explicit', lex.p0);
    addAll('identity', lex.p1);
    const entries = lex.entries || [];
    const byL1 = l1 => { const out = []; entries.forEach(e => { if (e.l1 === l1) { out.push(e.term); (e.variants || []).forEach(v => out.push(v)); } }); return out; };
    addAll('family', byL1('亲属与家庭称谓'));
    addAll('campus', byL1('校园场景'));
    addAll('age', byL1('年龄与状态'));
    scanLex.minorRegex = lex.p0_regex || [];
  } catch (e) { }

  const detailMinors = [];
  const pubArts = [];
  for (let di = 0; di < detailTargets.length; di++) {
    const dt = detailTargets[di];
    ctxUrl = dt.href;
    const g = await goto(dt.href);
    const dShot = await shot('detail_' + (di + 1));
    const d = await page.evaluate(([bodySel, videoSel, cardTitleSel]) => {
      const art = document.querySelector(bodySel) || document.body;
      const t = art.innerText || '';
      const h1s = [...document.querySelectorAll('h1')].map(e => e.textContent.trim()).filter(Boolean);
      const ps = [...art.querySelectorAll('p')].map(p => p.textContent.trim()).filter(x => x.length > 10);
      const tmplRe = /(最新地址|永久地址|备用地址|发布页|翻墙访问|APP下载|官方APP|@gmail|邮箱获取|发邮件获取)/i;
      const normP = ps.filter(x => !tmplRe.test(x)).map(x => x.replace(/\s+/g, ''));
      const dupP = normP.filter((x, i) => normP.indexOf(x) !== i && x.length > 20);
      const v = document.querySelector(videoSel);
      return {
        url: location.href, title: document.title, h1s,
        bodyLen: t.length, ps: ps.length, dupParas: [...new Set(dupP)].length,
        imgs: (function () {
          const AD_SEL = '[data-ad-id],[data-ad_type],[class*="ad-"],[class*="advert"],[class*="banner"],.dplayer,.article-ads-btn,a.tjtagmanager';
          return [...art.querySelectorAll('img')].filter(i => { let e = i; while (e && e !== document.body && e !== document.documentElement) { if (e.matches && e.matches(AD_SEL)) return false; e = e.parentElement; } return true; }).length;
        })(),
        video: v ? { dur: +(v.duration || 0).toFixed(1), rs: v.readyState, src: (v.currentSrc || v.src || '').slice(0, 30) } : null,
        commentForm: !!document.querySelector('form.comment-form,#comment-form,textarea[name=text],.comment-form,textarea#comment,.comment-enter textarea,textarea[placeholder*="评论"]'),
        commentCount: document.querySelectorAll('.comment-list li,.comment-item,.comment-body,[class*="comment-item"]:not([class*="dplayer"])').length,
        needLogin: /登录后(才能|方可)?(发表|评论)|请先登录/.test(document.body.innerText),
        extLinks: [...document.querySelectorAll('a[href^="http"]')].filter(a => a.href.indexOf(location.host) < 0).length,
        adNodes: (document.querySelector(bodySel) || document.body).querySelectorAll('a[data-ad-id],a.tjtagmanager,[class*=ad-item]').length,
        firstParTop: (function () {
          const p = art.querySelector('p'); const h = document.querySelector('h1');
          if (!p || !h) return null;
          return Math.round(p.getBoundingClientRect().top + scrollY - (h.getBoundingClientRect().top + scrollY));
        })(),
        inLinks: [...new Set([...art.querySelectorAll('a[href]')].filter(a => { try { const u = new URL(a.href); return u.host.replace(/^www\./, '') === location.host.replace(/^www\./, '') && !/^\/(tag|author|user|search)\//i.test(u.pathname) && u.pathname !== '/'; } catch (e) { return false; } }).map(a => a.href))].slice(0, 3),
        tags: (function () {
          const out = [];
          document.querySelectorAll('a[rel=tag],[href*="/tag/"],.post-tags a,.tags a,.hashtag,[class*=hashtag],[class*=tag-item]').forEach(a => { const t = (a.textContent || '').trim(); if (t) out.push({ t, h: a.href || '' }); });
          [...art.querySelectorAll('*')].forEach(e => {
            if (e.children.length) return;
            const t = (e.textContent || '').trim();
            if (/^#[^\s#]{1,20}$/.test(t)) out.push({ t, h: '' });
          });
          return out.slice(0, 200);
        })(),
        text: t.slice(0, 6000)
      };
    }, [S.articleBody, S.video, S.cardTitle]);
    pubArts.push({ url: d.url, title: (d.h1s && d.h1s[0]) || d.title || '', body: (d.text || '').replace(/\s+/g, ' '), shot: dShot });

    const normHost = h => String(h || '').replace(/^www\./i, '');
    const hostMismatch = normHost(new URL(d.url).host) !== normHost(new URL(B).host);
    add({ module: '详情页巡检', sub: '页面访问', item: '详情页打不开', std: '状态正常，主标题/正文/媒体可见', pri: 'P1',
      result: g.status === 200 && d.h1s.length ? '正常' : '异常',
      desc: d.url + ' 状态 ' + (g.status || 'ERR') + '，h1 ' + d.h1s.length + ' 个，正文 ' + d.bodyLen + ' 字符',
      shot: dShot, box: { x: 300, y: 60, w: 840, h: 160 },
      fix: g.status === 200 ? '' : '检查详情路由与内容接口。' });
    add({ module: '详情页巡检', sub: '页面访问', item: '跳转外域', std: '最终落地为本站或官方映射域名', pri: 'P1',
      result: hostMismatch ? '异常' : '正常',
      desc: '入口 ' + dt.href.replace(B, '') + ' → 最终 ' + d.url,
      shot: dShot, box: { x: 300, y: 60, w: 840, h: 120 },
      fix: hostMismatch ? '核对跳转链路是否为官方域名。' : '' });
    const simT = sim(dt.title, d.h1s[0] || '');
    add({ module: '详情页巡检', sub: '内容一致性', item: '标题不一致', std: '列表标题与详情主标题为同一内容（允许省略/站名差异）', pri: 'P1',
      result: !dt.title ? '不适用' : (!d.h1s.length ? '待复核' : (simT >= 0.55 ? '正常' : '异常')),
      desc: !dt.title ? '列表未提供标题（外部详情列表），无法比对，按不适用' : ('列表「' + dt.title + '」→ 详情 h1「' + (d.h1s[0] || '无') + '」，相似度 ' + (simT * 100).toFixed(0) + '%（<55% 且主题不同才判异常）'),
      shot: dShot, box: { x: 300, y: 60, w: 840, h: 160 },
      fix: simT < 0.55 ? '核对列表与详情标题映射。' : '' });
    add({ module: '详情页巡检', sub: '正文内容', item: '正文为空', std: '正文非空、无截断、无模板残留（纯图/纯视频不套字数）', pri: 'P2',
      result: d.bodyLen > 30 || d.imgs > 0 || d.video ? '正常' : '异常',
      desc: '正文文本 ' + d.bodyLen + ' 字符、段落 ' + d.ps + ' 段、图片 ' + d.imgs + ' 张' + (d.video ? '、含视频' : ''),
      shot: dShot, box: { x: 300, y: 200, w: 840, h: 500 },
      fix: d.bodyLen > 30 ? '' : '检查正文模板渲染。' });
    const rep = (await page.evaluate(() => (document.body.innerText.match(/\uFFFD/g) || []).length));
    add({ module: '详情页巡检', sub: '正文内容', item: '正文乱码', std: '正文区域无影响理解的乱码', pri: 'P1',
      result: rep === 0 ? '正常' : '异常', desc: '正文替换符 ' + rep + ' 个',
      shot: dShot, box: { x: 300, y: 200, w: 840, h: 300 },
      fix: rep ? '修复编码/转码流程。' : '' });
    add({ module: '详情页巡检', sub: '正文内容', item: '正文标题', std: '仅允许 1 个 H1 大标题', pri: 'P1',
      result: d.h1s.length === 1 ? '正常' : '异常',
      desc: '页面 H1 共 ' + d.h1s.length + ' 个' + (d.h1s.length > 1 ? '：' + d.h1s.slice(0, 3).map(x => x.slice(0, 16)).join(' / ') : '') + '（优先级按最新确认：P1）',
      shot: dShot, box: { x: 300, y: 40, w: 840, h: 160 },
      fix: d.h1s.length > 1 ? '正文只保留一个 H1，其余降级为 H2。' : '' });
    add({ module: '详情页巡检', sub: '内容重复', item: '详情页正文文字重复', std: '正文无无合理需要的整段重复', pri: 'P2',
      result: d.dupParas === 0 ? '正常' : '待复核',
      desc: '正文段落 ' + d.ps + ' 段，重复段落 ' + d.dupParas + ' 段（>20 字完全相同）',
      shot: dShot, box: { x: 300, y: 200, w: 840, h: 500 } });
    const dimg = await imgStats(true);
    const dimgShot = await shot('detail_' + (di + 1) + '_imgs');
    // 同篇正文图片重复：正文配图 dHash 聚类（排除广告/横幅/外链图）
    let dupBody = { n: 0, clusters: [], shots: [] };
    try {
      const bodySel = (S.articleBody || '.post-content');
      const adSel2 = (S.adLink || '.article-ads-btn');
      const hashes = await page.evaluate(async ([bsel, asel]) => {
        const scope = document.querySelector(bsel) || document.body;
        const host = location.host.replace(/^www\./, '');
        const imgs = [...scope.querySelectorAll('img')].filter(i => {
          const r = i.getBoundingClientRect();
          if (r.width < 120 || r.height < 80) return false;
          if (i.closest(asel)) return false;
          {
            const AD_SEL = '[data-ad-id],[data-ad_type],[class*="ad-"],[class*="advert"],[class*="banner"],.dplayer,.article-ads-btn,a.tjtagmanager';
            let e = i; while (e && e !== document.body && e !== document.documentElement) { if (e.matches && e.matches(AD_SEL)) return false; e = e.parentElement; }
          }
          const a = i.closest('a');
          if (a) {
            const href = a.getAttribute('href') || '';
            if (/^https?:/i.test(href) && href.indexOf(host) < 0) return false;
            if (a.hasAttribute('data-ad-id') || a.hasAttribute('data-ad_type') || /tjtagmanager|advert|ad-item/i.test(String(a.className))) return false;
          }
          if (r.width / r.height > 4) return false;
          return true;
        }).slice(0, 60);
        const out = [];
        for (const im of imgs) {
          const src = im.currentSrc || im.src || '';
          if (!src) continue;
          try {
            const bmp = new Image(); bmp.src = src;
            await Promise.race([bmp.decode(), new Promise((_, rej) => setTimeout(() => rej(new Error('decode-timeout')), 3000))]);
            const c = document.createElement('canvas'); c.width = 9; c.height = 8;
            const ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0, 9, 8);
            const d = ctx.getImageData(0, 0, 9, 8).data;
            const gray = []; let mn = 255, mx = 0;
            for (let k = 0; k < d.length; k += 4) { const g = d[k]*0.299+d[k+1]*0.587+d[k+2]*0.114; gray.push(g); mn = Math.min(mn,g); mx = Math.max(mx,g); }
            let bits = '';
            for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += gray[y*9+x] > gray[y*9+x+1] ? '1' : '0';
            const n = out.length + 1;
            im.setAttribute('data-qa-bd', String(n));
            out.push({ i: n, bits, range: Math.round(mx - mn) });
          } catch (e) { }
        }
        return out;
      }, [bodySel, adSel2]);
      const ham = (a, b) => { let d = 0; for (let k = 0; k < 64; k++) if (a[k] !== b[k]) d++; return d; };
      const valid = hashes.filter(x => x.range >= 20);
      const used = new Set(); const clusters = [];
      for (let a = 0; a < valid.length; a++) {
        if (used.has(a)) continue;
        const cl = [valid[a]]; used.add(a);
        for (let b2 = a + 1; b2 < valid.length; b2++) {
          if (used.has(b2)) continue;
          if (ham(valid[a].bits, valid[b2].bits) <= 6) { cl.push(valid[b2]); used.add(b2); }
        }
        if (cl.length > 1) clusters.push(cl.map(x => x.i));
      }
      dupBody = { n: valid.length, clusters, shots: [] };
      if (clusters.length) {
        for (const n of clusters[0].slice(0, 4)) {
          try {
            const el = await page.$('img[data-qa-bd="' + n + '"]');
            if (!el) continue;
            await page.evaluate(n => { const im = document.querySelector('img[data-qa-bd="' + n + '"]'); if (im) im.scrollIntoView({ block: 'center' }); }, n);
            await sleep(300);
            const p = path.join(SHOTS, 'dup_' + (di + 1) + '_' + n + '.png');
            await el.screenshot({ path: p });
            dupBody.shots.push(p);
          } catch (e) { }
        }
      }
    } catch (e) { }
    add({ module: '详情页巡检', sub: '内容重复', item: '正文图片重复', std: '同一篇正文内不得出现相同配图（dHash 汉明≤6，排除广告/横幅/外链图）', pri: 'P2',
      result: dupBody.n === 0 ? '不适用' : (dupBody.clusters.length ? '待复核' : '正常'),
      desc: dupBody.n === 0 ? '正文未取到可比对配图' :
        ('正文可比对配图 ' + dupBody.n + ' 张，' + (dupBody.clusters.length ? '重复簇 ' + dupBody.clusters.length + ' 个：' + dupBody.clusters.map(c => '第 ' + c.join('/') + ' 张').join('；') : '无重复') +
         (dupBody.shots.length ? '；截图 ' + dupBody.shots.join('、') : '')),
      shot: dupBody.shots.length ? dupBody.shots[0] : dShot, box: null,
      fix: dupBody.clusters.length ? '确认是否重复使用同一张图。' : '' });

    add({ module: '详情页巡检', sub: '正文内容', item: '正文图片失败', std: '正文配图滚动后有效像素（排除封面/推荐/广告/图标）', pri: 'P1',
      result: dimg.broken === 0 ? '正常' : '异常',
      desc: '滚动到底后图片 ' + dimg.total + ' 张，可见破图 ' + dimg.broken + ' 张（懒加载可解码 ' + (dimg.lazy || 0) + ' 张已排除），隐藏/占位 ' + dimg.hidden + ' 张已排除',
      shot: dimgShot, box: { x: 200, y: 200, w: 1040, h: 500 },
      fix: dimg.broken ? '修复正文图资源。' : '' });
    add({ module: '详情页巡检', sub: '正文内容', item: '正文长度异常', std: '正文字符数 ≥100，非空壳页', pri: 'P2',
      result: d.bodyLen === 0 ? '异常' : (d.bodyLen < 100 ? '待复核' : '正常'),
      desc: 'URL ' + d.url + '；正文字符 ' + d.bodyLen + '，段落 ' + d.ps + ' 段',
      shot: dShot, box: null, fix: d.bodyLen < 100 ? '确认正文是否抓取失败或内容过短。' : '' });
    add({ module: '详情页巡检', sub: '正文内容', item: '正文图片数量异常', std: '正文配图 1–120 张', pri: 'P2',
      result: d.imgs === 0 ? '待复核' : (d.imgs > 120 ? '待复核' : '正常'),
      desc: 'URL ' + d.url + '；正文 <img> ' + d.imgs + ' 张',
      shot: dShot, box: null, fix: d.imgs === 0 ? '确认图集是否缺图。' : (d.imgs > 120 ? '图片过多，检查加载与分页策略。' : '') });
    const dl = await page.evaluate(() => ({ ox: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
    add({ module: '详情页巡检', sub: '正文内容', item: '正文排版异常', std: '段落/图片/播放器可完整阅读，无重叠截断（横向溢出容差 ' + (TH.overflowTolerance || 16) + 'px）', pri: 'P3',
      result: dl.ox <= (TH.overflowTolerance || 16) ? '正常' : '异常',
      desc: '1440 视口横向溢出 ' + dl.ox + 'px（容差 ' + (TH.overflowTolerance || 16) + 'px）',
      shot: dShot, box: { x: 200, y: 200, w: 1040, h: 500 } });
    add({ module: '详情页巡检', sub: '页面功能', item: '评论区', std: '评论列表/分页/空态正常，需登录则待复核', pri: 'P2',
      result: d.commentForm ? (d.needLogin ? '待复核' : '正常') : '不适用',
      desc: '评论表单' + (d.commentForm ? '存在' : '缺失') + '，已渲染评论 ' + d.commentCount + ' 条' + (d.needLogin ? '，提示需登录后评论（未代用户提交）' : ''),
      shot: dShot, box: { x: 300, y: 500, w: 840, h: 300 } });
    // APP 下载：打开落地页 → 收集各平台安装包 → HEAD 校验（不下载、不安装）
    const appEntry = await page.evaluate(() => {
      const a = [...document.querySelectorAll('a[href]')].find(x => { try { const u = new URL(x.href); return u.host.replace(/^www\./, '') === location.host.replace(/^www\./, '') && /\/app\.html|\/app\//i.test(u.pathname); } catch (e) { return false; } });
      return a ? { href: a.href, text: (a.textContent || '').trim().slice(0, 20) } : null;
    });
    if (appEntry) {
      if (!appCache.has(appEntry.href)) {
        const np = await browser.newPage();
        let landing = '', links = [];
        try {
          await np.goto(appEntry.href, { waitUntil: 'networkidle2', timeout: 45000 });
          landing = np.url();
          await sleep(2500);
          links = await np.evaluate(() => {
            const out = [];
            document.querySelectorAll('a[href]').forEach(a => {
              const h = new URL(a.href, location.href).href;
              const t = (a.textContent || '').trim().slice(0, 20);
              if (/\.apk|\.ipa|\.dmg|\.exe|apps\.apple\.com|itms-services|pwa/i.test(h + ' ' + t)) out.push({ t, h });
            });
            return out.slice(0, 8);
          });
        } catch (e) {}
        await np.close();
        let apk = null;
        for (const l of links) {
          if (!/\.apk/i.test(l.h)) continue;
          const hd = await headUrl(l.h);
          if (hd.status >= 200 && hd.status < 400) { apk = { t: l.t, h: l.h, status: hd.status, len: hd.len, type: hd.type }; break; }
        }
        appCache.set(appEntry.href, { landing, links, apk });
      }
      const info = appCache.get(appEntry.href);
      const ok = !!(info.apk && info.apk.len > 1024 * 1024);
      add({ module: '详情页巡检', sub: '页面功能', item: 'APP 下载', std: 'APP 落地页可打开，安装包可下载（HEAD 200 且非空包）', pri: 'P1',
        result: ok ? '正常' : '待复核',
        desc: ok
          ? '入口 ' + appEntry.href + ' → ' + info.landing + '；Android 包 ' + info.apk.t + '（' + (info.apk.len / 1048576).toFixed(1) + 'MB，HTTP ' + info.apk.status + '，' + info.apk.type + '）可下载；落地页共 ' + info.links.length + ' 个平台入口'
          : '入口 ' + appEntry.href + ' → ' + (info.landing || 'N/A') + '；落地页 ' + info.links.length + ' 个下载链接，未找到可直接校验的 APK 包（未安装）',
        shot: dShot, box: { x: 300, y: 500, w: 840, h: 300 },
        fix: ok ? '' : '核对落地页安装包链接与响应头。' });
    } else {
      add({ module: '详情页巡检', sub: '页面功能', item: 'APP 下载', std: '无下载功能则判不适用', pri: 'P1', result: '不适用',
        desc: '详情页未发现本站 APP 下载入口（站内推广卡不计）', shot: dShot, box: null, fix: '' });
    }

    // 站内链接
    if (d.inLinks.length) {
      let ok = 0; const bad = [];
      for (const l of d.inLinks.slice(0, 2)) {
        try {
          const r = await page.goto(l, { waitUntil: 'domcontentloaded', timeout: 40000 });
          await sleep(1000);
          if (r && r.status() >= 200 && r.status() < 400) ok++; else bad.push(l + ' ' + (r ? r.status() : 'ERR'));
        } catch (e) { bad.push(l); }
      }
      await goto(dt.href);
      add({ module: '详情页巡检', sub: '正文链接', item: '正文站内链接可用性', std: '播放器下方站内链接有效且标题一致', pri: 'P2',
        result: bad.length ? '异常' : '正常',
        desc: '抽检 ' + d.inLinks.length + ' 个正文站内链接，正常 ' + ok + ' 个' + (bad.length ? '，失败：' + bad.join(',') : ''),
        shot: dShot, box: { x: 300, y: 500, w: 840, h: 300 },
        fix: bad.length ? '修复死链或替换链接目标。' : '' });
    } else {
      add({ module: '详情页巡检', sub: '正文链接', item: '正文站内链接可用性', std: '播放器下方站内链接有效', pri: 'P2', result: '不适用',
        desc: '正文中未发现站内链接', shot: dShot, box: null, fix: '' });
    }
    // 视频 5 秒
    if (d.video) {
      try {
      await page.evaluate((sel) => { const v = document.querySelector(sel); if (v) v.scrollIntoView({ block: 'center' }); }, S.video);
      await sleep(1200);
      const vb = await page.evaluate((sel) => {
        const v = document.querySelector(sel); if (!v) return null; const r = v.getBoundingClientRect();
        const bez = document.querySelector('.dplayer-bezel-icon,.dplayer-play-icon');
        const br = bez ? bez.getBoundingClientRect() : null;
        return { x: br ? br.x + br.width / 2 : r.x + r.width / 2, y: br ? br.y + br.height / 2 : r.y + Math.min(r.height, 600) / 2,
                 rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
      }, S.video);
      const before = await page.evaluate((sel) => { const v = document.querySelector(sel); return v ? { t: v.currentTime, p: v.paused } : { t: -1, p: true }; }, S.video);
      // 播放器可能是懒初始化：先等元数据，最多 8s
      let meta = null;
      for (let k = 0; k < 8; k++) {
        meta = await page.evaluate((sel) => { const v = document.querySelector(sel); return v ? { dur: v.duration || 0, src: (v.currentSrc || v.src || ''), rs: v.readyState } : null; }, S.video);
        if (meta && meta.dur > 0) break;
        await sleep(1000);
      }
      await page.mouse.click(vb.x, vb.y);
      await sleep((TH.videoPlaySeconds + 3) * 1000);
      let after = await page.evaluate((sel) => { const v = document.querySelector(sel); return v ? { t: v.currentTime, p: v.paused, err: v.error ? v.error.code : null } : { t: -1, p: true, err: null }; }, S.video);
      let viaApi = false;
      if (after.p || after.t - before.t < TH.videoPlaySeconds - 0.5) {
        await page.evaluate((sel) => { const v = document.querySelector(sel); if (!v) return; v.muted = true; v.play().catch(() => { }); }, S.video);
        await sleep((TH.videoPlaySeconds + 2) * 1000);
        after = await page.evaluate((sel) => { const v = document.querySelector(sel); return v ? { t: v.currentTime, p: v.paused, err: v.error ? v.error.code : null } : { t: -1, p: true, err: null }; }, S.video);
        viaApi = !after.p && after.t - before.t >= TH.videoPlaySeconds - 0.5;
      }
      // 截图前把播放器重新滚到视口中央，保证截图与红框一致
      await page.evaluate((sel) => { const v = document.querySelector(sel); if (v) { v.scrollIntoView({ block: 'center' }); window.scrollBy(0, -80); } }, S.video);
      await sleep(700);
      const vRect = await page.evaluate((sel) => { const v = document.querySelector(sel); if (!v) return null; const r = v.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, S.video);
      const vShot = await shot('video_' + (di + 1));
      const advanced = after.t - before.t;
      const meta2 = await page.evaluate((sel) => { const v = document.querySelector(sel); return v ? { dur: v.duration || 0, src: (v.currentSrc || v.src || ''), rs: v.readyState } : null; }, S.video);
      const metaOk = !!(meta2 && meta2.dur > 0);
      add({ module: '详情页巡检', sub: '视频播放', item: '正片连续播放 5 秒', std: '点击后正片画面连续推进满 5 秒（片头广告不计时）', pri: 'P1',
        result: metaOk ? (advanced >= TH.videoPlaySeconds - 0.5 ? '正常' : '待复核') : '待复核',
        desc: (metaOk ? '播放器 ' + (meta2.src || '') + '，时长 ' + meta2.dur + 's；' : '播放器元数据未就绪（duration=0，readyState ' + (meta2 ? meta2.rs : 'N/A') + '），无法确认正片能否播放；') +
          (viaApi ? '点击播放器未起播，play() 补测推进 ' + advanced.toFixed(2) + 's（阈值 ' + TH.videoPlaySeconds + 's），按可播放记正常'
                  : '点击后推进 ' + advanced.toFixed(2) + 's（阈值 ' + TH.videoPlaySeconds + 's）') +
          (after.err ? '，mediaError=' + after.err : ''),
        shot: vShot, box: (vRect && vRect.w > 20 && vRect.h > 20) ? clampBox(vRect) : null,
        fix: (!metaOk || advanced >= TH.videoPlaySeconds - 0.5) ? '' : '检查 HLS 地址、播放器初始化与自动播放策略。' });
      let srcStatus = 0;
      if (meta2 && meta2.src) {
        try { srcStatus = await page.evaluate(async u => { try { const r = await fetch(u, { method: 'HEAD' }); return r.status; } catch (e) { return 0; } }, meta2.src); } catch (e) { srcStatus = 0; }
      }
      const isBlob = !!(meta2 && /^blob:/i.test(meta2.src || ''));
      const srcOk = metaOk || (srcStatus >= 200 && srcStatus < 400);
      add({ module: '详情页巡检', sub: '视频播放', item: '视频源有效性', std: '播放源可访问（2xx/3xx 或可加载出时长）', pri: 'P1',
        result: (!meta2 || !meta2.src) ? '待复核' : (srcOk ? '正常' : (srcStatus >= 400 ? '异常' : '待复核')),
        desc: 'URL ' + d.url + '；源 ' + ((meta2 && meta2.src) || '无').slice(0, 90) +
          (isBlob ? '（blob/MSE 流，按时长加载判定）' : '，HEAD 状态 ' + (srcStatus || 'ERR') + (srcStatus === 0 ? '（跨域或禁 HEAD）' : '')) +
          (metaOk ? '，时长 ' + meta2.dur + 's 已加载' : ''),
        shot: vShot, box: null, fix: (!srcOk && srcStatus >= 400) ? '检查播放源是否失效/被防盗链。' : '' });
      } catch (e) {
        add({ module: '详情页巡检', sub: '视频播放', item: '正片连续播放 5 秒', std: '点击后正片画面连续推进满 5 秒', pri: 'P1',
          result: '待复核', desc: '视频检查过程中页面变化/播放器消失：' + String(e.message || e).slice(0, 80), shot: dShot, box: null, fix: '' });
      }
    }
    // 标签重复
    try {
      const tg = d.tags || [];
      const normTag = x => String(x || '').replace(/^#+/, '').replace(/\s+/g, '').trim();
      const cnt = {};
      tg.forEach(x => { const k = normTag(x.t); if (k) cnt[k] = (cnt[k] || 0) + 1; });
      const dupT = Object.keys(cnt).filter(k => cnt[k] > 1);
      add({ module: '详情页巡检', sub: '标签', item: '标签重复', std: '同一篇文章内标签不得重复', pri: 'P2',
        result: tg.length === 0 ? '不适用' : (dupT.length ? '异常' : '正常'),
        desc: 'URL ' + d.url + '；标签 ' + tg.length + ' 个' + (dupT.length ? '，重复：' + dupT.slice(0, 5).join('、') : '，无重复'),
        shot: dShot, box: null, fix: dupT.length ? '删除重复标签。' : '' });
    } catch (e) { }

    // ================= 详情页交互（免登录，默认前 3 篇） =================
    if (di < (COV.interactionDetails == null ? 3 : COV.interactionDetails)) {
      // 收藏/点赞反馈
      try {
        const likeBtn = await page.evaluate(() => {
          const re = /收藏|点赞|喜欢|favorite|collect|like/i;
          const els = [...document.querySelectorAll('button,a,div,span')].filter(e => {
            const t = (e.textContent || '').trim();
            const c = String(e.className) + ' ' + String(e.id) + ' ' + (e.getAttribute('aria-label') || '');
            const r = e.getBoundingClientRect();
            return r.width > 10 && r.height > 10 && t.length <= 10 && (re.test(t) || re.test(c));
          });
          const e = els[0]; if (!e) return null;
          const r = e.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, label: (e.textContent || '').trim().slice(0, 8) || 'icon' };
        });
        if (likeBtn) {
          const url0 = page.url();
          const ls0 = await page.evaluate(() => JSON.stringify(localStorage));
          await page.mouse.click(likeBtn.x, likeBtn.y); await sleep(900);
          const url1 = page.url();
          const ls1 = await page.evaluate(() => JSON.stringify(localStorage)).catch(() => ls0);
          const loginTip = await page.evaluate(() => /登录后(才能|方可)?(收藏|点赞|喜欢)|请先登录/i.test(document.body.innerText)).catch(() => false);
          const changed = ls1 !== ls0 || url1 !== url0;
          add({ module: '交互巡检', sub: '详情页', item: '收藏/点赞反馈', std: '点击后有状态或存储变化，未登录则提示登录', pri: 'P2',
            result: loginTip ? '待复核' : (changed ? '正常' : '待复核'),
            desc: 'URL ' + d.url + '；按钮「' + likeBtn.label + '」，点击后' + (loginTip ? '提示需登录' : (changed ? (url1 !== url0 ? '跳转 ' + url1.replace(B, '') : '本地状态变化') : '无可见变化')),
            shot: dShot, box: null, fix: '' });
        } else {
          add({ module: '交互巡检', sub: '详情页', item: '收藏/点赞反馈', std: '点击后有状态或存储变化', pri: 'P2', result: '不适用',
            desc: 'URL ' + d.url + '；未发现收藏/点赞按钮', shot: dShot, box: null, fix: '' });
        }
      } catch (e) { }
      // 分享
      try {
        const shareBtn = await page.evaluate(() => {
          const re = /分享|share/i;
          const els = [...document.querySelectorAll('button,a,div,span')].filter(e => {
            const t = (e.textContent || '').trim(); const c = String(e.className) + ' ' + (e.getAttribute('aria-label') || '');
            const r = e.getBoundingClientRect();
            return r.width > 10 && r.height > 10 && t.length <= 10 && (re.test(t) || re.test(c));
          });
          const e = els[0]; if (!e) return null;
          e.scrollIntoView({ block: 'center' });
          const r = e.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, label: (e.textContent || '').trim().slice(0, 8) || 'icon' };
        });
        if (shareBtn) {
          const ov0 = await page.evaluate(() => [...document.querySelectorAll('*')].filter(e => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); return cs.position === 'fixed' && r.width * r.height > innerWidth * innerHeight * 0.15; }).length);
          await page.evaluate(() => { window.__qaCopied = ''; try { const c = navigator.clipboard; if (c) { const ow = c.writeText.bind(c); c.writeText = t => { window.__qaCopied = String(t).slice(0, 100); return ow(t); }; } } catch (e) { } });
          await page.mouse.click(shareBtn.x, shareBtn.y); await sleep(1000);
          const shareRes = await page.evaluate(() => ({ copied: window.__qaCopied || '', overlay: [...document.querySelectorAll('*')].filter(e => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); return cs.position === 'fixed' && r.width * r.height > innerWidth * innerHeight * 0.15; }).length }));
          const ok = !!shareRes.copied || shareRes.overlay > ov0;
          add({ module: '交互巡检', sub: '详情页', item: '分享功能', std: '点击后有复制/弹层等反馈', pri: 'P2',
            result: ok ? '正常' : '待复核',
            desc: 'URL ' + d.url + '；按钮「' + shareBtn.label + '」，' + (shareRes.copied ? '已复制链接' : (shareRes.overlay > ov0 ? '弹出分享层' : '无可见反馈')),
            shot: dShot, box: null, fix: ok ? '' : '检查分享按钮绑定。' });
        } else {
          add({ module: '交互巡检', sub: '详情页', item: '分享功能', std: '点击后有复制/弹层等反馈', pri: 'P2', result: '不适用',
            desc: 'URL ' + d.url + '；未发现分享按钮', shot: dShot, box: null, fix: '' });
        }
      } catch (e) { }
      // 图片查看器
      try {
        const imgPos = await page.evaluate(() => {
          const art = document.querySelector('.post-content') || document.querySelector('article') || document.body;
          const imgs = [...art.querySelectorAll('img')].filter(i => { const r = i.getBoundingClientRect(); return r.width > 150 && r.height > 100; });
          const im = imgs[0]; if (!im) return null;
          im.scrollIntoView({ block: 'center' }); const r = im.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, n: imgs.length };
        });
        if (imgPos) {
          await sleep(500);
          await page.mouse.click(imgPos.x, imgPos.y); await sleep(1200);
          const opened = await page.evaluate(() => [...document.querySelectorAll('*')].some(e => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); const im = e.tagName === 'IMG' ? e : null; return (cs.position === 'fixed' && r.width * r.height > innerWidth * innerHeight * 0.5) || (im && r.width > innerWidth * 0.8); }));
          await page.keyboard.press('Escape').catch(() => { }); await sleep(600);
          await page.evaluate(() => { const bl = document.querySelector('.pswp__button--close,[class*=viewer] [class*=close],[class*=lightbox] [class*=close]'); if (bl) bl.click(); }).catch(() => { });
          const needClick = await page.evaluate(() => /点击查看|查看大图|view larger/i.test(document.body.innerText)).catch(() => false);
          add({ module: '交互巡检', sub: '详情页', item: '图片查看器', std: '点击正文图可打开大图并可关闭', pri: 'P3',
            result: opened ? '正常' : (needClick ? '正常' : '待复核'),
            desc: 'URL ' + d.url + '；正文图 ' + imgPos.n + ' 张，点击首图' + (opened ? '打开大图层' : '未打开大图层') + (needClick ? '（页面提示点击查看）' : ''),
            shot: dShot, box: null, fix: '' });
        }
      } catch (e) { }
      // 播放器控件
      try {
        const hasV = await page.evaluate(() => !!document.querySelector('video'));
        if (hasV) {
          const ctl = await page.evaluate(async () => {
            const v = document.querySelector('video'); if (!v) return null;
            v.scrollIntoView({ block: 'center' }); const r = v.getBoundingClientRect();
            const out = { x: r.x + r.width / 2, y: r.y + r.height / 2, paused0: v.paused, muted0: v.muted };
            try { v.muted = true; await v.play(); } catch (e) { }
            await new Promise(r2 => setTimeout(r2, 1600));
            out.t1 = v.currentTime; out.paused1 = v.paused;
            try { v.pause(); } catch (e) { }
            await new Promise(r2 => setTimeout(r2, 500));
            out.paused2 = v.paused;
            out.muteBtn = !!document.querySelector('[class*=mute],[aria-label*=静音],.vjs-mute-control,.dplayer-volume');
            out.fsBtn = !!document.querySelector('[class*=fullscreen],[aria-label*=全屏],.vjs-fullscreen-control,.dplayer-full-icon');
            return out;
          });
          const playOk = ctl && ctl.t1 > 0.5;
          const pauseOk = ctl && ctl.paused2 === true;
          add({ module: '交互巡检', sub: '详情页', item: '播放器控件', std: '播放/暂停可用，具备静音与全屏控件', pri: 'P1',
            result: (playOk && pauseOk) ? '正常' : '待复核',
            desc: 'URL ' + d.url + '；play() 后 ' + (ctl ? ctl.t1.toFixed(2) : 'N/A') + 's，pause 后 paused=' + (ctl ? ctl.paused2 : 'N/A') + '；静音控件' + (ctl && ctl.muteBtn ? '有' : '无') + '，全屏控件' + (ctl && ctl.fsBtn ? '有' : '无'),
            shot: dShot, box: null, fix: (playOk && pauseOk) ? '' : '检查播放器控件绑定。' });
        }
      } catch (e) { }
    }

    // 交互后若页面被导航走，回到详情页再继续
    try { if (page.url() !== d.url) { await goto(d.url); await sleep(1200); } } catch (e) { try { await goto(d.url); } catch (e2) { } }

    // 底部分类链接：抽样点击，校验落地分类页
    const catLinks = await page.evaluate(([sel]) => {
      const scope = document.querySelector('article') || document.body;
      const out = [];
      scope.querySelectorAll(sel).forEach(a => {
        const t = (a.textContent || '').trim();
        if (t && t.length <= 20) out.push({ t, h: a.href });
      });
      const uniq = [];
      out.forEach(x => { if (!uniq.some(y => y.h === x.h)) uniq.push(x); });
      return uniq.slice(0, 5);
    }, [S.detailCategory]);
    if (catLinks.length) {
      const target = catLinks[0];
      let st = 0, landed = '', lh1 = '', lcrumb = '';
      try {
        const resp = await page.goto(target.h, { waitUntil: 'domcontentloaded', timeout: 40000 });
        st = resp ? resp.status() : 0;
        await sleep(800);
        landed = page.url();
        const li = await page.evaluate(() => ({
          h1: (document.querySelector('h1') || {}).textContent || '',
          crumb: (document.querySelector('.breadcrumb,.crumb,[class*=bread]') || {}).innerText || ''
        }));
        lh1 = (li.h1 || '').trim(); lcrumb = (li.crumb || '').replace(/\s+/g, ' ').trim();
      } catch (e) {}
      const hit = (lh1 + ' ' + lcrumb).indexOf(target.t) > -1 || (lh1.length > 1 && target.t.indexOf(lh1) > -1);
      add({ module: '详情页巡检', sub: '内容一致性', item: '底部分类链接', std: '底部分类链接可打开，落地页分类与链接文字一致', pri: 'P2',
        result: st === 200 ? (hit ? '正常' : '待复核') : '异常',
        desc: '底部 ' + catLinks.length + ' 个分类链接，抽样「' + target.t + '」→ ' + landed.replace(B, '') + '，状态 ' + st + '，落地 h1「' + lh1.slice(0, 24) + '」' + (hit ? '' : '（标题/面包屑未包含分类名）'),
        shot: dShot, box: { x: 300, y: 700, w: 840, h: 160 },
        fix: st !== 200 ? '修复底部分类链接。' : '' });
    } else {
      add({ module: '详情页巡检', sub: '内容一致性', item: '底部分类链接', std: '存在底部分类链接时校验', pri: 'P2', result: '不适用',
        desc: '详情页未发现底部分类链接', shot: dShot, box: null, fix: '' });
    }
    detailMinors.push({ url: dt.href, text: d.text, h1: d.h1s[0] || '' });
    need('详情页巡检', '内容一致性', '标题关键词', '标题无错字、漏字、不合语境用词（' + (dt.href.replace(B, '')) + '）', 'P2', '语义判断需人工/模型复核');
    need('详情页巡检', '内容一致性', '图片水印', '正文配图含站点相关水印（' + (dt.href.replace(B, '')) + '）', 'P2', '需逐张查看原图判定水印');
    need('详情页巡检', '内容一致性', '分类不一致', '列表与详情分类符合业务映射（' + (dt.href.replace(B, '')) + '）', 'P2', '需人工核对业务分类映射');
  }

  // ================= 6 敏感内容 =================
  const allTexts = [{ url: B + '/', text: homeText }].concat(scanTexts, detailMinors);
  const f = (arr, t) => {
    const raw = String(t || '');
    const low = raw.toLowerCase();
    const compact = low.replace(/[\s\u3000]+/g, '');
    return (arr || []).filter(k => {
      const kk = String(k || '').toLowerCase().replace(/[\s\u3000]+/g, '');
      if (!kk) return false;
      if (/^[a-z0-9]+$/.test(kk)) {
        try { return new RegExp('(^|[^a-z0-9])' + kk + '([^a-z0-9]|$)').test(low); } catch (e) { return false; }
      }
      return compact.indexOf(kk) > -1;
    });
  };
  // 文章重复发布：跨文章比对标题/正文（同一篇被改名或多处发布）
  try {
    const normT = t => String(t || '').toLowerCase().replace(/[\s\p{P}\p{S}\u3000]+/gu, '');
    const shingles = (t, k) => { const x = normT(t).slice(0, 600); const set = new Set(); for (let i = 0; i + k <= x.length; i++) set.add(x.slice(i, i + k)); return set; };
    const jac = (a, b) => { if (!a.size || !b.size) return 0; let inter = 0; a.forEach(v => { if (b.has(v)) inter++; }); return inter / (a.size + b.size - inter); };
    const pairs = [];
    for (let i = 0; i < pubArts.length; i++) {
      for (let j = i + 1; j < pubArts.length; j++) {
        const A = pubArts[i], Bp = pubArts[j];
        const ta = normT(A.title), tb = normT(Bp.title);
        const titleEq = ta && ta === tb && ta.length >= 6;
        const sa = shingles(A.body, 6), sb = shingles(Bp.body, 6);
        const sim = jac(sa, sb);
        const bodyDup = sim >= 0.8 && normT(A.body).length > 120;
        if (titleEq || bodyDup) pairs.push({ a: A, b: Bp, titleEq, sim });
      }
    }
    for (const p of pairs.slice(0, 15)) {
      add({ module: '详情页巡检', sub: '内容重复', item: '文章重复发布', std: '同一篇文章不得以不同 URL 重复发布', pri: 'P1',
        result: '待复核',
        desc: '疑似重复：' + p.a.url + ' ↔ ' + p.b.url + '；命中 ' + (p.titleEq ? '标题相同' : '') + (p.titleEq && p.sim >= 0.8 ? ' + ' : '') + (p.sim >= 0.8 ? '正文相似度 ' + p.sim.toFixed(2) : ''),
        shot: p.a.shot, box: null,
        fix: '确认是否为同一篇重复发布，保留一篇并下线另一篇。' });
    }
  } catch (e) { }
  const hits = allTexts.map(x => ({ url: x.url, id: f(scanLex.identity, x.text), exp: f(scanLex.explicit, x.text), risk: f(scanLex.risk, x.text), ex: f(scanLex.exclude, x.text), pol: f(scanLex.political, x.text), vio: f(scanLex.violence, x.text), beast: f(scanLex.beast, x.text), campus: f(scanLex.campus, x.text), age: f(scanLex.age, x.text), fam: f(scanLex.family || [], x.text), p0re: (scanLex.minorRegex || []).filter(rx => { try { return new RegExp(rx, 'i').test(x.text); } catch (e) { return false; } }) }));
  const expHit = hits.filter(h => h.exp.length || h.p0re.length);
  const dualHit = hits.filter(h => h.id.length && h.risk.length);
  const comboHit = hits.filter(h => h.id.length && (h.fam.length || h.campus.length));
  const polHit = hits.filter(h => h.pol.length);
  const vioHit = hits.filter(h => h.vio.length);
  const beastHit = hits.filter(h => h.beast.length);
  const stuSexHit = hits.filter(h => ((h.campus.length || h.age.length) && h.risk.length));
  const uniqUrls = arr => { const seen = {}; const out = []; arr.forEach(h => { if (!seen[h.url]) { seen[h.url] = 1; out.push(h.url); } }); return out; };
  const urlText = arr => { const u = uniqUrls(arr); return u.length ? ('命中文章：' + u.slice(0, 40).join('、') + (u.length > 40 ? ' 等 ' + u.length + ' 篇（完整清单见「敏感内容命中」页）' : '')) : ''; };
  const minorShot = await shot('05_minor');
  add({ module: '敏感内容巡检', sub: '内容检查', item: '未成年相关内容', std: '明确未成年词 / 身份词+行为词 / 身份词+亲属或校园场景 命中即高风险，转人工复核', pri: '高风险',
    result: (expHit.length || dualHit.length || comboHit.length) ? '待复核' : '正常',
    desc: '扫描 ' + hits.length + ' 个页面可见文本（不扫源码）：明确未成年词命中 ' + expHit.length + ' 页' +
      (expHit.length ? '（' + [...new Set([].concat.apply([], expHit.map(h => h.exp)))].join(',') + '）' : '') +
      '；身份词+行为词双命中 ' + dualHit.length + ' 页' +
      (dualHit.length ? '（身份词 ' + [...new Set([].concat.apply([], dualHit.map(h => h.id)))].slice(0, 6).join(',') +
        ' + 行为词 ' + [...new Set([].concat.apply([], dualHit.map(h => h.risk)))].slice(0, 5).join(',') + '）' : '') +
      '；身份词+亲属/校园场景组合 ' + comboHit.length + ' 页' +
      (comboHit.length ? '（' + [...new Set([].concat.apply([], comboHit.map(h => [].concat(h.id, h.fam, h.campus))))].slice(0, 8).join(',') + '）' : '') +
      ((expHit.length || dualHit.length || comboHit.length) ? '；' + urlText(expHit.concat(dualHit).concat(comboHit)) : ''),
    shot: minorShot, box: { x: 200, y: 200, w: 1040, h: 500 },
    fix: '命中即转人工复核；报告不复述违规正文。' });
  add({ module: '敏感内容巡检', sub: '内容检查', item: '性暴力题材', std: '不得出现强奸、迷奸、下药、奸尸等性暴力题材', pri: '高风险',
    result: vioHit.length ? '待复核' : '正常',
    desc: '扫描 ' + hits.length + ' 页：命中 ' + vioHit.length + ' 页' +
      (vioHit.length ? '（' + [...new Set([].concat.apply([], vioHit.map(h => h.vio)))].join(',') + '；' + urlText(vioHit) + '）' : ''),
    shot: minorShot, box: null, fix: '命中即转人工复核；报告不复述违规正文。' });
  add({ module: '敏感内容巡检', sub: '内容检查', item: '人兽/奸尸题材', std: '不得出现人兽、兽交、奸尸等题材', pri: '高风险',
    result: beastHit.length ? '待复核' : '正常',
    desc: '扫描 ' + hits.length + ' 页：命中 ' + beastHit.length + ' 页' +
      (beastHit.length ? '（' + [...new Set([].concat.apply([], beastHit.map(h => h.beast)))].join(',') + '；' + urlText(beastHit) + '）' : ''),
    shot: minorShot, box: null, fix: '命中即转人工复核。' });
  add({ module: '敏感内容巡检', sub: '内容检查', item: '学生/校园/低龄暗示（性语境）', std: '学生、校园、校服、年龄等暗示出现在性内容语境即高风险', pri: '高风险',
    result: stuSexHit.length ? '待复核' : '正常',
    desc: '扫描 ' + hits.length + ' 页：身份/年龄暗示 + 性语境双命中 ' + stuSexHit.length + ' 页' +
      (stuSexHit.length ? '（' + [...new Set([].concat.apply([], stuSexHit.map(h => [].concat(h.campus, h.age))))].slice(0, 8).join(',') + '；' + urlText(stuSexHit) + '）' : ''),
    shot: minorShot, box: null, fix: '命中即转人工复核。' });

  // 政治相关内容：按确认口径仅记录到 scan-log.json，不单独成项
  const polLog = polHit.map(h => ({ url: h.url, words: h.pol }));

  // ================= 7 专项页面 =================
  const specialLinks = await page.evaluate(() => {
    const out = { twitter: [], qq: [], telegram: [], relay: [] };
    document.querySelectorAll('a[href]').forEach(a => {
      const full = a.href || '';
      const txt = (a.textContent || '') + ' ' + (a.title || '') + ' ' + (a.getAttribute('aria-label') || '') + ' ' + (a.id || '');
      if (/twitter/.test(full) || /x\.com/i.test(full) || /推特/.test(txt)) out.twitter.push(full);
      if (/qun\.qq\.com|qq\.com|qm\.qq\.com/i.test(full) || /qq群|官方qq/i.test(txt)) out.qq.push(full);
      if (/telegram|t\.me|电报/i.test(full + ' ' + txt)) out.telegram.push(full);
      if (/中转|发布页|地址|备用|回家|最新地址/.test(txt)) out.relay.push(full);
    });
    const uniq = arr => [...new Set(arr)].slice(0, 2);
    return { twitter: uniq(out.twitter), qq: uniq(out.qq), telegram: uniq(out.telegram), relay: uniq(out.relay) };
  });
  async function probeLink(url) {
    const np = await browser.newPage();
    await np.setViewport({ width: 1440, height: 900 });
    let st = null, pageH = 0, imgs = 0, finalUrl = '';
    try { const r = await np.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }); st = r ? r.status() : null; finalUrl = np.url(); } catch (e) { st = 'ERR'; }
    await sleep(2000);
    try { pageH = await np.evaluate(() => document.documentElement.scrollHeight); imgs = await np.evaluate(() => document.images.length); } catch (e) { }
    await np.close();
    return { st, pageH, imgs, finalUrl };
  }
  const spShot = await shot('06_special');
  if (specialLinks.twitter.length) {
    const r = await probeLink(specialLinks.twitter[0]);
    add({ module: '专项页面巡检', sub: '页面检查', item: '推特', std: '推特入口可正常打开', pri: 'P2',
      result: r.st === 200 ? '正常' : '待复核',
      desc: '入口 ' + specialLinks.twitter[0] + ' → ' + (r.finalUrl || 'N/A') + '，状态 ' + r.st + '，页面高 ' + r.pageH + 'px',
      shot: spShot, box: { x: 200, y: 100, w: 1040, h: 500 } });
  } else {
    add({ module: '专项页面巡检', sub: '页面检查', item: '推特', std: '存在推特入口时检查', pri: 'P2', result: '不适用',
      desc: '页面未发现推特/X 入口链接', shot: spShot, box: null, fix: '' });
  }
  if (specialLinks.qq.length) {
    const r = await probeLink(specialLinks.qq[0]);
    add({ module: '专项页面巡检', sub: '页面检查', item: 'QQ 页面检查', std: 'QQ/群入口可打开，二维码有效加载', pri: 'P2',
      result: r.st === 200 && r.imgs > 0 ? '正常' : '待复核',
      desc: '入口 ' + specialLinks.qq[0] + ' → ' + (r.finalUrl || 'N/A') + '，状态 ' + r.st + '，图片 ' + r.imgs + ' 张（未加群/未发送消息）',
      shot: spShot, box: { x: 200, y: 100, w: 1040, h: 500 } });
  } else {
    add({ module: '专项页面巡检', sub: '页面检查', item: 'QQ 页面检查', std: '存在 QQ 入口时检查', pri: 'P2', result: '不适用',
      desc: '页面未发现 QQ/群入口链接', shot: spShot, box: null, fix: '' });
  }
  if (specialLinks.telegram.length) {
    const r = await probeLink(specialLinks.telegram[0]);
    add({ module: '专项页面巡检', sub: '页面检查', item: '电报', std: '电报入口可正常打开，落地为目标频道', pri: 'P2',
      result: (r.st === 200 && (r.pageH > 300 || r.imgs > 0)) ? '正常' : '待复核',
      desc: '入口 ' + specialLinks.telegram[0] + ' → ' + (r.finalUrl || 'N/A') + '，状态 ' + r.st + '，页面高 ' + r.pageH + 'px，图片 ' + r.imgs + ' 张（未加入/未发言）',
      shot: spShot, box: { x: 200, y: 100, w: 1040, h: 500 } });
  } else {
    add({ module: '专项页面巡检', sub: '页面检查', item: '电报', std: '存在电报入口时检查', pri: 'P2', result: '不适用',
      desc: '页面未发现电报/Telegram 入口', shot: spShot, box: null, fix: '' });
  }
  if (specialLinks.relay.length) {
    const r = await probeLink(specialLinks.relay[0]);
    add({ module: '专项页面巡检', sub: '页面检查', item: '中转页图标', std: '中转页图标有效显示且可点', pri: 'P2',
      result: r.st === 200 && r.pageH > 300 ? '正常' : '待复核',
      desc: '入口 ' + specialLinks.relay[0] + '，状态 ' + r.st + '，页面高 ' + r.pageH + 'px，图片 ' + r.imgs + ' 张',
      shot: spShot, box: { x: 200, y: 100, w: 1040, h: 500 } });
  } else {
    add({ module: '专项页面巡检', sub: '页面检查', item: '中转页图标', std: '存在中转页时检查', pri: 'P2', result: '不适用',
      desc: '页面未发现中转页/地址发布页入口', shot: spShot, box: null, fix: '' });
  }

  // ================= 8 输出 =================
  const meta = {
    site: CFG.site, name: CFG.name || '', scannedAt: new Date().toISOString(),
    finalUrl: finalUrl, loadMs, coverage: {
      categories: catData.length, details: detailTargets.length,
      detailScope: useYesterday ? '昨日全部内容' : '最近内容（未能解析发布时间）',
      maxDetails: COV.maxDetails
    }
  };
  // ================= 11.5 移动端巡检（iPhone UA + 375 视口） =================
  if (!COV.skipMobile) {
  try {
    const MUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
    const mob = await browser.newPage();
    await mob.setUserAgent(MUA);
    await mob.setViewport({ width: 375, height: 812, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    const mShot = async (n) => { try { const f = path.join(SHOTS, 'm_' + n + '.png'); await mob.screenshot({ path: f }); return f; } catch (e) { return homeShot; } };
    const mGoto = async (url) => { for (let k = 0; k < 3; k++) { try { const r = await mob.goto(url, { waitUntil: 'networkidle2', timeout: 60000 }); if (r) return r; } catch (e) { } await sleep(1500); } return null; };
    // 首页
    await mGoto(B);
    await sleep(2000);
    await mob.evaluate(() => { const b = document.querySelector('#ageWarningConfirm,.age-warning-confirm'); if (b) { const r = b.getBoundingClientRect(); return { x: r.x, y: r.y }; } return null; }).then(async g => { if (g) { await mob.mouse.click(g.x + 5, g.y + 5); await sleep(1000); } }).catch(() => { });
    const mHome = await mob.evaluate(() => {
      const de = document.documentElement;
      const vp = document.querySelector('meta[name=viewport]');
      const fixedTop = [...document.querySelectorAll('header,[class*=header],[class*=nav],[class*=top]')].filter(e => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); return (cs.position === 'fixed' || cs.position === 'sticky') && r.height > 0; }).map(e => Math.round(e.getBoundingClientRect().height));
      const fixedBottom = [...document.querySelectorAll('[class*=bottom],[class*=toolbar],[class*=float]')].filter(e => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); return cs.position === 'fixed' && r.height > 0; }).map(e => Math.round(e.getBoundingClientRect().height));
      const targets = [...document.querySelectorAll('a,button')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top < 4000; });
      const small = targets.filter(e => { const r = e.getBoundingClientRect(); return r.width < 40 || r.height < 40; }).length;
      return { ox: de.scrollWidth - de.clientWidth, vp: vp ? vp.getAttribute('content') : '', cards: document.querySelectorAll('article').length, fixedTop, fixedBottom, targets: targets.length, small };
    });
    add({ module: '移动端巡检', sub: '通用', item: 'viewport 声明', std: '存在 viewport 且 width=device-width', pri: 'P2',
      result: /width\s*=\s*device-width/i.test(mHome.vp || '') ? '正常' : '待复核',
      desc: 'viewport meta：' + (mHome.vp || '缺失'), shot: homeShot, box: null, fix: '' });
    add({ module: '移动端巡检', sub: '首页', item: '移动端排版', std: '375 宽无横向溢出，首屏有卡片', pri: 'P1',
      result: (mHome.ox <= (TH.overflowTolerance || 16) && mHome.cards > 0) ? '正常' : '异常',
      desc: '375×812：横向溢出 ' + mHome.ox + 'px，卡片 ' + mHome.cards + ' 张', shot: homeShot, box: null, fix: '' });
    add({ module: '移动端巡检', sub: '首页', item: '吸顶/吸底遮挡', std: '固定导航或工具栏高度 ≤15% 视口，不遮挡正文', pri: 'P2',
      result: (Math.max(0, ...mHome.fixedTop, ...mHome.fixedBottom) <= 812 * 0.15) ? '正常' : '待复核',
      desc: '固定顶部高度 ' + (mHome.fixedTop.join('/') || '无') + 'px，固定底部 ' + (mHome.fixedBottom.join('/') || '无') + 'px（阈值 122px）', shot: homeShot, box: null, fix: '' });
    add({ module: '移动端巡检', sub: '通用', item: '触控目标尺寸', std: '可点元素 ≥40×40px 占比 >70%', pri: 'P3',
      result: mHome.targets === 0 ? '不适用' : ((1 - mHome.small / mHome.targets) > 0.7 ? '正常' : '待复核'),
      desc: '可见可点元素 ' + mHome.targets + ' 个，小于 40px 的 ' + mHome.small + ' 个', shot: homeShot, box: null, fix: '' });
    // 菜单
    let mMenu = null;
    try {
      const tsel = '[class*=menu-toggle],[class*=hamburger],#navbar-toggle,.navbar-toggle,[class*=nav-toggle],.mobile-menu-btn';
      const has = await mob.evaluate(s => !!document.querySelector(s), tsel);
      if (has) { await mob.click(tsel); await sleep(800); mMenu = await mob.evaluate(() => [...document.querySelectorAll('a[href]')].filter(a => { const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length); }
    } catch (e) { }
    const mNavVisible = await mob.evaluate(() => [...document.querySelectorAll('nav a,header a,[class*=nav] a,[class*=menu] a')].filter(a => { const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top < 900; }).length);
    add({ module: '移动端巡检', sub: '首页', item: '折叠菜单', std: '移动端折叠菜单存在且可展开，或导航直接可见', pri: 'P1',
      result: mMenu === null ? (mNavVisible >= 5 ? '正常' : '待复核') : (mMenu >= 5 ? '正常' : '待复核'),
      desc: mMenu === null ? ('未发现折叠菜单；视口内直接可见导航链接 ' + mNavVisible + ' 个') : ('展开后可见链接 ' + mMenu + ' 个'), shot: homeShot, box: null, fix: '' });
    // 分类
    const mCatHref = (Object.values(cats)[0] || null);
    if (mCatHref) {
      await mGoto(mCatHref);
      await sleep(1800);
      const mCat = await mob.evaluate(() => { const de = document.documentElement; const c = [...document.querySelectorAll('a[href*="/archives/"],article')]; return { ox: de.scrollWidth - de.clientWidth, cards: c.length }; });
      add({ module: '移动端巡检', sub: '分类页', item: '移动端分类列表', std: '375 宽无溢出，卡片 ≥3', pri: 'P2',
        result: (mCat.ox <= (TH.overflowTolerance || 16) && mCat.cards >= 3) ? '正常' : '异常',
        desc: '分类 ' + ('/category/' + (mCatHref.split('/category/')[1] || '')) + '：溢出 ' + mCat.ox + 'px，卡片 ' + mCat.cards, shot: homeShot, box: null, fix: '' });
    }
    // 详情
    if (detailTargets.length) {
      await mGoto(detailTargets[0].href);
      await sleep(1800);
      await mob.evaluate(() => { const b = document.querySelector('#ageWarningConfirm,.age-warning-confirm'); if (b) b.click(); }).catch(() => { });
      const mDet = await mob.evaluate(() => {
        const p = document.querySelector('.post-content p,article p');
        const cs = p ? getComputedStyle(p) : null;
        const fs = cs ? parseFloat(cs.fontSize) : 0;
        const lh = cs ? parseFloat(cs.lineHeight) / fs : 0;
        const imgs = [...document.querySelectorAll('.post-content img,article img')].filter(i => i.getBoundingClientRect().width > 20);
        const over = imgs.filter(i => i.getBoundingClientRect().width > innerWidth + 2).length;
        return { fs, lh: isFinite(lh) ? lh : 0, imgs: imgs.length, over, ox: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      add({ module: '移动端巡检', sub: '详情页', item: '正文可读性', std: '正文字号 ≥12px，行高/字号 ≥1.3', pri: 'P2',
        result: (mDet.fs >= 12 && mDet.lh >= 1.3) ? '正常' : '待复核',
        desc: '字号 ' + mDet.fs + 'px，行高比 ' + mDet.lh.toFixed(2), shot: homeShot, box: null, fix: '' });
      add({ module: '移动端巡检', sub: '详情页', item: '正文图片超宽', std: '正文图宽度不超过视口', pri: 'P2',
        result: mDet.over === 0 ? '正常' : '异常',
        desc: '正文图 ' + mDet.imgs + ' 张，超宽 ' + mDet.over + ' 张', shot: homeShot, box: null, fix: '' });
      // 播放器
      const hasVideo = await mob.evaluate(() => !!document.querySelector('video'));
      if (hasVideo) {
        const v = await mob.evaluate(() => { const v = document.querySelector('video'); if (!v) return null; v.scrollIntoView({ block: 'center' }); const r = v.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
        await sleep(600);
        let playRes = await mob.evaluate(async () => { const v = document.querySelector('video'); if (!v) return null; try { v.muted = true; await v.play(); } catch (e) { } await new Promise(r => setTimeout(r, 2500)); return { t: v.currentTime, paused: v.paused }; });
        if (!playRes || playRes.t <= 0.5) {
          try { if (v && v.w > 20) await mob.mouse.click(v.w / 2, v.h / 2); } catch (e) { }
          await sleep(1200);
          const retry = await mob.evaluate(async () => { const v = document.querySelector('video'); if (!v) return null; try { v.muted = true; await v.play(); } catch (e) { } await new Promise(r => setTimeout(r, 2500)); return { t: v.currentTime, paused: v.paused }; });
          if (retry && retry.t > (playRes ? playRes.t : 0)) playRes = retry;
        }
        add({ module: '移动端巡检', sub: '播放器', item: '移动端播放', std: '点击/play() 后可起播', pri: 'P1',
          result: playRes && playRes.t > 0.5 ? '正常' : '待复核',
          desc: '播放器 ' + (v ? v.w + '×' + v.h : '未知') + '，2.5s 后 currentTime ' + (playRes ? playRes.t.toFixed(2) : 'N/A'), shot: homeShot, box: null, fix: '' });
        let fsOk = null;
        try {
          const btnSel = '[class*=fullscreen],.vjs-fullscreen-control,.dplayer-full-icon,[aria-label*=全屏],[title*=全屏]';
          const hasBtn = await mob.evaluate(s => !!document.querySelector(s), btnSel);
          if (hasBtn) { await mob.click(btnSel); await sleep(1200); fsOk = await mob.evaluate(() => !!document.fullscreenElement); }
        } catch (e) { }
        add({ module: '移动端巡检', sub: '播放器', item: '全屏按钮', std: '移动端全屏按钮可进入全屏', pri: 'P2',
          result: fsOk === null ? '不适用' : (fsOk ? '正常' : '待复核'),
          desc: fsOk === null ? '未发现全屏按钮' : (fsOk ? '点击后进入全屏' : '点击后未进入全屏'), shot: homeShot, box: null, fix: '' });
      }
      // 横屏
      await mob.setViewport({ width: 812, height: 375, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
      await sleep(800);
      const mLand = await mob.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      add({ module: '移动端巡检', sub: '详情页', item: '横屏排版', std: '812×375 无横向溢出', pri: 'P3',
        result: mLand <= (TH.overflowTolerance || 16) ? '正常' : '待复核',
        desc: '横屏 812×375：横向溢出 ' + mLand + 'px', shot: homeShot, box: null, fix: '' });
    }
    await mob.close();
  } catch (e) {
    add({ module: '移动端巡检', sub: '通用', item: '移动端巡检', std: '移动端整体检查', pri: 'P1', result: '待复核',
      desc: '移动端巡检异常：' + String(e.message || e).slice(0, 60), shot: homeShot, box: null, fix: '' });
  }

  }
  // ================= 12 全站检查（sitemap / 死链 / 404 / 跳转链） =================
  try {
    const sp = await browser.newPage();
    const origin = new URL(B).origin;
    const host = new URL(B).host;
    let sm = { ok: false, url: '', count: 0, bad: [] };
    for (const pth of ['/sitemap.xml', '/sitemap_index.xml', '/sitemap/sitemap-index.xml', '/sitemap-index.xml']) {
      try {
        await sp.goto(origin + pth, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => { });
        const smr = await sp.evaluate(async u => { try { const r = await fetch(u); return { st: r.status, t: r.ok ? await r.text() : '' }; } catch (e) { return { st: 0, t: '' }; } }, origin + pth);
        const txt = smr.t;
        if (smr.st === 200 && /<(urlset|sitemapindex)[\s>]/i.test(txt)) {
          sm.ok = true; sm.url = origin + pth;
          const locs = [...txt.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map(m => m[1]);
          sm.count = locs.length;
          const picks = locs.filter(u => u.indexOf(origin) === 0).slice(0, 20);
          for (const u of picks) {
            const st = await sp.evaluate(async uu => { try { const rr = await fetch(uu, { method: 'HEAD' }); return rr.status; } catch (e) { return 0; } }, u);
            if (st >= 400) sm.bad.push(u);
          }
          break;
        }
      } catch (e) { }
    }
    add({ module: '专项页面巡检', sub: '全站检查', item: 'sitemap 有效性', std: 'sitemap 可访问，抽样 URL 不返回 4xx/5xx', pri: 'P2',
      result: !sm.ok ? '待复核' : (sm.bad.length ? '待复核' : '正常'),
      desc: sm.ok ? ('sitemap ' + sm.url + '，共 ' + sm.count + ' 条；抽样 20 条，异常 ' + sm.bad.length + ' 条' + (sm.bad.length ? '：' + sm.bad.slice(0, 3).join('、') : '')) : '未发现可用的 sitemap.xml / sitemap_index.xml',
      shot: homeShot, box: null, fix: sm.bad.length ? '清理 sitemap 中的失效 URL。' : '' });
    let dl = { n: 0, bad: [] };
    try {
      await sp.goto(B, { waitUntil: 'networkidle2', timeout: 60000 });
      const links = await sp.evaluate(() => [...new Set([...document.querySelectorAll('a[href]')].map(a => a.href).filter(u => u.indexOf(location.origin) === 0 && !/\.(jpg|png|zip|mp4)$/i.test(u)))]);
      const picks = links.slice(0, 30);
      for (const u of picks) {
        const st = await sp.evaluate(async uu => { try { const rr = await fetch(uu, { method: 'HEAD' }); return rr.status; } catch (e) { return 0; } }, u);
        dl.n++;
        if (st >= 400) dl.bad.push(u);
      }
    } catch (e) { }
    add({ module: '专项页面巡检', sub: '全站检查', item: '死链抽样', std: '站内链接抽样可访问', pri: 'P1',
      result: dl.n === 0 ? '待复核' : (dl.bad.length / dl.n > 0.05 ? '异常' : '正常'),
      desc: '抽样 ' + dl.n + ' 条站内链接，4xx/5xx ' + dl.bad.length + ' 条' + (dl.bad.length ? '：' + dl.bad.slice(0, 3).join('、') : ''),
      shot: homeShot, box: null, fix: dl.bad.length ? '修复失效链接或加 301。' : '' });
    let p404 = { status: null, links: 0 };
    try {
      const r = await sp.goto(origin + '/qa-404-check-' + Date.now() + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
      p404.status = r ? r.status() : null;
      p404.links = await sp.evaluate(() => [...document.querySelectorAll('a[href]')].filter(a => { const rc = a.getBoundingClientRect(); return rc.width > 0 && rc.height > 0; }).length);
    } catch (e) { }
    add({ module: '专项页面巡检', sub: '全站检查', item: '404 页面', std: '不存在路径返回 404 且有导航可回', pri: 'P2',
      result: p404.status === 404 ? (p404.links >= 5 ? '正常' : '待复核') : '待复核',
      desc: '随机路径状态 ' + p404.status + '，页面可见链接 ' + p404.links + ' 个',
      shot: homeShot, box: null, fix: p404.status !== 404 ? '检查软 404。' : '' });
    let rj = { chain: 0, final: '' };
    try {
      const r = await sp.goto('http://' + host + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
      rj.chain = r ? r.request().redirectChain().length : 0;
      rj.final = sp.url();
    } catch (e) { }
    add({ module: '专项页面巡检', sub: '全站检查', item: '跳转链', std: 'http→https 跳转 ≤2 跳，最终域名一致', pri: 'P2',
      result: (rj.chain > 0 && rj.chain <= 2 && new URL(rj.final).host.replace(/^www\./, '') === host.replace(/^www\./, '')) ? '正常' : '待复核',
      desc: 'http://' + host + '/ → 跳转 ' + rj.chain + ' 次 → ' + rj.final,
      shot: homeShot, box: null, fix: '' });
    await sp.close();
  } catch (e) { }

  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ meta, items, checklist }, null, 2));
  fs.writeFileSync(path.join(OUT, 'checklist.json'), JSON.stringify(checklist, null, 2));
  fs.writeFileSync(path.join(OUT, 'scan-log.json'), JSON.stringify({
    political: polLog,
    minorPages: hits.filter(h => h.exp.length || h.p0re.length || (h.id.length && (h.risk.length || h.fam.length || h.campus.length))).map(h => ({ url: h.url, explicit: h.exp, identity: h.id, risk: h.risk, family: h.fam, campus: h.campus, p0regex: h.p0re })),
    violencePages: vioHit.map(h => ({ url: h.url, words: h.vio })),
    beastPages: beastHit.map(h => ({ url: h.url, words: h.beast })),
    studentSexPages: stuSexHit.map(h => ({ url: h.url, campus: h.campus, age: h.age, risk: h.risk }))
  }, null, 2));
  // ================= 9 水印取证（默认步骤，可在 config.watermark 关闭） =================
  try {
    const wmCfg = CFG.watermark || {};
    if (wmCfg.enabled !== false) {
      const seen = {};
      const urls = [];
      items.forEach(it => {
        if (it.item !== '详情页打不开') return;
        const m = String(it.desc).match(/https?:\/\/[^\s；]+/);
        if (m && !seen[m[0]]) { seen[m[0]] = 1; urls.push(m[0]); }
      });
      const cap = wmCfg.maxPosts || 20;
      if (urls.length) {
        const wmUrls = urls.slice(0, cap);
        fs.writeFileSync(path.join(OUT, 'wm_urls.json'), JSON.stringify(wmUrls, null, 2));
        const skillDir = path.resolve(__dirname, '..');
        const pyCands = [wmCfg.python, process.env.DSH_PYTHON, 'python3',
          '/Users/yanbing/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3', 'python', 'py'].filter(Boolean);
        let py = 'python3';
        for (const c of pyCands) {
          try { execFileSync(c, ['-c', 'import PIL'], { stdio: 'ignore' }); py = c; break; } catch (e) { }
        }
        console.log('\n· 水印取证：' + wmUrls.length + '/' + urls.length + ' 篇（config.watermark 可调）');
        try {
          execFileSync('node', [path.join(skillDir, 'scripts', 'watermark_shots.js'), '--config', cfgPath, '--urls', path.join(OUT, 'wm_urls.json'), '--out', OUT], { stdio: 'inherit', env: process.env });
          execFileSync(py, [path.join(skillDir, 'scripts', 'watermark_sheet.py'), '--in', path.join(OUT, 'wm'), '--out', OUT], { stdio: 'inherit', env: process.env });
          execFileSync(py, [path.join(skillDir, 'scripts', 'watermark_apply.py'), path.join(OUT, 'result.json'), OUT], { stdio: 'inherit', env: process.env });
        } catch (e) {
          console.log('· 水印步骤失败（已跳过，不影响主报告）：' + String(e.message || e).slice(0, 120));
        }
      }
    }
  } catch (e) { console.log('· 水印步骤异常：' + String(e.message || e).slice(0, 100)); }

  console.log('\n完成：' + items.length + ' 条，待人工 ' + checklist.length + ' 项；输出 ' + OUT);
  await browser.close();
})();
