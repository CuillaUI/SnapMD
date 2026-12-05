// app.js —— SnapMD 主界面逻辑：文件树管理、Vditor 所见即所得编辑、右键菜单、OCR/翻译交互、设置页
/* global Vditor */ // 声明全局 Vditor（由 index.html 的 script 标签引入）

// ---- DOM 引用 ----
const treeEl = document.getElementById('tree'); // 文件树容器
const editorWrap = document.getElementById('editor-wrap'); // 编辑器容器
const currentNameEl = document.getElementById('current-name'); // 当前文件名显示
const saveStateEl = document.getElementById('save-state'); // 保存状态显示
const ctxMenu = document.getElementById('ctx-menu'); // 右键菜单
const modalMask = document.getElementById('modal-mask'); // 模态遮罩
const modalTitle = document.getElementById('modal-title'); // 模态标题
const modalBody = document.getElementById('modal-body'); // 模态内容
const modalOk = document.getElementById('modal-ok'); // 模态确定按钮
const modalCancel = document.getElementById('modal-cancel'); // 模态取消按钮
const toastEl = document.getElementById('toast'); // 提示条
const docPathEl = document.getElementById('doc-path'); // 文档实际路径显示区（打开文件后显示）
const docPathValueEl = document.getElementById('doc-path-value'); // 路径文本
const btnOpenPath = document.getElementById('btn-open-path'); // “打开路径”按钮

// ---- 全局状态 ----
let info = null; // 应用信息（appRoot/notebookDir/version）
let docAbsPath = ''; // 当前打开文件的本地实际绝对路径（用于“打开路径”定位资源管理器）
let vditor = null; // Vditor 编辑器实例
let vditorReady = false; // 编辑器是否初始化完成
let readyResolve = null; // 就绪 Promise 的 resolve
const readyPromise = new Promise((r) => { readyResolve = r; }); // 编辑器就绪信号
let currentFile = ''; // 当前打开的 md 文件（相对笔记本根目录）
let expanded = new Set(); // 展开的文件夹集合
let saveTimer = null; // 保存防抖定时器
let toastTimer = null; // 提示条定时器
let modalOkCb = null; // 当前模态确定回调
let promptResolve = null; // 输入模态的 Promise resolve

// base 元素：让 md 中的相对路径（assets/...）按当前文件所在目录解析
const baseEl = document.createElement('base'); // 创建 base 标签
document.head.appendChild(baseEl); // 挂到 head

// ---- 路径工具 ----
// 当前文件所在目录（相对根目录，根目录为空串）
function currentDir() { return currentFile.includes('/') ? currentFile.slice(0, currentFile.lastIndexOf('/')) : ''; } // 截取目录部分
// 把相对 md 目录的路径解析为相对根目录的路径（处理 ../ 与 .）
function resolveRel(baseDir, p) {
  if (/^(https?:|file:|data:)/i.test(p)) return null; // 远程/data 路径无法映射到本地文件
  const parts = (baseDir ? baseDir.split('/') : []).concat(p.split('/')); // 拼接基础目录与相对路径
  const out = []; // 规范化栈
  for (const seg of parts) { // 逐段处理
    if (seg === '..') out.pop(); // 上级目录弹栈
    else if (seg && seg !== '.') out.push(seg); // 有效段入栈
  }
  return out.join('/'); // 拼回相对路径
}
// 把根目录相对路径换算为相对某个 md 目录的路径（插入资产引用时用）
function relFromRoot(rootRel, baseDir) {
  const a = baseDir ? baseDir.split('/') : []; // 基础目录段
  const b = rootRel.split('/'); // 目标路径段
  let i = 0; // 公共前缀长度
  while (i < a.length && i < b.length && a[i] === b[i]) i++; // 求公共前缀
  return '../'.repeat(a.length - i) + b.slice(i).join('/'); // 回退剩余层数+目标剩余段
}
// HTML 转义（模态框填充用户输入防注入）
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); } // 转义四个关键字符
// 更新 base href 指向当前 md 所在目录的 file URL
function updateBase() {
  const dir = currentDir(); // 当前目录
  const abs = info.notebookDir + (dir ? '\\' + dir.replace(/\//g, '\\') : ''); // 拼绝对路径
  baseEl.href = 'file:///' + abs.replace(/\\/g, '/') + '/'; // 转 file URL 并设 base
}

// ---- 提示条 ----
function toast(msg, kind) {
  toastEl.textContent = msg; // 设置文案
  toastEl.className = kind === 'error' ? 'error' : ''; // 错误红底
  clearTimeout(toastTimer); // 清旧定时器
  toastTimer = setTimeout(() => { toastEl.className = 'hidden'; }, kind === 'error' ? 6000 : 3000); // 错误显示更久
}

// ---- 文件树 ----
// 刷新整棵树（小规模笔记本全量重绘最简单可靠）
async function refreshTree() {
  browseInfo = await window.api.browseRoots(); // 拉取当前根信息（笔记库/外部目录）
  updateBrowseBar(); // 更新浏览模式提示条
  if (classifyMode) { await renderClassifyView(); return; } // 分类视图另行渲染
  const nodes = await window.api.tree(); // 拉取目录树
  treeEl.innerHTML = ''; // 清空
  await renderRecentFolders(); // 最近打开的外部文件夹（置顶分组，点击直达）
  treeEl.appendChild(renderNodes(nodes)); // 渲染根层
  markActive(); // 高亮当前文件
}
// 渲染「最近打开」分组：历史外部文件夹列表（主进程已过滤掉不存在的目录）
async function renderRecentFolders() {
  const list = await window.api.recentFolders(); // 读仍存在的历史路径（最新在前）
  if (!list.length) return; // 无历史不渲染
  const box = document.createElement('div'); // 分组容器
  const head = document.createElement('div'); // 分组标题
  head.className = 'cls-head'; // 复用分类视图的标题样式
  head.textContent = '🕘 最近打开'; // 标题文案
  box.appendChild(head); // 标题入容器
  for (const dir of list) { // 每个历史路径一行
    const row = document.createElement('div'); // 行元素
    row.className = 'tree-item recent-item'; // 复用节点行样式 + 历史项弱化色
    row.title = dir; // 悬停显示完整路径
    const arrow = document.createElement('span'); // 箭头占位（对齐普通节点）
    arrow.className = 'arrow'; // 样式
    const icon = document.createElement('span'); // 图标
    icon.className = 'ticon'; // 样式
    icon.textContent = '📂'; // 文件夹图标
    const name = document.createElement('span'); // 名称
    name.className = 'tname'; // 样式
    name.textContent = dir.split(/[\\/]/).pop(); // 只显示文件夹名（完整路径在悬停提示里）
    row.append(arrow, icon, name); // 组装行
    row.addEventListener('click', async () => { // 点击直接打开该外部文件夹
      const r = await window.api.openRecent(dir); // 主进程切换浏览根并置顶该记录
      if (!r.ok) { toast('打开失败（目录可能已删除）：' + r.error, 'error'); await refreshTree(); return; } // 失败提示并刷新（失效项自动消失）
      classifyMode = false; // 退出分类视图
      browseInfo = r.roots; // 记录新根
      clearEditor(); // 清空编辑器（旧文件不在新目录里）
      await refreshTree(); // 渲染新目录的文件树
    });
    box.appendChild(row); // 行入分组
  }
  treeEl.appendChild(box); // 分组入树容器（在文件树之前）
}
// ---- 本地文件夹浏览 / 自动分类视图状态 ----
let browseInfo = null; // {notebook, browse, isExternal}
let classifyMode = false; // 是否处于自动分类视图
// 更新侧栏顶部提示条：外部文件夹 / 分类视图 各自提示与“返回”
function updateBrowseBar() {
  const bar = document.getElementById('browse-bar'); // 提示条
  const label = document.getElementById('browse-label'); // 文本
  const back = document.getElementById('btn-browse-back'); // 返回按钮
  if (classifyMode) { // 分类视图
    label.textContent = '🗂 自动分类视图（仅视图分组，不移动、不改名任何文件）'; // 说明不改文件
    back.textContent = '返回文件视图'; // 按钮文案
    bar.classList.remove('hidden'); // 显示
    return; // 结束
  }
  if (browseInfo && browseInfo.isExternal) { // 外部文件夹
    label.textContent = '📂 正在浏览：' + browseInfo.browse; // 显示路径
    back.textContent = '返回我的笔记'; // 按钮文案
    bar.classList.remove('hidden'); // 显示
    return; // 结束
  }
  bar.classList.add('hidden'); // 普通笔记本模式不显示
}
// 渲染自动分类视图：按【内容主题】分组（提示词/编程代码/股票理财/娱乐新闻/学习考试…），每项标注形态
async function renderClassifyView() {
  treeEl.innerHTML = '<div class="cls-head">正在分析内容主题…（配置了 API 密钥时会用 AI 判断）</div>'; // 进行中提示
  const r = await window.api.classifyScan(); // 扫描并按内容主题分类
  treeEl.innerHTML = ''; // 清空
  if (!r || !r.ok) { treeEl.innerHTML = '<div class="cls-head">分类失败</div>'; return; } // 失败提示
  if (!r.items.length) { treeEl.innerHTML = '<div class="cls-head">这个目录里没有 md 文件</div>'; return; } // 空目录
  const order = (r.categories && r.categories.length) ? r.categories : ['提示词', '编程代码', '股票理财', '娱乐新闻', '学习考试', '工作办公', '生活日常', '阅读剪藏', '其他']; // 类别顺序
  const groups = {}; // 分组收集
  for (const it of r.items) (groups[it.topic] = groups[it.topic] || []).push(it); // 按内容主题归组
  treeEl.appendChild(classifySummary(r)); // 顶部摘要（分类方式 / 回退原因）
  const icons = { 提示词: '✨', 编程代码: '💻', 股票理财: '📈', 娱乐新闻: '🎬', 学习考试: '📚', 工作办公: '💼', 生活日常: '🏠', 阅读剪藏: '🔖', 其他: '📁' }; // 各类图标
  for (const topic of order) { // 按固定顺序渲染
    const list = groups[topic]; // 该类文件
    if (!list || !list.length) continue; // 空类跳过
    const box = document.createElement('div'); // 分组容器
    box.className = 'cls-group'; // 样式
    const head = document.createElement('div'); // 分组标题
    head.className = 'cls-head'; // 样式
    head.innerHTML = '<span>' + (icons[topic] || '📄') + ' ' + esc(topic) + '</span><span class="cls-count">' + list.length + '</span>'; // 标题 + 数量
    box.appendChild(head); // 加入容器
    for (const it of list) { // 该类每个文件
      const row = document.createElement('div'); // 文件项
      row.className = 'cls-item' + (it.rel === currentFile ? ' active' : ''); // 打开中高亮
      row.title = it.rel + (it.byAi ? '｜AI 判定' : (it.hits && it.hits.length ? '｜关键词命中：' + it.hits.join('、') : '｜关键词判定')); // 悬停显示判定依据
      row.innerHTML = '<span class="cls-name">' + esc(it.name) + '</span>' +
        (it.form !== '文字' ? '<span class="cls-tag form">' + esc(it.form) + '</span>' : '') + // 形态标签（图片/视频/语音）
        (it.byAi ? '<span class="cls-tag ai">AI</span>' : ''); // AI 判定标记
      row.addEventListener('click', () => openFile(it.rel)); // 点击打开实际文件（路径不变）
      box.appendChild(row); // 加入分组
    }
    treeEl.appendChild(box); // 加入树容器
  }
  if (r.truncated) { // 超上限提示
    const tip = document.createElement('div'); // 提示
    tip.className = 'cls-head'; // 样式
    tip.textContent = '文件超过 ' + r.total + ' 个，仅分析前 200 个'; // 说明
    treeEl.appendChild(tip); // 追加
  }
}
// 分类视图顶部摘要：说明用 AI 还是关键词规则，以及回退原因
function classifySummary(r) {
  const box = document.createElement('div'); // 容器
  box.className = 'cls-summary'; // 样式
  const aiCount = r.items.filter((i) => i.byAi).length; // AI 判定数量
  box.textContent = (r.mode === 'ai'
    ? '🤖 AI 按内容主题分类（' + aiCount + '/' + r.items.length + '）'
    : '🔎 关键词规则分类（未配置 API 密钥或 AI 不可用）') + ' · 共 ' + r.items.length + ' 个文件'; // 摘要文本
  if (r.warning) { // 有回退原因
    const w = document.createElement('div'); // 提示行
    w.className = 'cls-warn'; // 样式
    w.textContent = '⚠ ' + r.warning; // 内容
    box.appendChild(w); // 追加
  }
  return box; // 返回
}
// 递归渲染节点列表为 ul
function renderNodes(nodes) {
  const ul = document.createElement('ul'); // 本层列表
  for (const n of nodes) { // 遍历节点
    const li = document.createElement('li'); // 列表项
    const row = document.createElement('div'); // 节点行
    row.className = 'tree-item'; // 样式类
    row.dataset.rel = n.rel; // 存相对路径
    row.dataset.type = n.type; // 存类型
    row.draggable = true; // 允许拖动
    const arrow = document.createElement('span'); // 折叠箭头
    arrow.className = 'arrow'; // 样式
    arrow.textContent = n.type === 'dir' ? (expanded.has(n.rel) ? '▼' : '▶') : ''; // 目录显示箭头
    const icon = document.createElement('span'); // 类型图标
    icon.className = 'ticon'; // 样式
    icon.textContent = n.type === 'dir' ? '📁' : '📄'; // 文件夹/文件图标
    const name = document.createElement('span'); // 名称
    name.className = 'tname'; // 样式
    name.textContent = n.name; // 文本
    row.append(arrow, icon, name); // 组装行
    li.appendChild(row); // 行入列表项
    // 点击：目录折叠/展开，文件打开
    row.addEventListener('click', () => { // 单击事件
      if (n.type === 'dir') { // 目录
        if (expanded.has(n.rel)) expanded.delete(n.rel); else expanded.add(n.rel); // 切换展开状态
        refreshTree(); // 重绘
      } else openFile(n.rel); // 文件打开
    });
    // 右键菜单
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); treeMenu(e, n); }); // 节点菜单
    // 拖动源
    row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/makenote', n.rel); e.dataTransfer.effectAllowed = 'move'; }); // 写入拖动数据
    // 目录作为放置目标
    if (n.type === 'dir') { // 仅目录可接收
      row.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/makenote')) { e.preventDefault(); row.classList.add('drop-target'); } }); // 高亮目标
      row.addEventListener('dragleave', () => row.classList.remove('drop-target')); // 离开取消高亮
      row.addEventListener('drop', async (e) => { // 放置
        e.preventDefault(); e.stopPropagation(); row.classList.remove('drop-target'); // 清高亮
        const src = e.dataTransfer.getData('text/makenote'); // 取拖动源
        if (!src || src === n.rel) return; // 空或自身忽略
        try { await window.api.move(src, n.rel); await refreshTree(); toast('已移动到 ' + n.name); } // 移动并刷新
        catch (err) { toast(err.message, 'error'); } // 失败提示（如移入自身子目录）
      });
    }
    // 展开的目录渲染子层
    if (n.type === 'dir' && expanded.has(n.rel)) li.appendChild(renderNodes(n.children || [])); // 递归子树
    ul.appendChild(li); // 节点入列表
  }
  return ul; // 返回本层
}
// 高亮当前打开文件
function markActive() {
  for (const el of treeEl.querySelectorAll('.tree-item')) el.classList.toggle('active', el.dataset.rel === currentFile); // 匹配当前文件
  moveTreeIndicator(); // 玻璃胶囊移动到新的选中项（带水滴形变）
}
// 玻璃胶囊元素（懒创建；refreshTree 清空 treeEl 后需重建）
let treeInd = null;
function ensureTreeIndicator() {
  if (treeInd && treeInd.isConnected) return treeInd; // 已存在且挂在树上
  treeInd = document.createElement('div'); // 创建胶囊
  treeInd.id = 'tree-ind'; // 供 CSS 定位
  treeEl.prepend(treeInd); // 放在树容器首位（绝对定位，不影响布局）
  return treeInd;
}
// 把胶囊移到当前选中项；有选中项时播放“拉长→流过去→回弹”动画
function moveTreeIndicator() {
  const active = treeEl.querySelector('.tree-item.active'); // 当前选中行
  const ind = ensureTreeIndicator(); // 胶囊元素
  if (!active) { ind.classList.remove('on'); return; } // 无选中则隐藏
  const r = active.getBoundingClientRect(); // 选中行视口位置
  const t = treeEl.getBoundingClientRect(); // 树容器视口位置
  const x = r.left - t.left + treeEl.scrollLeft; // 相对内容坐标 x（+滚动偏移）
  const y = r.top - t.top + treeEl.scrollTop; // 相对内容坐标 y
  ind.style.width = r.width + 'px'; // 宽度跟随
  ind.style.height = r.height + 'px'; // 高度跟随
  ind.style.setProperty('--ind-pos', 'translate(' + x + 'px,' + y + 'px)'); // 记录目标位移（供关键帧使用）
  ind.style.transform = 'translate(' + x + 'px,' + y + 'px)'; // 内联位移=动画结束后的落点
  const first = !ind.dataset.ready; // 首次定位不播放形变
  if (first) ind.dataset.ready = '1'; // 标记已就绪
  ind.classList.add('on'); // 显示
  if (!first) { // 非首次：重启动画（先清空再强制回流，保证重复触发）
    ind.style.animation = 'none'; // 清动画
    void ind.offsetWidth; // 强制回流
    ind.style.animation = 'indStretch .46s cubic-bezier(.34,1.56,.64,1)'; // 播放水滴形变
  }
}
// 树空白处接收拖动=移动到根目录
treeEl.addEventListener('dragover', (e) => { if (e.target === treeEl && e.dataTransfer.types.includes('text/makenote')) e.preventDefault(); }); // 根区允许放置
treeEl.addEventListener('drop', async (e) => { // 根区放置
  if (e.target !== treeEl) return; // 仅空白处
  e.preventDefault(); // 阻止默认
  const src = e.dataTransfer.getData('text/makenote'); // 取源
  if (!src) return; // 空忽略
  try { await window.api.move(src, ''); await refreshTree(); toast('已移动到根目录'); } // 移到根
  catch (err) { toast(err.message, 'error'); } // 失败提示
});

// ---- 文件打开与保存 ----
// 打开文件：先保存当前，再读新内容渲染
async function openFile(rel) {
  await flushSave(); // 保存旧文件
  const content = await window.api.read(rel); // 读新文件
  currentFile = rel; // 更新当前文件
  window.api.setCurrentFile(rel); // 同步给主进程（捕获内容插入目标）
  updateBase(); // 更新相对路径基准
  vditor.setValue(content); // 渲染内容
  currentNameEl.textContent = rel; // 显示文件名
  editorWrap.classList.add('has-file'); // 隐藏空态
  localStorage.setItem('lastFile', rel); // 记住上次打开
  markActive(); // 高亮
  saveStateEl.textContent = ''; // 清保存状态
  showDocPath(rel); // 取本地实际路径并显示“文档位置”区与“打开路径”按钮
}
// 取本地实际路径并显示在顶栏下方；无法解析则不显示（外部目录内的文件也可解析为其浏览根下的绝对路径）
async function showDocPath(rel) {
  docAbsPath = ''; // 先清空
  docPathEl.classList.add('hidden'); // 默认隐藏，有路径再显示
  try { const abs = await window.api.absPath(rel); if (abs) { docAbsPath = abs; docPathValueEl.textContent = abs; docPathEl.classList.remove('hidden'); } } // 取到实际路径后显示
  catch (e) { /* 解析失败不打断，顶栏不显示路径区 */ }
}
// 防抖保存：输入停止 800ms 后写盘
function scheduleSave() {
  if (!currentFile) return; // 无文件不保存
  saveStateEl.textContent = '编辑中…'; // 状态提示
  clearTimeout(saveTimer); // 清旧定时器
  saveTimer = setTimeout(flushSave, 800); // 800ms 防抖
}
// 立即保存当前文件
async function flushSave() {
  clearTimeout(saveTimer); // 取消防抖
  if (!currentFile || !vditorReady) return; // 无文件/未就绪跳过
  try { // 写盘可能失败
    const md = vditor.getValue(); // 取 Markdown 全文
    await window.api.write(currentFile, md); // 写盘
    saveStateEl.textContent = '已保存 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }); // 保存时间
    await syncNameToH1(md); // 文件名跟随文档 H1 标题（改名失败不影响已保存内容）
  } catch (e) { saveStateEl.textContent = '保存失败'; toast('保存失败：' + e.message, 'error'); } // 失败提示
}

// 从 Markdown 正文提取第一个一级标题（H1）文本；没有则返回空串
function extractH1(md) {
  let inFence = false; // 是否处于代码块围栏内（代码块里的 # 不算标题）
  for (const line of String(md).split(/\r?\n/)) { // 逐行扫描，兼容 CRLF/LF
    if (/^(```|~~~)/.test(line)) { inFence = !inFence; continue; } // 围栏开/关切换
    if (inFence) continue; // 代码块内部忽略
    const m = line.match(/^#\s+(.+?)\s*$/); // 行首 H1（## 及更深层级不匹配）
    if (m) return m[1].replace(/[`*_~]/g, '').trim(); // 去掉行内强调符号后返回标题文本
  }
  return ''; // 没有一级标题
}

// 文件名跟随 H1：保存后若 H1 与当前文件名不一致就重命名（同目录改名）
async function syncNameToH1(md) {
  const title = extractH1(md); // 取正文里的 H1
  if (!title) return; // 无标题不改名（保持原文件名）
  try { // 查询与改名都可能失败，失败只保留旧名，不影响写盘
    if (!(await window.api.inNotebook(currentFile))) return; // 只有本软件笔记库内的文件才同步文件名，外部打开的 md 保持原名
    const base = currentFile.split('/').pop().replace(/\.md$/i, ''); // 当前文件名（去掉目录与扩展名）
    if (base === title) return; // 已一致无需改名
    const newRel = await window.api.rename(currentFile, title); // 主进程重命名（内部过滤非法字符）
    currentFile = newRel; // 更新当前文件路径
    window.api.setCurrentFile(newRel); // 同步主进程（捕获内容插入目标）
    localStorage.setItem('lastFile', newRel); // 记住新路径，下次启动恢复
    currentNameEl.textContent = newRel; // 顶栏文件名同步显示
    await refreshTree(); // 刷新侧栏（内部会高亮当前文件），旧名消失、新名出现
  } catch (e) { /* 重名等场景：保留旧文件名即可，不打断保存 */ }
}
// 窗口失焦立即保存（防丢）
window.addEventListener('blur', () => flushSave()); // 失焦保存

// ---- 捕获内容插入（主进程推送）----
// 追加到文档末尾（捕获内容按时间顺序追加最自然）
// 追加到文档末尾：用 setValue 整体回写最可靠（ir 模式下手工改 DOM 选区 + insertValue 会静默失效）
function appendToDoc(md) {
  vditor.setValue(vditor.getValue() + md); // 读全文拼接后整体回写，插入必生效
  // 滚动容器用 DOM 查询（vditor.ir 不是公开属性，访问会抛错导致后续保存被中断）
  const el = document.querySelector('#editor .vditor-ir') || document.querySelector('#editor .vditor-reset') || document.getElementById('editor');
  if (el) el.scrollTop = el.scrollHeight; // 滚动到底部，让用户直接看到刚插入的内容
}
// 订阅主进程插入事件
window.api.onInsert(async (data) => { // 收到 {fileRel, md}
  await readyPromise; // 等编辑器就绪
  try { // 打开/插入可能失败
    if (data.fileRel !== currentFile) await openFile(data.fileRel); // 目标不同先打开（含收集箱自动创建）
    appendToDoc('\n' + data.md + '\n'); // 追加内容
    console.log('插入完成', data.fileRel, '长度', vditor.getValue().length); // 诊断：排查插入失效（转发到主进程 stdout）
    scheduleSave(); // 触发保存
    await refreshTree(); // 收集箱可能新增文件
  } catch (e) { console.log('插入失败', e.message); toast('插入失败：' + e.message, 'error'); } // 失败提示
});

// ---- Vditor 初始化 ----
async function initEditor() {
  const cdn = 'file:///' + info.appRoot.replace(/\\/g, '/') + '/node_modules/vditor'; // 本地资源绝对 file URL（离线可用）
  vditor = new Vditor('editor', { // 创建编辑器
    mode: 'ir', // 即时渲染模式（类 Typora 所见即所得）
    lang: 'zh_CN', // 中文界面
    cdn, // 本地资源路径
    height: '100%', // 占满容器
    cache: { enable: false }, // 禁用浏览器缓存，以文件为唯一事实源
    placeholder: '开始书写，或用快捷键截图 / 录屏 / 剪藏…', // 空内容提示
    toolbar: ['headings', 'bold', 'italic', 'strike', '|', 'list', 'ordered-list', 'check', '|', 'quote', 'code', 'inline-code', '|', 'upload', 'link', 'table', '|', 'undo', 'redo', '|', 'outline', 'edit-mode'], // 精简工具栏
    preview: { hljs: { style: 'github' } }, // 代码高亮风格
    input: () => scheduleSave(), // 输入触发防抖保存
    upload: { // 粘贴/拖拽图片接管
      accept: 'image/*', // 仅图片（视频走录屏流程插入）
      multiple: true, // 允许多文件
      handler: async (files) => { // 自定义上传：存到 assets 并返回相对路径
        const succMap = {}; // 成功映射：原名→插入路径
        const errFiles = []; // 失败文件名
        for (const f of files) { // 逐个处理
          try { // 单文件失败不中断
            const buf = await f.arrayBuffer(); // 读字节
            const rootRel = await window.api.saveAsset(f.name, buf); // 主进程存盘，返回根相对路径
            succMap[f.name] = relFromRoot(rootRel, currentDir()); // 换算为相对当前 md 目录
          } catch (e) { errFiles.push(f.name); } // 记录失败
        }
        return JSON.stringify({ msg: '', code: 0, data: { errFiles, succMap } }); // Vditor 约定的返回格式
      }
    },
    after: () => { vditorReady = true; readyResolve(); } // 初始化完成信号
  });
}

// ---- 右键菜单系统 ----
// 显示菜单：items=[{label, fn, danger?, sep?}]
function showCtxMenu(x, y, items) {
  ctxMenu.innerHTML = ''; // 清空
  for (const it of items) { // 遍历菜单项
    if (it.sep) { const s = document.createElement('div'); s.className = 'ctx-sep'; ctxMenu.appendChild(s); continue; } // 分隔线
    const d = document.createElement('div'); // 菜单项
    d.className = 'ctx-item' + (it.danger ? ' danger' : ''); // 危险项样式
    d.textContent = it.label; // 文案
    d.addEventListener('mousedown', (e) => e.preventDefault()); // 不抢编辑器焦点（保持选区/光标）
    d.addEventListener('click', () => { hideCtxMenu(); it.fn(); }); // 点击执行
    ctxMenu.appendChild(d); // 入菜单
  }
  ctxMenu.style.display = 'block'; // 先显示再量尺寸
  const r = ctxMenu.getBoundingClientRect(); // 菜单尺寸
  ctxMenu.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px'; // 防右溢出
  ctxMenu.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px'; // 防下溢出
}
function hideCtxMenu() { ctxMenu.style.display = 'none'; } // 隐藏菜单
document.addEventListener('mousedown', (e) => { if (!ctxMenu.contains(e.target)) hideCtxMenu(); }); // 点 elsewhere 关闭
// 文件树节点菜单
function treeMenu(e, n) {
  const items = []; // 菜单项收集
  if (n.type === 'file') items.push({ label: '📖 打开', fn: () => openFile(n.rel) }); // 文件可打开
  items.push({ label: '📄 新建 md 文件', fn: () => newFile(n.type === 'dir' ? n.rel : parentDir(n.rel)) }); // 目录下新建
  items.push({ label: '📁 新建文件夹', fn: () => newFolder(n.type === 'dir' ? n.rel : parentDir(n.rel)) }); // 目录下新建文件夹
  items.push({ sep: true }); // 分隔
  items.push({ label: '✏️ 重命名', fn: () => renameInline(n) }); // 行内重命名
  items.push({ label: '🗑️ 删除', danger: true, fn: () => trashNode(n) }); // 删除
  showCtxMenu(e.clientX, e.clientY, items); // 显示
}
// 取父目录
function parentDir(rel) { return rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''; } // 截取父目录
// 编辑器区域右键：图片 OCR / 视频提取 / 选区翻译
editorWrap.addEventListener('contextmenu', (e) => { // 编辑器右键
  const img = e.target.closest('img'); // 是否点在图片上
  const video = e.target.closest('video'); // 是否点在视频上
  const selText = window.getSelection().toString().trim(); // 当前选中文本
  if (img) { // 图片菜单
    e.preventDefault(); // 接管
    showCtxMenu(e.clientX, e.clientY, [{ label: '📷 提取文字（OCR）', fn: () => ocrImg(img) }]); // OCR 项
  } else if (video) { // 视频菜单
    e.preventDefault(); // 接管
    showCtxMenu(e.clientX, e.clientY, [ // 两个提取项
      { label: '🎬 提取画面文字（OCR）', fn: () => ocrVideo(video) }, // 画面 OCR
      { label: '🎙️ 转写语音（API）', fn: () => transcribeVideo(video) } // 语音转写
    ]);
  } else if (selText) { // 选区菜单
    e.preventDefault(); // 接管
    showCtxMenu(e.clientX, e.clientY, [ // 翻译/复制/粘贴三项
      { label: '🌐 中英互译', fn: doTranslate }, // 翻译项
      { label: '📋 复制', fn: doCopy }, // 复制选中文本
      { label: '📥 粘贴', fn: doPaste } // 粘贴剪贴板内容到光标处
    ]);
  }
});

// ---- OCR / 翻译 / 视频提取 ----
// 图片 OCR：识别后以引用块插入光标处（本地图片与剪藏来的远程图片都支持）
async function ocrImg(img) {
  const src = img.getAttribute('src') || ''; // 取原始 src（远程图片保持 URL，本地图片是相对路径）
  const target = /^(https?:|data:)/i.test(src) ? src : resolveRel(currentDir(), src); // 远程/内联直接用原值，本地换算为根相对路径
  if (!target) { toast('该图片地址无法识别，无法提取文字', 'error'); return; } // 无法定位则拒绝
  toast(/^https:/i.test(src) ? '正在下载并识别远程图片文字…' : '正在识别图片文字…'); // 进度提示（远程需额外下载时间）
  const r = await window.api.ocrImage(target); // 调主进程 OCR
  if (!r.ok) { toast(r.error, 'error'); return; } // 失败提示
  if (!r.text || !r.text.trim()) { toast('图片中未识别到文字'); return; } // 空结果
  appendToDoc('\n\n> 📷 OCR：' + r.text.trim().replace(/\n/g, '\n> ') + '\n'); // 追加到文档末尾（insertValue 无焦点时不可靠）
  scheduleSave(); toast('图片文字已插入'); // 保存+提示
}
// 视频画面文字提取（抽帧 OCR，较慢）
async function ocrVideo(video) {
  const rel = resolveRel(currentDir(), video.getAttribute('src')); // 解析路径
  if (!rel) { toast('远程视频暂不支持提取', 'error'); return; } // 远程拒绝
  toast('正在提取视频画面文字（每秒一帧，请稍候）…'); // 进度提示
  const r = await window.api.ocrVideo(rel); // 调主进程
  if (!r.ok) { toast(r.error, 'error'); return; } // 失败
  if (!r.text || !r.text.trim()) { toast('视频画面中未识别到文字'); return; } // 空结果
  appendToDoc('\n\n> 🎬 画面文字：' + r.text.trim().replace(/\n/g, '\n> ') + '\n'); // 追加到文档末尾
  scheduleSave(); toast('视频画面文字已插入'); // 保存+提示
}
// 视频语音转写（ffmpeg 提取音轨 + API）
async function transcribeVideo(video) {
  const rel = resolveRel(currentDir(), video.getAttribute('src')); // 解析路径
  if (!rel) { toast('远程视频暂不支持转写', 'error'); return; } // 远程拒绝
  toast('正在转写视频语音（长视频按段处理，请稍候）…'); // 进度提示
  const r = await window.api.transcribe(rel); // 调主进程
  if (!r.ok) { toast(r.error, 'error'); return; } // 失败
  if (!r.text || !r.text.trim()) { toast('视频中未转写到语音内容'); return; } // 空结果
  appendToDoc('\n\n> 🎙️ 语音转写：' + r.text.trim().replace(/\n/g, '\n> ') + '\n'); // 追加到文档末尾
  scheduleSave(); toast('语音转写已插入'); // 保存+提示
}
// 中英互译：选区替换为"原文+译文引用块"
async function doTranslate() {
  const text = window.getSelection().toString().trim(); // 取选中文本
  if (!text) { toast('请先选中要翻译的文本', 'error'); return; } // 空选区提示
  toast('正在翻译…'); // 进度提示
  const r = await window.api.translate(text); // 调主进程翻译
  if (!r.ok) { toast(r.error, 'error'); return; } // 失败
  appendToDoc('\n\n原文：\n' + text + '\n\n> 🌐 译文：' + r.text.replace(/\n/g, '\n> ') + '\n'); // 追加原文与译文引用块（原文保留，避免误覆盖用户内容）
  scheduleSave(); toast('翻译已插入'); // 保存+提示
}
// ---- 选区右键菜单的复制 / 粘贴（不再在划选后弹浮动按钮，入口统一收进右键菜单）----
// 复制：把当前选区写入系统剪贴板（优先 execCommand 保留原始格式，失败再走 Clipboard API）
function doCopy() {
  const text = window.getSelection().toString(); // 取选中文本
  if (!text) { toast('请先选中要复制的文本', 'error'); return; } // 无选区直接提示
  let ok = false; // 原生命令结果标记
  try { ok = document.execCommand('copy'); } catch (err) { ok = false; } // 原生命令失败不抛异常，统一按失败处理
  if (ok) { toast('已复制'); return; } // 成功提示后结束
  navigator.clipboard.writeText(text).then(() => toast('已复制')).catch(() => toast('复制失败', 'error')); // 兜底走 Clipboard API
}
// 粘贴：读取系统剪贴板文本并插入编辑器光标处（渲染进程读剪贴板受权限限制，统一由主进程提供）
async function doPaste() {
  const r = await window.api.clipboardRead(); // 主进程读取剪贴板纯文本
  if (!r || !r.text) { toast('剪贴板没有文本内容', 'error'); return; } // 空剪贴板提示
  const before = vditor.getValue().length; // 记录插入前内容长度，用于判断插入是否生效
  vditor.insertValue(r.text); // 在编辑器光标处插入（菜单项 mousedown 已阻止失焦，光标位置保留）
  if (vditor.getValue().length === before) { appendToDoc(r.text); } // 光标不在编辑器内导致插入失效时，兜底追加到文档末尾
  scheduleSave(); toast('已粘贴'); // 保存并提示
}

// ---- 文件操作（新建/重命名/删除）----
// 新建 md 文件
async function newFile(dir) {
  const name = await promptModal('新建 md 文件', '未命名', '输入文件名（无需扩展名）'); // 弹输入框
  if (!name) return; // 取消
  try { const rel = await window.api.createFile(dir, name); await refreshTree(); await openFile(rel); toast('已创建 ' + rel); } // 创建并打开
  catch (e) { toast(e.message, 'error'); } // 失败
}
// 新建文件夹
async function newFolder(dir) {
  const name = await promptModal('新建文件夹', '新建文件夹', '输入文件夹名'); // 弹输入框
  if (!name) return; // 取消
  try { const rel = await window.api.createFolder(dir, name); expanded.add(rel); await refreshTree(); toast('已创建文件夹'); } // 创建并展开
  catch (e) { toast(e.message, 'error'); } // 失败
}
// 行内重命名：名称变输入框，Enter 确认 Esc 取消
function renameInline(n) {
  const row = treeEl.querySelector('.tree-item[data-rel="' + CSS.escape(n.rel) + '"]'); // 找到节点行
  if (!row) return; // 不存在忽略
  const nameEl = row.querySelector('.tname'); // 名称元素
  const input = document.createElement('input'); // 创建输入框
  input.className = 'rename'; // 样式
  input.value = n.type === 'file' ? n.name.replace(/\.md$/i, '') : n.name; // 文件去掉扩展名显示
  nameEl.replaceWith(input); // 替换名称
  input.focus(); input.select(); // 聚焦全选
  let done = false; // 防重复提交
  const commit = async () => { // 提交重命名
    if (done) return; done = true; // 幂等
    const v = input.value.trim(); // 取新名
    if (!v || v === input.defaultValue) { refreshTree(); return; } // 空或未改还原
    try { // 重命名可能失败
      const newRel = await window.api.rename(n.rel, v); // 主进程重命名
      if (currentFile === n.rel) { currentFile = newRel; window.api.setCurrentFile(newRel); currentNameEl.textContent = newRel; localStorage.setItem('lastFile', newRel); } // 当前文件同步更新
      await refreshTree(); toast('已重命名'); // 刷新
    } catch (e) { toast(e.message, 'error'); refreshTree(); } // 失败还原
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { done = true; refreshTree(); } }); // 键盘
  input.addEventListener('blur', commit); // 失焦提交
}
// 删除节点（确认后移入回收站）
async function trashNode(n) {
  const ok = await confirmModal('删除确认', '确定删除「' + esc(n.name) + '」吗？' + (n.type === 'dir' ? '文件夹内所有内容都会删除。' : '') + '删除后可从系统回收站恢复。'); // 确认框
  if (!ok) return; // 取消
  try { // 删除可能失败
    await window.api.trash(n.rel); // 移入回收站
    if (currentFile === n.rel || currentFile.startsWith(n.rel + '/')) { // 删的是当前文件或当前文件在其内
      currentFile = ''; window.api.setCurrentFile(''); currentNameEl.textContent = '未打开文件'; editorWrap.classList.remove('has-file'); vditor.setValue(''); // 清空编辑器
    }
    await refreshTree(); toast('已删除（可在回收站恢复）'); // 刷新
  } catch (e) { toast(e.message, 'error'); } // 失败
}

// ---- 模态框系统 ----
function showModal(title, bodyHTML, onOk, triggerEl) {
  modalTitle.textContent = title; // 标题
  modalBody.innerHTML = bodyHTML; // 内容
  modalOkCb = onOk; // 确定回调
  modalMask.classList.remove('hidden'); // 先显示（拿到布局尺寸才能算缩放原点）
  const m = document.getElementById('modal'); // 对话框本体
  if (triggerEl && triggerEl.getBoundingClientRect) { // 从触发按钮原位放大
    const r = triggerEl.getBoundingClientRect(); // 按钮位置
    const mr = m.getBoundingClientRect(); // 对话框位置
    if (mr.width > 0 && mr.height > 0) { // 已布局才可计算
      m.style.transformOrigin = (r.left + r.width / 2 - mr.left) + 'px ' + (r.top + r.height / 2 - mr.top) + 'px'; // 缩放原点对准按钮中心
      m.animate([{ transform: 'scale(0.12)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 300, easing: 'cubic-bezier(.34,1.56,.64,1)' }); // 由按钮处弹出并无回弹过冲
      return; // 完成
    }
  }
  m.style.transformOrigin = 'center center'; // 无触发元素则从中心放大
  m.animate([{ transform: 'scale(0.94)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 200, easing: 'ease-out' }); // 轻微放大淡入
}
let modalCloseTimer = null; // 关闭动画定时器（防连续开关错乱）
function hideModal() {
  clearTimeout(modalCloseTimer); // 清旧定时器
  modalOkCb = null; // 清回调
  if (modalMask.classList.contains('hidden')) return; // 已关闭则忽略
  const m = document.getElementById('modal'); // 对话框本体
  m.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(0.9)', opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' }); // 原路缩回
  modalCloseTimer = setTimeout(() => { modalMask.classList.add('hidden'); m.getAnimations().forEach((a) => a.cancel()); m.style.transformOrigin = ''; }, 160); // 动画结束后真正隐藏并清理
}
// ESC 关闭模态框（设置页/输入框/确认框通用）；输入类模态同时把 Promise 置为取消
document.addEventListener('keydown', (e) => { // 全局键盘监听
  if (e.key !== 'Escape') return; // 只处理 ESC
  const panel = document.getElementById('model-panel'); // 模型候选面板
  if (panel && !panel.classList.contains('hidden')) { panel.classList.add('hidden'); e.stopPropagation(); return; } // 有下拉面板先关面板（不关模态）
  if (!ctxMenu.classList.contains('hidden') && ctxMenu.style.display === 'block') { hideCtxMenu(); return; } // 有右键菜单先关菜单
  if (modalMask.classList.contains('hidden')) return; // 无模态框不处理
  hideModal(); // 关闭模态框
  if (promptResolve) { const r = promptResolve; promptResolve = null; r(null); } // 输入/确认模态按取消处理（resolve null/false）
});
modalOk.addEventListener('click', async () => { // 确定
  if (modalOkCb) { const r = await modalOkCb(); if (r === false) return; } // 回调返回 false 阻止关闭
  hideModal(); // 关闭
});
modalCancel.addEventListener('click', () => { hideModal(); if (promptResolve) { promptResolve(null); promptResolve = null; } }); // 取消并 resolve null
// 输入模态：返回 Promise<string|null>
function promptModal(title, def, placeholder) {
  return new Promise((resolve) => { // 包装 Promise
    promptResolve = resolve; // 记录 resolve 供取消用
    showModal(title, '<div class="field"><input type="text" id="prompt-input" value="' + esc(def) + '" placeholder="' + esc(placeholder || '') + '"></div>', () => { // 输入框
      const v = document.getElementById('prompt-input').value.trim(); // 取值
      if (!v) { toast('名称不能为空', 'error'); return false; } // 空值阻止
      promptResolve = null; resolve(v); // 成功 resolve
    });
    const inp = document.getElementById('prompt-input'); // 输入框元素
    inp.focus(); inp.select(); // 聚焦全选
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') modalOk.click(); }); // Enter 提交
  });
}
// 确认模态：返回 Promise<boolean>
function confirmModal(title, messageHTML) {
  return new Promise((resolve) => { // 包装 Promise
    promptResolve = resolve; // 取消时 resolve null（按 falsy 处理）
    showModal(title, '<div style="line-height:1.7">' + messageHTML + '</div>', () => { promptResolve = null; resolve(true); }); // 确定 resolve true
  });
}

// ---- 设置页 ----
async function openSettings(triggerEl) {
  const s = await window.api.getSettings(); // 读当前设置
  const sc = s.shortcuts; // 快捷键节
  const body = // 设置表单 HTML
    '<div class="section-title" style="margin-top:0;border-top:none;padding-top:0">全局快捷键（点击输入框后按组合键，Backspace 清除禁用）</div>' +
    shortcutField('shot', '截图', sc.shot) + shortcutField('record', '录制屏幕（录制中再按停止）', sc.record) +
    shortcutField('clip', '网页剪藏', sc.clip) + shortcutField('show', '显示/隐藏主窗口', sc.show) +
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
    '<div class="field"><label>语音转写模型</label><input type="text" id="set-asr" value="' + esc(s.api.asrModel) + '"><div class="hint">百炼填 qwen-audio-3.0-asr-flash（走原生接口）；其它服务需支持 /audio/transcriptions</div></div>';
  showModal('设置', body, async () => { // 确定保存
    const dirVal = val('set-dir'); // 目录输入框值
    const ns = { // 组装新设置
      shortcuts: { shot: val('sc-shot'), record: val('sc-record'), clip: val('sc-clip'), show: val('sc-show') }, // 收集快捷键
      notebookDir: (!s.notebookDir && dirVal === info.notebookDir) ? '' : dirVal, // 未自定义且未改动时保持空（不钉死默认值，默认目录随版本演进）
      api: { baseUrl: val('set-base'), apiKey: val('set-key'), model: val('set-model'), asrModel: val('set-asr'), translator: (document.querySelector('input[name="tr-mode"]:checked') || {}).value || 'api' } // API 配置（含翻译通道）
    };
    await window.api.saveSettings(ns); // 保存（主进程重注册快捷键）
    info = await window.api.appInfo(); // 刷新应用信息（目录可能变）
    updateBase(); await refreshTree(); // 更新基准与树
    await refreshShortcutWarn(); // 快捷键可能变了/冲突了，刷新顶部警示条
    toast('设置已保存，快捷键已生效'); // 提示
  }, triggerEl); // 从触发按钮原位放大展开（无触发元素则居中放大）
  // 绑定快捷键录入框
  await refreshShortcutStates(); // 显示每个快捷键当前的注册状态（是否被占用）
  for (const inp of modalBody.querySelectorAll('.shortcut')) { // 遍历四个输入框
    inp.addEventListener('keydown', (e) => { // 按键录制
      e.preventDefault(); // 阻止默认行为
      if (e.key === 'Escape') { inp.blur(); return; } // Esc 退出录入
      if (e.key === 'Backspace' || e.key === 'Delete') { inp.value = ''; return; } // 清除=禁用
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return; // 纯修饰键不录入
      const parts = []; // 组合键 parts
      if (e.ctrlKey) parts.push('Ctrl'); // Ctrl 修饰
      if (e.altKey) parts.push('Alt'); // Alt 修饰
      if (e.shiftKey) parts.push('Shift'); // Shift 修饰
      parts.push(e.key.length === 1 ? e.key.toUpperCase() : e.key); // 主键（单字符大写）
      inp.value = parts.join('+'); // 写入组合键字符串
    });
  }
  document.getElementById('pick-dir').addEventListener('click', async () => { // 选择目录按钮
    const d = await window.api.pickDir(); // 打开系统目录对话框
    if (d) document.getElementById('set-dir').value = d; // 回填
  });
  // ---- 模型列表：填入密钥后自动拉取，也可点按钮手动刷新（结果填入 datalist 供下拉选择）----
  let modelsLoading = false; // 防并发重复请求
  let modelList = []; // 当前可用模型候选（自定义下拉数据源，原生 datalist 无法滚动故自绘）
  let panelFilter = false; // 面板是否处于"输入过滤"模式（false=点开显示全部）
  // 渲染候选面板：max-height + overflow 可滚轮；输入时按关键词过滤
  const renderPanel = () => {
    const panel = document.getElementById('model-panel'); // 面板容器
    const input = document.getElementById('set-model'); // 模型输入框
    if (!panel || !input) return; // 元素缺失（模态已关）直接返回
    const kw = panelFilter ? (input.value || '').trim().toLowerCase() : ''; // 仅在输入模式过滤
    const list = modelList.filter((m) => !kw || m.toLowerCase().includes(kw)); // 过滤候选
    panel.innerHTML = list.length // 有候选则逐条渲染
      ? list.map((m) => '<div class="model-opt" data-v="' + esc(m) + '">' + esc(m) + '</div>').join('')
      : '<div class="model-empty">' + (modelList.length ? '无匹配模型' : '尚无模型列表，请点「获取列表」') + '</div>'; // 空态提示
    panel.classList.remove('hidden'); // 显示面板
    panel.scrollTop = 0; // 每次重绘回到顶部
  };
  const closePanel = () => { const p = document.getElementById('model-panel'); if (p) p.classList.add('hidden'); }; // 关闭面板
  const fetchModels = async (silent) => {
    if (modelsLoading) return; // 正在请求则忽略
    const base = val('set-base'), key = val('set-key'); // 取当前输入框值（未保存也能试）
    const hint = document.getElementById('model-hint'); // 提示文字元素
    if (!key) { if (!silent) toast('请先填写 API 密钥', 'error'); return; } // 无密钥不请求
    modelsLoading = true; // 置请求中
    hint.textContent = '正在获取模型列表…'; // 进度提示
    const r = await window.api.listModels({ baseUrl: base, apiKey: key }); // 调主进程拉取
    modelsLoading = false; // 复位
    if (!r.ok) { hint.textContent = '获取失败：' + r.error; return; } // 失败把原因显示在提示行（不弹窗打断输入）
    modelList = r.models; // 保存候选
    hint.textContent = '已获取 ' + r.models.length + ' 个模型，点击输入框可下拉翻选（滚轮可滚）'; // 成功提示
    const cur = document.getElementById('set-model'); // 模型输入框
    if (cur && !cur.value && r.models.length) cur.value = r.models[0]; // 原来为空则默认选第一个
    panelFilter = false; // 打开面板时先显示全部
    if (!silent) { renderPanel(); toast('已获取 ' + r.models.length + ' 个模型'); } // 手动刷新后直接展开面板
  };
  document.getElementById('fetch-models').addEventListener('click', () => fetchModels(false)); // 按钮手动刷新
  // 点击输入框：显示全部候选（已打开则收起）
  const modelInput = document.getElementById('set-model'); // 模型输入框
  modelInput.addEventListener('mousedown', (e) => { // 用 mousedown 抢在焦点前处理
    e.preventDefault(); // 防止失焦导致面板立刻关闭
    if (!modelList.length) { fetchModels(true); return; } // 还没候选则先拉取
    const panel = document.getElementById('model-panel'); // 面板
    if (!panel.classList.contains('hidden')) { closePanel(); return; } // 已展开则收起（切换）
    modelInput.focus(); // 保持输入焦点
    panelFilter = false; // 展开全部
    renderPanel(); // 渲染
  });
  modelInput.addEventListener('input', () => { // 输入时过滤
    if (!modelList.length) return; // 无候选不处理
    panelFilter = true; // 进入过滤模式
    renderPanel(); // 重绘
  });
  // 候选点击：填入并关闭
  document.getElementById('model-panel').addEventListener('mousedown', (e) => { // 用 mousedown 抢先于失焦
    const opt = e.target.closest('.model-opt'); // 命中的候选项
    if (!opt) return; // 非候选项忽略（含空态）
    e.preventDefault(); // 保持焦点
    modelInput.value = opt.dataset.v; // 填入模型名
    closePanel(); // 关闭面板
  });
  // 点击面板与输入框以外区域：关闭面板
  document.addEventListener('mousedown', (e) => { // 全局点击
    const panel = document.getElementById('model-panel'); // 面板
    if (!panel || panel.classList.contains('hidden')) return; // 未展开忽略
    if (e.target === modelInput || panel.contains(e.target) || e.target.id === 'fetch-models') return; // 面板/输入框/刷新按钮内不关
    closePanel(); // 其他位置关闭
  });
  // 密钥或地址变化（失焦/回车）后自动拉取，避免每次按键都发请求
  for (const id of ['set-key', 'set-base']) { // 两个依赖字段
    const el = document.getElementById(id); // 取元素
    el.addEventListener('change', () => fetchModels(true)); // 变更后静默自动拉取
  }
  if (val('set-key')) fetchModels(true); // 打开设置页时若已有密钥，立即自动拉取一次
  // ---- AI 配置档案：保存 / 下拉选择 / 自动填入 / 一键启用 / 删除（放在模型面板逻辑之后，依赖 closePanel 与 modelList）----
  let profiles = Array.isArray(s.apiProfiles) ? s.apiProfiles.slice() : []; // 当前档案列表（内存副本）
  const profSelect = document.getElementById('prof-select'); // 档案下拉框
  const profHint = document.getElementById('prof-hint'); // 档案提示行
  const renderProfiles = (selectedId) => { // 渲染下拉选项
    profSelect.innerHTML = '<option value="">（未选择）</option>' + profiles.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join(''); // 未选择项 + 各档案
    if (selectedId) profSelect.value = selectedId; // 保持选中态
  };
  renderProfiles(''); // 初始渲染
  // 选择档案：自动填入各输入框（不改变生效配置，需再点"启用"）
  profSelect.addEventListener('change', () => {
    const p = profiles.find((x) => x.id === profSelect.value); // 找到选中档案
    if (!p) { profHint.textContent = '选下拉自动填入下方输入框，点「启用此配置」立即切换生效'; return; } // 未选择时恢复默认提示
    document.getElementById('set-base').value = p.baseUrl || ''; // 填入地址
    document.getElementById('set-key').value = p.apiKey || ''; // 填入密钥
    document.getElementById('set-model').value = p.model || ''; // 填入翻译模型
    document.getElementById('set-asr').value = p.asrModel || ''; // 填入转写模型
    modelList = []; // 地址可能变了，模型候选需重新获取
    closePanel(); // 收起模型候选面板
    profHint.textContent = '已填入配置「' + p.name + '」，点「启用此配置」生效'; // 提示下一步
  });
  // 保存当前输入框内容为新档案（同名则覆盖），并立即持久化（一键保存）
  document.getElementById('prof-save').addEventListener('click', async () => {
    const nameInput = document.getElementById('prof-name'); // 名称输入框
    const name = (nameInput.value || '').trim(); // 取名称
    if (!name) { toast('请先填写配置名称', 'error'); nameInput.focus(); return; } // 必须有名字
    const cfg = { baseUrl: val('set-base'), apiKey: val('set-key'), model: val('set-model'), asrModel: val('set-asr') }; // 当前输入框内容
    if (!cfg.baseUrl) { toast('请先填写 API 地址', 'error'); return; } // 地址必填
    const exist = profiles.find((x) => x.name === name); // 同名档案
    let savedId; // 最终选中的档案 id
    if (exist) { Object.assign(exist, cfg); savedId = exist.id; } // 同名覆盖
    else { const item = { id: 'p' + Date.now(), name, ...cfg }; profiles.push(item); savedId = item.id; } // 新增
    s.apiProfiles = profiles; // 更新内存快照
    await window.api.saveSettings({ ...s, apiProfiles: profiles, api: { ...s.api, ...cfg } }); // 立即持久化（含生效配置）
    renderProfiles(savedId); // 下拉选中刚保存的档案
    nameInput.value = ''; // 清空名称框
    profHint.textContent = exist ? '已更新配置「' + name + '」' : '已保存配置「' + name + '」'; // 结果提示
    toast(exist ? '配置已更新' : '配置已保存'); // 全局提示
  });
  // 启用选中的档案：写入输入框 + 立即持久化为生效配置
  document.getElementById('prof-apply').addEventListener('click', async () => {
    const p = profiles.find((x) => x.id === profSelect.value); // 选中档案
    if (!p) { toast('请先在下拉框选择一个配置', 'error'); return; } // 未选择提示
    document.getElementById('set-base').value = p.baseUrl || ''; // 同步输入框
    document.getElementById('set-key').value = p.apiKey || '';
    document.getElementById('set-model').value = p.model || '';
    document.getElementById('set-asr').value = p.asrModel || '';
    const api = { ...s.api, baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model, asrModel: p.asrModel }; // 组装生效配置
    await window.api.saveSettings({ ...s, apiProfiles: profiles, api }); // 立即持久化并生效
    s.api = api; // 同步本地快照（避免随后点"确定"覆盖）
    modelList = []; // 换了服务，旧模型候选失效
    profHint.textContent = '已启用配置「' + p.name + '」，可关闭设置页直接使用'; // 成功提示
    toast('已启用配置「' + p.name + '」'); // 全局提示
  });
  // 删除选中的档案（配置可重建，不做二次确认以免嵌套弹窗破坏设置页）
  document.getElementById('prof-del').addEventListener('click', async () => {
    const p = profiles.find((x) => x.id === profSelect.value); // 选中档案
    if (!p) { toast('请先选择要删除的配置', 'error'); return; } // 未选择提示
    profiles = profiles.filter((x) => x.id !== p.id); // 移除
    s.apiProfiles = profiles; // 更新快照
    await window.api.saveSettings({ ...s, apiProfiles: profiles }); // 持久化
    renderProfiles(''); // 重置下拉
    profHint.textContent = '已删除配置「' + p.name + '」（当前生效配置不受影响）'; // 结果提示
    toast('已删除配置'); // 全局提示
  });
}
// 快捷键表单字段 HTML
function shortcutField(key, label, value) { return '<div class="field"><label>' + label + '</label><input type="text" class="shortcut" id="sc-' + key + '" value="' + esc(value || '') + '" readonly placeholder="点击后按下组合键"><div class="hint shortcut-state" data-key="' + key + '"></div></div>'; } // 只读录入框（含注册状态行）
// 快捷键中文名映射（界面提示用）
const SHORTCUT_LABELS = { shot: '截图', record: '录屏', clip: '剪藏', show: '显示/隐藏窗口' };
// 刷新顶部占用警示条：列出所有注册失败的快捷键，并提供一键修复
async function refreshShortcutWarn() {
  const el = document.getElementById('shortcut-warn'); // 警示条容器
  if (!el) return; // 元素缺失忽略
  let st; // 注册状态
  try { st = await window.api.shortcutStatus(); } catch (e) { return; } // 查询失败静默（如刚启动）
  const bad = Object.entries(st || {}).filter(([, v]) => v && !v.ok); // 注册失败的项
  if (!bad.length) { el.classList.add('hidden'); return; } // 全部正常则隐藏
  const names = bad.map(([k, v]) => (SHORTCUT_LABELS[k] || k) + ' ' + v.accel).join('、'); // 拼失败清单
  el.innerHTML = '<span class="warn-text">⚠ 这些快捷键被其它软件占用，按下不会触发本软件：<b>' + esc(names) + '</b>（可用下方按钮改用未占用的组合，或点「打开设置」手动改）</span>' +
    '<button class="primary" id="fix-shortcuts">一键改用可用快捷键</button>' +
    '<button id="warn-open-settings">打开设置</button>'; // 提示 + 两个操作
  el.classList.remove('hidden'); // 显示
  document.getElementById('warn-open-settings').addEventListener('click', (e) => openSettings(e.currentTarget)); // 打开设置（从警示条按钮原位放大）
  document.getElementById('fix-shortcuts').addEventListener('click', async () => { // 一键修复
    const r = await window.api.shortcutAutofix(); // 主进程尝试备选组合
    const list = Object.entries(r.fixes || {}).map(([k, v]) => (SHORTCUT_LABELS[k] || k) + ' → ' + v).join('、'); // 改动清单
    toast(list ? '已改用：' + list : '未找到可用组合，请在设置页手动指定', list ? 'info' : 'error'); // 结果提示
    await refreshShortcutWarn(); // 刷新警示条
    await refreshShortcutStates(); // 刷新设置页状态（若打开着）
  });
}
// 刷新设置页各快捷键旁的注册状态
async function refreshShortcutStates() {
  let st; // 注册状态
  try { st = await window.api.shortcutStatus(); } catch (e) { return; } // 查询失败静默
  for (const node of document.querySelectorAll('.shortcut-state')) { // 遍历状态行
    const key = node.dataset.key; // 对应快捷键
    const v = st && st[key]; // 该项状态
    if (!v) { node.textContent = ''; continue; } // 无状态清空
    node.textContent = v.disabled ? '已禁用（不注册）' : (v.ok ? '✓ 已生效（若按下无反应，多为被带键盘钩子的软件拦截，如电脑管家的圈选/其它截图工具，换一个组合即可）' : '✗ 被其它软件占用，按下不会触发'); // 状态文案（含钩子冲突提示：这类冲突注册机制检测不到）
    node.style.color = v.disabled ? '#9ca3af' : (v.ok ? '#059669' : '#dc2626'); // 状态配色
  }
}
// 取模态内输入框值
function val(id) { const el = document.getElementById(id); return el ? el.value.trim() : ''; } // 安全取值

// ---- 顶部按钮绑定 ----
// 动作按钮组聚光跟随：鼠标移动时柔光跟着走（后台类界面的边缘照亮效果）
const actionsEl = document.getElementById('actions');
actionsEl.addEventListener('pointermove', (e) => { // 指针在按钮组内移动
  const r = actionsEl.getBoundingClientRect(); // 按钮组位置
  actionsEl.style.setProperty('--mx', (e.clientX - r.left) + 'px'); // 光斑横向
  actionsEl.style.setProperty('--my', (e.clientY - r.top) + 'px'); // 光斑纵向
});
document.getElementById('btn-new-file').addEventListener('click', () => newFile(currentDir())); // 新建文件（当前目录）
document.getElementById('btn-new-folder').addEventListener('click', () => newFolder(currentDir())); // 新建文件夹
document.getElementById('btn-settings').addEventListener('click', (e) => openSettings(e.currentTarget)); // 设置（从该按钮原位放大）
// ---- 打开本地文件夹 / 自动分类视图 / 返回 ----
// 清空编辑器（切换目录或视图时用）
function clearEditor() {
  currentFile = ''; // 清当前文件
  window.api.setCurrentFile(''); // 同步给主进程
  currentNameEl.textContent = '未打开文件'; // 标题
  editorWrap.classList.remove('has-file'); // 显示空态
  vditor.setValue(''); // 清空编辑区
  docPathEl.classList.add('hidden'); // 隐藏本地路径显示区（无文件不显示）
  docAbsPath = ''; // 清除本地实际路径记录
}
document.getElementById('btn-open-folder').addEventListener('click', async () => { // 打开本地文件夹
  const r = await window.api.openFolder(); // 系统目录选择
  if (!r.ok) { if (!r.canceled) toast('打开文件夹失败：' + r.error, 'error'); return; } // 失败/取消
  classifyMode = false; // 退出分类视图
  browseInfo = r.roots; // 记录新根
  clearEditor(); // 清空编辑器（旧文件不在新目录里）
  await refreshTree(); // 渲染新目录的文件树
  toast('已打开文件夹，可点 🗂 自动分类按内容归类'); // 提示
});
document.getElementById('btn-classify').addEventListener('click', async () => { // 自动分类视图（虚拟）
  classifyMode = !classifyMode; // 切换
  await refreshTree(); // 重渲染
  if (classifyMode) toast('已按内容自动分类（仅视图分组，文件路径未改变）'); // 说明
});
document.getElementById('btn-browse-back').addEventListener('click', async () => { // 提示条上的返回
  if (classifyMode) { classifyMode = false; await refreshTree(); return; } // 先退出分类视图
  const r = await window.api.resetBrowse(); // 返回笔记库
  browseInfo = r.roots; // 更新根
  clearEditor(); // 清空编辑器
  await refreshTree(); // 渲染笔记库
  toast('已返回我的笔记'); // 提示
});
// 主进程在捕获内容时若自动切回笔记库，这里同步刷新视图
window.api.onBrowseChanged(async (roots) => {
  browseInfo = roots; // 更新根信息
  classifyMode = false; // 退出分类视图
  await refreshTree(); // 刷新文件树
});
document.getElementById('btn-shot').addEventListener('click', () => window.api.shot()); // 截图
document.getElementById('btn-record').addEventListener('click', () => window.api.record()); // 录屏
document.getElementById('btn-clip').addEventListener('click', () => window.api.clip()); // 剪藏
document.getElementById('btn-translate').addEventListener('click', doTranslate); // 翻译
// “打开文档”：在资源管理器中定位并选中当前文档
const openDocPath = async () => { // 点击路径文本或按钮，均在资源管理器中定位该文件所在目录
  if (!docAbsPath) return; // 没有实际路径忽略
  const r = await window.api.showItem(docAbsPath); // 主进程定位资源管理器
  if (!r.ok) toast('无法打开所在文件夹：' + (r.error || ''), 'error'); // 失败提示
};
btnOpenPath.addEventListener('click', openDocPath); // 按钮点击
docPathValueEl.addEventListener('click', openDocPath); // 路径文本点击

// ---- 主进程事件订阅 ----
window.api.onToast((t) => toast(t.msg, t.kind)); // 主进程提示
window.api.onOpenSettings(() => openSettings()); // 托盘打开设置（无触发元素，居中放大）

// ---- 自定义标题栏的窗口控制按钮 ----
document.getElementById('win-min').addEventListener('click', () => window.api.winMinimize()); // 最小化
document.getElementById('win-max').addEventListener('click', () => window.api.winMaximize()); // 最大化/还原
document.getElementById('win-close').addEventListener('click', () => window.api.winClose()); // 关闭（隐藏到托盘）
window.api.onWinState((st) => { // 最大化状态变化时切换图标
  const b = document.getElementById('win-max'); // 最大化按钮
  if (b) b.textContent = st && st.maximized ? '❐' : '□'; // 还原图标 / 最大化图标
});
document.getElementById('titlebar-drag').addEventListener('dblclick', () => window.api.winMaximize()); // 双击拖拽区最大化/还原

// ---- 启动 ----
(async function init() {
  info = await window.api.appInfo(); // 拉应用信息
  document.getElementById('app-version').textContent = 'v' + info.version; // 底部状态栏显示版本号
  updateBase(); // 初始 base 指向笔记本根
  await initEditor(); // 初始化 Vditor
  await readyPromise; // 等编辑器就绪
  await refreshTree(); // 加载文件树
  await refreshShortcutWarn(); // 检查快捷键是否被占用（占用则显示警示条）
  const last = localStorage.getItem('lastFile'); // 上次打开的文件
  if (last) { try { await openFile(last); } catch (e) { localStorage.removeItem('lastFile'); } } // 恢复打开（失败清除记录）
})(); // 立即执行启动
