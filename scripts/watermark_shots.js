#!/usr/bin/env node
/**
 * 正文配图水印取证：逐篇截取详情页正文配图（元素截图），供人工/机检水印
 * 用法:
 *   node scripts/watermark_shots.js --config config.json --input output/result.json --out output
 *   node scripts/watermark_shots.js --urls detail_urls.json --out output
 * 输出: <out>/wm/<文章ID>/NN.png + <out>/wm/index.json
 */
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i > -1 ? argv[i + 1] : d; };
const CFG = (() => {
  const p = arg('config', 'config.json');
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return {}; }
})();
const OUT = arg('out', CFG.outDir || 'output');
const WM = path.join(OUT, 'wm');
const _fs = require('fs');
const CHROME = CFG.chrome || (process.platform === 'win32'
  ? (['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', process.env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe'].find(p => { try { return _fs.existsSync(p); } catch (e) { return false; } }) || 'chrome.exe')
  : process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : (['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => { try { return _fs.existsSync(p); } catch (e) { return false; } }) || 'google-chrome'));
const CHROME_PATH = CHROME;
const PROXY = CFG.proxy || '';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 详情页 URL：--urls 文件优先，否则从 result.json 提取
let urls = [];
const urlsFile = arg('urls', '');
if (urlsFile && fs.existsSync(urlsFile)) {
  urls = JSON.parse(fs.readFileSync(urlsFile, 'utf8'));
} else {
  const input = arg('input', path.join(OUT, 'result.json'));
  const data = JSON.parse(fs.readFileSync(input, 'utf8'));
  const seen = new Set();
  data.items.forEach(it => {
    if (it.module !== '详情页巡检') return;
    const m = String(it.desc).match(/https?:\/\/[^/\s；，]+\/archives\/[^/\s；，]+\//);
    if (m && !seen.has(m[0])) { seen.add(m[0]); urls.push(m[0]); }
  });
}

async function closePopups(pg) {
  for (let i = 0; i < 10; i++) {
    const st = await pg.evaluate(() => {
      const c = [...document.querySelectorAll('.adspop,.popup-container')].find(e => {
        const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
        return r.width > 50 && r.height > 50 && s.display !== 'none';
      });
      if (!c) return { done: true };
      const btn = c.querySelector('.popup-close') || document.querySelector('.popup-close');
      if (!btn) return { done: true };
      const r = btn.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    if (st.done) return;
    await pg.mouse.click(st.x, st.y);
    await sleep(700);
  }
}

(async () => {
  fs.mkdirSync(WM, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: 'new',
    args: [...(PROXY ? ['--proxy-server=' + PROXY] : []), '--no-sandbox', '--disable-dev-shm-usage']
  });
  const index = [];
  for (const u of urls) {
    const aid = u.replace(/[^0-9]/g, '');
    const dir = path.join(WM, aid);
    fs.mkdirSync(dir, { recursive: true });
    const pg = await browser.newPage();
    await pg.setViewport(CFG.viewport || { width: 1440, height: 900 });
    try {
      // RETRY-NAV：连接被重置时换 UA 重试
      const UAS = [
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
      ];
      let loaded = false;
      for (let attempt = 0; attempt < UAS.length && !loaded; attempt++) {
        try {
          await pg.setUserAgent(UAS[attempt]);
          await pg.goto(u, { waitUntil: 'domcontentloaded', timeout: 60000 });
          loaded = true;
        } catch (e) {
          console.log('RETRY', attempt + 1, u, String(e.message).slice(0, 60));
          await sleep(1500 + attempt * 2000);
        }
      }
      if (!loaded) throw new Error('navigation failed after retries');
      await sleep(2200);
      await closePopups(pg);
      await pg.evaluate(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += 700) {
          window.scrollTo(0, y);
          await new Promise(r => setTimeout(r, 130));
        }
      });
      await sleep(2500);
      // 按可见结构给正文配图标号：容器可配置，排除广告/公告/播放器/推荐/标签区/图标
      const sels = (CFG.selectors && CFG.selectors.articleBody) || '.post-content';
      const adSel = (CFG.selectors && CFG.selectors.adLink) || '.article-ads-btn';
      const n = await pg.evaluate(([sels, adSel]) => {
        let pc = null, best = -1;
        for (const s of sels.split(',')) {
          const el = document.querySelector(s.trim());
          if (!el) continue;
          const n = [...el.children].filter(k => k.tagName === 'P' && k.querySelector('img')).length;
          if (n > best) { best = n; pc = el; }
        }
        if (!pc) return 0;
        const kids = [...pc.children];
        let stop = kids.findIndex(k => /^更多热门|^相关推荐|^猜你喜欢/.test((k.innerText || '').trim()) || k.tagName === 'H3');
        if (stop < 0) stop = kids.length;
        let idx = 0;
        kids.slice(0, stop).forEach(k => {
          if (k.closest('.article-ads-btn') || k.closest(adSel) || k.tagName === 'BLOCKQUOTE' || k.tagName === 'STYLE') return;
          if (k.querySelector('.dplayer')) return;
          if (k.tagName === 'P') [...k.querySelectorAll('img')].forEach(img => {
            const r = img.getBoundingClientRect();
            if (r.width < 120 || r.height < 80) return;
            img.setAttribute('data-qa-wm', String(++idx));
          });
        });
        return idx;
      }, [sels, adSel]);
      // 截图前隐藏吸顶/固定元素，避免导航条混入配图
      await pg.evaluate(() => {
        window.__wmHidden = [];
        document.querySelectorAll('body *').forEach(el => {
          const cs = getComputedStyle(el);
          if ((cs.position === 'fixed' || cs.position === 'sticky') && el.getBoundingClientRect().height > 10) {
            window.__wmHidden.push([el, el.style.visibility]);
            el.style.visibility = 'hidden';
          }
        });
      });
      const files = [];
      for (let i = 1; i <= n; i++) {
        const el = await pg.$('img[data-qa-wm="' + i + '"]');
        if (!el) continue;
        await pg.evaluate(i => { document.querySelector('img[data-qa-wm="' + i + '"]').scrollIntoView({ block: 'center' }); }, i);
        await sleep(400);
        const f = path.join(dir, (i < 10 ? '0' + i : i) + '.png');
        try { await el.screenshot({ path: f }); files.push(f); } catch (e) { }
      }
      await pg.evaluate(() => { (window.__wmHidden || []).forEach(([el, v]) => { try { el.style.visibility = v; } catch (e) { } }); });
      index.push({ url: u, aid, n: files.length, files });
      console.log(aid, 'imgs', n, 'captured', files.length);
    } catch (e) {
      console.log('ERR', u, e.message.slice(0, 80));
    }
    await pg.close();
    fs.writeFileSync(path.join(WM, 'index.json'), JSON.stringify(index, null, 2));
  }
  await browser.close();
  console.log('watermark shots done:', index.length, 'pages ->', WM);
})();
