// capture.js —— 捕获层：截图/区域选择 + 区域录屏 + 摘录（网址抓正文）（三模块合并）
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { BrowserWindow, desktopCapturer, screen, nativeImage, ipcMain, clipboard, shell } = require('electron'); // shell：页内新窗口外链转交系统浏览器
// 摘录用持久会话：登录一次后 cookie 复用（只存本地）
const EXTRACT_PARTITION = 'persist:snapmd-extract';
const store = require('./db');
const TurndownService = require('turndown');
const { gfm } = require('turndown-plugin-gfm');

// ---- 截图与区域选择 ----
let overlayWin = null;
let pending = null;
async function grabPrimary() {
  const display = screen.getPrimaryDisplay();
  const sf = display.scaleFactor;
  const size = display.size;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(size.width * sf), height: Math.round(size.height * sf) }
  });
  const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
  if (!src) throw new Error('未找到可用的屏幕捕获源');
  return { sourceId: src.id, fullDataURL: src.thumbnail.toDataURL(), scaleFactor: sf, displaySize: size, displayId: display.id };
}
async function startOverlay(mode, onDone) {
  if (overlayWin) {
    if (overlayWin.isDestroyed() || !overlayWin.isVisible()) closeOverlay();
    else { overlayWin.focus(); return; }
  }
  if (pending) { ipcMain.removeAllListeners('overlay-ready'); ipcMain.removeAllListeners('overlay-done'); pending = null; }
  const grab = await grabPrimary();
  pending = { mode, onDone, ...grab };
  overlayWin = new BrowserWindow({
    fullscreen: true, transparent: true, frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  overlayWin.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'));
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  ipcMain.once('overlay-ready', () => {
    if (overlayWin) overlayWin.webContents.send('overlay-init', { mode, image: grab.fullDataURL, width: grab.displaySize.width, height: grab.displaySize.height });
  });
  ipcMain.once('overlay-done', (e, rect) => {
    const session = pending; closeOverlay();
    if (session && session.onDone) session.onDone(rect, session);
  });
  overlayWin.on('closed', () => {
    overlayWin = null;
    if (pending) { ipcMain.removeAllListeners('overlay-ready'); ipcMain.removeAllListeners('overlay-done'); pending = null; }
  });
}
function closeOverlay() {
  ipcMain.removeAllListeners('overlay-ready'); ipcMain.removeAllListeners('overlay-done');
  if (overlayWin) { const w = overlayWin; overlayWin = null; w.close(); }
  pending = null;
}
function saveShot(rect, session) {
  const sf = session.scaleFactor;
  const img = nativeImage.createFromDataURL(session.fullDataURL);
  const crop = { x: Math.round(rect.x * sf), y: Math.round(rect.y * sf), width: Math.round(rect.width * sf), height: Math.round(rect.height * sf) };
  const cropped = img.crop(crop);
  const absPath = store.newAssetPath('截图', 'png');
  fs.writeFileSync(absPath, cropped.toPNG());
  try { if (typeof clipboard.writeImage === 'function') clipboard.writeImage(cropped); } catch (e) { }
  return { absPath, relPath: store.rel(absPath) };
}

// ---- 区域录屏 ----
let recorderWin = null, statusWin = null, recording = false, finishCb = null;
function isRecording() { return recording; }
function startRecord(rect, session, onFinish) {
  if (recording) return;
  recording = true; finishCb = onFinish;
  recorderWin = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  recorderWin.loadFile(path.join(__dirname, '..', 'renderer', 'recorder.html'));
  ipcMain.once('recorder-ready', () => {
    if (recorderWin) recorderWin.webContents.send('record-start', { sourceId: session.sourceId, rect, scaleFactor: session.scaleFactor, displaySize: session.displaySize });
  });
  ipcMain.once('record-data', (e, buf) => {
    const absPath = store.newAssetPath('录屏', 'webm');
    try { fs.writeFileSync(absPath, Buffer.from(buf)); if (finishCb) finishCb({ absPath, relPath: store.rel(absPath) }); }
    catch (err) { if (finishCb) finishCb({ error: '录屏保存失败：' + err.message }); }
    cleanupRecord();
  });
  ipcMain.once('record-error', (e, msg) => { if (finishCb) finishCb({ error: '录屏失败：' + msg }); cleanupRecord(); });
  ipcMain.once('record-stop-request', () => stop());
  const d = screen.getPrimaryDisplay();
  statusWin = new BrowserWindow({
    width: 230, height: 52, x: d.workArea.x + d.workArea.width - 240, y: d.workArea.y + 8,
    frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, transparent: true,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  statusWin.loadFile(path.join(__dirname, '..', 'renderer', 'status.html'));
  statusWin.setAlwaysOnTop(true, 'screen-saver');
  statusWin.setContentProtection(true);
}
function stop() { if (!recording) return; recording = false; if (recorderWin) recorderWin.webContents.send('record-stop'); }
function cleanupRecord() {
  recording = false;
  ipcMain.removeAllListeners('recorder-ready'); ipcMain.removeAllListeners('record-data');
  ipcMain.removeAllListeners('record-error'); ipcMain.removeAllListeners('record-stop-request');
  if (recorderWin) { const w = recorderWin; recorderWin = null; w.close(); }
  if (statusWin) { const w = statusWin; statusWin = null; w.close(); }
  finishCb = null;
}

// ---- 网页剪藏 ----
function clipRead(name) {
  const fn = clipboard && clipboard[name];
  if (typeof fn !== 'function') return null;
  try { return fn.call(clipboard); } catch (e) { return null; }
}
function makeConverter() {
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
  td.use(gfm);
  td.remove(['script', 'style', 'noscript', 'iframe']);
  return td;
}
function clipNow() {
  const html = clipRead('readHTML');
  const bookmark = clipRead('readBookmark');
  const text = clipRead('readText') || '';
  const td = makeConverter();
  const now = new Date().toLocaleString('zh-CN', { hour12: false });
  if (html && html.trim()) {
    let body = html.replace(/<!--StartFragment-->|<!--EndFragment-->/gi, '');
    const md = td.turndown(body).trim();
    if (!md) return { ok: false, error: '剪贴板 HTML 转换后为空' };
    const head = bookmark && bookmark.url ? '> 来源：[' + (bookmark.title || bookmark.url) + '](' + bookmark.url + ') · ' + now + '\n\n' : '> 剪藏于 ' + now + '\n\n';
    return { ok: true, kind: 'html', md: head + md + '\n' };
  }
  if (bookmark && bookmark.url) return { ok: true, kind: 'bookmark', md: '- [' + (bookmark.title || bookmark.url) + '](' + bookmark.url + ')（' + now + '）\n' };
  if (text && text.trim()) return { ok: true, kind: 'text', md: text.trim() + '\n' };
  return { ok: false, error: '剪贴板为空：请先在浏览器中复制网页内容或链接' };
}

// ---- 摘录：输入网址 → 抓 HTML → 抽正文转 Markdown ----
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
function httpGet(url, hop) {
  return new Promise((resolve, reject) => {
    if (hop > 3) { reject(new Error('重定向次数过多')); return; }
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, {
      headers: {
        'User-Agent': UA,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9'
      }
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        let next = res.headers.location;
        try { next = new URL(next, url).href; } catch (e) { reject(new Error('跳转地址无效')); return; }
        resolve(httpGet(next, (hop || 0) + 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const m = String(res.headers['content-type'] || '').match(/charset=["']?([\w-]+)/i);
        const charset = m && m[1] ? m[1] : 'utf-8';
        let html = '';
        try { html = new TextDecoder(charset).decode(buf); } catch (e) { html = buf.toString('utf8'); }
        resolve({ html, url });
      });
    });
    req.on('error', reject);
    req.setTimeout(20000, () => { req.destroy(new Error('抓取超时')); });
  });
}
// 用隐藏窗口真实渲染页面（能拿到 JS 动态内容、规避 403），返回 { ok, title, html, text, url, error }
const EXTRACT_SCRIPT = `(function () {
  try {
    var title = (document.title || '').replace(/\s+/g, ' ').trim();
    var h1 = document.querySelector('h1');
    if (!title && h1) title = (h1.textContent || '').trim();
    var sels = ['#content_views', '#js_content', '.rich_media_content', '#article_content', '.htmledit_views', '.markdown-body', '.article-content', '.post-content', '.Blog-content-box', 'article', 'main', '[role=main]', '#content', '.content'];
    var box = null;
    for (var i = 0; i < sels.length; i++) {
      var el = document.querySelector(sels[i]);
      if (el && (el.textContent || '').trim().length > 200) { box = el; break; }
    }
    if (!box && document.body) {
      var best = document.body;
      var bestLen = 0;
      var divs = document.body.getElementsByTagName('div');
      var limit = Math.min(divs.length, 3000);
      for (var j = 0; j < limit; j++) {
        var d = divs[j];
        var tx = d.textContent || '';
        if (tx.length > bestLen && d.children.length < 600) { bestLen = tx.length; best = d; }
      }
      box = best;
    }
    var text = box ? (box.textContent || '') : '';
    var html = box ? box.outerHTML : '';
    // 有些站点（如环球网）把正文以转义 HTML 放进 textarea，取最长的一段还原回来
    if (box) {
      var tas = box.getElementsByTagName('textarea');
      var bestTa = '';
      for (var t = 0; t < tas.length; t++) {
        var v = tas[t].value || tas[t].textContent || '';
        if (v.length > bestTa.length) bestTa = v;
      }
      if (bestTa.length > 200 && bestTa.indexOf('<') === 0) html = bestTa;
    }
    return { title: title, html: html, text: text, error: '' };
  } catch (e) {
    return { title: document.title || '', html: '', text: '', error: String((e && e.message) || e) };
  }
})()`;
function renderExtract(url) {
  return new Promise((resolve) => {
    let win = null;
    let done = false;
    let navTimer = null;
    let hardTimer = null;
    let evaluating = false;
    // 收尾：先停止加载，稍后销毁窗口（避免在 JS 求值未返回时同步 destroy 造成卡死）
    const cleanup = (v) => {
      if (done) return;
      done = true;
      if (navTimer) clearTimeout(navTimer);
      if (hardTimer) clearTimeout(hardTimer);
      const w = win;
      win = null;
      // 先 resolve，再异步收尾：同步 stop()/destroy() 在页面仍在跳转时可能阻塞主线程
      setTimeout(() => {
        if (!w) return;
        try { if (!w.isDestroyed()) w.webContents.stop(); } catch (e) { /* 忽略 */ }
        setTimeout(() => {
          try { if (w && !w.isDestroyed()) w.destroy(); } catch (e) { /* 忽略 */ }
        }, 200);
      }, 0);
      resolve(v);
    };
    const runExtract = () => {
      if (done || !win) return;
      const w = win;
      evaluating = true;
      let pageUrl = url;
      try { pageUrl = w.webContents.getURL() || url; } catch (e) { /* 忽略 */ }
      const evalPromise = w.webContents.executeJavaScript(EXTRACT_SCRIPT);
      const timeoutPromise = new Promise((res) => setTimeout(() => res(null), 8000));
      Promise.race([evalPromise, timeoutPromise]).then((r) => {
        evaluating = false;
        if (!r || typeof r.text !== 'string') { cleanup({ ok: false, error: '页面脚本执行超时' }); return; }
        cleanup({ ok: true, title: r.title || '', html: r.html || '', text: r.text || '', url: pageUrl });
      }).catch((err) => {
        evaluating = false;
        cleanup({ ok: false, error: (err && err.message) || '页面脚本执行失败' });
      });
    };
    try {
      win = new BrowserWindow({
        show: false, width: 1280, height: 900, skipTaskbar: true,
        webPreferences: { 
          javascript: true, images: false, backgroundThrottling: false, sandbox: true,
          partition: EXTRACT_PARTITION, preload: path.join(__dirname, 'preload-extract.js')
        }
      });
    } catch (e) { resolve({ ok: false, error: '无法创建渲染窗口：' + e.message }); return; }
    hardTimer = setTimeout(() => cleanup({ ok: false, error: '打开网页超时' }), 25000);
    try {
      // 页面可能发生脚本跳转（如登录页），每次加载结束都重新计时，最终只取最后一版内容
      win.webContents.on('did-stop-loading', () => {
        if (done) return;
        if (navTimer) clearTimeout(navTimer);
        navTimer = setTimeout(runExtract, 2000);
      });
      win.webContents.on('did-fail-load', (e, code, desc) => {
        if (done) return;
        if (code === -3) return; // -3：被后续跳转中止，忽略
        cleanup({ ok: false, error: desc || ('加载失败 ' + code) });
      });
      const p = win.loadURL(url, { userAgent: UA });
      if (p && typeof p.catch === 'function') p.catch((e) => cleanup({ ok: false, error: e.message }));
    } catch (e) { cleanup({ ok: false, error: e.message }); }
  });
}// 归一化网址：无协议时补 https://，不像网址则返回空串
function normalizeUrl(input) {
  let url = String(input || '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    if (url.includes('.')) url = 'https://' + url;
    else return '';
  }
  return url;
}
// 登录窗口：与摘录共用 persist 会话，登录一次后摘录即可看到登录态内容
let loginWin = null;
function openLoginWindow(input) {
  const target = normalizeUrl(input) || 'https://www.csdn.net';
  if (loginWin && !loginWin.isDestroyed()) {
    loginWin.loadURL(target, { userAgent: UA }).catch(() => {});
    loginWin.show();
    loginWin.focus();
    return { ok: true, url: target };
  }
  loginWin = new BrowserWindow({
    width: 1080, height: 820, title: '登录网站（摘录用）', autoHideMenuBar: true,
    webPreferences: {
      partition: EXTRACT_PARTITION,
      preload: path.join(__dirname, 'preload-extract.js'),
      contextIsolation: true, sandbox: true, javascript: true
    }
  });
  loginWin.loadURL(target, { userAgent: UA }).catch(() => {});
  loginWin.on('closed', () => { loginWin = null; });
  return { ok: true, url: target };
}// 输入网址抓正文，返回 { ok, markdown, title, url, error }
async function extractUrl(input) {
  const url = normalizeUrl(input);
  if (!url) return { ok: false, error: '请输入以 http(s) 开头的有效网址' };
  // 先用隐藏窗口真实渲染（能拿到 JS 动态内容），正文太少再退回纯 HTTP 抓取
  let title = '';
  let body = '';
  let finalUrl = url;
  let textLen = 0;
  const rendered = await renderExtract(url).catch((e) => ({ ok: false, error: e.message }));
  if (rendered.ok) {
    title = rendered.title || '';
    body = rendered.html || '';
    finalUrl = rendered.url || url;
    textLen = (rendered.text || '').trim().length;
  }
  if (textLen < 200) {
    let page = null;
    try { page = await httpGet(url, 0); } catch (e) {
      if (!rendered.ok) return { ok: false, error: '抓取失败：' + e.message };
    }
    if (page && page.html) {
      const html = page.html;
      finalUrl = page.url || finalUrl;
      title = title || String((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ').trim();
      body = html;
      const art = body.match(/<article[\s\S]*?<\/article>/i) || body.match(/<main[\s\S]*?<\/main>/i);
      if (art) body = art[0];
    }
  }
  if (!body) return { ok: false, error: '这个页面没有提取到正文（可能需要登录才能查看）' };
  body = body.replace(/<(script|style|noscript|svg|iframe|nav|header|footer|aside|form|button|select|input|textarea)[^>]*>[\s\S]*?<\/\1>/gi, '');
  body = body.replace(/<title[^>]*>[\s\S]*?<\/title>/i, '');
  let md = '';
  try { md = makeConverter().turndown(body).trim(); } catch (e) { md = ''; }
  // 去掉与标题重复的开头标题行（隐藏窗口抽取时常见）
  if (title) {
    const lines = md.split('\n');
    const norm = (s) => String(s || '').replace(/^#+\s*/, '').replace(/\s+/g, '').trim();
    while (lines.length && (!lines[0].trim() || norm(lines[0]) === norm(title))) lines.shift();
    md = lines.join('\n').trim();
  }
  // 把图片/链接的相对地址补成绝对地址，避免文档里显示不出来
  try {
    const origin = new URL(finalUrl).origin;
    md = md.replace(/\]\((\/\/[^)\s]+)\)/g, (m, p) => '](https:' + p + ')');
    md = md.replace(/\]\((\/(?!\/)[^)\s]+)\)/g, (m, p) => '](' + origin + p + ')');
    md = md.replace(/\]\((\.\.?\/[^)\s]+)\)/g, (m, p) => { try { return '](' + new URL(p, finalUrl).href + ')'; } catch (err) { return m; } });
  } catch (e) { /* 忽略 */ }
  const lowText = String(rendered.text || md).replace(/\s+/g, '');
  if (/安全验证|SecurityVerification|人机验证|访问过于频繁|滑动验证/.test(lowText)) {
    return { ok: false, error: '目标站点要求安全验证（反爬）。可到设置里「摘录：需登录的网站」登录一次再试，或稍后重试' };
  }
  if (md.length < 200) {
    if (/登录后|登录解锁|开通会员|付费阅读|解锁全文|查看全文/.test(md)) {
      return { ok: false, error: '该页面正文需要登录/付费才能查看，无法摘录（可到设置里「摘录：需登录的网站」登录一次再试）' };
    }
    return { ok: false, error: '这个页面没有提取到正文（可能需要登录，或该页由脚本动态生成）' };
  }
  if (/登录后|登录解锁|开通会员|付费阅读|解锁全文/.test(md) && md.length < 1500) {
    md += '\n\n> 提示：该站正文可能需要登录后才能查看完整内容，以上为可公开访问的部分。\n';
  }
  if (md.length > 12000) {
    let cut = md.lastIndexOf('\n\n', 12000);
    if (cut < 6000) cut = 12000;
    md = md.slice(0, cut) + '\n\n（正文过长，已截断）';
  }
  const now = new Date().toLocaleString('zh-CN', { hour12: false });
  const head = '## 🔗 ' + (title || finalUrl) + '\n\n> 摘录于 ' + now + '\n\n'; // 新闻摘要不带来源链接（用户要求），只留摘录时间
  return { ok: true, markdown: head + md + '\n', title, url: finalUrl };
}
// ---- 长截图：打开网址 → 自动下滚到底 → 整页截图落盘 ----
const LS_VIEW_H = 900;  // 截图窗口高度 = 每条截屏高度（Chromium 大窗口纹理不可靠，保持小节）
const LS_MAX_STEPS = 45; // 自动下滚最大步数（每步带超时，总时长有上界）
const LS_DELAY_MS = 30000; // 窗口打开后先等 30 秒让页面完全加载，再自动下滚（用户要求）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // 长截图流程里多次等待用的小工具
// 注入页面脚本并带超时：个别站点 JS 繁忙会让 executeJavaScript 一直不返回，必须有上界
async function evalJs(win, expr, timeoutMs) {
  return await Promise.race([
    win.webContents.executeJavaScript(expr),
    sleep(timeoutMs || 2500).then(() => undefined) // 超时按 undefined 处理，流程继续
  ]).catch(() => undefined);
}
// 从一段文本里提取第一个 http(s) 网址（没有网址则返回空串）
function urlFromText(text) {
  const m = String(text || '').match(/https?:\/\/[^\s"'<>，。；）】]+/i);
  if (!m) return '';
  return m[0].replace(/[.,;)]+$/, ''); // 去掉末尾误粘上的标点
}
// 按整页高度计算截屏条：每条一个标准视口高度（LS_VIEW_H），末条取余高
function longShotSegments(totalH) {
  const segs = [];
  for (let top = 0; top < totalH; top += LS_VIEW_H) segs.push({ top, height: Math.min(LS_VIEW_H, totalH - top) });
  return segs;
}
// 把多段截图像素纵向拼成一张整图（nativeImage getBitmap/createFromBitmap，零依赖）
function stitchSegments(imgs) {
  if (!imgs || !imgs.length) return null;
  const w = imgs[0].getSize().width;
  let totalH = 0;
  for (const im of imgs) totalH += im.getSize().height;
  const buf = Buffer.alloc(w * totalH * 4); // RGBA 整图缓冲
  let off = 0;
  for (const im of imgs) {
    const bmp = im.getBitmap(); // 原生 RGBA 位图
    const { width, height } = im.getSize();
    for (let y = 0; y < height; y++) bmp.copy(buf, off + y * w * 4, y * width * 4, (y + 1) * width * 4); // 逐行拷入
    off += height * w * 4;
  }
  return nativeImage.createFromBitmap(buf, { width: w, height: totalH });
}
// 页面内脚本：向下滚动约一屏（顺路触发懒加载），并报告当前页面高度与是否已到底
const LS_SCROLL = `(function () {
  try {
    var doc = document.documentElement;
    var max = doc.scrollHeight - window.innerHeight;
    var y = window.scrollY || doc.scrollTop || 0;
    if (max > y) window.scrollBy(0, Math.max(300, window.innerHeight * 0.9));
    return { h: doc.scrollHeight, atBottom: max - y <= 1 };
  } catch (e) { return { h: 0, atBottom: false }; }
})()`;
// 打开网页 → 等页面完全加载（30 秒倒计时，窗口可见）→ 自动下滚到底 → 整页截图拼接：完成回调收到 { ok, files:[绝对路径], error }
async function startLongShot(url, onDone, waitMs) {
  let win = null, finished = false;
  const wait = waitMs == null ? LS_DELAY_MS : Math.max(0, Number(waitMs) || 0); // 等待时长（可传参覆盖，供离线自检用）
  // 统一收尾：先 resolve，再延迟销毁窗口（避免页面仍在跳转时同步 destroy 卡死）
  const finish = (v) => {
    if (finished) return;
    finished = true;
    const w = win; win = null;
    setTimeout(() => { try { if (w && !w.isDestroyed()) w.destroy(); } catch (e) { /* 忽略 */ } }, 250);
    onDone(v);
  };
  const hardTimer = setTimeout(() => finish({ ok: false, error: '长截图超时（页面加载过慢或无限滚动）' }), wait + 120000); // 总时限兜底 = 等待时长 + 120s 采集（每步注入已带超时，这里只防意外）
  try {
    win = new BrowserWindow({
      width: 1280, height: LS_VIEW_H, show: true, title: '长截图：正在打开网页…', // 立即显示窗口，让用户看到网址真的在打开
      webPreferences: { partition: EXTRACT_PARTITION, backgroundThrottling: false, sandbox: true } // 复用摘录取的登录会话，需登录的站也能截
    });
  } catch (e) { clearTimeout(hardTimer); finish({ ok: false, error: '无法创建截图窗口：' + e.message }); return; }
  win.webContents.setWindowOpenHandler(({ url: u }) => { // 页内新窗口外链交给系统浏览器，不留游离窗口
    if (/^https?:/i.test(u)) shell.openExternal(u);
    return { action: 'deny' };
  });
  win.webContents.on('did-fail-load', (e, code, desc) => {
    if (finished || code === -3) return; // -3：被后续跳转中止，忽略
    clearTimeout(hardTimer); finish({ ok: false, error: desc || ('加载失败 ' + code) });
  });
  win.webContents.on('before-input-event', (e, input) => { // Esc 取消：不想等随时停
    if (input.key === 'Escape' && !finished) { clearTimeout(hardTimer); finish({ ok: false, error: '已取消' }); }
  });
  try {
    await Promise.race([
      win.loadURL(url, { userAgent: UA }), // 正常加载完成即继续
      sleep(20000) // 兜底：个别站点 iframe 不断重连导致 loadURL 永不返回，20 秒后按已渲染部分继续
    ]);
  } catch (err) { clearTimeout(hardTimer); finish({ ok: false, error: '打开网页失败：' + err.message }); return; }
  if (finished || !win) return; // did-fail-load 已收尾时不再继续
  try { win.focus(); } catch (e) { /* 忽略 */ }
  // 窗口已打开并加载网址：先等页面完全加载（默认 30 秒），期间标题显示倒计时、Esc 可取消
  const waitStart = Date.now();
  while (!finished && win && Date.now() - waitStart < wait) {
    const left = Math.max(0, Math.ceil((wait - (Date.now() - waitStart)) / 1000)); // 剩余秒数
    const mm = Math.floor(left / 60), ss = String(left % 60).padStart(2, '0'); // 分:秒
    try { win.setTitle('长截图：等待页面完全加载 ' + mm + ':' + ss + ' 后自动下滚（Esc 取消）'); } catch (e) { /* 忽略 */ }
    await sleep(500);
  }
  if (finished || !win) return; // 等待期间被取消/超时则收尾
  try { win.setTitle('长截图：正在自动下滚…'); } catch (e) { /* 忽略 */ }
  await sleep(800); // 首屏图片先加载完
  // 自动下滚：逐屏向下滚触发懒加载，直到页面高度不再增长且已到底（懒加载收尾完成）
  const scrollToBottom = async () => {
    let lastH = 0, stable = 0, zeroSteps = 0;
    for (let i = 0; i < LS_MAX_STEPS && !finished && win; i++) {
      await evalJs(win, LS_SCROLL) || {}; // 单步注入带超时，挂起的页面不会拖死整个流程
      await sleep(450);
      const h = Number(await evalJs(win, 'document.documentElement.scrollHeight')) || 0;
      if (!h) zeroSteps++; else zeroSteps = 0; // 连续多步量不到高度：页面脚本无响应，提前失败好过干等总超时
      if (zeroSteps >= 8) return -1;
      stable = Math.abs(h - lastH) < 1 ? stable + 1 : 0; // 高度连续两次不变视为稳定
      lastH = h;
      const atBottom = Boolean(await evalJs(win, '(document.documentElement.scrollHeight - window.innerHeight) - (window.scrollY || document.documentElement.scrollTop) <= 1'));
      if (atBottom && stable >= 2) return h;
    }
    return lastH;
  };
  let lastH = await scrollToBottom();
  if (lastH < 0) { clearTimeout(hardTimer); finish({ ok: false, error: '页面脚本无响应（长截图中断）' }); return; }
  // 收尾复核：字体/图片晚到会让布局在「到底」之后才继续长，等 1.2 秒再量，明显变长就重滚（最多 2 轮）
  for (let round = 0; round < 2 && !finished && win; round++) {
    await sleep(1200);
    const h2 = Number(await evalJs(win, 'document.documentElement.scrollHeight')) || 0;
    if (h2 <= lastH + 20) break; // 高度基本没变，说明真的到底了
    lastH = await scrollToBottom();
  }
  await evalJs(win, 'window.scrollTo(0, 0)'); // 回到顶部准备整页捕获
  await sleep(300);
  if (finished || !win) return; // 滚动途中被取消/超时则不再捕获
  const totalH = Math.max(LS_VIEW_H, lastH); // 直接用滚动过程中最后一次成功测得的高度，避免再注入一次被繁忙页面卡住
  // 逐屏捕获：按视口高度切条，窗口保持小节高度（末条缩短），滚动到条顶 capturePage 一张，最后拼回一张整图。
  // 不把窗口拉成整页高：超过约 8K 高度 Chromium 合成器会抛 UnknownVizError，大窗口截不可靠。
  const imgs = [];
  for (const seg of longShotSegments(totalH)) {
    if (finished || !win) return; // 条间被取消则收尾（已截的条不写盘）
    win.setBounds({ width: 1280, height: seg.height });
    await evalJs(win, 'window.scrollTo(0,' + seg.top + ')');
    await sleep(300); // 等重排与图片落位
    let img = null;
    try { img = await Promise.race([win.webContents.capturePage(), sleep(8000).then(() => null)]); } // 捕获带超时
    catch (e) { clearTimeout(hardTimer); finish({ ok: false, error: '截图失败（页面高度 ' + totalH + 'px）：' + e.message }); return; }
    if (!img || img.isEmpty()) { clearTimeout(hardTimer); finish({ ok: false, error: '截图失败（页面高度 ' + totalH + 'px）' }); return; }
    imgs.push(img);
  }
  clearTimeout(hardTimer);
  // 拼接成一张整图；拼接意外失败时退回逐条落盘，保证不丢内容
  let files = [];
  try {
    const stitched = stitchSegments(imgs);
    if (stitched && !stitched.isEmpty()) {
      const absPath = store.newAssetPath('长图', 'png');
      fs.writeFileSync(absPath, stitched.toPNG());
      files = [absPath];
    }
  } catch (e) { /* 拼接失败走兜底 */ }
  if (!files.length) {
    try { files = imgs.map((im) => { const p = store.newAssetPath('长图', 'png'); fs.writeFileSync(p, im.toPNG()); return p; }); }
    catch (e) { finish({ ok: false, files: [], error: '长图保存失败：' + e.message }); return; }
  }
  finish({ ok: true, files, error: '' });
}
module.exports = { startOverlay, saveShot, grabPrimary, startRecord, stop, isRecording, clipNow, extractUrl, openLoginWindow, startLongShot, urlFromText, longShotSegments };