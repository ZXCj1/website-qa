# -*- coding: utf-8 -*-
p='scripts/run.js'
s=open(p,encoding='utf-8').read()
anchor="  const home = await goto(B + '/');"
block=r'''  // 站点模板自动识别（config.selectors 未显式给出时套用）
  const TPL = {
    cms: { card: 'article', cardTitle: 'h2,h3,.post-card-title', cardLink: 'a[href*="/archives/"]', categoryLink: 'a[href*="/category/"]', pagerNext: 'li.next a,a[rel=next]', popupContainer: '.adspop,.popup-container', popupClose: '.popup-close', articleBody: '.post-content,article', video: 'video', adLink: '.article-ads-btn,[class*=ad-item],[data-ad-id]', detailCategory: 'a[href*="/category/"]' },
    vue: { card: 'article.post-card-item', cardTitle: 'h2,h3,.post-card-title,.title', cardLink: 'a[href*="/post/"]', categoryLink: 'a[href*="/cid/"]', pagerNext: '', popupContainer: '.van-popup', popupClose: '.close-img,.close-image.on-dialog-close,.on-dialog-close', articleBody: 'article,.post-content', video: 'video', adLink: '.article-ads-btn,[class*=ad-item],[data-ad-id]', detailCategory: 'a[href*="/cid/"]' },
    rank: { card: 'a[href*="/archives/"][title]', cardTitle: 'h3,.rank-card-title', cardLink: 'a[href*="/archives/"]', categoryLink: 'a[href*="/category/"]', pagerNext: 'li.next a,a[rel=next]', popupContainer: '.age-warning-modal', popupClose: '#ageWarningConfirm,.age-warning-confirm', articleBody: 'article,.post-content', video: 'video', adLink: '.article-ads-btn,[class*=ad-item],[data-ad-id]', detailCategory: 'a[href*="/category/"]' }
  };
'''
if block.split(chr(10))[0] not in s:
    s=s.replace(anchor, block+anchor, 1)
    # 在 goto 之后执行识别
    marker="  const home = await goto(B + '/');\n"
    detect = """  const tplName = await page.evaluate(() => {
    try {
      if (document.querySelector('#ageWarningConfirm,.age-warning-modal') || document.querySelector('a.rank-card[title]')) return 'rank';
      if (document.querySelector('article.post-card-item') || /\\/post\\//.test(location.pathname)) return 'vue';
      if (document.querySelector('article') && document.querySelector('a[href*="/archives/"]')) return 'cms';
    } catch (e) { }
    return 'generic';
  }).catch(() => 'generic');
  const explicitSel = new Set(Object.keys(CFG.selectors || {}));
  Object.entries(TPL[tplName] || {}).forEach(([k, v]) => { if (!explicitSel.has(k)) S[k] = v; });
  console.log('[template] ' + tplName);
"""
    s=s.replace(marker, marker+detect, 1)
    open(p,'w',encoding='utf-8').write(s); print('ok template-detect')
else: print('exists')
