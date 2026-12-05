// main.js —— SnapMD 主进程入口：窗口/托盘/全局快捷键/IPC 路由/捕获内容插入笔记本
const path = require('path'); // 路径模块：页面定位与相对路径计算
const fs = require('fs'); // 文件系统：读取托盘图标
const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, dialog, nativeImage, screen, shell, clipboard } = require('electron'); // electron 核心对象（screen 悬浮条定位、shell 打开外链、clipboard 读剪贴板）
const settings = require('./settings'); // 设置持久化
const store = require('./store'); // 笔记本文件管理
const classify = require('./classify'); // 内容分类引擎（形态 + 主题）
const capture = require('./capture'); // 截图与区域选择
const record = require('./record'); // 区域录屏
const clip = require('./clip'); // 网页剪藏
const ocr = require('./ocr'); // OCR 与视频抽帧
const ai = require('./ai'); // 翻译与语音转写

let mainWindow = null; // 主窗口引用
let tray = null; // 托盘图标引用
const ICON_PATH = path.join(__dirname, '..', '..', 'assets', 'icon.ico'); // 托盘与任务栏共用图标，保证任务栏显示与系统托盘一致
let currentFile = ''; // 渲染层当前打开的 md 文件（相对路径），捕获内容默认插入这里
let quitting = false; // 是否真正退出（区分"关闭=隐藏到托盘"）
const shortcutStatus = {}; // 各全局快捷键的注册结果：{截图键: {accel, ok, disabled}}，供界面显示占用状态
let floatbarWin = null; // 最小化时的悬浮操作条窗口
const FB = { w: 190, h: 80, handle: 4 }; // 玻璃停靠栏尺寸（宽=4图标+间距+边距；高=名称提示22+间隙6+栏46+贴边4）与隐藏态露出的细条高度（像素）
let fbEdge = 'bottom'; // 当前停靠边：bottom/top/left/right
let fbAlong = 0; // 沿停靠边的位置（水平边为 x，垂直边为 y）
let fbShown = false; // 是否展开显示（false=贴边隐藏只露细条）
let fbAnimating = false; // 是否正在滑动动画（区分程序移窗与用户拖动）
let fbAnimTimer = null; // 滑动动画定时器（新动画开始前清除旧动画）
let fbSnapTimer = null; // 拖动结束判定防抖定时器
let fbPollTimer = null; // 鼠标位置轮询定时器（hover 检测不依赖渲染层鼠标事件，透明窗+任务栏重叠区事件不可靠）
let fbDragging = false; // 是否正在手动拖动（透明窗 app-region drag 失效，改主进程轮询光标跟随）
let fbDragTimer = null; // 拖动跟随轮询定时器
let fbDragOff = { x: 0, y: 0 }; // 拖动起点光标相对窗口左上角的偏移（DIP）

// 轮询鼠标位置：光标进入"展开态区域"即弹出，离开即收起（Electron DIP 坐标系自洽）
function fbPoll() {
  if (!floatbarWin || !floatbarWin.isVisible() || fbAnimating || fbDragging) return; // 无窗口/不可见/动画中/拖动中不判定
  const c = screen.getCursorScreenPoint(); // 光标位置（DIP）
  const r = fbBounds(fbEdge, fbAlong, true); // 展开态矩形作为 hover 感应区（含隐藏态细条外侧的弹出触发区）
  const inside = c.x >= r.x && c.x < r.x + FB.w && c.y >= r.y && c.y < r.y + FB.h; // 光标是否在感应区内
  if (inside && !fbShown) fbShow(); // 划过弹出
  else if (!inside && fbShown) fbHide(); // 移开收起
}

// 纯函数：由停靠边+沿边位置+显隐态计算窗口坐标（隐藏态只露 handle 像素细条）
function fbBounds(edge, along, shown) {
  const wa = screen.getPrimaryDisplay().workArea; // 工作区（排除任务栏）
  if (edge === 'top') return { x: along, y: shown ? wa.y : wa.y + FB.handle - FB.h }; // 顶边：隐藏时只露底部细条
  if (edge === 'left') return { x: shown ? wa.x : wa.x + FB.handle - FB.w, y: along }; // 左边：隐藏时只露右侧细条
  if (edge === 'right') return { x: shown ? wa.x + wa.width - FB.w : wa.x + wa.width - FB.handle, y: along }; // 右边：隐藏时只露左侧细条
  return { x: along, y: shown ? wa.y + wa.height - FB.h : wa.y + wa.height - FB.handle }; // 底边（默认）：隐藏时只露顶部细条，位于任务栏上方
}
// 纯函数：沿边位置夹紧到工作区内（防止拖出屏幕）
function fbClampAlong(edge, v) {
  const wa = screen.getPrimaryDisplay().workArea; // 工作区
  if (edge === 'top' || edge === 'bottom') return Math.max(wa.x, Math.min(v, wa.x + wa.width - FB.w)); // 水平边夹 x
  return Math.max(wa.y, Math.min(v, wa.y + wa.height - FB.h)); // 垂直边夹 y
}
// 纯函数：窗口中心距四边最近者即为吸附边
function fbNearestEdge(cx, cy) {
  const wa = screen.getPrimaryDisplay().workArea; // 工作区
  const d = { top: cy - wa.y, bottom: wa.y + wa.height - cy, left: cx - wa.x, right: wa.x + wa.width - cx }; // 四边距离
  return Object.keys(d).reduce((a, b) => (d[a] <= d[b] ? a : b)); // 取最小距离边
}
// 滑动动画：8 帧约 120ms 线性插值移到目标位置
function fbAnimateTo(x, y) {
  if (fbAnimTimer) clearInterval(fbAnimTimer); // 清除进行中的旧动画（避免两个定时器抢窗口）
  clearTimeout(fbSnapTimer); // 清除残留的拖动判定定时器（动画移窗不算拖动）
  fbAnimating = true; // 标记程序移窗（move 事件据此跳过拖动吸附）
  const cur = floatbarWin.getBounds(); // 当前位置
  let i = 0; // 帧计数
  fbAnimTimer = setInterval(() => { // 每 15ms 一帧
    i++; // 帧递增
    const t = i / 8; // 插值进度
    floatbarWin.setBounds({ x: Math.round(cur.x + (x - cur.x) * t), y: Math.round(cur.y + (y - cur.y) * t), width: FB.w, height: FB.h }); // 插值移窗
    if (i >= 8) { // 动画结束
      clearInterval(fbAnimTimer); // 停定时器
      fbAnimTimer = null; // 清引用
      setTimeout(() => { fbAnimating = false; }, 80); // 延迟复位：最后一帧 setBounds 的 move 事件异步到达，立即复位会被误判为用户拖动而吸附回隐藏
    }
  }, 15); // 15ms 帧间隔
}
// 展开显示（鼠标划过触发）
function fbShow() {
  if (!floatbarWin || fbShown) return; // 无窗口或已展开忽略
  fbShown = true; // 置展开态
  const b = fbBounds(fbEdge, fbAlong, true); // 计算展开坐标
  fbAnimateTo(b.x, b.y); // 滑出
}
// 收起隐藏（鼠标离开触发）
function fbHide() {
  if (!floatbarWin || !fbShown) return; // 无窗口或已隐藏忽略
  fbShown = false; // 置隐藏态
  const b = fbBounds(fbEdge, fbAlong, false); // 计算贴边隐藏坐标
  fbAnimateTo(b.x, b.y); // 滑入
}
// 拖动结束：吸附最近边并自动隐藏
function fbSnap() {
  const b = floatbarWin.getBounds(); // 拖动停止时的位置
  fbEdge = fbNearestEdge(b.x + b.width / 2, b.y + b.height / 2); // 按窗口中心选最近边
  fbAlong = fbClampAlong(fbEdge, (fbEdge === 'top' || fbEdge === 'bottom') ? b.x : b.y); // 沿边位置夹紧
  fbShown = false; // 吸附后自动隐藏
  const t = fbBounds(fbEdge, fbAlong, false); // 目标贴边坐标
  fbAnimateTo(t.x, t.y); // 滑动吸附
}
// 懒创建悬浮条窗口：默认停靠底边右侧（系统托盘上方），隐藏态只露细条
function ensureFloatbar() {
  if (floatbarWin) return floatbarWin; // 已创建直接返回
  const wa = screen.getPrimaryDisplay().workArea; // 主屏工作区
  fbEdge = 'bottom'; // 默认底边
  fbAlong = wa.x + wa.width - FB.w - 6; // 默认右下角（托盘上方）
  const b = fbBounds(fbEdge, fbAlong, false); // 初始隐藏坐标
  floatbarWin = new BrowserWindow({ // 悬浮条窗口配置
    width: FB.w, height: FB.h, x: b.x, y: b.y, // 尺寸与初始贴边位置
    frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, transparent: true, // 无边框置顶透明不占任务栏
    show: false, // 创建时隐藏，最小化时才显示
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false } // 安全加载
  });
  floatbarWin.loadFile(path.join(__dirname, '..', 'renderer', 'floatbar.html')); // 加载悬浮条页面
  floatbarWin.setAlwaysOnTop(true, 'screen-saver'); // 屏保级置顶
  floatbarWin.on('closed', () => { floatbarWin = null; }); // 销毁清理引用
  floatbarWin.on('move', () => { // 窗口移动事件：仅用于非拖动场景的兜底判定
    if (fbAnimating || fbDragging) return; // 程序动画/手动拖动移窗不参与吸附判定（拖动结束由 drag-end 显式吸附）
    clearTimeout(fbSnapTimer); // 重置防抖
    fbSnapTimer = setTimeout(() => { // 停止移动 160ms 判定拖动结束
      if (fbShown && floatbarWin) fbSnap(); // 仅展开态才吸附（隐藏态的程序调位不触发）
    }, 160); // 160ms 防抖
  });
  return floatbarWin; // 返回窗口
}
// 显示悬浮条（主窗口最小化时调用）：以贴边隐藏态出现，只露细条等待鼠标划过
function showFloatbar() {
  const w = ensureFloatbar(); // 懒创建
  fbShown = false; // 初始隐藏态
  const b = fbBounds(fbEdge, fbAlong, false); // 贴边隐藏坐标
  w.setBounds({ x: b.x, y: b.y, width: FB.w, height: FB.h }); // 定位（move 事件因 fbShown=false 不会误吸附）
  w.show(); // 显示窗口（视觉上只露 4px 细条）
  if (fbPollTimer) clearInterval(fbPollTimer); // 清旧轮询
  fbPollTimer = setInterval(fbPoll, 120); // 启动鼠标位置轮询（120ms 间隔，hover 响应足够灵敏）
}
// 隐藏悬浮条（主窗口恢复时调用）
function hideFloatbar() {
  if (floatbarWin) floatbarWin.hide(); // 存在才隐藏
  fbShown = false; // 复位展开态
  if (fbPollTimer) { clearInterval(fbPollTimer); fbPollTimer = null; } // 停轮询
}
// 统一恢复主窗口：显示+聚焦+收起悬浮条
function showMain() {
  if (!mainWindow) return; // 窗口不存在忽略
  mainWindow.show(); // 显示（含从最小化恢复）
  mainWindow.focus(); // 聚焦
  hideFloatbar(); // 收起悬浮条
}

// 向主窗口发送提示消息（渲染层显示 toast）
function toast(msg, kind) {
  if (mainWindow) mainWindow.webContents.send('toast', { msg, kind: kind || 'info' }); // 推送提示
}

// 计算资产相对当前 md 文件目录的相对路径（md 内引用约定：相对 md 所在目录）
function assetRelTo(assetAbs, fileRel) {
  const fileDir = path.dirname(store.abs(fileRel)); // 当前 md 所在目录
  return path.relative(fileDir, assetAbs).split(path.sep).join('/'); // 相对路径统一正斜杠
}

// 把捕获内容插入笔记本：有打开文件则插入当前文件，否则自动落到 收集箱/当天.md
function insertToNotebook(md, fileRelOverride) {
  const fileRel = fileRelOverride || currentFile || store.ensureInbox(); // 目标文件优先级：指定>当前>收集箱
  if (mainWindow) { // 主窗口存在才推送
    mainWindow.webContents.send('insert-md', { fileRel, md }); // 渲染层负责打开文件并插入
    showMain(); // 捕获后自动打开窗口让用户看到插入结果（并收起悬浮条）
  }
}

// 插入图片/视频资产：生成相对路径的 md 片段后走统一插入流程
// 决定捕获内容的目标文件：外部浏览模式下忽略当前文件（回笔记库）；有打开文件进当前文件；否则按形态归类
function captureTarget(form) {
  const switched = store.ensureBrowseIsNotebook(); // 捕获一律落笔记库，外部浏览时先切回
  if (switched && mainWindow) mainWindow.webContents.send('browse:changed', store.roots()); // 通知渲染层视图已切回笔记库
  const inExternal = store.roots().isExternal; // 是否外部浏览（切换后应为 false）
  const s = settings.load(); // 读设置（含自动归类开关）
  if (!inExternal && currentFile) return { fileRel: currentFile, form }; // 正在写某篇笔记：插到当前文件
  const fileRel = s.classifyOnCapture === false ? store.ensureInbox() : store.classifyFilePath(form); // 未打开文件：归类目录或收集箱
  return { fileRel, form }; // 返回目标与形态
}

// 插入图片/视频资产：生成相对路径的 md 片段后走统一插入流程
function insertAsset(assetAbs, kind) {
  const form = kind === 'image' ? '图片' : '视频'; // 资产对应的形态分类
  const { fileRel } = captureTarget(form); // 先确定目标文件（相对路径要基于它计算）
  const relTo = assetRelTo(assetAbs, fileRel); // 资产相对目标文件的路径
  const md = kind === 'image' ? '![截图](' + relTo + ')\n' : '<video controls src="' + relTo + '"></video>\n'; // 图片用 md 语法，视频用 HTML 标签
  insertToNotebook(md, fileRel); // 插入并显示
}

// 隐藏自身所有内容窗口（主窗口+悬浮条）：捕获类动作触发时立即调用，避免拍进自己
function hideOwnWindows() {
  if (mainWindow && mainWindow.isVisible()) mainWindow.hide(); // 主窗口可见才隐藏
  hideFloatbar(); // 悬浮条收起（停轮询）
}
// 等待隐藏生效：DWM 合成需要一帧以上时间，抓屏前延时确保自身窗口已从屏幕消失
// ponytail: 180ms 经验值；升级路径=轮询 DWM 缩略图确认窗口消失
function waitHidden() {
  return new Promise((r) => setTimeout(r, 180)); // 180ms 后 resolve
}

// 快捷键动作：截图（隐藏自身→区域选择→裁剪→插入）
async function doShot() {
  hideOwnWindows(); // 立即隐藏自身窗口（按钮与快捷键共用入口）
  await waitHidden(); // 等隐藏生效再抓屏
  try { // 抓屏可能失败
    await capture.startOverlay('shot', (rect, session) => { // 打开区域选择覆盖层
      if (!rect) { showMain(); return; } // 取消选择则恢复主窗口
      try { // 裁剪保存可能失败
        const saved = capture.saveShot(rect, session); // 裁剪并保存 PNG
        insertAsset(saved.absPath, 'image'); // 插入当前笔记（内部恢复主窗口）
        toast('截图已插入笔记'); // 成功提示
      } catch (e) { toast('截图保存失败：' + e.message, 'error'); showMain(); } // 保存失败提示并恢复
    });
  } catch (e) { toast('截图失败：' + e.message, 'error'); showMain(); } // 抓屏失败提示并恢复
}

// 快捷键动作：录屏（未在录→隐藏自身→选区开始；录制中→停止）
async function doRecord() {
  if (record.isRecording()) { record.stop(); toast('正在保存录屏…'); return; } // 录制中再按=停止
  hideOwnWindows(); // 立即隐藏自身窗口
  await waitHidden(); // 等隐藏生效再抓屏
  try { // 抓屏可能失败
    await capture.startOverlay('record', (rect, session) => { // 打开区域选择覆盖层
      if (!rect) { showMain(); return; } // 取消则恢复主窗口
      record.start(rect, session, (result) => { // 开始录制，完成回调
        if (result.error) { toast(result.error, 'error'); showMain(); return; } // 录制失败提示并恢复
        insertAsset(result.absPath, 'video'); // 插入视频到笔记（内部恢复主窗口）
        toast('录屏已插入笔记'); // 成功提示
      });
    });
  } catch (e) { toast('录屏失败：' + e.message, 'error'); showMain(); } // 失败提示并恢复
}

// 快捷键动作：网页剪藏（隐藏自身→读剪贴板→md→插入恢复）
function doClip() {
  hideOwnWindows(); // 立即隐藏自身窗口（与截图/录屏行为一致）
  const r = clip.clipNow(); // 读取剪贴板并转换
  if (!r.ok) { toast(r.error, 'error'); showMain(); return; } // 无内容提示并恢复
  const { fileRel } = captureTarget('文字'); // 剪藏属“文字”形态，未打开文件时归到 分类/文字
  insertToNotebook(r.md, fileRel); // 插入笔记（内部恢复主窗口）
  toast('剪藏内容已插入笔记'); // 成功提示
}

// 快捷键动作：显示/隐藏主窗口
function toggleShow() {
  if (!mainWindow) return; // 窗口不存在忽略
  if (mainWindow.isVisible()) mainWindow.hide(); // 可见则隐藏
  else showMain(); // 隐藏/最小化则显示并聚焦（收起悬浮条）
}

// 注册全局快捷键：先全部注销再按设置注册，失败的提示用户（可能被其他软件占用）
function registerShortcuts() {
  globalShortcut.unregisterAll(); // 清空旧注册
  const s = settings.load().shortcuts; // 读取快捷键设置
  const actions = { shot: doShot, record: doRecord, clip: doClip, show: toggleShow }; // 快捷键→动作映射
  const failed = []; // 收集注册失败的项
  for (const key of Object.keys(actions)) { // 遍历四个动作
    const accel = s[key]; // 取快捷键字符串
    if (!accel) { shortcutStatus[key] = { accel: '', ok: true, disabled: true }; continue; } // 空串表示用户主动禁用该快捷键
    let ok = false; // 注册结果
    try { // 非法快捷键字符串会抛异常
      ok = globalShortcut.register(accel, actions[key]); // 注册，返回 false 表示已被其它程序占用
    } catch (e) { ok = false; } // 异常同样视为失败
    shortcutStatus[key] = { accel, ok }; // 记录状态供界面显示
    if (!ok) failed.push(key + '(' + accel + ')'); // 记录失败项
  }
  if (failed.length) toast('以下快捷键注册失败（可能被占用）：' + failed.join('、'), 'error'); // 提示冲突
}
// 探测某个组合键当前是否可注册（注册成功立即注销，只作探测用）
function canRegister(accel) {
  try { // 非法组合会抛异常
    if (!globalShortcut.register(accel, () => { })) return false; // 被占用
    globalShortcut.unregister(accel); // 探测成功立即释放，交给后续正式注册
    return true; // 可用
  } catch (e) { return false; } // 非法或占用都算不可用
}
// 自动修复被占用的快捷键：按原主键字母尝试若干备选组合，改用第一个可用的
function autoFixShortcuts() {
  const s = settings.load(); // 读取当前设置
  const fixes = {}; // 记录本次改动：{键: 新组合}
  for (const key of Object.keys(shortcutStatus)) { // 逐个检查失败项
    const st = shortcutStatus[key]; // 该键状态
    if (!st || st.ok || st.disabled) continue; // 正常或用户禁用则跳过
    const letter = String(st.accel || '').slice(-1).toUpperCase(); // 取原主键末字符作为新组合的主键
    const candidates = ['Ctrl+Alt+' + letter, 'Alt+Shift+' + letter, 'Ctrl+Alt+Shift+' + letter]; // 备选组合（避开常见软件占用的 Ctrl+Shift+X）
    for (const c of candidates) { // 依次尝试
      if (canRegister(c)) { s.shortcuts[key] = c; fixes[key] = c; break; } // 找到可用组合即采用
    }
  }
  if (Object.keys(fixes).length) { settings.save(s); registerShortcuts(); } // 有改动才写盘并重新注册
  return { fixes, status: shortcutStatus }; // 回传改动与最新状态
}

// 创建主窗口
function createWindow() {
  mainWindow = new BrowserWindow({ // 主窗口配置
    width: 1280, height: 860, // 默认尺寸
    minWidth: 900, minHeight: 600, // 最小尺寸
    frame: false, // 无边框：标题栏由界面自绘，去掉软件名与 LOGO（只留三个控制按钮）
    title: '', // 无边框下不显示系统标题
    icon: ICON_PATH, // 窗口图标与系统托盘共用同一个图标，任务栏显示一致
    show: false, // 先隐藏，就绪后再显示避免白屏闪烁
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false } // 安全配置：隔离上下文，只经 preload 暴露 API
  });
  Menu.setApplicationMenu(null); // 去掉默认菜单栏，界面更干净
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html')); // 加载主界面
  // 外链（状态栏 GitHub、笔记内链接）一律交给系统默认浏览器，不在应用内新开窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => { // 拦截 window.open / target=_blank
    if (/^https?:\/\//i.test(url)) shell.openExternal(url); // 只放行 http(s)，防止打开本地或危险协议
    return { action: 'deny' }; // 拒绝应用内新建窗口
  });
  // 诊断：把渲染层 console 输出转发到主进程 stdout，便于排查插入链路（日志无害，保留）
  mainWindow.webContents.on('console-message', (e, level, message) => console.log('[渲染层]', message));
  mainWindow.once('ready-to-show', () => mainWindow.show()); // 渲染就绪后显示
  mainWindow.on('close', (e) => { // 关闭拦截：默认隐藏到托盘而非退出
    if (!quitting) { e.preventDefault(); mainWindow.hide(); } // 阻止关闭并隐藏
  });
  mainWindow.on('closed', () => { mainWindow = null; }); // 销毁清理引用
  mainWindow.on('minimize', () => showFloatbar()); // 最小化时显示悬浮操作条
  mainWindow.on('restore', () => hideFloatbar()); // 从最小化恢复时收起悬浮条
  mainWindow.on('maximize', () => mainWindow.webContents.send('win:state', { maximized: true })); // 通知渲染层已最大化
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('win:state', { maximized: false })); // 通知渲染层已还原
}

// 创建托盘图标与菜单
function createTray() {
  const img = fs.existsSync(ICON_PATH) ? nativeImage.createFromPath(ICON_PATH) : nativeImage.createEmpty(); // 读取共用图标，缺失兜底空图
  tray = new Tray(img); // 创建托盘
  tray.setToolTip('SnapMD —— Markdown 笔记本'); // 悬停提示
  const menu = Menu.buildFromTemplate([ // 托盘右键菜单
    { label: '显示主窗口', click: () => showMain() }, // 显示窗口（收起悬浮条）
    { type: 'separator' }, // 分隔线
    { label: '截图', click: doShot }, // 截图动作
    { label: '录制屏幕', click: doRecord }, // 录屏动作
    { label: '网页剪藏', click: doClip }, // 剪藏动作
    { type: 'separator' }, // 分隔线
    { label: '设置', click: () => { showMain(); mainWindow.webContents.send('open-settings'); } }, // 打开设置页（收起悬浮条）
    { label: '退出', click: () => { quitting = true; app.quit(); } } // 真正退出
  ]);
  tray.setContextMenu(menu); // 绑定菜单
  tray.on('double-click', () => showMain()); // 双击托盘显示窗口
}

// 注册所有 IPC 处理（渲染层经 preload 调用）
function registerIpc() {
  // ---- 设置 ----
  ipcMain.handle('settings:get', () => settings.load()); // 读取设置
  ipcMain.handle('settings:save', (e, s) => { // 保存设置
    settings.save(s); // 写盘
    store.init(settings.resolveNotebookDir(s)); // 笔记本目录可能变了，重新初始化
    registerShortcuts(); // 快捷键可能变了，重新注册
    return settings.load(); // 回传生效设置
  });
  // ---- 应用信息 ----
  ipcMain.handle('app:info', () => ({ // 渲染层初始化需要的环境信息
    appRoot: app.getAppPath(), // 应用根目录（构造 Vditor 本地资源绝对路径用）
    notebookDir: settings.resolveNotebookDir(settings.load()), // 笔记本根目录（构造 base href 用）
    version: app.getVersion() // 应用版本号
  }));
  // ---- 笔记本文件操作 ----
  ipcMain.handle('store:tree', () => store.listTree()); // 目录树
  // ---- 本地文件夹浏览（外部目录只读走浏览根，捕获内容仍落笔记库）----
  // 记入最近打开的外部文件夹：置顶去重，最多保留 10 条，写入设置文件持久化
  function rememberFolder(dir) {
    const s = settings.load(); // 读当前设置
    const norm = path.resolve(dir); // 规范化路径（统一大小写盘符与分隔符）
    const list = (s.recentFolders || []).filter((p) => path.resolve(p).toLowerCase() !== norm.toLowerCase()); // 去掉同路径旧记录（Windows 不区分大小写）
    s.recentFolders = [norm, ...list].slice(0, 10); // 新路径置顶，上限 10 条
    settings.save(s); // 写盘持久化
  }
  ipcMain.handle('browse:roots', () => store.roots()); // 查询当前根（笔记本/外部目录）
  ipcMain.handle('browse:openFolder', async () => { // 选择并打开一个本地文件夹
    const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] }); // 系统目录选择
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true }; // 用户取消
    try { // 目录非法（不存在/非目录）会抛错
      store.setBrowse(r.filePaths[0]); // 切换浏览根
      rememberFolder(r.filePaths[0]); // 记入最近打开列表（置顶去重写盘）
      currentFile = ''; // 切换后清空当前文件，避免相对路径错位
      return { ok: true, roots: store.roots(), tree: store.listTree() }; // 回传新根与文件树
    } catch (err) { return { ok: false, error: err.message }; } // 失败返回原因
  });
  ipcMain.handle('browse:recent', () => { // 读取最近打开过的外部文件夹列表
    const list = settings.load().recentFolders || []; // 读设置里的历史数组
    return list.filter((p) => fs.existsSync(p) && fs.statSync(p).isDirectory()); // 只回仍存在的目录（失效路径前端不显示）
  });
  ipcMain.handle('browse:openRecent', (e, dir) => { // 按历史路径直接打开（跳过目录选择框）
    try { // 路径不存在/非目录会抛错
      store.setBrowse(dir); // 切换浏览根
      rememberFolder(dir); // 置顶该路径（最近用的排前面）
      currentFile = ''; // 清空当前文件，避免相对路径错位
      return { ok: true, roots: store.roots(), tree: store.listTree() }; // 回传新根与文件树
    } catch (err) { return { ok: false, error: err.message }; } // 失败返回原因
  });
  ipcMain.handle('browse:reset', () => { // 返回笔记库
    store.resetBrowse(); // 浏览根复位
    currentFile = ''; // 清空当前文件
    return { ok: true, roots: store.roots(), tree: store.listTree() }; // 回传
  });
  // 自动分类（虚拟）：扫描当前浏览根下所有 md，按形态+主题归类；不移动、不改名、不写索引到用户目录
  ipcMain.handle('classify:scan', async () => { // 按【内容主题】归类（有 API 密钥时优先 AI 语义判断）
    const MAX = 200; // 单次扫描上限（AI 分类有 token 成本，控制在可接受范围）
    const list = []; // 收集所有 md 相对路径
    const walk = (nodes) => { // 递归遍历树
      for (const n of nodes) { // 逐项
        if (list.length >= MAX) return; // 达到上限即停
        if (n.type === 'dir') walk(n.children || []); // 目录继续下钻
        else list.push(n.rel); // 文件收集
      }
    };
    walk(store.listTree()); // 从当前浏览根开始
    const items = []; // 分类结果
    for (const rel of list) { // 逐个读文件分类
      try { // 单个文件读取失败不影响整体
        const content = store.readFile(rel); // 读正文
        const name = rel.split('/').pop(); // 文件名（作为标题参与打分）
        items.push(Object.assign({ rel, name }, classify.classifyDoc(content, name))); // 先按关键词规则兜底
      } catch (e) { /* 跳过不可读文件 */ }
    }
    const s = settings.load(); // 读设置（判断是否有可用 API）
    let mode = 'rule'; // 实际使用的分类方式
    let warning = ''; // 回退原因（有则界面提示）
    if (s.api && String(s.api.apiKey || '').trim() && items.length) { // 有密钥且有待分类文件才走 AI
      try { // AI 分类可能失败（网络/额度/输出格式）
        const topics = await ai.classifyWithAi(s, items.map((it) => ({ name: it.name, excerpt: it.excerpt }))); // 语义分类
        let applied = 0; // 成功覆盖数量
        topics.forEach((t, i) => { if (t && items[i]) { items[i].topic = t; items[i].byAi = true; applied++; } }); // 覆盖规则结果
        if (applied) mode = 'ai'; // 至少一项成功即标记 AI 模式
        if (applied < items.length) warning = '部分文件 AI 未能判定，已用关键词规则补足'; // 部分成功
      } catch (err) { // AI 失败
        warning = err.message + '（已回退关键词规则分类）'; // 记录回退原因
      }
    }
    return { ok: true, items, total: list.length, truncated: list.length >= MAX, mode, warning, categories: classify.CATEGORIES, roots: store.roots() }; // 回传（含类别顺序）
  });
  ipcMain.handle('store:read', (e, rel) => store.readFile(rel)); // 读文件
  // 把相对路径换算为本地实际绝对路径（用于顶栏显示“文档位置”及“打开路径”定位资源管理器）
  ipcMain.handle('store:absPath', (e, rel) => { // 相对路径 → 绝对路径
    try { return store.abs(rel || ''); } // 安全解析相对浏览根路径（在笔记库或外部目录内均可）
    catch (err) { return ''; } // 越界/非法返回空串，渲染层据此隐藏按钮
  });
  ipcMain.handle('store:write', (e, rel, content) => store.writeFile(rel, content)); // 写文件
  ipcMain.handle('store:createFile', (e, dir, name) => store.createFile(dir, name)); // 新建 md
  ipcMain.handle('store:createFolder', (e, dir, name) => store.createFolder(dir, name)); // 新建文件夹
  ipcMain.handle('store:rename', (e, rel, name) => store.rename(rel, name)); // 重命名
  ipcMain.handle('store:inNotebook', (e, rel) => store.inNotebook(rel)); // 判断文件是否属于笔记库（外部文件不参与文件名同步）
  // 在资源管理器中定位并选中该文件（顶栏“打开路径”按钮用）
  ipcMain.handle('shell:showItem', async (e, absPath) => { // 本地实际绝对路径
    try { shell.showItemInFolder(absPath); return { ok: true }; } // 资源管理器打开并高亮文件
    catch (err) { return { ok: false, error: err.message }; } // 路径不存在等失败返回原因
  });
  ipcMain.handle('store:trash', (e, rel) => store.trash(rel)); // 删除（回收站）
  ipcMain.handle('store:move', (e, src, destDir) => store.move(src, destDir)); // 拖动移动
  ipcMain.on('app:setCurrentFile', (e, rel) => { currentFile = rel || ''; }); // 渲染层同步当前打开文件
  // 读取系统剪贴板纯文本（渲染进程读剪贴板受 Chromium 权限限制，统一由主进程提供，右键菜单粘贴用）
  ipcMain.handle('clipboard:read-text', () => ({ text: clipboard.readText() })); // 返回 {text} 便于渲染端直接判空
  // ---- 目录选择对话框 ----
  ipcMain.handle('dialog:pickDir', async () => { // 设置页选择笔记本目录
    const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] }); // 打开目录选择
    return r.canceled ? null : r.filePaths[0]; // 返回选中目录或 null
  });
  ipcMain.handle('shortcuts:status', () => shortcutStatus); // 查询各快捷键注册状态（界面显示占用警示）
  ipcMain.handle('shortcuts:autofix', () => autoFixShortcuts()); // 一键改用可用快捷键
  // ---- OCR 与 AI（统一返回 {ok, text|error}，渲染层好处理）----
  ipcMain.handle('ocr:image', async (e, rel) => { // 图片 OCR（支持本地相对路径与远程/内联图片）
    try {
      if (/^(https?:|data:)/i.test(rel)) return await ocr.ocrImageUrl(rel); // 远程或内联图片：先下载再识别
      return await ocr.ocrImage(store.abs(rel)); // 本地笔记内图片：直接识别
    }
    catch (err) { return { ok: false, error: err.message }; } // 异常包装
  });
  ipcMain.handle('ocr:video', async (e, rel) => { // 视频画面文字提取
    try { return await ocr.ocrVideo(store.abs(rel)); } // 抽帧+逐帧 OCR
    catch (err) { return { ok: false, error: err.message }; } // 异常包装
  });
  ipcMain.handle('ocr:transcribe', async (e, rel) => { // 视频语音转写
    let segments = null; // 临时音频分片路径
    try { // 提取+转写+清理
      segments = await ocr.extractAudio(store.abs(rel)); // ffmpeg 提取音轨并按 4 分钟切片
      const settingsNow = settings.load(); // 读取一次配置（避免逐段重复读盘）
      const parts = []; // 收集每段识别文本
      for (const seg of segments) parts.push(await ai.transcribe(settingsNow, seg)); // 逐段串行转写（顺序拼接保证语义连贯）
      return { ok: true, text: parts.filter((t) => t && t.trim()).join('\n') }; // 返回合并文本
    } catch (err) { return { ok: false, error: err.message }; } // 异常包装
    finally { // 无论成败清理临时音频目录
      if (segments && segments.length) fs.rmSync(path.dirname(segments[0]), { recursive: true, force: true }); // 删除临时目录
    }
  });
  ipcMain.handle('ai:translate', async (e, text) => { // 中英互译
    try { return { ok: true, text: await ai.translate(settings.load(), text) }; } // 调翻译 API
    catch (err) { return { ok: false, error: err.message }; } // 异常包装
  });
  ipcMain.handle('ai:listModels', async (e, apiCfg) => { // 获取可用模型列表（设置页下拉框）
    try { return { ok: true, models: await ai.listModels(apiCfg) }; } // 调 /models 接口
    catch (err) { return { ok: false, error: err.message }; } // 异常包装
  });
  // ---- 窗口控制 ----
  ipcMain.on('window:hide', () => mainWindow.hide()); // 渲染层请求隐藏
  // ---- 自定义标题栏的窗口控制 ----
  ipcMain.on('win:minimize', () => { if (mainWindow) mainWindow.minimize(); }); // 最小化
  ipcMain.on('win:maximize', () => { if (!mainWindow) return; mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize(); }); // 最大化/还原切换
  ipcMain.on('win:close', () => { if (mainWindow) mainWindow.close(); }); // 关闭（走 close 拦截→隐藏到托盘）
  ipcMain.on('window:show', () => showMain()); // 悬浮条"打开"按钮请求恢复主窗口
  // 手动拖动开始：记录光标相对窗口偏移，启动 16ms 光标跟随轮询（透明窗 app-region drag 平台性失效的替代方案）
  ipcMain.on('floatbar:drag-start', () => {
    if (!floatbarWin || fbDragging) return; // 无窗口或已在拖动忽略
    const c = screen.getCursorScreenPoint(); // 起点光标（DIP）
    const b = floatbarWin.getBounds(); // 起点窗口位置
    fbDragOff = { x: c.x - b.x, y: c.y - b.y }; // 记录偏移
    fbDragging = true; // 置拖动态（暂停 hover 轮询与 move 吸附）
    if (fbDragTimer) clearInterval(fbDragTimer); // 清旧跟随
    fbDragTimer = setInterval(() => { // 16ms 跟随光标
      const p = screen.getCursorScreenPoint(); // 当前光标
      if (floatbarWin) floatbarWin.setBounds({ x: Math.round(p.x - fbDragOff.x), y: Math.round(p.y - fbDragOff.y), width: FB.w, height: FB.h }); // 窗口跟随（保持偏移）
    }, 16); // 16ms≈60fps 跟随
  });
  // 手动拖动结束：停跟随，吸附最近边并自动隐藏
  ipcMain.on('floatbar:drag-end', () => {
    if (!fbDragging) return; // 非拖动态忽略（防误吸附）
    fbDragging = false; // 清拖动态
    if (fbDragTimer) { clearInterval(fbDragTimer); fbDragTimer = null; } // 停跟随
    fbSnap(); // 吸附最近边+隐藏
  });
  // ---- 界面按钮触发捕获动作（与全局快捷键同一入口）----
  ipcMain.on('action:shot', () => doShot()); // 工具栏截图按钮
  ipcMain.on('action:record', () => doRecord()); // 工具栏录屏按钮
  ipcMain.on('action:clip', () => doClip()); // 工具栏剪藏按钮
  // ---- 粘贴/拖拽附件保存：渲染层传文件名与字节，返回相对笔记本根目录的路径 ----
  ipcMain.handle('store:saveAsset', (e, name, buf) => { // 保存附件
    if (store.roots().isExternal) throw new Error('外部文件夹模式下不支持粘贴/上传图片，请先点「返回我的笔记」'); // 避免把附件写进别人的目录
    const ext = String(name).split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '') || 'png'; // 提取并净化扩展名
    const absPath = store.newAssetPath('附件', ext); // 生成不重名附件路径（笔记库 assets）
    fs.writeFileSync(absPath, Buffer.from(buf)); // 字节写盘
    return store.rel(absPath); // 返回笔记库相对路径
  });
}

// 应用就绪入口
app.whenReady().then(() => {
  if (!app.requestSingleInstanceLock()) { app.quit(); return; } // 单实例锁：重复启动直接退出
  app.on('second-instance', () => showMain()); // 二次启动唤起已有窗口
  const s = settings.load(); // 加载设置
  store.init(settings.resolveNotebookDir(s)); // 初始化笔记本目录
  registerIpc(); // 注册 IPC
  createWindow(); // 创建主窗口
  createTray(); // 创建托盘
  registerShortcuts(); // 注册全局快捷键
});

// 所有窗口关闭不退出（托盘常驻），Windows 习惯
app.on('window-all-closed', () => { /* 托盘应用：不退出 */ }); //  intentionally 空实现
// 真正退出前注销全局快捷键
app.on('will-quit', () => { globalShortcut.unregisterAll(); }); // 清理快捷键注册
// 激活事件（macOS 习惯，Windows 下兜底）：无窗口则重建
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); }); // 重建窗口
