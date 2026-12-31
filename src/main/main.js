// main.js —— 主进程入口：窗口/托盘/全局快捷键/IPC 路由/捕获内容编排
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, dialog, nativeImage, screen, shell, clipboard } = require('electron');
const store = require('./db');        // 数据层：设置 + 笔记本文件管理
const capture = require('./capture'); // 捕获层：截图/录屏/剪藏
const ocr = require('./ocr');
const ai = require('./ai');
const sync = require('./sync'); // 局域网同步服务（电脑端作服务端）
const QRCode = require('qrcode'); // 配对二维码生成

let mainWindow = null, tray = null;
let syncServer = null; // 局域网同步服务实例（开启时才创建）
const ICON_PATH = path.join(__dirname, '..', '..', 'assets', 'icon.ico');
let currentFile = '', quitting = false;
const shortcutStatus = {};
let floatbarWin = null;
function readVersion() {
  try { return fs.readFileSync(path.join(__dirname, '..', '..', 'VERSION'), 'utf-8').trim() || app.getVersion(); }
  catch (e) { return app.getVersion(); }
}
const FB = { w: 190, h: 80, handle: 4 };
let fbEdge = 'bottom', fbAlong = 0, fbShown = false, fbAnimating = false;
let fbAnimTimer = null, fbSnapTimer = null, fbPollTimer = null;
let fbDragging = false, fbDragTimer = null, fbDragOff = { x: 0, y: 0 };

function fbPoll() {
  if (!floatbarWin || !floatbarWin.isVisible() || fbAnimating || fbDragging) return;
  const c = screen.getCursorScreenPoint();
  const r = fbBounds(fbEdge, fbAlong, true);
  const inside = c.x >= r.x && c.x < r.x + FB.w && c.y >= r.y && c.y < r.y + FB.h;
  if (inside && !fbShown) fbShow();
  else if (!inside && fbShown) fbHide();
}
function fbBounds(edge, along, shown) {
  const wa = screen.getPrimaryDisplay().workArea;
  if (edge === 'top') return { x: along, y: shown ? wa.y : wa.y + FB.handle - FB.h };
  if (edge === 'left') return { x: shown ? wa.x : wa.x + FB.handle - FB.w, y: along };
  if (edge === 'right') return { x: shown ? wa.x + wa.width - FB.w : wa.x + wa.width - FB.handle, y: along };
  return { x: along, y: shown ? wa.y + wa.height - FB.h : wa.y + wa.height - FB.handle };
}
function fbClampAlong(edge, v) {
  const wa = screen.getPrimaryDisplay().workArea;
  if (edge === 'top' || edge === 'bottom') return Math.max(wa.x, Math.min(v, wa.x + wa.width - FB.w));
  return Math.max(wa.y, Math.min(v, wa.y + wa.height - FB.h));
}
function fbNearestEdge(cx, cy) {
  const wa = screen.getPrimaryDisplay().workArea;
  const d = { top: cy - wa.y, bottom: wa.y + wa.height - cy, left: cx - wa.x, right: wa.x + wa.width - cx };
  return Object.keys(d).reduce((a, b) => (d[a] <= d[b] ? a : b));
}
function fbAnimateTo(x, y) {
  if (fbAnimTimer) clearInterval(fbAnimTimer);
  clearTimeout(fbSnapTimer);
  fbAnimating = true;
  const cur = floatbarWin.getBounds();
  let i = 0;
  fbAnimTimer = setInterval(() => {
    i++;
    const t = i / 8;
    floatbarWin.setBounds({ x: Math.round(cur.x + (x - cur.x) * t), y: Math.round(cur.y + (y - cur.y) * t), width: FB.w, height: FB.h });
    if (i >= 8) { clearInterval(fbAnimTimer); fbAnimTimer = null; setTimeout(() => { fbAnimating = false; }, 80); }
  }, 15);
}
function fbShow() { if (!floatbarWin || fbShown) return; fbShown = true; const b = fbBounds(fbEdge, fbAlong, true); fbAnimateTo(b.x, b.y); }
function fbHide() { if (!floatbarWin || !fbShown) return; fbShown = false; const b = fbBounds(fbEdge, fbAlong, false); fbAnimateTo(b.x, b.y); }
function fbSnap() {
  const b = floatbarWin.getBounds();
  fbEdge = fbNearestEdge(b.x + b.width / 2, b.y + b.height / 2);
  fbAlong = fbClampAlong(fbEdge, (fbEdge === 'top' || fbEdge === 'bottom') ? b.x : b.y);
  fbShown = false;
  const t = fbBounds(fbEdge, fbAlong, false);
  fbAnimateTo(t.x, t.y);
}
function ensureFloatbar() {
  if (floatbarWin) return floatbarWin;
  const wa = screen.getPrimaryDisplay();
  fbEdge = 'bottom';
  fbAlong = wa.x + wa.width - FB.w - 6;
  const b = fbBounds(fbEdge, fbAlong, false);
  floatbarWin = new BrowserWindow({
    width: FB.w, height: FB.h, x: b.x, y: b.y, frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, transparent: true, show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  floatbarWin.loadFile(path.join(__dirname, '..', 'renderer', 'floatbar.html'));
  floatbarWin.setAlwaysOnTop(true, 'screen-saver');
  floatbarWin.on('closed', () => { floatbarWin = null; });
  floatbarWin.on('move', () => {
    if (fbAnimating || fbDragging) return;
    clearTimeout(fbSnapTimer);
    fbSnapTimer = setTimeout(() => { if (fbShown && floatbarWin) fbSnap(); }, 160);
  });
  return floatbarWin;
}
function showFloatbar() {
  const w = ensureFloatbar();
  fbShown = false;
  const b = fbBounds(fbEdge, fbAlong, false);
  w.setBounds({ x: b.x, y: b.y, width: FB.w, height: FB.h });
  w.show();
  if (fbPollTimer) clearInterval(fbPollTimer);
  fbPollTimer = setInterval(fbPoll, 120);
}
function hideFloatbar() {
  if (floatbarWin) floatbarWin.hide();
  fbShown = false;
  if (fbPollTimer) { clearInterval(fbPollTimer); fbPollTimer = null; }
}
function showMain() { if (!mainWindow) return; mainWindow.show(); mainWindow.focus(); hideFloatbar(); }
function toast(msg, kind) { if (mainWindow) mainWindow.webContents.send('toast', { msg, kind: kind || 'info' }); }

function assetRelTo(assetAbs, fileRel) {
  const fileDir = path.dirname(store.abs(fileRel));
  return path.relative(fileDir, assetAbs).split(path.sep).join('/');
}
function insertToNotebook(md, fileRelOverride) {
  let fileRel = fileRelOverride || currentFile || store.ensureInbox();
  if (fileRel === '') fileRel = store.ensureInbox();
  if (mainWindow) {
    mainWindow.webContents.send('insert-md', { fileRel, md });
    showMain();
    return;
  }
  try {
    const content = store.readFile(fileRel);
    store.writeFile(fileRel, content + '\n' + md + '\n');
    toast('已保存到 ' + fileRel + '（主窗口未打开，直接写盘）');
  } catch (e) {
    toast('插入失败：' + e.message, 'error');
  }
}
function captureTarget(form) {
  const switched = store.ensureBrowseIsNotebook();
  if (switched && mainWindow) mainWindow.webContents.send('browse:changed', store.roots());
  const inExternal = store.roots().isExternal;
  if (!inExternal && currentFile) return { fileRel: currentFile, form };
  const fileRel = store.ensureInbox();
  return { fileRel, form };
}
function insertAsset(assetAbs, kind, alt) {
  const form = kind === 'image' ? '图片' : '视频';
  const { fileRel } = captureTarget(form);
  const relTo = assetRelTo(assetAbs, fileRel);
  const md = kind === 'image' ? ('![' + (alt || '截图') + '](' + relTo + ')\n') : ('<video controls src="' + relTo + '"></video>\n'); // alt 支持自定义，长截图标记为「长图」
  insertToNotebook(md, fileRel);
}
function hideOwnWindows() {
  if (mainWindow && mainWindow.isVisible()) mainWindow.hide();
  hideFloatbar();
}
function waitHidden() { return new Promise((r) => setTimeout(r, 180)); }

async function doShot() {
  hideOwnWindows();
  await waitHidden();
  try {
    await capture.startOverlay('shot', (rect, session) => {
      if (!rect) { showMain(); return; }
      try {
        const saved = capture.saveShot(rect, session);
        insertAsset(saved.absPath, 'image');
        toast('截图已插入笔记');
      } catch (e) { toast('截图保存失败：' + e.message, 'error'); showMain(); }
    });
  } catch (e) { toast('截图失败：' + e.message, 'error'); showMain(); }
}
async function doRecord() {
  if (capture.isRecording()) { capture.stop(); toast('正在保存录屏…'); return; }
  hideOwnWindows();
  await waitHidden();
  try {
    await capture.startOverlay('record', (rect, session) => {
      if (!rect) { showMain(); return; }
      capture.startRecord(rect, session, (result) => {
        if (result.error) { toast(result.error, 'error'); showMain(); return; }
        insertAsset(result.absPath, 'video');
        toast('录屏已插入笔记');
      });
    });
  } catch (e) { toast('录屏失败：' + e.message, 'error'); showMain(); }
}
// 摘录：唤出主窗口并弹出网址输入框，由渲染层抓取网页正文插入当前文档
function doExtract() {
  showMain();
  if (mainWindow) mainWindow.webContents.send('open-extract');
}
// 长截图：剪贴板里有网址就直接开滚，没有则唤出主窗口弹窗输入网址
async function doLongShot() {
  const url = capture.urlFromText(clipboard.readText() || '');
  if (url) { launchLongShot(url); return; } // 剪贴板带网址：立即打开网页（窗口内延时 30 秒再下滚）
  showMain();
  if (mainWindow) mainWindow.webContents.send('open-longshot', (clipboard.readText() || '').trim());
}
// 立即打开长截图窗口并加载网址：窗口先真实打开，等页面完全加载 30 秒后再自动下滚截图
function launchLongShot(url) {
  hideOwnWindows(); // 隐藏自身窗口，让截图窗口清晰可见
  toast('已打开网址：等待 30 秒让页面完全加载后自动下滚截图…');
  capture.startLongShot(url, onLongShotDone);
}
// 长截图完成：把整页图（超长页面为多段）插入当前文档
function onLongShotDone(res) {
  showMain();
  if (!res || res.error || !(res.files || []).length) { toast((res && res.error) || '长截图失败', 'error'); return; }
  for (const abs of res.files) insertAsset(abs, 'image', '长图');
  toast('长截图已插入笔记（整页一张图' + (res.files.length > 1 ? '，超长页面已分段拼接' : '') + '）');
}
function toggleShow() {
  if (!mainWindow) return;
  if (mainWindow.isVisible()) mainWindow.hide();
  else showMain();
}
function registerShortcuts() {
  globalShortcut.unregisterAll();
  const s = store.load().shortcuts;
  const actions = { shot: doShot, record: doRecord, clip: doExtract, longshot: doLongShot, show: toggleShow }; // longshot：长截图（网页整页）
  const failed = [];
  for (const key of Object.keys(actions)) {
    const accel = s[key];
    if (!accel) { shortcutStatus[key] = { accel: '', ok: true, disabled: true }; continue; }
    let ok = false;
    try { ok = globalShortcut.register(accel, actions[key]); } catch (e) { ok = false; }
    shortcutStatus[key] = { accel, ok };
    if (!ok) failed.push(key + '(' + accel + ')');
  }
  if (failed.length) toast('以下快捷键注册失败（可能被占用）：' + failed.join('、'), 'error');
}
function canRegister(accel) {
  try { if (!globalShortcut.register(accel, () => { })) return false; globalShortcut.unregister(accel); return true; }
  catch (e) { return false; }
}
function autoFixShortcuts() {
  const s = store.load();
  const fixes = {};
  for (const key of Object.keys(shortcutStatus)) {
    const st = shortcutStatus[key];
    if (!st || st.ok || st.disabled) continue;
    const letter = String(st.accel || '').slice(-1).toUpperCase();
    const candidates = ['Ctrl+Alt+' + letter, 'Alt+Shift+' + letter, 'Ctrl+Alt+Shift+' + letter];
    for (const c of candidates) if (canRegister(c)) { s.shortcuts[key] = c; fixes[key] = c; break; }
  }
  if (Object.keys(fixes).length) { store.save(s); registerShortcuts(); }
  return { fixes, status: shortcutStatus };
}
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 600, frame: false, title: '', icon: ICON_PATH, show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('console-message', (e, level, message) => console.log('[渲染层]', message));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', (e) => { if (!quitting) { e.preventDefault(); mainWindow.hide(); } });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.on('minimize', () => { if (store.load().floatbar !== false) showFloatbar(); });
  mainWindow.on('restore', () => hideFloatbar());
  mainWindow.on('maximize', () => mainWindow.webContents.send('win:state', { maximized: true }));
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('win:state', { maximized: false }));
}
function createTray() {
  const img = fs.existsSync(ICON_PATH) ? nativeImage.createFromPath(ICON_PATH) : nativeImage.createEmpty();
  tray = new Tray(img);
  tray.setToolTip('SnapMD —— Markdown 笔记本');
  const menu = Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => showMain() },
    { type: 'separator' },
    { label: '截图', click: doShot },
    { label: '录制屏幕', click: doRecord },
    { label: '摘录网页', click: doExtract },
    { label: '长截图（网页整页）', click: doLongShot },
    { type: 'separator' },
    { label: '设置', click: () => { showMain(); mainWindow.webContents.send('open-settings'); } },
    { label: '退出', click: () => { quitting = true; app.quit(); } }
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => showMain());
}
function rememberFolder(dir) {
  const s = store.load();
  const norm = path.resolve(dir);
  const list = (s.recentFolders || []).filter((p) => path.resolve(p).toLowerCase() !== norm.toLowerCase());
  s.recentFolders = [norm, ...list].slice(0, 10);
  store.save(s);
}
// 一次性迁移：把以前直接放在根目录的「手机来源文件」移进「手机端/」镜像目录
function migrateToMirror() {
  const flag = path.join(app.getPath('userData'), 'sync-layout-v2.json');
  if (fs.existsSync(flag)) return;
  try {
    const root = store.resolveNotebookDir(store.load());
    const originFile = path.join(app.getPath('userData'), 'phone-origin.json');
    let origins = {};
    try { origins = JSON.parse(fs.readFileSync(originFile, 'utf8')) || {}; } catch (e) { origins = {}; }
    const next = {};
    for (const rel of Object.keys(origins)) {
      if (!rel) continue;
      if (rel.startsWith('手机端/')) { next[rel] = origins[rel]; continue; }
      const srcAbs = path.join(root, rel);
      const dstRel = '手机端/' + rel;
      const dstAbs = path.join(root, dstRel);
      try {
        if (fs.existsSync(dstAbs)) { next[dstRel] = origins[rel]; continue; } // 目标已有则保留
        if (fs.existsSync(srcAbs)) {
          fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
          fs.renameSync(srcAbs, dstAbs);
        }
        next[dstRel] = origins[rel];
      } catch (e) {
        next[rel] = origins[rel]; // 移动失败则保留原记录
      }
    }
    fs.writeFileSync(originFile, JSON.stringify(next), 'utf8');
    fs.writeFileSync(flag, JSON.stringify({ done: Date.now() }), 'utf8');
  } catch (e) { /* 迁移失败不阻塞启动 */ }
}

// 手机端写入/删除后，通知渲染层刷新文件树（250ms 合并多次改动）
let treeChangedTimer = null;
function notifyTreeChanged() {
  if (treeChangedTimer) clearTimeout(treeChangedTimer);
  treeChangedTimer = setTimeout(() => {
    treeChangedTimer = null;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tree:changed');
  }, 250);
}

// 按当前设置重建同步服务：关闭时销毁，开启时用最新目录/端口/配对码重启
function applySync() {
  if (syncServer) { syncServer.stop(); syncServer = null; }
  const cfg = store.load().sync || {};
  if (!cfg.enabled) return;
  syncServer = sync.createServer({
    root: store.resolveNotebookDir(store.load()),
    port: Number(cfg.port) || sync.DEFAULT_PORT,
    token: cfg.token || '',
    version: readVersion(),
    originFile: path.join(app.getPath('userData'), 'phone-origin.json'),
    deletedFile: path.join(app.getPath('userData'), 'phone-deleted.json'), // 删除墓碑：阻止手机旧副本回传
    phoneAutoFile: path.join(app.getPath('userData'), 'phone-auto.json'), // 手机端上报的自动同步开关
    auto: cfg.auto !== false, // 是否允许手机端自动同步（两边都开启才自动跑）
    onChanged: notifyTreeChanged, // 手机端改动后刷新桌面端文件树
    onDelete: (rel) => store.trash(rel) // 手机端发起删除时走系统回收站
  });
  syncServer.start().catch(() => { });
}
function syncStatus() {
  const cfg = store.load().sync || {};
  const live = syncServer ? syncServer.status() : { running: false, port: Number(cfg.port) || sync.DEFAULT_PORT, addresses: sync.lanAddresses(), mdns: false, error: '' };
  return Object.assign({ enabled: !!cfg.enabled, config: cfg }, live);
}
// 镜像文件夹写权限：电脑端开启同步自动同步 + 手机端上报自己开启自动同步，两者都满足才可写
function mirrorState() {
  const cfg = store.load().sync || {};
  const own = !!cfg.enabled && cfg.auto !== false; // 电脑端自身
  const pa = syncServer ? syncServer.phoneAuto() : { auto: false, ts: 0 };
  const fresh = Date.now() - (pa.ts || 0) < 24 * 3600 * 1000; // 24 小时内的上报才算数
  const phone = !!pa.auto && fresh;
  return { own, phone, can: own && phone };
}
// 是否位于镜像目录（手机端文件夹）
function isMirrorRel(rel) {
  const s = String(rel || '');
  return s === '手机端' || s.startsWith('手机端/');
}
// 镜像目录写入守卫：未开启双边同步时只读
function assertMirrorWritable(rel) {
  if (!isMirrorRel(rel)) return;
  if (!mirrorState().can) throw new Error('未开启双边同步：「手机端」文件夹为只读，只能查看或复制');
}
function registerIpc() {
  ipcMain.handle('settings:get', () => store.load());
  ipcMain.handle('settings:save', (e, s) => {
    store.save(Object.assign({}, store.load(), s));
    store.init(store.resolveNotebookDir(s));
    registerShortcuts();
    if (s.floatbar === false) hideFloatbar();
    applySync(); // 同步配置可能变了：按需重启服务
    return store.load();
  });
  ipcMain.handle('app:info', () => ({ appRoot: app.getAppPath(), notebookDir: store.resolveNotebookDir(store.load()), version: readVersion() }));
  ipcMain.handle('sync:status', () => syncStatus());
  // 生成配对二维码：内容为手机端可解析的 JSON（地址/端口/配对码）
  ipcMain.handle('sync:pairing', async () => {
    const cfg = store.load().sync || {};
    const st = syncStatus();
    const host = (st.addresses && st.addresses[0]) || '127.0.0.1';
    const port = Number(st.port) || sync.DEFAULT_PORT;
    const text = JSON.stringify({ app: 'SnapMD', host, port, token: cfg.token || '' });
    let qr = '';
    try { qr = await QRCode.toDataURL(text, { margin: 1, width: 320 }); } catch (e) { qr = ''; }
    return { ok: true, text, qr, host, port, token: cfg.token || '', running: st.running };
  });
  ipcMain.handle('sync:apply', () => { applySync(); return syncStatus(); });
  ipcMain.handle('sync:mirrorState', () => mirrorState()); // 镜像文件夹是否可写
  ipcMain.handle('store:tree', () => store.listTree());
  ipcMain.handle('store:conflictCount', () => store.collectConflicts().length); // 冲突副本数量
  ipcMain.handle('store:cleanConflicts', async () => { // 冲突副本移入系统回收站
    const n = await store.cleanConflicts();
    return n;
  });
  ipcMain.handle('browse:roots', () => store.roots());
  ipcMain.handle('browse:openFolder', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    try { store.setBrowse(r.filePaths[0]); rememberFolder(r.filePaths[0]); currentFile = ''; return { ok: true, roots: store.roots(), tree: store.listTree() }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('browse:recent', () => (store.load().recentFolders || []).filter((p) => fs.existsSync(p) && fs.statSync(p).isDirectory()));
  ipcMain.handle('browse:openRecent', (e, dir) => {
    try { store.setBrowse(dir); rememberFolder(dir); currentFile = ''; return { ok: true, roots: store.roots(), tree: store.listTree() }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('browse:reset', () => { store.resetBrowse(); currentFile = ''; return { ok: true, roots: store.roots(), tree: store.listTree() }; });
  ipcMain.handle('store:read', (e, rel) => store.readFile(rel));
  ipcMain.handle('store:absPath', (e, rel) => { try { return store.abs(rel || ''); } catch (err) { return ''; } });
  ipcMain.handle('store:write', (e, rel, content) => { assertMirrorWritable(rel); return store.writeFile(rel, content); });
  ipcMain.handle('store:createFile', (e, dir, name) => { assertMirrorWritable(dir); return store.createFile(dir, name); });
  ipcMain.handle('store:createFolder', (e, dir, name) => { assertMirrorWritable(dir); return store.createFolder(dir, name); });
  ipcMain.handle('store:rename', async (e, rel, name) => { // 改名后旧路径记墓碑（镜像里改名会同步成「删除旧名 + 新增新名」）
    assertMirrorWritable(rel);
    const newRel = await store.rename(rel, name);
    if (syncServer) syncServer.recordDeleted(rel);
    return newRel;
  });
  ipcMain.handle('store:inNotebook', (e, rel) => store.inNotebook(rel));
  ipcMain.handle('shell:showItem', async (e, absPath) => { try { shell.showItemInFolder(absPath); return { ok: true }; } catch (err) { return { ok: false, error: err.message }; } });
  ipcMain.handle('store:trash', async (e, rel) => { // 删除并记墓碑
    assertMirrorWritable(rel);
    const r = await store.trash(rel);
    if (syncServer) syncServer.recordDeleted(rel); // 让手机端下次同步清理掉旧副本
    return r;
  });
  ipcMain.handle('store:move', async (e, src, destDir) => { // 移动后原路径记墓碑
    assertMirrorWritable(src);
    assertMirrorWritable(destDir);
    const newRel = await store.move(src, destDir);
    // 移动的是当前打开的文件（或其所在文件夹）时，主进程记的当前文件同步改到新路径，
    // 否则后续捕获/写入仍落旧路径，把已移走的文件「复制」回原目录
    if (currentFile === src || currentFile.startsWith(src + '/')) currentFile = newRel + currentFile.slice(src.length);
    if (syncServer) syncServer.recordDeleted(src);
    return newRel;
  });
  ipcMain.on('app:setCurrentFile', (e, rel) => { currentFile = rel || ''; });
  ipcMain.handle('clipboard:read-text', () => ({ text: clipboard.readText() }));
  // 系统剪贴板写入：Electron 渲染层 navigator.clipboard.writeText 在 file:// 下不稳，统一由主进程写系统剪贴板
  ipcMain.handle('clipboard:write-text', (e, text) => { clipboard.writeText(String(text || '')); return { ok: true }; });
  ipcMain.handle('dialog:pickDir', async () => { const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
  ipcMain.handle('shortcuts:status', () => shortcutStatus);
  ipcMain.handle('shortcuts:autofix', () => autoFixShortcuts());
  ipcMain.handle('web:extract', async (e, url) => capture.extractUrl(url));
  ipcMain.handle('web:longshot', async (e, url) => { // 长截图：弹窗输网址确认后立即打开网页，窗口内延时 30 秒再下滚
    launchLongShot(url);
    return { ok: true };
  });
  ipcMain.handle('sync:phoneFiles', () => (syncServer ? syncServer.origins() : []));
  ipcMain.handle('web:login', (e, url) => capture.openLoginWindow(url));
  ipcMain.handle('ocr:image', async (e, rel) => {
    try { if (/^(https?:|data:)/i.test(rel)) return await ocr.ocrImageUrl(rel); return await ocr.ocrImage(store.abs(rel)); }
    catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('ocr:video', async (e, rel) => { try { return await ocr.ocrVideo(store.abs(rel)); } catch (err) { return { ok: false, error: err.message }; } });
  ipcMain.handle('ocr:transcribe', async (e, rel) => {
    let segments = null;
    try {
      segments = await ocr.extractAudio(store.abs(rel));
      const settingsNow = store.load();
      const parts = [];
      for (const seg of segments) parts.push(await ai.transcribe(settingsNow, seg));
      return { ok: true, text: parts.filter((t) => t && t.trim()).join('\n') };
    } catch (err) { return { ok: false, error: err.message }; }
    finally { if (segments && segments.length) fs.rmSync(path.dirname(segments[0]), { recursive: true, force: true }); }
  });
  ipcMain.handle('ai:translate', async (e, text) => { try { return { ok: true, text: await ai.translate(store.load(), text) }; } catch (err) { return { ok: false, error: err.message }; } });
  ipcMain.handle('ai:listModels', async (e, apiCfg) => { try { return { ok: true, models: await ai.listModels(apiCfg) }; } catch (err) { return { ok: false, error: err.message }; } });
  ipcMain.on('window:hide', () => mainWindow.hide());
  ipcMain.on('win:minimize', () => { if (mainWindow) mainWindow.minimize(); });
  ipcMain.on('win:maximize', () => { if (!mainWindow) return; mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize(); });
  ipcMain.on('win:close', () => { if (mainWindow) mainWindow.close(); });
  ipcMain.on('window:show', () => showMain());
  ipcMain.on('floatbar:drag-start', () => {
    if (!floatbarWin || fbDragging) return;
    const c = screen.getCursorScreenPoint();
    const b = floatbarWin.getBounds();
    fbDragOff = { x: c.x - b.x, y: c.y - b.y };
    fbDragging = true;
    if (fbDragTimer) clearInterval(fbDragTimer);
    fbDragTimer = setInterval(() => {
      const p = screen.getCursorScreenPoint();
      if (floatbarWin) floatbarWin.setBounds({ x: Math.round(p.x - fbDragOff.x), y: Math.round(p.y - fbDragOff.y), width: FB.w, height: FB.h });
    }, 16);
  });
  ipcMain.on('floatbar:drag-end', () => {
    if (!fbDragging) return;
    fbDragging = false;
    if (fbDragTimer) { clearInterval(fbDragTimer); fbDragTimer = null; }
    fbSnap();
  });
  ipcMain.on('action:shot', () => doShot());
  ipcMain.on('action:record', () => doRecord());
  ipcMain.on('action:extract', () => doExtract());
  ipcMain.on('action:longshot', () => doLongShot());
  ipcMain.handle('store:saveAsset', (e, name, buf) => {
    if (store.roots().isExternal) throw new Error('外部文件夹模式下不支持粘贴/上传图片，请先点「返回我的笔记」');
    const ext = String(name).split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
    const absPath = store.newAssetPath('附件', ext);
    fs.writeFileSync(absPath, Buffer.from(buf));
    return store.rel(absPath);
  });
  ipcMain.handle('asset:saveAs', async (e, src, kind, suggested, extHint) => {
    try {
      const isData = /^data:/i.test(src || '');
      const isRemote = /^(https?:)/i.test(src || '');
      let buf;
      if (isData) {
        const m = String(src).match(/^data:[^;]+;base64,(.*)$/s);
        if (!m) return { ok: false, error: '不支持的内联图片格式' };
        buf = Buffer.from(m[1], 'base64');
      } else if (isRemote) {
        let resp;
        try { resp = await fetch(src, { signal: AbortSignal.timeout(30000) }); } catch (err) { return { ok: false, error: '下载失败：' + err.message }; }
        if (!resp.ok) return { ok: false, error: '下载失败 HTTP ' + resp.status };
        buf = Buffer.from(await resp.arrayBuffer());
      } else { buf = fs.readFileSync(store.abs(src)); }
      if (!buf || !buf.length) return { ok: false, error: '媒体内容为空' };
      let ext = String(suggested || '').split('.').pop().toLowerCase();
      if (!ext || ext.length > 8 || !/^[a-z0-9]+$/.test(ext)) ext = '';
      if (!ext && isData) { const mm = String(src).match(/^data:([^;,]+)/); ext = mm ? String(mm[1]).split('/').pop().replace(/[^a-z0-9]/g, '') : ''; }
      if (!ext) ext = extHint || (kind === 'image' ? 'png' : 'mp4');
      const base = String(suggested || '媒体').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_') || '媒体';
      const r = await dialog.showSaveDialog(mainWindow, {
        title: '另存为', defaultPath: base + '.' + ext,
        filters: kind === 'image' ? [{ name: '图片', extensions: [ext, 'png', 'jpg', 'gif', 'webp'] }] : [{ name: '视频', extensions: [ext, 'mp4', 'webm', 'mov', 'mkv'] }]
      });
      if (r.canceled || !r.filePath) return { canceled: true };
      fs.writeFileSync(r.filePath, buf);
      return { ok: true, path: r.filePath };
    } catch (err) { return { ok: false, error: err.message }; }
  });
}

app.whenReady().then(() => {
  // 便携模式：exe 同级存在 portabledata 目录时，把设置与同步状态全部落到该目录，实现 U 盘随插随用
  const portableDir = path.join(path.dirname(app.getPath('exe')), 'portabledata');
  if (fs.existsSync(portableDir) && fs.statSync(portableDir).isDirectory() && typeof app.setPath === 'function') {
    app.setPath('userData', portableDir);
  }
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  if (typeof app.setName === 'function') app.setName('SnapMD');
  if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') app.setAppUserModelId('com.cuillaui.snapmd');
  app.on('second-instance', () => showMain());
  const s = store.load();
  store.init(store.resolveNotebookDir(s));
  migrateToMirror(); // 旧数据归位：手机来源文件移入「手机端/」
  registerIpc();
  applySync();
  createWindow();
  createTray();
  registerShortcuts();
});
app.on('window-all-closed', () => { });
app.on('will-quit', () => { globalShortcut.unregisterAll(); if (syncServer) { syncServer.stop(); syncServer = null; } });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });