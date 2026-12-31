// app.js —— 主界面：文件树 + Vditor 编辑 + 右键菜单 + OCR/翻译 + 设置页
/* global Vditor */
const treeEl = document.getElementById('tree');
const editorWrap = document.getElementById('editor-wrap');
const currentNameEl = document.getElementById('current-name');
const saveStateEl = document.getElementById('save-state');
const ctxMenu = document.getElementById('ctx-menu');
const modalMask = document.getElementById('modal-mask');
const modalTitle = document.getElementById('modal-title');
const modalBody = document.getElementById('modal-body');
const modalOk = document.getElementById('modal-ok');
const modalCancel = document.getElementById('modal-cancel');
const toastEl = document.getElementById('toast');
const docPathEl = document.getElementById('doc-path');
const docPathValueEl = document.getElementById('doc-path-value');
const btnOpenPath = document.getElementById('btn-open-path');

let info = null, docAbsPath = '', vditor = null, vditorReady = false, readyResolve = null;
const readyPromise = new Promise((r) => { readyResolve = r; });
let currentFile = '', expanded = new Set(), saveTimer = null, toastTimer = null, lastInsertFailed = false;
let lastSavedContent = null; // 上次加载/落盘的正文基线：正文未变不重复写盘，避免刷新 mtime 干扰「最后修改为准」的同步
const multiSel = new Set(); // 多选中的相对路径（Shift 区间选择）
let selAnchor = ''; // 区间选的起点
let modalOkCb = null, promptResolve = null, browseInfo = null, phoneMode = false, treeInd = null;
let mirrorCan = false; // 镜像目录（手机端文件夹）当前是否可写：两端都开启同步才 true
const baseEl = document.createElement('base');
document.head.appendChild(baseEl);

function currentDir() { return currentFile.includes('/') ? currentFile.slice(0, currentFile.lastIndexOf('/')) : ''; }
function resolveRel(baseDir, p) {
  if (/^(https?:|file:|data:)/i.test(p)) return null;
  const parts = (baseDir ? baseDir.split('/') : []).concat(p.split('/'));
  const out = [];
  for (const seg of parts) { if (seg === '..') out.pop(); else if (seg && seg !== '.') out.push(seg); }
  return out.join('/');
}
function relFromRoot(rootRel, baseDir) {
  const a = baseDir ? baseDir.split('/') : [], b = rootRel.split('/');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return '../'.repeat(a.length - i) + b.slice(i).join('/');
}
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function updateBase() {
  const dir = currentDir();
  const abs = info.notebookDir + (dir ? '\\' + dir.replace(/\//g, '\\') : '');
  baseEl.href = 'file:///' + abs.replace(/\\/g, '/') + '/';
}
function toast(msg, kind) {
  toastEl.textContent = msg;
  toastEl.className = kind === 'error' ? 'error' : '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.className = 'hidden'; }, kind === 'error' ? 6000 : 3000);
}

async function refreshTree() {
  browseInfo = await window.api.browseRoots();
  try { const ms = await window.api.syncMirrorState(); mirrorCan = !!ms.can; } catch (e) { mirrorCan = false; } // 刷新镜像可写状态
  updateBrowseBar();
  if (phoneMode) { await renderPhoneView(); return; }
  const all = await window.api.tree();
  const nodes = all.filter((n) => !(n.type === 'dir' && n.rel === '手机端')); // 手机端镜像目录不在主文件树直接显示，点 📱 图标后进入手机端视图查看
  treeEl.innerHTML = '';
  await renderRecentFolders();
  treeEl.appendChild(renderNodes(nodes));
  markActive();
}
async function renderRecentFolders() {
  const list = await window.api.recentFolders();
  if (!list.length) return;
  const box = document.createElement('div');
  const head = document.createElement('div');
  head.className = 'cls-head'; head.textContent = '🕘 最近打开';
  box.appendChild(head);
  for (const dir of list) {
    const row = document.createElement('div');
    row.className = 'tree-item recent-item'; row.title = dir;
    const arrow = document.createElement('span'); arrow.className = 'arrow';
    const icon = document.createElement('span'); icon.className = 'ticon'; icon.textContent = '📂';
    const name = document.createElement('span'); name.className = 'tname'; name.textContent = dir.split(/[\\/]/).pop();
    row.append(arrow, icon, name);
    row.addEventListener('click', async () => {
      const r = await window.api.openRecent(dir);
      if (!r.ok) { toast('打开失败（目录可能已删除）：' + r.error, 'error'); await refreshTree(); return; }
      phoneMode = false; browseInfo = r.roots; clearEditor(); await refreshTree();
    });
    box.appendChild(row);
  }
  treeEl.appendChild(box);
}
function updateBrowseBar() {
  const bar = document.getElementById('browse-bar'), label = document.getElementById('browse-label'), back = document.getElementById('btn-browse-back');
  if (phoneMode) { label.textContent = '📱 手机端文件夹（同步接收的文件）'; back.textContent = '返回文件视图'; bar.classList.remove('hidden'); return; }
  if (browseInfo && browseInfo.isExternal) { label.textContent = '📂 正在浏览：' + browseInfo.browse; back.textContent = '返回我的笔记'; bar.classList.remove('hidden'); return; }
  bar.classList.add('hidden');
}
// 由相对路径列表还原成树（分组/文件名与对方端保持一致）
function relsToTree(rels) {
  const root = { name: '', rel: '', type: 'dir', children: [] };
  const index = new Map();
  for (const rel of rels) {
    const parts = String(rel).split('/').filter(Boolean);
    let cur = root;
    let path = '';
    for (let i = 0; i < parts.length; i++) {
      path = path ? path + '/' + parts[i] : parts[i];
      const isFile = i === parts.length - 1;
      let node = index.get(path);
      if (!node) {
        node = { name: parts[i], rel: path, type: isFile ? 'file' : 'dir', children: [] };
        index.set(path, node);
        cur.children.push(node);
      }
      cur = node;
    }
  }
  const sortTree = (arr) => {
    arr.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : (a.type === 'dir' ? -1 : 1)));
    arr.forEach((n) => sortTree(n.children));
  };
  sortTree(root.children);
  return root.children;
}
// 只读镜像树：目录可展开，文件可打开（不带拖动/右键菜单，避免误改对方端结构）
function renderMirrorTree(nodes) {
  const ul = document.createElement('ul');
  for (const n of nodes) {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'tree-item';
    row.dataset.rel = n.rel;
    row.dataset.type = n.type;
    const arrow = document.createElement('span');
    arrow.className = 'arrow';
    arrow.textContent = n.type === 'dir' ? (expanded.has(n.rel) ? '▼' : '▶') : '';
    const icon = document.createElement('span');
    icon.className = 'ticon';
    icon.textContent = n.type === 'dir' ? '📁' : '📄';
    const name = document.createElement('span');
    name.className = 'tname';
    name.textContent = n.name;
    row.append(arrow, icon, name);
    row.title = n.rel;
    row.addEventListener('click', () => {
      if (n.type === 'dir') {
        if (expanded.has(n.rel)) expanded.delete(n.rel); else expanded.add(n.rel);
        refreshTree();
      } else {
        openFile(n.rel).catch((e) => toast('打开失败：' + e.message, 'error'));
      }
    });
    li.appendChild(row);
    if (n.type === 'dir' && expanded.has(n.rel)) li.appendChild(renderMirrorTree(n.children || []));
    ul.appendChild(li);
  }
  return ul;
}
// 手机分类视图：直接展示「手机端」镜像文件夹里的内容（结构与手机端一致）
async function renderPhoneView() {
  treeEl.innerHTML = '';
  const nodes = await window.api.tree();
  const mirror = nodes.find((n) => n.type === 'dir' && n.rel === '手机端');
  const children = (mirror && mirror.children) || [];
  if (!children.length) {
    const tip = document.createElement('div');
    tip.className = 'cls-head';
    tip.style.fontWeight = '400';
    tip.textContent = '还没有从手机同步过来的文档：手机端配对后点「立即同步」，收到的文件会出现在这里。';
    treeEl.appendChild(tip);
  } else {
    treeEl.appendChild(renderNodes(children)); // 直接渲染文件夹内容，不再套一层「手机端」
  }
  markActive(); // 高亮当前打开文件
}
function renderNodes(nodes) {
  const ul = document.createElement('ul');
  for (const n of nodes) {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'tree-item'; row.dataset.rel = n.rel; row.dataset.type = n.type; row.draggable = true;
    const arrow = document.createElement('span'); arrow.className = 'arrow'; arrow.textContent = n.type === 'dir' ? (expanded.has(n.rel) ? '▼' : '▶') : '';
    const icon = document.createElement('span'); icon.className = 'ticon'; icon.textContent = n.type === 'dir' ? '📁' : '📄';
    const name = document.createElement('span'); name.className = 'tname'; name.textContent = n.name;
    row.append(arrow, icon, name);
    li.appendChild(row);
    row.addEventListener('click', (e) => {
      if (e.shiftKey) { // Shift 点击：从锚点到当前行整段多选（不打开、不展开）
        e.preventDefault(); // 阻止文本选择
        if (!selAnchor) selAnchor = n.rel; // 首次 Shift 点击以当前行作锚点
        selectRange(selAnchor, n.rel); // 选择区间
        return; // 不触发展开/打开
      }
      if (multiSel.size) clearMultiSel(); // 普通点击先清掉多选
      selAnchor = n.rel; // 记录锚点
      if (n.type === 'dir') { expanded.has(n.rel) ? expanded.delete(n.rel) : expanded.add(n.rel); refreshTree(); } else openFile(n.rel);
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!multiSel.has(n.rel)) { clearMultiSel(); selAnchor = n.rel; } // 右键未选中项：以它为准
      treeMenu(e, n);
    });
    row.addEventListener('dragstart', (e) => {
      if (isMirrorRel(n.rel) && !mirrorCan) { e.preventDefault(); mirrorReadonlyTip(); return; } // 只读镜像不可拖动
      let rels = []; // 本次拖动的条目
      if (multiSel.size > 1 && multiSel.has(n.rel)) rels = Array.from(multiSel); // 拖多选中的任意一项 → 拖整组
      else { clearMultiSel(); rels = [n.rel]; } // 拖未选中项 → 只拖它
      e.dataTransfer.setData('text/makenote', n.rel); // 单条类型（兼容旧逻辑）
      if (rels.length > 1) e.dataTransfer.setData('text/makenote-multi', JSON.stringify(rels)); // 多条类型
      e.dataTransfer.effectAllowed = 'move';
    });
    if (n.type === 'dir' && expanded.has(n.rel)) li.appendChild(renderNodes(n.children || []));
    ul.appendChild(li);
  }
  return ul;
}
function markActive() {
  for (const el of treeEl.querySelectorAll('.tree-item')) el.classList.toggle('active', el.dataset.rel === currentFile);
  paintMultiSel(); // 重绘后恢复多选高亮
  moveTreeIndicator();
}
// ---- 多选：Shift 区间选择 ----
function treeRows() { return Array.from(treeEl.querySelectorAll('.tree-item[data-rel]')); } // 可选的文档/文件夹行
function paintMultiSel() {
  const visible = new Set(); // 当前界面上可见的条目
  for (const el of treeRows()) {
    const rel = el.dataset.rel;
    visible.add(rel);
    el.classList.toggle('selected', multiSel.has(rel));
  }
  for (const rel of Array.from(multiSel)) if (!visible.has(rel)) multiSel.delete(rel); // 折叠/刷新后剔除不可见项
}
function clearMultiSel() { multiSel.clear(); selAnchor = ''; paintMultiSel(); } // 清空多选
function selectRange(anchor, rel) { // 选中从 anchor 到 rel 的整段（按界面顺序）
  const rows = treeRows();
  const a = rows.findIndex((el) => el.dataset.rel === anchor), b = rows.findIndex((el) => el.dataset.rel === rel);
  multiSel.clear();
  if (a < 0 || b < 0) { multiSel.add(rel); paintMultiSel(); return; } // 找不到锚点就只选当前
  const lo = Math.min(a, b), hi = Math.max(a, b);
  for (let i = lo; i <= hi; i++) multiSel.add(rows[i].dataset.rel); // 区间整段
  paintMultiSel();
}
function topLevelRels(rels) { // 去掉被父目录包含的条目，避免移动/删除重复处理
  const arr = rels.slice().sort((x, y) => x.length - y.length), out = [];
  for (const rel of arr) { if (!out.some((o) => rel === o || rel.startsWith(o + '/'))) out.push(rel); }
  return out;
}
function readDragSources(dt) { // 读取一次拖动携带的条目（多条优先）
  let srcs = [];
  try { const raw = dt.getData('text/makenote-multi'); if (raw) srcs = JSON.parse(raw); } catch (err) { srcs = []; }
  if (!Array.isArray(srcs) || !srcs.length) { const s = dt.getData('text/makenote'); srcs = s ? [s] : []; } // 回退单条
  return topLevelRels(srcs.filter((s) => typeof s === 'string' && s));
}
async function moveInto(srcs, destDir, label) { // 批量移动到目录（'' 为根目录）
  if (!mirrorCan && (isMirrorRel(destDir) || srcs.some((s) => isMirrorRel(s)))) { mirrorReadonlyTip(); return; } // 只读镜像不可移入移出
  const list = topLevelRels(srcs).filter((s) => s !== destDir && !destDir.startsWith(s + '/') && parentDir(s) !== destDir); // 排除拖进自身/已在目标
  if (!list.length) return;
  const beforeFile = currentFile;
  await flushSave(); // 先把未保存内容落到旧路径，再移动，避免移动后自动保存把旧文件「复制」回来
  if (currentFile !== beforeFile) { for (let i = 0; i < list.length; i++) if (list[i] === beforeFile) list[i] = currentFile; } // 落盘时可能随 H1 改名
  let moved = 0;
  for (const s of list) {
    try {
      const newRel = await window.api.move(s, destDir);
      // 移动的是当前打开的文件（或它所在的文件夹）：把 currentFile 改到新路径
      if (currentFile === s || currentFile.startsWith(s + '/')) {
        currentFile = newRel + currentFile.slice(s.length);
        window.api.setCurrentFile(currentFile);
        localStorage.setItem('lastFile', currentFile);
        currentNameEl.textContent = currentFile;
        showDocPath(currentFile);
      }
      moved++;
    } catch (err) { toast(err.message, 'error'); }
  }
  clearMultiSel();
  await refreshTree();
  markActive();
  if (moved) toast('已移动 ' + moved + ' 项' + (label ? '到 ' + label : '到根目录'));
}
function ensureTreeIndicator() {
  if (treeInd && treeInd.isConnected) return treeInd;
  treeInd = document.createElement('div'); treeInd.id = 'tree-ind'; treeEl.prepend(treeInd);
  return treeInd;
}
function moveTreeIndicator() {
  const active = treeEl.querySelector('.tree-item.active');
  const ind = ensureTreeIndicator();
  if (!active) { ind.classList.remove('on'); return; }
  const r = active.getBoundingClientRect(), t = treeEl.getBoundingClientRect();
  const x = r.left - t.left + treeEl.scrollLeft, y = r.top - t.top + treeEl.scrollTop;
  ind.style.width = r.width + 'px'; ind.style.height = r.height + 'px';
  ind.style.setProperty('--ind-pos', 'translate(' + x + 'px,' + y + 'px)');
  ind.style.transform = 'translate(' + x + 'px,' + y + 'px)';
  const first = !ind.dataset.ready;
  if (first) ind.dataset.ready = '1';
  ind.classList.add('on');
  if (!first) { ind.style.animation = 'none'; void ind.offsetWidth; ind.style.animation = 'indStretch .46s cubic-bezier(.34,1.56,.64,1)'; }
}
// ---- 拖放落点：按鼠标实际所在元素解析目标目录 ----
// 之前把 drop 绑在每个目录行上，Chromium 会沿用「最后一次 dragover 调过 preventDefault 的元素」作落点：
// 指针划过更深的文件夹、或松手落在文件夹的子区域/文件行/空白处时，落点会粘在更深的那层（放进子目录却进了孙目录）。
// 现在统一在容器上接收，按松手位置解析：文件夹行→该文件夹；文件行→其父目录；文件夹的子区域/空白→该文件夹；全空白→根目录。
function dropTargetDir(el) {
  if (!el || !el.closest) return '';
  const row = el.closest('.tree-item');
  if (row && row.dataset.rel !== undefined) return row.dataset.type === 'dir' ? row.dataset.rel : parentDir(row.dataset.rel);
  const li = el.closest('li');
  if (li) { const own = li.querySelector(':scope > .tree-item'); if (own && own.dataset.type === 'dir') return own.dataset.rel; }
  return '';
}
function rowByRel(rel) {
  if (!rel) return null;
  try { return treeEl.querySelector('.tree-item[data-rel="' + CSS.escape(rel) + '"]'); } catch (e) { return null; }
}
let dropMarkRow = null;
function markDropRow(rel) {
  const row = rowByRel(rel);
  if (row === dropMarkRow) return;
  if (dropMarkRow) dropMarkRow.classList.remove('drop-target');
  dropMarkRow = row;
  if (row) row.classList.add('drop-target');
}
function clearDropMark() { if (dropMarkRow) { dropMarkRow.classList.remove('drop-target'); dropMarkRow = null; } }
function isNoteDrag(e) { return !!(e.dataTransfer && e.dataTransfer.types.includes('text/makenote')); }
treeEl.addEventListener('dragover', (e) => {
  if (!isNoteDrag(e)) return;
  e.preventDefault(); // 容器内任意位置都可落点，杜绝落点粘在上一个更深的文件夹
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  const dir = dropTargetDir(e.target);
  if (dir) markDropRow(dir); else clearDropMark();
});
treeEl.addEventListener('dragleave', (e) => { if (e.target === treeEl) clearDropMark(); });
window.addEventListener('dragend', clearDropMark);
treeEl.addEventListener('drop', async (e) => {
  if (!isNoteDrag(e)) return;
  e.preventDefault(); e.stopPropagation();
  // 以松手位置解析目标目录：高亮（dropMarkRow）只负责视觉反馈，落点仍以 drop 时元素为准，
  // 这样拖到哪一级目录行就放进哪一级，且拖拽途中树被刷新（同步触发）也不会退化到根目录。
  const dir = dropTargetDir(e.target);
  clearDropMark();
  await moveInto(readDragSources(e.dataTransfer), dir, dir ? dir.split('/').pop() : '');
});

async function openFile(rel) {
  await flushSave();
  const content = await window.api.read(rel);
  currentFile = rel;
  window.api.setCurrentFile(rel);
  updateBase();
  vditor.setValue(content);
  lastSavedContent = content; // 记录已加载/落盘的正文基线
  if (isMirrorRel(rel) && !mirrorCan) { // 手机端文件夹只读：禁用编辑
    vditor.disabled();
    toast('未开启双边同步：「手机端」文件夹为只读，只能查看或复制');
  } else {
    vditor.enable();
  }
  currentNameEl.textContent = rel;
  editorWrap.classList.add('has-file');
  localStorage.setItem('lastFile', rel);
  markActive();
  saveStateEl.textContent = '';
  showDocPath(rel);
}
async function showDocPath(rel) {
  docAbsPath = ''; docPathEl.classList.add('hidden');
  try { const abs = await window.api.absPath(rel); if (abs) { docAbsPath = abs; docPathValueEl.textContent = abs; docPathEl.classList.remove('hidden'); } } catch (e) { }
}
function scheduleSave() {
  if (!currentFile) return;
  if (isMirrorRel(currentFile) && !mirrorCan) return; // 只读镜像不保存
  saveStateEl.textContent = '编辑中…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 800);
}
async function flushSave() {
  clearTimeout(saveTimer);
  if (!currentFile || !vditorReady) return;
  if (isMirrorRel(currentFile) && !mirrorCan) return; // 只读镜像不保存
  try {
    const md = vditor.getValue();
    if (md === lastSavedContent) return; // 正文未变不重复写盘，避免刷新 mtime 干扰「最后修改为准」的同步
    await window.api.write(currentFile, md);
    lastSavedContent = md;
    saveStateEl.textContent = '已保存 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    await syncNameToH1(md);
  } catch (e) { saveStateEl.textContent = '保存失败'; toast('保存失败：' + e.message, 'error'); }
  finally { lastInsertFailed = false; }
}
function extractH1(md) {
  let inFence = false;
  for (const line of String(md).split(/\r?\n/)) {
    if (/^(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = line.match(/^#\s+(.+?)\s*$/);
    if (m) return m[1].replace(/[`*_~]/g, '').trim();
  }
  return '';
}
async function syncNameToH1(md) {
  const title = extractH1(md);
  if (!title) return;
  try {
    if (!(await window.api.inNotebook(currentFile))) return;
    const base = currentFile.split('/').pop().replace(/\.md$/i, '');
    if (base === title) return;
    const newRel = await window.api.rename(currentFile, title);
    currentFile = newRel;
    window.api.setCurrentFile(newRel);
    localStorage.setItem('lastFile', newRel);
    currentNameEl.textContent = newRel;
    await refreshTree();
  } catch (e) { }
}
window.addEventListener('blur', () => flushSave());

function appendToDoc(md) {
  vditor.setValue(vditor.getValue() + md);
  const el = document.querySelector('#editor .vditor-ir') || document.querySelector('#editor .vditor-reset') || document.getElementById('editor');
  if (el) el.scrollTop = el.scrollHeight;
}
window.api.onInsert(async (data) => {
  await readyPromise;
  try {
    if (data.fileRel !== currentFile) await openFile(data.fileRel);
    appendToDoc('\n' + data.md + '\n');
    lastInsertFailed = false;
    console.log('插入完成', data.fileRel, '长度', vditor.getValue().length);
    flushSave(); // 立即落盘
    await refreshTree();
  } catch (e) { lastInsertFailed = true; console.log('插入失败', e.message); toast('插入失败：' + e.message, 'error'); }
});

async function initEditor() {
  const cdn = 'file:///' + info.appRoot.replace(/\\/g, '/') + '/node_modules/vditor';
  vditor = new Vditor('editor', {
    mode: 'ir', lang: 'zh_CN', cdn, height: '100%', cache: { enable: false }, placeholder: '开始书写，或用快捷键截图 / 录屏 / 摘录…',
    toolbar: ['headings', 'bold', 'italic', 'strike', '|', 'list', 'ordered-list', 'check', '|', 'quote', 'code', 'inline-code', '|', 'upload', 'link', 'table', '|', 'undo', 'redo', '|', 'outline', 'edit-mode'],
    preview: { hljs: { style: 'github' } },
    input: () => scheduleSave(),
    upload: {
      accept: 'image/*', multiple: true,
      // Vditor 3.11 自定义 handler 契约：返回值若是字符串会被原样弹成提示气泡、且不会自动插入图片
      // （errFiles/succMap 那套响应只有走 upload.url 的 XHR 分支才会被解析）。
      // 旧实现返回 JSON 字符串 → 拖/粘贴/按钮上传附件都落盘成功，却弹出一串 JSON「报错」且图片不插入。
      // 现改为：自行落盘并把 Markdown 插进编辑器（与 Vditor 内置 genUploadedLabel 同款 insertHTML，ir 模式自动渲染），不返回字符串。
      handler: async (files) => {
        const sel = window.getSelection();
        const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null; // 先记录插入位置
        const parts = [];
        for (const f of files) {
          try {
            const buf = await f.arrayBuffer();
            const rootRel = await window.api.saveAsset(f.name, buf);
            parts.push('![' + f.name + '](' + relFromRoot(rootRel, currentDir()) + ')\n');
          } catch (e) { toast(e.message || '附件保存失败', 'error'); }
        }
        if (parts.length) {
          try { if (range) { sel.removeAllRanges(); sel.addRange(range); } } catch (e) { /* 位置失效则忽略 */ }
          document.execCommand('insertHTML', false, parts.join(''));
        }
      }
    },
    after: () => { vditorReady = true; readyResolve(); }
  });
}

function showCtxMenu(x, y, items) {
  ctxMenu.innerHTML = '';
  for (const it of items) {
    if (it.sep) { const s = document.createElement('div'); s.className = 'ctx-sep'; ctxMenu.appendChild(s); continue; }
    const d = document.createElement('div');
    d.className = 'ctx-item' + (it.danger ? ' danger' : '');
    d.textContent = it.label;
    d.addEventListener('mousedown', (e) => e.preventDefault());
    d.addEventListener('click', () => { hideCtxMenu(); it.fn(); });
    ctxMenu.appendChild(d);
  }
  ctxMenu.style.display = 'block';
  const r = ctxMenu.getBoundingClientRect();
  ctxMenu.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
  ctxMenu.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
}
function hideCtxMenu() { ctxMenu.style.display = 'none'; }
document.addEventListener('mousedown', (e) => { if (!ctxMenu.contains(e.target)) hideCtxMenu(); });
function treeMenu(e, n) {
  const items = [];
  if (multiSel.size > 1 && multiSel.has(n.rel)) { // 多选状态：只给批量动作
    const rels = Array.from(multiSel);
    if (!mirrorCan && rels.some((r) => isMirrorRel(r))) { // 只读镜像不允许批量改
      showCtxMenu(e.clientX, e.clientY, [
        { label: '📄 复制到我的文档', fn: () => copyManyOut(rels.filter((r) => isMirrorRel(r))) },
        { label: '✖️ 取消选择', fn: () => clearMultiSel() }
      ]);
      return;
    }
    items.push({ label: '🗑️ 删除所选的 ' + rels.length + ' 项', danger: true, fn: () => trashMany(rels) });
    items.push({ sep: true });
    items.push({ label: '✖️ 取消选择', fn: () => clearMultiSel() });
    showCtxMenu(e.clientX, e.clientY, items);
    return;
  }
  if (isMirrorRel(n.rel) && !mirrorCan) { // 只读镜像：只能查看/复制
    if (n.type === 'file') {
      items.push({ label: '📖 打开（只读）', fn: () => openFile(n.rel) });
      items.push({ label: '📄 复制到我的文档', fn: () => copyOutMirror(n) });
    } else {
      items.push({ label: '📄 复制里面的笔记到我的文档', fn: () => copyOutMirror(n) });
    }
    items.push({ sep: true });
    items.push({ label: '🔒 只读：两端都开启同步后才能修改', fn: () => mirrorReadonlyTip() });
    showCtxMenu(e.clientX, e.clientY, items);
    return;
  }
  if (n.type === 'file') items.push({ label: '📖 打开', fn: () => openFile(n.rel) });
  items.push({ label: '📄 新建 md 文件', fn: () => newFile(n.type === 'dir' ? n.rel : parentDir(n.rel)) });
  items.push({ label: '📁 新建文件夹', fn: () => newFolder(n.type === 'dir' ? n.rel : parentDir(n.rel)) });
  items.push({ sep: true });
  items.push({ label: '✏️ 重命名', fn: () => renameInline(n) });
  items.push({ label: '🗑️ 删除', danger: true, fn: () => trashNode(n) });
  showCtxMenu(e.clientX, e.clientY, items);
}
// 从镜像目录复制一个文件/文件夹到我的文档（根目录），只允许读
async function copyOutMirror(n) {
  try {
    if (n.type === 'file') {
      const text = await window.api.read(n.rel);
      const base = n.name.replace(/\.md$/i, '');
      const rel = await window.api.createFile('', base + '-副本');
      await window.api.write(rel, text);
      await refreshTree();
      toast('已复制到我的文档：' + rel);
      return;
    }
    await copyManyOut(collectFiles(n));
  } catch (e) { toast(e.message, 'error'); }
}
// 收集文件夹下所有文件节点
function collectFiles(node) {
  const out = [];
  const walk = (n) => {
    if (n.type === 'file') out.push(n.rel);
    else for (const c of (n.children || [])) walk(c);
  };
  walk(node);
  return out;
}
// 批量复制镜像文件到我的文档（保持原文件名，重名自动加序号）
async function copyManyOut(rels) {
  let done = 0;
  for (const rel of rels) {
    try {
      const text = await window.api.read(rel);
      const name = rel.split('/').pop().replace(/\.md$/i, '');
      const target = await window.api.createFile('', name + '-副本');
      await window.api.write(target, text);
      done++;
    } catch (e) { toast(e.message, 'error'); }
  }
  await refreshTree();
  if (done) toast('已复制 ' + done + ' 个文件到我的文档');
}
function parentDir(rel) { return rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''; }
// 是否位于镜像目录（手机端文件夹）
function isMirrorRel(rel) { const s = String(rel || ''); return s === '手机端' || s.startsWith('手机端/'); }
// 只读提示
function mirrorReadonlyTip() { toast('未开启双边同步：「手机端」文件夹为只读，只能查看或复制', 'error'); }
// 统一写系统剪贴板：Electron/Tauri 的 WebView 里 navigator.clipboard.writeText 不可靠，必须走主进程/Rust
async function clipWrite(text) {
  try { await window.api.clipboardWrite(text); return true; } catch (e) { return false; }
}
editorWrap.addEventListener('contextmenu', (e) => {
  const img = e.target.closest('img'), video = e.target.closest('video'), selText = window.getSelection().toString().trim();
  e.preventDefault(); // 统一接管编辑器区域的右键，避免浏览器默认菜单与自定义菜单叠出，确保剪切/复制/粘贴都走自定义逻辑
  if (img) { // 点中图片：增加剪切/复制/粘贴，保留 OCR 与另存为
    const src = img.getAttribute('src') || '';
    const md = `![图片](${src})`;
    showCtxMenu(e.clientX, e.clientY, [
      { label: '✂️ 剪切', fn: async () => { if (!(await clipWrite(md))) return toast('剪切失败', 'error'); img.remove(); scheduleSave(); toast('已剪切'); } },
      { label: '📋 复制', fn: async () => { if (!(await clipWrite(md))) return toast('复制失败', 'error'); toast('已复制'); } },
      { label: '📥 粘贴', fn: doPaste },
      { sep: true },
      { label: '📷 提取文字（OCR）', fn: () => ocrImg(img) },
      { label: '💾 另存为…', fn: () => saveMediaAs(src, 'image') }
    ]);
  } else if (video) { // 点中视频：增加剪切/复制/粘贴，保留画面 OCR、语音转写与另存为
    const src = video.getAttribute('src') || '';
    const md = `<video controls src="${src}"></video>`;
    showCtxMenu(e.clientX, e.clientY, [
      { label: '✂️ 剪切', fn: async () => { if (!(await clipWrite(md))) return toast('剪切失败', 'error'); video.remove(); scheduleSave(); toast('已剪切'); } },
      { label: '📋 复制', fn: async () => { if (!(await clipWrite(md))) return toast('复制失败', 'error'); toast('已复制'); } },
      { label: '📥 粘贴', fn: doPaste },
      { sep: true },
      { label: '🎬 提取画面文字（OCR）', fn: () => ocrVideo(video) },
      { label: '🎙️ 转写语音（API）', fn: () => transcribeVideo(video) },
      { label: '💾 另存为…', fn: () => saveMediaAs(src, 'video') }
    ]);
  } else if (selText) { // 有选中文本：剪切、复制、粘贴、翻译，顺序与常见编辑器一致
    showCtxMenu(e.clientX, e.clientY, [
      { label: '✂️ 剪切', fn: doCut }, // 新增：选中文字剪切到系统剪贴板并从文档中删除
      { label: '📋 复制', fn: doCopy },
      { label: '📥 粘贴', fn: doPaste },
      { sep: true },
      { label: '🌐 中英互译', fn: doTranslate }
    ]);
  } else { // 未选中文本（点编辑器空白处）：只保留粘贴，让剪贴板内容可落入光标处
    showCtxMenu(e.clientX, e.clientY, [
      { label: '📥 粘贴', fn: doPaste } // 无选区时不提供剪切/复制，只有粘贴可用
    ]);
  }
});

async function saveMediaAs(src, kind) {
  if (!src) { toast('该媒体没有可用的地址', 'error'); return; }
  const isData = /^data:/i.test(src);
  const extHint = isData ? (kind === 'image' ? 'png' : 'mp4') : '';
  const suggested = (src.split('/').pop() || (kind === 'image' ? 'image.png' : 'video.mp4')).split('?')[0] || (kind === 'image' ? 'image.png' : 'video.mp4');
  toast('正在准备另存为…');
  const r = await window.api.saveAssetAs(src, kind, suggested, extHint);
  if (!r || r.canceled) return;
  if (!r.ok) { toast(r.error || '另存为失败', 'error'); return; }
  toast('已保存到 ' + r.path);
}
async function ocrImg(img) {
  const src = img.getAttribute('src') || '';
  const target = /^(https?:|data:)/i.test(src) ? src : resolveRel(currentDir(), src);
  if (!target) { toast('该图片地址无法识别，无法提取文字', 'error'); return; }
  toast(/^https:/i.test(src) ? '正在下载并识别远程图片文字…' : '正在识别图片文字…');
  const r = await window.api.ocrImage(target);
  if (!r.ok) { toast(r.error, 'error'); return; }
  if (!r.text || !r.text.trim()) { toast('图片中未识别到文字'); return; }
  appendToDoc('\n\n> 📷 OCR：' + r.text.trim().replace(/\n/g, '\n> ') + '\n');
  scheduleSave(); toast('图片文字已插入');
}
async function ocrVideo(video) {
  const rel = resolveRel(currentDir(), video.getAttribute('src'));
  if (!rel) { toast('远程视频暂不支持提取', 'error'); return; }
  toast('正在提取视频画面文字（每秒一帧，请稍候）…');
  const r = await window.api.ocrVideo(rel);
  if (!r.ok) { toast(r.error, 'error'); return; }
  if (!r.text || !r.text.trim()) { toast('视频画面中未识别到文字'); return; }
  appendToDoc('\n\n> 🎬 画面文字：' + r.text.trim().replace(/\n/g, '\n> ') + '\n');
  scheduleSave(); toast('视频画面文字已插入');
}
async function transcribeVideo(video) {
  const rel = resolveRel(currentDir(), video.getAttribute('src'));
  if (!rel) { toast('远程视频暂不支持转写', 'error'); return; }
  toast('正在转写视频语音（长视频按段处理，请稍候）…');
  const r = await window.api.transcribe(rel);
  if (!r.ok) { toast(r.error, 'error'); return; }
  if (!r.text || !r.text.trim()) { toast('视频中未转写到语音内容'); return; }
  appendToDoc('\n\n> 🎙️ 语音转写：' + r.text.trim().replace(/\n/g, '\n> ') + '\n');
  scheduleSave(); toast('语音转写已插入');
}
async function doTranslate() {
  const text = window.getSelection().toString().trim();
  if (!text) { toast('请先选中要翻译的文本', 'error'); return; }
  toast('正在翻译…');
  const r = await window.api.translate(text);
  if (!r.ok) { toast(r.error, 'error'); return; }
  appendToDoc('\n\n原文：\n' + text + '\n\n> 🌐 译文：' + r.text.replace(/\n/g, '\n> ') + '\n');
  scheduleSave(); toast('翻译已插入');
}
async function doCopy() {
  const text = window.getSelection().toString();
  if (!text) { toast('请先选中要复制的文本', 'error'); return; }
  if (!(await clipWrite(text))) return toast('复制失败', 'error');
  toast('已复制');
}
async function doCut() { // 剪切：先把选中文字写入系统剪贴板，再删除选区，剪贴板写入失败则不删除
  const sel = window.getSelection();
  const text = sel.toString();
  if (!text.trim()) { toast('请先选中要剪切的文本', 'error'); return; }
  if (!(await clipWrite(text))) return toast('剪切失败', 'error');
  try { sel.deleteFromContent(); } catch (err) { document.execCommand('delete'); }
  scheduleSave(); toast('已剪切');
}

async function doPaste() {
  let text = '';
  try { const r = await window.api.clipboardRead(); if (r && r.text) text = r.text; } catch (e) { /* 回退下方 */ }
  if (!text) { try { text = await navigator.clipboard.readText(); } catch (e) { /* 无权限 */ } }
  if (!text) { toast('剪贴板没有文本内容', 'error'); return; }
  const before = vditor.getValue().length;
  vditor.insertValue(text);
  if (vditor.getValue().length === before) appendToDoc(text);
  scheduleSave(); toast('已粘贴');
}
// Ctrl+V 粘贴：只在编辑器区域内接管，避免劫持输入框
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
    const active = document.activeElement;
    if (active && editorWrap.contains(active)) { e.preventDefault(); doPaste(); }
  }
});

async function newFile(dir) {
  const name = await promptModal('新建 md 文件', '未命名', '输入文件名（无需扩展名）');
  if (!name) return;
  try { const rel = await window.api.createFile(dir, name); await refreshTree(); await openFile(rel); toast('已创建 ' + rel); } catch (e) { toast(e.message, 'error'); }
}
async function newFolder(dir) {
  const name = await promptModal('新建文件夹', '新建文件夹', '输入文件夹名');
  if (!name) return;
  try { const rel = await window.api.createFolder(dir, name); expanded.add(rel); await refreshTree(); toast('已创建文件夹'); } catch (e) { toast(e.message, 'error'); }
}
function renameInline(n) {
  if (isMirrorRel(n.rel) && !mirrorCan) { mirrorReadonlyTip(); return; } // 只读镜像不可改名
  const row = treeEl.querySelector('.tree-item[data-rel="' + CSS.escape(n.rel) + '"]');
  if (!row) return;
  const nameEl = row.querySelector('.tname');
  const input = document.createElement('input'); input.className = 'rename';
  input.value = n.type === 'file' ? n.name.replace(/\.md$/i, '') : n.name;
  nameEl.replaceWith(input); input.focus(); input.select();
  let done = false;
  const commit = async () => {
    if (done) return; done = true;
    const v = input.value.trim();
    if (!v || v === input.defaultValue) { refreshTree(); return; }
    try {
      const newRel = await window.api.rename(n.rel, v);
      if (currentFile === n.rel) { currentFile = newRel; window.api.setCurrentFile(newRel); currentNameEl.textContent = newRel; localStorage.setItem('lastFile', newRel); }
      await refreshTree(); toast('已重命名');
    } catch (e) { toast(e.message, 'error'); refreshTree(); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { done = true; refreshTree(); } });
  input.addEventListener('blur', commit);
}
async function trashNode(n) {
  if (isMirrorRel(n.rel) && !mirrorCan) { mirrorReadonlyTip(); return; } // 只读镜像不可删除
  const ok = await confirmModal('删除确认', '确定删除「' + esc(n.name) + '」吗？' + (n.type === 'dir' ? '文件夹内所有内容都会删除。' : '') + '删除后可从系统回收站恢复。');
  if (!ok) return;
  try {
    await window.api.trash(n.rel);
    if (currentFile === n.rel || currentFile.startsWith(n.rel + '/')) { currentFile = ''; window.api.setCurrentFile(''); currentNameEl.textContent = '未打开文件'; editorWrap.classList.remove('has-file'); vditor.setValue(''); }
    await refreshTree(); toast('已删除（可在回收站恢复）');
  } catch (e) { toast(e.message, 'error'); }
}
async function trashMany(rels) {
  const list = topLevelRels(rels); // 去掉被父目录包含的重复项
  if (!mirrorCan && list.some((r) => isMirrorRel(r))) { mirrorReadonlyTip(); return; } // 只读镜像不可删除
  const ok = await confirmModal('删除确认', '确定删除选中的 ' + list.length + ' 项吗？删除后可在系统回收站恢复。');
  if (!ok) return;
  let done = 0;
  for (const rel of list) {
    try {
      await window.api.trash(rel);
      done++;
      if (currentFile === rel || currentFile.startsWith(rel + '/')) { // 删到当前打开的文件/所在目录
        currentFile = ''; window.api.setCurrentFile(''); currentNameEl.textContent = '未打开文件';
        editorWrap.classList.remove('has-file'); vditor.setValue(''); docPathEl.classList.add('hidden'); docAbsPath = '';
      }
    } catch (e) { toast(e.message, 'error'); }
  }
  clearMultiSel();
  await refreshTree();
  if (done) toast('已删除 ' + done + ' 项（可在回收站恢复）');
}

function showModal(title, bodyHTML, onOk, triggerEl) {
  modalTitle.textContent = title;
  modalBody.innerHTML = bodyHTML;
  modalOkCb = onOk;
  modalMask.classList.remove('hidden');
  const m = document.getElementById('modal');
  if (triggerEl && triggerEl.getBoundingClientRect) {
    const r = triggerEl.getBoundingClientRect(), mr = m.getBoundingClientRect();
    if (mr.width > 0 && mr.height > 0) {
      m.style.transformOrigin = (r.left + r.width / 2 - mr.left) + 'px ' + (r.top + r.height / 2 - mr.top) + 'px';
      m.animate([{ transform: 'scale(0.12)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 300, easing: 'cubic-bezier(.34,1.56,.64,1)' });
      return;
    }
  }
  m.style.transformOrigin = 'center center';
  m.animate([{ transform: 'scale(0.94)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 200, easing: 'ease-out' });
}
let modalCloseTimer = null;
function hideModal() {
  clearTimeout(modalCloseTimer);
  modalOkCb = null;
  if (modalMask.classList.contains('hidden')) return;
  const m = document.getElementById('modal');
  m.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(0.9)', opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
  modalCloseTimer = setTimeout(() => { modalMask.classList.add('hidden'); m.getAnimations().forEach((a) => a.cancel()); m.style.transformOrigin = ''; }, 160);
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const panel = document.getElementById('model-panel');
  if (panel && !panel.classList.contains('hidden')) { panel.classList.add('hidden'); e.stopPropagation(); return; }
  if (!ctxMenu.classList.contains('hidden') && ctxMenu.style.display === 'block') { hideCtxMenu(); return; }
  if (modalMask.classList.contains('hidden')) return;
  hideModal();
  if (promptResolve) { const r = promptResolve; promptResolve = null; r(null); }
});
modalOk.addEventListener('click', async () => { if (modalOkCb) { const r = await modalOkCb(); if (r === false) return; } hideModal(); });
modalCancel.addEventListener('click', () => { hideModal(); if (promptResolve) { promptResolve(null); promptResolve = null; } });
modalMask.addEventListener('click', (e) => { // 点遮罩空白处等同取消
  if (e.target !== modalMask) return; // 点在对话框内部不处理
  hideModal(); // 关闭
  if (promptResolve) { promptResolve(null); promptResolve = null; } // 输入/确认模态按取消处理
});
function promptModal(title, def, placeholder) {
  return new Promise((resolve) => {
    promptResolve = resolve;
    showModal(title, '<div class="field"><input type="text" id="prompt-input" value="' + esc(def) + '" placeholder="' + esc(placeholder || '') + '"></div>', () => {
      const v = document.getElementById('prompt-input').value.trim();
      if (!v) { toast('名称不能为空', 'error'); return false; }
      promptResolve = null; resolve(v);
    });
    const inp = document.getElementById('prompt-input'); inp.focus(); inp.select();
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') modalOk.click(); });
  });
}
function confirmModal(title, messageHTML) {
  return new Promise((resolve) => {
    promptResolve = resolve;
    showModal(title, '<div style="line-height:1.7">' + messageHTML + '</div>', () => { promptResolve = null; resolve(true); });
  });
}

async function openSettings(triggerEl) {
  const s = await window.api.getSettings();
  const sc = s.shortcuts;
  let cc = 0; // 冲突副本数量
  try { cc = await window.api.conflictCount(); } catch (e) { cc = 0; }
  const body =
    '<div class="section-title" style="margin-top:0;border-top:none;padding-top:0">全局快捷键</div>' +
    '<div class="field"><div class="row sc-row">' +
      '<select id="sc-action" class="prof-select" aria-label="快捷键动作">' +
        '<option value="shot">截图</option>' +
        '<option value="record">录制屏幕（录制中再按停止）</option>' +
        '<option value="clip">摘录网址</option>' +
        '<option value="longshot">长截图（网页整页）</option>' +
        '<option value="show">显示/隐藏主窗口</option>' +
      '</select>' +
      '<select id="sc-combo" class="prof-select" aria-label="快捷键组合">' +
        SHORTCUT_OPTIONS.map(([v, label]) => '<option value="' + esc(v) + '">' + esc(label) + '</option>').join('') +
      '</select>' +
    '</div><div class="hint shortcut-state" data-key=""></div></div>' +
    '<div class="section-title">悬浮窗</div>' +
    '<div class="field"><label style="display:flex;align-items:center;gap:6px;font-size:13px;color:#374151"><input type="checkbox" id="set-floatbar"' + (s.floatbar !== false ? ' checked' : '') + '>最小化主窗口时在屏幕边缘显示悬浮操作条</label><div class="hint">关闭后最小化只隐藏到托盘，用托盘菜单或「显示/隐藏」快捷键唤回</div></div>' +
    '<div class="section-title">局域网同步（手机连同一 Wi-Fi）</div>' +
    '<div class="field"><label style="display:flex;align-items:center;gap:6px;font-size:13px;color:#374151"><input type="checkbox" id="set-sync"' + (s.sync && s.sync.enabled ? ' checked' : '') + '>开启同步服务，允许手机读取与写入笔记库</label>' +
    '<label style="display:flex;align-items:center;gap:6px;font-size:13px;color:#374151;margin-top:6px"><input type="checkbox" id="set-sync-auto"' + (!(s.sync && s.sync.auto === false) ? ' checked' : '') + '>允许手机端自动同步（手机端也必须勾选「打开应用时自动同步」）</label>' +
    '<div class="row" style="margin-top:8px"><input type="text" id="set-sync-port" value="' + esc(String((s.sync && s.sync.port) || 47821)) + '" placeholder="端口，默认 47821"><button class="pick-btn" id="sync-token-gen" type="button">生成配对码</button></div>' +
    '<div class="row" style="margin-top:8px"><input type="text" id="set-sync-token" value="' + esc((s.sync && s.sync.token) || '') + '" placeholder="配对码（手机端填同一个；留空则不校验）"></div>' +
    '<div class="row" style="margin-top:8px"><button class="pick-btn" id="sync-qr" type="button">生成配对二维码</button><span style="font-size:12px;color:#6b7280">手机端设置里点「扫码配对」直接扫此码</span></div>' +
    '<div id="sync-qr-box" class="hidden" style="margin-top:8px;text-align:center"><img id="sync-qr-img" alt="配对二维码" style="width:180px;height:180px;border-radius:8px"><div class="hint" id="sync-qr-text"></div></div>' +
    '<div class="row" style="margin-top:8px"><button class="pick-btn" id="clean-conflicts" type="button"' + (cc ? '' : ' disabled') + '>🧹 清理冲突副本（' + cc + ' 个）</button><span class="hint" style="margin:0">清理历史遗留的 *.conflict-* 副本（移入系统回收站）</span></div>' +
    '<div class="hint" id="sync-status">正在读取服务状态…</div></div>' +
    '<div class="section-title">摘录：需登录的网站</div>' +
    '<div class="field"><div class="row"><input type="text" id="set-login-url" placeholder="https://blog.csdn.net"><button class="pick-btn" id="btn-login-site" type="button">打开登录窗口</button></div>' +
    '<div class="hint">CSDN、公众号等要登录才看全文的站点：在这里登录一次，登录状态会保存在本机，之后「摘录」直接复用</div></div>' +
    '<div class="section-title">笔记本目录</div>' +
    '<div class="field"><div class="row"><input type="text" id="set-dir" value="' + esc(s.notebookDir || info.notebookDir) + '"><button class="pick-btn" id="pick-dir">选择…</button></div><div class="hint">md 文件与 assets 附件都保存在此目录</div></div>' +
    '<div class="section-title">翻译通道</div>' +
    '<div class="field"><label style="display:flex;align-items:center;gap:6px;font-size:13px;color:#374151;margin-bottom:6px"><input type="radio" name="tr-mode" value="api"' + ((s.api.translator || 'api') === 'api' ? ' checked' : '') + '>API 接口（用下方密钥，译文质量更好）</label>' +
    '<label style="display:flex;align-items:center;gap:6px;font-size:13px;color:#374151"><input type="radio" name="tr-mode" value="free"' + (s.api.translator === 'free' || s.api.translator === 'edge' ? ' checked' : '') + '>免费在线翻译（无需密钥，有每日额度）</label>' +
    '<div class="hint">免费通道只能翻译文字；图片里的字请先右键「提取文字（OCR）」再翻译。注：微软 Edge 免费翻译接口已被微软下线，此通道改用 MyMemory 公共接口</div></div>' +
    '<div class="section-title">AI 服务（OpenAI 兼容接口，用于翻译与语音转写）</div>' +
    '<div class="field"><label>已保存配置</label><div class="row"><select id="prof-select" class="prof-select"><option value="">（未选择）</option></select><button class="pick-btn" id="prof-apply" type="button">启用此配置</button></div>' +
    '<div class="row" style="margin-top:8px"><input type="text" id="prof-name" placeholder="新配置名称，如：百炼-qwen-plus"><button class="pick-btn" id="prof-save" type="button">保存当前配置</button><button class="pick-btn" id="prof-del" type="button">删除</button></div>' +
    '<div class="hint" id="prof-hint">选下拉自动填入下方输入框，点「启用此配置」立即切换生效</div></div>' +
    '<div class="field"><label>API 地址 baseUrl</label><input type="text" id="set-base" value="' + esc(s.api.baseUrl) + '"><div class="hint">如百炼兼容模式 https://dashscope.aliyuncs.com/compatible-mode/v1</div></div>' +
    '<div class="field"><label>API 密钥（只存本机，不会上传）</label><input type="password" id="set-key" value="' + esc(s.api.apiKey) + '" placeholder="sk-…"></div>' +
    '<div class="field"><label>翻译模型</label><div class="row model-row"><input type="text" id="set-model" value="' + esc(s.api.model) + '" placeholder="填入密钥后自动获取，也可手动输入" autocomplete="off"><button class="pick-btn" id="fetch-models" type="button">获取列表</button><div id="model-panel" class="model-panel hidden"></div></div><div class="hint" id="model-hint">填入 API 地址与密钥后自动获取可用模型</div></div>' +
    '<div class="field"><label>语音转写模型</label><div class="row model-row"><input type="text" id="set-asr" value="' + esc(s.api.asrModel) + '" placeholder="可点「获取列表」后下拉选择，也可手动输入" autocomplete="off"><button class="pick-btn" id="fetch-asr-models" type="button">获取列表</button><div id="asr-model-panel" class="model-panel hidden"></div></div><div class="hint" id="asr-model-hint">与翻译模型共用同一服务，获取后可从下拉框选择转写模型</div><div class="hint">百炼填 qwen-audio-3.0-asr-flash（走原生接口）；其它服务需支持 /audio/transcriptions</div></div>';
  showModal('设置', body, async () => {
    const dirVal = val('set-dir');
    const ns = {
      shortcuts: Object.assign({}, sc, { [val('sc-action')]: val('sc-combo') }), // 只改当前选中的动作，其余沿用原值
      floatbar: document.getElementById('set-floatbar').checked,
      notebookDir: (!s.notebookDir && dirVal === info.notebookDir) ? '' : dirVal,
      api: { baseUrl: val('set-base'), apiKey: val('set-key'), model: val('set-model'), asrModel: val('set-asr'), translator: (document.querySelector('input[name="tr-mode"]:checked') || {}).value || 'api' },
      sync: { enabled: document.getElementById('set-sync').checked, auto: document.getElementById('set-sync-auto').checked, port: parseInt(val('set-sync-port'), 10) || 47821, token: val('set-sync-token') }
    };
    await window.api.saveSettings(ns);
    info = await window.api.appInfo();
    updateBase(); await refreshTree();
    await refreshShortcutWarn();
    toast('设置已保存，快捷键已生效');
  }, triggerEl);
  // 快捷键下拉联动：选动作→带出当前组合，选组合→即时显示生效状态
  const scAction = document.getElementById('sc-action'), scCombo = document.getElementById('sc-combo');
  const syncScCombo = () => { scCombo.value = sc[scAction.value] || ''; refreshShortcutStates(); };
  scAction.addEventListener('change', syncScCombo);
  scCombo.addEventListener('change', () => {
    const node = modalBody.querySelector('.shortcut-state');
    if (node) node.dataset.key = scAction.value;
    refreshShortcutStates();
  });
  syncScCombo();
  document.getElementById('pick-dir').addEventListener('click', async () => { const d = await window.api.pickDir(); if (d) document.getElementById('set-dir').value = d; });
  // 摘录登录：打开共用会话的登录窗口，登录后摘录自动带上登录状态
  document.getElementById('btn-login-site').addEventListener('click', async () => {
    const u = document.getElementById('set-login-url').value.trim();
    try {
      await window.api.loginSite(u);
      toast('已打开登录窗口：登录完成后关闭它即可');
    } catch (e) { toast('打开失败：' + e.message, 'error'); }
  });
  // 局域网同步：随机 6 位配对码 + 状态刷新（服务在保存设置后按新配置重启）
  document.getElementById('sync-token-gen').addEventListener('click', () => {
    document.getElementById('set-sync-token').value = String(Math.floor(100000 + Math.random() * 900000));
  });
  // 生成配对二维码：手机端扫码即可自动填地址与配对码
  document.getElementById('sync-qr').addEventListener('click', async () => {
    const box = document.getElementById('sync-qr-box');
    const img = document.getElementById('sync-qr-img');
    const cap = document.getElementById('sync-qr-text');
    const r = await window.api.syncPairing();
    if (!r || !r.qr) { toast('二维码生成失败，请先保存设置并开启同步服务', 'error'); return; }
    img.src = r.qr;
    cap.textContent = '手机连同一 Wi-Fi 后扫码：' + r.host + ':' + r.port + (r.token ? '（含配对码）' : '（免配对码）');
    box.classList.remove('hidden');
  });
  document.getElementById('clean-conflicts').addEventListener('click', async () => {
    const ok = await confirmModal('清理冲突副本', '确定把本机的 ' + cc + ' 个 *.conflict-* 冲突副本移入系统回收站吗？<br>只会清理本机文件，不会影响两端正常同步。');
    if (!ok) return;
    hideModal(); // 确认框会顶掉设置页，先关闭再执行
    try {
      const n = await window.api.cleanConflicts();
      await refreshTree();
      toast('已清理 ' + n + ' 个冲突副本（可在系统回收站恢复）');
    } catch (e) { toast('清理失败：' + e.message, 'error'); }
  });
  const refreshSyncStatus = async () => {
    const el = document.getElementById('sync-status');
    if (!el) return;
    const st = await window.api.syncStatus();
    if (!st.running) { el.textContent = st.enabled ? ('服务未运行：' + (st.error || '正在启动')) : '未开启'; return; }
    const addr = (st.addresses || []).map((a) => a + ':' + st.port).join(' / ') || ('本机:' + st.port);
    el.textContent = '服务运行中 · ' + addr + (st.mdns ? ' · mDNS 已广播' : ' · 未广播（可手输地址）') + (st.token ? ' · 需配对码' : ' · 免配对码');
  };
  await refreshSyncStatus();
  let modelsLoading = false, modelList = [];
  const modelTargets = [
    { input: 'set-model', panel: 'model-panel', hint: 'model-hint', btn: 'fetch-models', filtering: false },
    { input: 'set-asr', panel: 'asr-model-panel', hint: 'asr-model-hint', btn: 'fetch-asr-models', filtering: false }
  ];
  const renderPanel = (cfg) => {
    const panel = document.getElementById(cfg.panel), input = document.getElementById(cfg.input);
    if (!panel || !input) return;
    const kw = cfg.filtering ? (input.value || '').trim().toLowerCase() : '';
    const list = modelList.filter((m) => !kw || m.toLowerCase().includes(kw));
    panel.innerHTML = list.length ? list.map((m) => '<div class="model-opt" data-v="' + esc(m) + '">' + esc(m) + '</div>').join('') : '<div class="model-empty">' + (modelList.length ? '无匹配模型' : '尚无模型列表，请点「获取列表」') + '</div>';
    panel.classList.remove('hidden'); panel.scrollTop = 0;
  };
  const closePanel = (cfg) => { const p = document.getElementById(cfg.panel); if (p) p.classList.add('hidden'); };
  const closeAllPanels = () => { modelTargets.forEach(closePanel); };
  const fetchModels = async (silent, triggerCfg) => {
    if (modelsLoading) return;
    const base = val('set-base'), key = val('set-key');
    const hints = modelTargets.map((c) => document.getElementById(c.hint));
    if (!key) { if (!silent) toast('请先填写 API 密钥', 'error'); return; }
    modelsLoading = true;
    hints.forEach((h) => { if (h) h.textContent = '正在获取模型列表…'; });
    const r = await window.api.listModels({ baseUrl: base, apiKey: key });
    modelsLoading = false;
    if (!r.ok) { hints.forEach((h) => { if (h) h.textContent = '获取失败：' + r.error; }); return; }
    modelList = r.models;
    const msg = '已获取 ' + r.models.length + ' 个模型，点击输入框可下拉翻选（滚轮可滚）';
    hints.forEach((h) => { if (h) h.textContent = msg; });
    for (const cfg of modelTargets) { const cur = document.getElementById(cfg.input); if (cur && !cur.value && r.models.length) cur.value = r.models[0]; }
    if (!silent) { const t = triggerCfg || modelTargets[0]; t.filtering = false; renderPanel(t); toast('已获取 ' + r.models.length + ' 个模型'); }
  };
  for (const cfg of modelTargets) {
    const input = document.getElementById(cfg.input), panel = document.getElementById(cfg.panel), btn = document.getElementById(cfg.btn);
    btn.addEventListener('click', () => fetchModels(false, cfg));
    input.addEventListener('mousedown', (e) => {
      e.preventDefault(); closeAllPanels();
      if (!modelList.length) { fetchModels(true); return; }
      if (!panel.classList.contains('hidden')) { closePanel(cfg); return; }
      input.focus(); cfg.filtering = false; renderPanel(cfg);
    });
    input.addEventListener('input', () => { if (!modelList.length) return; cfg.filtering = true; renderPanel(cfg); });
    panel.addEventListener('mousedown', (e) => {
      const opt = e.target.closest('.model-opt');
      if (!opt) return;
      e.preventDefault(); input.value = opt.dataset.v; closePanel(cfg);
    });
  }
  document.addEventListener('mousedown', (e) => {
    if (modelTargets.every((c) => { const p = document.getElementById(c.panel); return !p || p.classList.contains('hidden'); })) return;
    const inTarget = modelTargets.some((c) => { const p = document.getElementById(c.panel), b = document.getElementById(c.btn); return e.target === document.getElementById(c.input) || (p && p.contains(e.target)) || e.target === b; });
    if (!inTarget) closeAllPanels();
  });
  for (const id of ['set-key', 'set-base']) { const el = document.getElementById(id); el.addEventListener('change', () => fetchModels(true)); }
  if (val('set-key')) fetchModels(true);
  let profiles = Array.isArray(s.apiProfiles) ? s.apiProfiles.slice() : [];
  const profSelect = document.getElementById('prof-select'), profHint = document.getElementById('prof-hint');
  const renderProfiles = (selectedId) => { profSelect.innerHTML = '<option value="">（未选择）</option>' + profiles.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join(''); if (selectedId) profSelect.value = selectedId; };
  renderProfiles('');
  profSelect.addEventListener('change', () => {
    const p = profiles.find((x) => x.id === profSelect.value);
    if (!p) { profHint.textContent = '选下拉自动填入下方输入框，点「启用此配置」立即切换生效'; return; }
    document.getElementById('set-base').value = p.baseUrl || '';
    document.getElementById('set-key').value = p.apiKey || '';
    document.getElementById('set-model').value = p.model || '';
    document.getElementById('set-asr').value = p.asrModel || '';
    modelList = []; closeAllPanels();
    profHint.textContent = '已填入配置「' + p.name + '」，点「启用此配置」生效';
  });
  document.getElementById('prof-save').addEventListener('click', async () => {
    const nameInput = document.getElementById('prof-name'), name = (nameInput.value || '').trim();
    if (!name) { toast('请先填写配置名称', 'error'); nameInput.focus(); return; }
    const cfg = { baseUrl: val('set-base'), apiKey: val('set-key'), model: val('set-model'), asrModel: val('set-asr') };
    if (!cfg.baseUrl) { toast('请先填写 API 地址', 'error'); return; }
    const exist = profiles.find((x) => x.name === name);
    let savedId;
    if (exist) { Object.assign(exist, cfg); savedId = exist.id; } else { const item = { id: 'p' + Date.now(), name, ...cfg }; profiles.push(item); savedId = item.id; }
    s.apiProfiles = profiles;
    await window.api.saveSettings({ ...s, apiProfiles: profiles, api: { ...s.api, ...cfg } });
    renderProfiles(savedId); nameInput.value = '';
    profHint.textContent = exist ? '已更新配置「' + name + '」' : '已保存配置「' + name + '」';
    toast(exist ? '配置已更新' : '配置已保存');
  });
  document.getElementById('prof-apply').addEventListener('click', async () => {
    const p = profiles.find((x) => x.id === profSelect.value);
    if (!p) { toast('请先在下拉框选择一个配置', 'error'); return; }
    document.getElementById('set-base').value = p.baseUrl || '';
    document.getElementById('set-key').value = p.apiKey || '';
    document.getElementById('set-model').value = p.model || '';
    document.getElementById('set-asr').value = p.asrModel || '';
    const api = { ...s.api, baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model, asrModel: p.asrModel };
    await window.api.saveSettings({ ...s, apiProfiles: profiles, api });
    s.api = api; modelList = []; closeAllPanels();
    profHint.textContent = '已启用配置「' + p.name + '」，可关闭设置页直接使用';
    toast('已启用配置「' + p.name + '」');
  });
  document.getElementById('prof-del').addEventListener('click', async () => {
    const p = profiles.find((x) => x.id === profSelect.value);
    if (!p) { toast('请先选择要删除的配置', 'error'); return; }
    profiles = profiles.filter((x) => x.id !== p.id);
    s.apiProfiles = profiles;
    await window.api.saveSettings({ ...s, apiProfiles: profiles });
    renderProfiles('');
    profHint.textContent = '已删除配置「' + p.name + '」（当前生效配置不受影响）';
    toast('已删除配置');
  });
}
// 快捷键下拉选项：空 = 禁用，Ctrl+Alt+1..5 覆盖五个动作，避免 5 个输入框占用过多设置页空间
const SHORTCUT_OPTIONS = [['', '禁用'], ['Ctrl+Alt+1', 'Ctrl + Alt + 1'], ['Ctrl+Alt+2', 'Ctrl + Alt + 2'], ['Ctrl+Alt+3', 'Ctrl + Alt + 3'], ['Ctrl+Alt+4', 'Ctrl + Alt + 4'], ['Ctrl+Alt+5', 'Ctrl + Alt + 5']];
const SHORTCUT_LABELS = { shot: '截图', record: '录屏', clip: '摘录', longshot: '长截图', show: '显示/隐藏窗口' };
async function refreshShortcutWarn() {
  const el = document.getElementById('shortcut-warn');
  if (!el) return;
  let st;
  try { st = await window.api.shortcutStatus(); } catch (e) { return; }
  const bad = Object.entries(st || {}).filter(([, v]) => v && !v.ok);
  if (!bad.length) { el.classList.add('hidden'); return; }
  const names = bad.map(([k, v]) => (SHORTCUT_LABELS[k] || k) + ' ' + v.accel).join('、');
  el.innerHTML = '<span class="warn-text">⚠ 这些快捷键被其它软件占用，按下不会触发本软件：<b>' + esc(names) + '</b>（可用下方按钮改用未占用的组合，或点「打开设置」手动改）</span>' +
    '<button class="primary" id="fix-shortcuts">一键改用可用快捷键</button>' +
    '<button id="warn-open-settings">打开设置</button>';
  el.classList.remove('hidden');
  document.getElementById('warn-open-settings').addEventListener('click', (e) => openSettings(e.currentTarget));
  document.getElementById('fix-shortcuts').addEventListener('click', async () => {
    const r = await window.api.shortcutAutofix();
    const list = Object.entries(r.fixes || {}).map(([k, v]) => (SHORTCUT_LABELS[k] || k) + ' → ' + v).join('、');
    toast(list ? '已改用：' + list : '未找到可用组合，请在设置页手动指定', list ? 'info' : 'error');
    await refreshShortcutWarn(); await refreshShortcutStates();
  });
}
async function refreshShortcutStates() {
  let st;
  try { st = await window.api.shortcutStatus(); } catch (e) { return; }
  for (const node of document.querySelectorAll('.shortcut-state')) {
    const act = document.getElementById('sc-action');
    const key = (node.dataset.key || (act && act.value)) || '';
    const v = st && st[key];
    if (!v) { node.textContent = ''; continue; }
    node.textContent = v.disabled ? '已禁用（不注册）' : (v.ok ? '✓ 已生效' : '✗ 被其它软件占用，按下不会触发');
    node.style.color = v.disabled ? '#9ca3af' : (v.ok ? '#059669' : '#dc2626');
  }
}
function val(id) { const el = document.getElementById(id); return el ? el.value.trim() : ''; }

const actionsEl = document.getElementById('actions');
actionsEl.addEventListener('pointermove', (e) => { const r = actionsEl.getBoundingClientRect(); actionsEl.style.setProperty('--mx', (e.clientX - r.left) + 'px'); actionsEl.style.setProperty('--my', (e.clientY - r.top) + 'px'); });
document.getElementById('btn-new-file').addEventListener('click', () => newFile(currentDir()));
document.getElementById('btn-new-folder').addEventListener('click', () => newFolder(currentDir()));
document.getElementById('btn-settings').addEventListener('click', (e) => openSettings(e.currentTarget));
function clearEditor() {
  currentFile = ''; window.api.setCurrentFile(''); currentNameEl.textContent = '未打开文件'; editorWrap.classList.remove('has-file'); vditor.setValue(''); docPathEl.classList.add('hidden'); docAbsPath = '';
}
document.getElementById('btn-open-folder').addEventListener('click', async () => {
  const r = await window.api.openFolder();
  if (!r.ok) { if (!r.canceled) toast('打开文件夹失败：' + r.error, 'error'); return; }
  phoneMode = false; browseInfo = r.roots; clearEditor(); await refreshTree();
  toast('已打开文件夹');
});
document.getElementById('btn-phone').addEventListener('click', async () => {
  phoneMode = !phoneMode;
  await refreshTree();
});
document.getElementById('btn-browse-back').addEventListener('click', async () => {
  if (phoneMode) { phoneMode = false; await refreshTree(); return; }
  const r = await window.api.resetBrowse(); browseInfo = r.roots; clearEditor(); await refreshTree(); toast('已返回我的笔记');
});
window.api.onBrowseChanged(async (roots) => { browseInfo = roots; await refreshTree(); });
document.getElementById('btn-shot').addEventListener('click', () => window.api.shot());
document.getElementById('btn-record').addEventListener('click', () => window.api.record());
// ---- 摘录：输入网址 → 抓网页正文 → 插入当前文档 ----
async function extractFromUrl() {
  if (!currentFile) { toast('请先打开一个笔记再摘录', 'error'); return; }
  const url = await promptModal('摘录', '', '粘贴网址，例如 https://example.com/post');
  if (!url) return;
  toast('正在抓取网页…');
  let r;
  try { r = await window.api.extractUrl(url); } catch (e) { toast('抓取失败：' + e.message, 'error'); return; }
  if (!r || !r.ok) { toast((r && r.error) || '抓取失败', 'error'); return; }
  appendToDoc('\n\n' + r.markdown);
  if (vditor.getValue().indexOf(r.markdown.slice(0, 80)) < 0) {
    vditor.setValue(vditor.getValue() + '\n\n' + r.markdown);
  }
  await flushSave();
  toast('已摘录网页正文（' + r.markdown.length + ' 字）');}
document.getElementById('btn-extract').addEventListener('click', extractFromUrl);
window.api.onOpenExtract(() => extractFromUrl());
// ---- 长截图：网址（默认预填剪贴板）→ 确认 → 立即打开网页 → 等 30 秒加载 → 自动下滚拼接一张图 ----
async function longShotFromPrompt(defText) {
  const url = await promptModal('长截图', defText, '粘贴网址，例如 https://example.com/post'); // 默认带出剪贴板里的网址
  if (!url) return;
  toast('正在打开网址：等待页面加载 30 秒后自动下滚截图…');
  try { await window.api.longShotUrl(url.trim()); } catch (e) { toast('长截图失败：' + e.message, 'error'); return; }
  await flushSave(); } // 主进程完成后立即落盘，避免中断丢内容（成功提示由主进程 toast）
document.getElementById('btn-longshot').addEventListener('click', () => longShotFromPrompt(''));
window.api.onOpenLongshot((text) => longShotFromPrompt(text)); // 全局快捷键在剪贴板无网址时带文本唤起
document.getElementById('btn-translate').addEventListener('click', doTranslate);
const openDocPath = async () => { if (!docAbsPath) return; const r = await window.api.showItem(docAbsPath); if (!r.ok) toast('无法打开所在文件夹：' + (r.error || ''), 'error'); };
btnOpenPath.addEventListener('click', openDocPath);
docPathValueEl.addEventListener('click', openDocPath);

window.api.onToast((t) => toast(t.msg, t.kind));
window.api.onOpenSettings(() => openSettings());
document.getElementById('win-min').addEventListener('click', () => window.api.winMinimize());
document.getElementById('win-max').addEventListener('click', () => window.api.winMaximize());
document.getElementById('win-close').addEventListener('click', () => window.api.winClose());
window.api.onWinState((st) => { const b = document.getElementById('win-max'); if (b) b.textContent = st && st.maximized ? '❐' : '□'; });
document.getElementById('titlebar-drag').addEventListener('dblclick', () => window.api.winMaximize());

// 窗口重新获得焦点时刷新树：手机端刚推送过来的改动能及时出现
let focusRefreshTimer = null;
window.addEventListener('focus', () => {
  clearTimeout(focusRefreshTimer);
  focusRefreshTimer = setTimeout(() => {
    const mask = document.getElementById('modal-mask');
    if (mask && mask.classList.contains('hidden')) refreshTree();
  }, 600);
});

// 手机端写入/删除后主进程会推送 tree:changed，这里合并刷新（设置弹窗打开/正在改名时跳过）
let syncRefreshTimer = null;
async function reloadCurrentIfRemoteChanged() { // 远端更新了当前打开的文档时同步刷新编辑器
  if (!currentFile || !vditorReady) return;
  try {
    if (vditor.getValue() !== lastSavedContent) return; // 本地有未保存改动：保留本地编辑，稍后自动保存上传
    const content = await window.api.read(currentFile);
    if (content === lastSavedContent) return;
    vditor.setValue(content);
    lastSavedContent = content;
    saveStateEl.textContent = '';
  } catch (e) { /* 文件被删除/改名时忽略 */ }
}
window.api.onTreeChanged(() => {
  clearTimeout(syncRefreshTimer);
  syncRefreshTimer = setTimeout(async () => {
    const mask = document.getElementById('modal-mask');
    if (mask && !mask.classList.contains('hidden')) return; // 设置/确认弹窗打开时不打断
    if (document.querySelector('#tree input.rename')) return; // 正在行内改名时不打断
    await refreshTree();
    await reloadCurrentIfRemoteChanged();
  }, 350);
});

(async function init() {
  info = await window.api.appInfo();
  document.getElementById('app-version').textContent = 'v' + info.version;
  updateBase();
  await initEditor();
  await readyPromise;
  await refreshTree();
  await refreshShortcutWarn();
  const last = localStorage.getItem('lastFile');
  if (last) { try { await openFile(last); } catch (e) { localStorage.removeItem('lastFile'); } }
})();
