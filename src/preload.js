// preload.js —— 预加载桥：contextIsolation 下把主进程 IPC 能力以最小接口暴露给渲染页面（window.api）
const { contextBridge, ipcRenderer } = require('electron'); // electron 桥接与 IPC 渲染端

contextBridge.exposeInMainWorld('api', { // 暴露唯一全局 api 对象，页面拿不到 node/IPC 原始能力
  // ---- 设置与应用信息 ----
  getSettings: () => ipcRenderer.invoke('settings:get'), // 读取设置
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s), // 保存设置（主进程会重注册快捷键）
  appInfo: () => ipcRenderer.invoke('app:info'), // 应用根目录/笔记本目录/版本
  // ---- 笔记本文件操作 ----
  tree: () => ipcRenderer.invoke('store:tree'), // 获取目录树
  read: (rel) => ipcRenderer.invoke('store:read', rel), // 读 md 内容
  absPath: (rel) => ipcRenderer.invoke('store:absPath', rel), // 相对路径 → 本地实际绝对路径（用于显示文档位置与定位资源管理器）
  showItem: (absPath) => ipcRenderer.invoke('shell:showItem', absPath), // 在资源管理器中定位并选中该文件
  write: (rel, content) => ipcRenderer.invoke('store:write', rel, content), // 保存 md 内容
  createFile: (dir, name) => ipcRenderer.invoke('store:createFile', dir, name), // 新建 md
  createFolder: (dir, name) => ipcRenderer.invoke('store:createFolder', dir, name), // 新建文件夹
  rename: (rel, name) => ipcRenderer.invoke('store:rename', rel, name), // 重命名
  inNotebook: (rel) => ipcRenderer.invoke('store:inNotebook', rel), // 是否属于笔记库（外部文件不随 H1 改名）
  trash: (rel) => ipcRenderer.invoke('store:trash', rel), // 删除到回收站
  move: (src, destDir) => ipcRenderer.invoke('store:move', src, destDir), // 拖动移动
  setCurrentFile: (rel) => ipcRenderer.send('app:setCurrentFile', rel), // 同步当前打开文件给主进程
  // ---- 本地文件夹浏览与自动分类 ----
  browseRoots: () => ipcRenderer.invoke('browse:roots'), // 查询当前浏览根（笔记库/外部目录）
  openFolder: () => ipcRenderer.invoke('browse:openFolder'), // 打开本地文件夹
  recentFolders: () => ipcRenderer.invoke('browse:recent'), // 最近打开过的外部文件夹列表（仍存在的）
  openRecent: (dir) => ipcRenderer.invoke('browse:openRecent', dir), // 按历史路径直接打开外部文件夹
  resetBrowse: () => ipcRenderer.invoke('browse:reset'), // 返回笔记库
  classifyScan: () => ipcRenderer.invoke('classify:scan'), // 扫描并虚拟分类当前目录的 md（不改文件）
  onBrowseChanged: (cb) => ipcRenderer.on('browse:changed', (e, data) => cb(data)), // 主进程切回笔记库通知
  pickDir: () => ipcRenderer.invoke('dialog:pickDir'), // 目录选择对话框
  shortcutStatus: () => ipcRenderer.invoke('shortcuts:status'), // 各快捷键注册状态（是否被占用）
  shortcutAutofix: () => ipcRenderer.invoke('shortcuts:autofix'), // 一键改用可用快捷键
  // ---- OCR 与 AI ----
  ocrImage: (rel) => ipcRenderer.invoke('ocr:image', rel), // 图片提取文字
  ocrVideo: (rel) => ipcRenderer.invoke('ocr:video', rel), // 视频画面提取文字
  transcribe: (rel) => ipcRenderer.invoke('ocr:transcribe', rel), // 视频语音转写
  translate: (text) => ipcRenderer.invoke('ai:translate', text), // 中英互译
  clipboardRead: () => ipcRenderer.invoke('clipboard:read-text'), // 读取剪贴板纯文本（右键菜单粘贴）
  listModels: (apiCfg) => ipcRenderer.invoke('ai:listModels', apiCfg), // 获取可用模型列表（下拉框）
  // ---- 界面按钮触发捕获动作 ----
  shot: () => ipcRenderer.send('action:shot'), // 截图按钮
  record: () => ipcRenderer.send('action:record'), // 录屏按钮
  clip: () => ipcRenderer.send('action:clip'), // 剪藏按钮
  saveAsset: (name, buf) => ipcRenderer.invoke('store:saveAsset', name, buf), // 粘贴/拖拽附件保存
  // ---- 窗口与事件订阅 ----
  hideWindow: () => ipcRenderer.send('window:hide'), // 隐藏主窗口
  openWindow: () => ipcRenderer.send('window:show'), // 悬浮条请求恢复主窗口
  // ---- 自定义标题栏的窗口控制 ----
  winMinimize: () => ipcRenderer.send('win:minimize'), // 最小化
  winMaximize: () => ipcRenderer.send('win:maximize'), // 最大化/还原
  winClose: () => ipcRenderer.send('win:close'), // 关闭（隐藏到托盘）
  onWinState: (cb) => ipcRenderer.on('win:state', (e, d) => cb(d)), // 接收最大化状态变化
  floatbarHover: (entering) => ipcRenderer.send('floatbar:hover', entering), // 悬浮条鼠标进入/离开（弹出/收起，备用通道）
  floatbarDragStart: () => ipcRenderer.send('floatbar:drag-start'), // 悬浮条手动拖动开始
  floatbarDragEnd: () => ipcRenderer.send('floatbar:drag-end'), // 悬浮条手动拖动结束（吸附+隐藏）
  onInsert: (cb) => ipcRenderer.on('insert-md', (e, data) => cb(data)), // 主进程推送捕获内容插入
  onToast: (cb) => ipcRenderer.on('toast', (e, data) => cb(data)), // 主进程推送提示
  onOpenSettings: (cb) => ipcRenderer.on('open-settings', () => cb()), // 托盘请求打开设置
  // ---- 区域选择覆盖层页面专用 ----
  overlayReady: () => ipcRenderer.send('overlay-ready'), // 覆盖层就绪
  onOverlayInit: (cb) => ipcRenderer.on('overlay-init', (e, data) => cb(data)), // 接收全屏截图与模式
  overlayDone: (rect) => ipcRenderer.send('overlay-done', rect), // 回传选区（null=取消）
  // ---- 隐藏录制页面专用 ----
  recorderReady: () => ipcRenderer.send('recorder-ready'), // 录制页就绪
  onRecordStart: (cb) => ipcRenderer.on('record-start', (e, data) => cb(data)), // 接收采集参数
  onRecordStop: (cb) => ipcRenderer.on('record-stop', () => cb()), // 接收停止指令
  recordData: (buf) => ipcRenderer.send('record-data', buf), // 回传录制字节
  recordError: (msg) => ipcRenderer.send('record-error', msg), // 回传录制错误
  // ---- 录制状态条页面专用 ----
  requestStop: () => ipcRenderer.send('record-stop-request') // 状态条停止按钮
});
