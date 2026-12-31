// db.js —— 数据层：设置持久化 + 笔记本文件管理（三个纯数据模块合并，零相互依赖）
const fs = require('fs');
const path = require('path');
const { app, shell } = require('electron');

// ---- 设置 ----
const LEGACY_SHORTCUTS = { shot: 'Ctrl+Shift+A', record: 'Ctrl+Shift+R', clip: 'Ctrl+Shift+C', show: 'Ctrl+Shift+M' };
const DEFAULTS = {
  shortcuts: { shot: 'Ctrl+Alt+1', record: 'Ctrl+Alt+2', clip: 'Ctrl+Alt+3', show: 'Ctrl+Alt+5', longshot: 'Ctrl+Alt+4' }, // 显示/隐藏窗口与长截图默认值对换：+4 长截图、+5 显示/隐藏
  notebookDir: '',
  api: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: '', model: 'qwen-plus', asrModel: 'qwen-audio-3.0-asr-flash', translator: 'api' },
  apiProfiles: [],
  floatbar: true,
  recentFolders: [],
  sync: { enabled: false, auto: true, port: 47821, token: '' }
};
function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
function mergeShortcuts(savedSc) {
  const sc = { ...DEFAULTS.shortcuts, ...(savedSc || {}) };
  for (const k of Object.keys(LEGACY_SHORTCUTS)) if (sc[k] === LEGACY_SHORTCUTS[k]) sc[k] = DEFAULTS.shortcuts[k];
  // 旧默认值迁移：原 show=+4 / longshot=+5，对换成 show=+5 / longshot=+4；用户自定义组合不动
  if (sc.show === 'Ctrl+Alt+4' && sc.longshot === 'Ctrl+Alt+5') { sc.show = 'Ctrl+Alt+5'; sc.longshot = 'Ctrl+Alt+4'; }
  return sc;
}
function load() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsPath(), 'utf-8'));
    return {
      shortcuts: mergeShortcuts(saved.shortcuts),
      notebookDir: saved.notebookDir || DEFAULTS.notebookDir,
      api: { ...DEFAULTS.api, ...(saved.api || {}) },
      apiProfiles: Array.isArray(saved.apiProfiles) ? saved.apiProfiles : [],
      floatbar: saved.floatbar !== false,
      recentFolders: Array.isArray(saved.recentFolders) ? saved.recentFolders.filter((p) => typeof p === 'string' && p) : [],
      sync: Object.assign({ enabled: false, auto: true, port: 47821, token: '' }, saved.sync || {})
    };
  } catch (e) { return JSON.parse(JSON.stringify(DEFAULTS)); }
}
function save(s) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2), 'utf-8');
  return s;
}
function resolveNotebookDir(s) {
  return (s.notebookDir && s.notebookDir.trim()) ? s.notebookDir.trim() : path.join(app.getPath('documents'), 'SnapMD');
}

// ---- 笔记本文件管理 ----
let notebookRoot = '';
let browseRoot = '';
function init(dir) {
  notebookRoot = path.resolve(dir);
  browseRoot = notebookRoot;
  fs.mkdirSync(notebookRoot, { recursive: true });
  fs.mkdirSync(path.join(notebookRoot, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(notebookRoot, '手机端'), { recursive: true }); // 手机端文档镜像目录（同步时自动填充）
  return notebookRoot;
}
function setBrowse(dir) {
  const p = path.resolve(dir);
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new Error('不是有效的文件夹：' + dir);
  browseRoot = p;
  return browseRoot;
}
function resetBrowse() { browseRoot = notebookRoot; return browseRoot; }
function roots() { return { notebook: notebookRoot, browse: browseRoot, isExternal: browseRoot !== notebookRoot }; }
function abs(rel) {
  const p = path.resolve(browseRoot, rel || '');
  if (p !== browseRoot && !p.startsWith(browseRoot + path.sep)) throw new Error('路径越界：' + rel);
  return p;
}
function absNotebook(rel) {
  const p = path.resolve(notebookRoot, rel || '');
  if (p !== notebookRoot && !p.startsWith(notebookRoot + path.sep)) throw new Error('路径越界：' + rel);
  return p;
}
function rel(p) { return path.relative(browseRoot, p).split(path.sep).join('/'); }
function sanitizeName(name) { return String(name).replace(/[\\/:*?"<>|]/g, '_').trim(); }
function listTree(dirRel) {
  const base = dirRel || '';
  const entries = fs.readdirSync(abs(base), { withFileTypes: true });
  const nodes = [];
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    if (!ent.isDirectory() && !ent.name.toLowerCase().endsWith('.md')) continue;
    if (ent.isDirectory() && ent.name === 'assets' && base === '') continue;
    const childRel = base ? base + '/' + ent.name : ent.name;
    nodes.push(ent.isDirectory()
      ? { name: ent.name, rel: childRel, type: 'dir', children: listTree(childRel) }
      : { name: ent.name, rel: childRel, type: 'file' });
  }
  nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh') : a.type === 'dir' ? -1 : 1));
  return nodes;
}
// 冲突副本文件名：xxx.conflict-phone-20261220-101500.md / xxx.conflict-pc-…
function isConflictName(name) { return /\.conflict-(phone|pc)-\d{8}-\d{6}\.[^/]+$/i.test(String(name || '')); }
// 递归收集笔记本内的冲突副本（含手机端镜像目录；跳过隐藏文件与 assets 之外不限制）
function collectConflicts() {
  const out = [];
  const visit = (dirAbs, dirRel) => {
    let entries = [];
    try { entries = fs.readdirSync(dirAbs, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue; // 跳过隐藏项
      const childAbs = path.join(dirAbs, ent.name);
      const childRel = dirRel ? dirRel + '/' + ent.name : ent.name;
      if (ent.isDirectory()) { visit(childAbs, childRel); continue; }
      if (isConflictName(ent.name)) out.push(childRel);
    }
  };
  visit(notebookRoot, '');
  return out;
}
// 清理冲突副本：逐个移入系统回收站，返回实际清理数量（不记同步墓碑，只清本机）
async function cleanConflicts() {
  const list = collectConflicts();
  let done = 0;
  for (const r of list) {
    try { await shell.trashItem(absNotebook(r)); done++; } catch (e) { /* 单个失败跳过 */ }
  }
  return done;
}

function readFile(fileRel) { return fs.readFileSync(abs(fileRel), 'utf-8'); }function writeFile(fileRel, content) {
  const p = abs(fileRel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, 'utf-8');
  return true;
}
function createFile(dirRel, name) {
  const clean = sanitizeName(name) || '未命名';
  let fileRel = (dirRel ? dirRel + '/' : '') + clean + '.md';
  let i = 1;
  while (fs.existsSync(abs(fileRel))) fileRel = (dirRel ? dirRel + '/' : '') + clean + '-' + i + '.md', i++;
  fs.writeFileSync(abs(fileRel), '# ' + clean + '\n\n', 'utf-8');
  return fileRel;
}
function createFolder(dirRel, name) {
  const clean = sanitizeName(name) || '新建文件夹';
  let folderRel = (dirRel ? dirRel + '/' : '') + clean;
  let i = 1;
  while (fs.existsSync(abs(folderRel))) folderRel = (dirRel ? dirRel + '/' : '') + clean + '-' + i, i++;
  fs.mkdirSync(abs(folderRel), { recursive: true });
  return folderRel;
}
function rename(oldRel, newName) {
  const clean = sanitizeName(newName);
  if (!clean) throw new Error('名称不能为空');
  const oldAbs = abs(oldRel);
  const isDir = fs.statSync(oldAbs).isDirectory();
  let finalName = clean;
  if (!isDir && !finalName.toLowerCase().endsWith('.md')) finalName += '.md';
  const newRel = rel(path.join(path.dirname(oldAbs), finalName));
  if (fs.existsSync(abs(newRel))) throw new Error('已存在同名项：' + finalName);
  fs.renameSync(oldAbs, abs(newRel));
  return newRel;
}
async function trash(targetRel) { await shell.trashItem(abs(targetRel)); return true; }
function move(srcRel, destDirRel) {
  const srcAbs = abs(srcRel);
  const destDirAbs = abs(destDirRel || '');
  if (!fs.statSync(destDirAbs).isDirectory()) throw new Error('目标不是文件夹');
  if (srcAbs === destDirAbs) return rel(srcAbs);
  if (destDirAbs.startsWith(srcAbs + path.sep)) throw new Error('不能把文件夹移入它自己的子文件夹');
  const name = path.basename(srcAbs);
  const targetAbs = path.join(destDirAbs, name);
  if (fs.existsSync(targetAbs)) throw new Error('目标文件夹已有同名项：' + name);
  fs.renameSync(srcAbs, targetAbs);
  return rel(targetAbs);
}
function newAssetPath(prefix, ext) {
  const ts = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = ts.getFullYear() + pad(ts.getMonth() + 1) + pad(ts.getDate()) + '-' + pad(ts.getHours()) + pad(ts.getMinutes()) + pad(ts.getSeconds());
  let name = prefix + '-' + stamp + '.' + ext;
  let i = 1;
  while (fs.existsSync(path.join(notebookRoot, 'assets', name))) name = prefix + '-' + stamp + '-' + i + '.' + ext, i++;
  return path.join(notebookRoot, 'assets', name);
}
function ensureInbox() {
  const ts = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const day = ts.getFullYear() + '-' + pad(ts.getMonth() + 1) + '-' + pad(ts.getDate());
  fs.mkdirSync(absNotebook('收集箱'), { recursive: true });
  const fileRel = '收集箱/' + day + '.md';
  if (!fs.existsSync(absNotebook(fileRel))) fs.writeFileSync(absNotebook(fileRel), '# ' + day + ' 收集\n\n', 'utf-8');
  return fileRel;
}
function inNotebook(fileRel) {
  try { const p = abs(fileRel).toLowerCase(); const root = notebookRoot.toLowerCase(); return p === root || p.startsWith(root + path.sep); }
  catch (e) { return false; }
}
function ensureBrowseIsNotebook() { if (browseRoot === notebookRoot) return false; browseRoot = notebookRoot; return true; }

module.exports = {
  // 设置
  load, save, resolveNotebookDir, DEFAULTS, LEGACY_SHORTCUTS,
  // 笔记本
  init, setBrowse, resetBrowse, roots, abs, absNotebook, rel, listTree, readFile, writeFile,
  createFile, createFolder, rename, trash, move, newAssetPath, ensureInbox,
  sanitizeName, inNotebook, ensureBrowseIsNotebook,
  isConflictName, collectConflicts, cleanConflicts // 冲突副本识别与清理
};
