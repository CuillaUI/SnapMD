---
version: 1.37.1
display_name: SnapMD
display_name_en: SnapMD
description_zh: Windows 桌面 Markdown 笔记本：随手捕获，即刻落盘。支持截图、区域录屏、网页剪藏一键进入当前 Markdown；图片/视频离线 OCR 提取文字；选中文字中英互译；数据纯 .md 文件 + assets/ 附件，无数据库、无私有格式。
description_en: Windows desktop Markdown note-taking app: capture on the fly, save instantly. Screenshot, region screen recording, and web clipping one-click into current Markdown; image/video offline OCR text extraction; Chinese-English translation of selected text; pure .md files + assets/ attachments, no database, no proprietary format.
author: CuillaUI
homepage: https://cuillaui.github.io/
---
# 更新日志

本文件记录 SnapMD 的版本变更：v0.24 起逐版详细记录，v0.01 – v0.23 为简表（原 README 版本历史，已移入本文件）。

## v0.37（2026-12-06）

- 2026-12-06 06:55（北京时间）推送 GitHub 前重新生成项目介绍详情：README 头部重写（徽章 / 价值主张 / 快速开始 / 功能一览 / 文档索引），面向仓库访客；修正设置路径 `%APPDATA%\snap-md\settings.json`、目录结构补 `tools/desktop-launcher/`、自检项数更正为 97；HANDOFF 与「使用说明」适用版本同步至 v0.37；`.gitignore` 排除 Rust 编译产物与 `_probe.txt`；版本号叠加至 0.37；改动前镜像备份到 `D:\Programs\_backup\snapmd-pre-github-20261206-0650.tar.gz`（58M，421 条目），`prune_backups.py` 预览确认无超额备份。

## v0.36（2026-12-04）

- 2026-12-04 17:27（北京时间）新增项目根源码启动器 `SnapMD.exe`（用户需求：像 AIReverseProxy 控制台.exe 一样，改代码不用重新打包）：`tools/desktop-launcher/` Rust 小程序编译，双击直接用本地 `node_modules/electron/dist/electron.exe` 拉起项目根源码，改动即时生效；查找顺序支持 `SNAPMD_HOME` / `SNAPMD_ELECTRON` 环境变量、exe 同目录便携结构、`D:\Programs\SnapMD` 固定位置，找不到时落盘 `SnapMD 启动失败.txt` 说明；已注入 `assets/icon.ico` 图标并实测拉起成功

## v0.35（2026-12-04）

- 2026-12-04 15:57（北京时间）托盘与任务栏统一改用 assets/icon.ico（用户指定），窗口 icon 与 Tray 共用 ICON_PATH

### 调整：统一图标为 assets/icon.ico
- `ICON_PATH` 改指向 `assets/icon.ico`（32×32），托盘图标与任务栏图标统一使用该文件
- 上一版（v0.34）用的是 `tray.png`（16×16 笔记图标），本轮按用户指定换成 `icon.ico`
- 涉及文件：`src/main/main.js`
- 版本号叠加至 0.35

## v0.34（2026-12-03）

### 调整：任务栏图标与系统托盘图标统一
- 新增常量 `ICON_PATH`（指向 `assets/tray.png`），主窗口 `BrowserWindow.icon` 与 `Tray` 共用同一个图标
- 此前主窗口未设置图标（`icon: null`），任务栏只能显示打包 exe 的品牌 LOGO，与系统托盘图标不一致；现在两者显示同一个图标
- 涉及文件：`src/main/main.js`
- 版本号叠加至 0.34

## v0.33（2026-12-03）

### 调整：划选文字不再弹翻译浮标，改为选区右键菜单
- 移除选中文本后出现的蓝色「🌐 翻译」浮动按钮（`#translate-float` 元素、样式与 mouseup 定位逻辑一并删除），书写时不再被浮标打扰
- 选区右键菜单扩展为三项：「🌐 中英互译」/「📋 复制」/「📥 粘贴」
- 新增「复制」：优先用 `document.execCommand('copy')` 保留原格式，失败时回退 Clipboard API
- 新增「粘贴」：由主进程新增 IPC `clipboard:read-text` 读取剪贴板（渲染进程读剪贴板受权限限制），插入编辑器光标处；光标不在编辑器内时兜底追加到文档末尾
- 涉及文件：`src/renderer/index.html`、`src/renderer/style.css`、`src/renderer/app.js`、`src/preload.js`、`src/main/main.js`
- 文档同步：README、使用说明新增「选中文字：右键菜单」说明，删除浮动按钮用法
- 版本号叠加至 0.33

## v0.32（2026-12-02）

### 调整：项目名改为 SnapMD
- `package.json` `name` 由 `makenote-md` 改为 `snap-md`
- 窗口标题、托盘提示、应用名、README/使用说明/CHANGELOG 等文档全部改为 SnapMD
- 打包脚本产出 `dist\SnapMD.exe`，源码启动/打包批处理改为 `启动SnapMD.bat`、`打包SnapMD.bat`
- 版本号叠加至 0.32

## v0.31（2026-12-02）

### 调整：将顶栏按钮「打开路径」改为「打开文档」
- 文档位置旁的操作按钮文案改为「打开文档」，点击后在系统资源管理器中打开该文档所在目录并选中文件
- 点击路径文本本身仍可触发相同定位行为（见 v0.30）
- 涉及文件：`src/renderer/index.html`、`src/renderer/app.js`、`src/renderer/style.css`

## v0.30（2026-12-02）

### 新增：项目根目录双击打包脚本
- 新增 `打包MakenoteMD.bat`：双击即在 `node scripts/pack.js` 编译最新源码，生成 `dist\MakenoteMD.exe`（扁平目录，直接双击运行）
- 原 `启动MakenoteMD.bat` 保持不变，仅用于源码模式启动（`npm start`）

### 新增：顶栏显示文档本地实际路径，并提供“打开路径”按钮
- 打开 md 文件后，顶部工具条下方新增「📁 文档位置：<本地实际绝对路径>”，鼠标悬停可看到完整路径
- 路径旁新增「打开路径」按钮，点击在系统资源管理器中打开所在文件夹并高亮该文件（新建文档后即可快速定位）
- 主进程新增 `store:absPath` IPC（相对路径换算绝对路径）与 `shell:showItem` IPC（资源管理器定位），渲染层经 preload 桥调用
- 涉及文件：`src/main/main.js`、`src/main/preload.js`（此处指 src/preload.js）、`src/preload.js`、`src/renderer/app.js`、`src/renderer/index.html`、`src/renderer/style.css`

## v0.27（2026-12-01）

### 新增：最近打开的外部文件夹
- 打开过的外部文件夹路径自动记录，返回笔记库后侧栏顶部显示「🕘 最近打开」分组（最新在前，最多 10 条）
- 点击条目直接切换到该文件夹，不再弹目录选择框；悬停显示完整路径
- 历史持久化在 `userData/settings.json` 的 `recentFolders` 字段，重启不丢
- 已删除的目录自动从列表隐藏；误点失效条目会提示并刷新
- 涉及文件：`src/main/settings.js`、`src/main/main.js`、`src/preload.js`、`src/renderer/app.js`、`src/renderer/style.css`

## v0.26（2026-12-01）

### 文件名同步限定笔记库内
- 只有笔记库（本软件新建/管理）内的 md 文件才随 H1 标题自动改名
- 通过「打开本地文件夹」浏览的外部 md：内容照常编辑保存，但文件名保持原样
- 判断依据为主进程 `notebookRoot` 权威路径（新增 `store.inNotebook()` 与 `store:inNotebook` IPC），越界路径安全返回 false
- 涉及文件：`src/main/store.js`、`src/main/main.js`、`src/preload.js`、`src/renderer/app.js`

## v0.25（2026-12-01）

### 修正：收集箱/分类目录也参与文件名同步
- 移除 v0.24 中对 `收集箱/`、`分类/` 目录的排除判断，所有笔记库内 md 一视同仁随 H1 改名
- 注意：收集箱按天自动落盘的机制不变，改名后的旧文件不会被次日复用（次日仍按日期新建）
- 涉及文件：`src/renderer/app.js`

## v0.24（2026-12-01）

### 新增：文件名跟随文档 H1 标题
- 保存后自动提取正文第一个一级标题（H1），与当前文件名不一致时同目录重命名
- 提取规则：跳过 ``` / ~~~ 代码围栏（代码里的 `#` 不算标题）；只认行首 `# `；去除 `**`、反引号等行内符号
- 无 H1 不改名；重名冲突保留旧名（内容已保存不受影响）；非法字符沿用 `sanitizeName` 替换为 `_`
- 改名后同步顶栏文件名、`lastFile`、主进程插入目标与侧栏树
- 涉及文件：`src/renderer/app.js`

## 早期版本（v0.01 – v0.23，简表）

- **0.23** 托盘图标改回最初的笔记图标（`tray.png`）；界面内 LOGO 保持蒲公英不动
- **0.22** 去掉系统标题栏的软件名与 LOGO：窗口改为无边框，自绘标题栏只保留最小化/最大化/关闭三个按钮（按住空白处可拖动、双击最大化）；最大化时按钮自动切换为「还原」图标
- **0.21** LOGO 替换为蒲公英形象（来自 `AIReverseProxy/assets/logo.png`）：侧栏 LOGO、窗口标题栏图标、托盘图标、exe 图标、桌面快捷方式图标统一换新
- **0.20** 侧栏布局：应用名移到最上方与 LOGO 平行一行，功能按钮（＋新建/新建文件夹/打开文件夹/自动分类/设置）下移到第二排
- **0.19** 自动分类改为按**内容主题**归类（提示词/编程代码/股票理财/娱乐新闻/学习考试/工作办公/生活日常/阅读剪藏/其他）：有密钥时用 AI 语义判断，不可用回退关键词规则；形态降级为展示标签；AI 结果解析只接受内置类别
- **0.17** 内容自动归类：捕获内容按形态归入 `分类/` 目录；新增「打开本地文件夹」浏览外部 md；新增自动分类视图（虚拟分组不改文件路径）
- **0.16** 视觉改造：悬浮条改为玻璃停靠栏（只显示图标、悬停放大当前与相邻图标、上方浮出名称、边缘流光、聚光跟随）；文件树选中项改为液态玻璃胶囊（切换时拉长→流动→回弹）；顶部动作按钮组加聚光跟随；设置页从触发按钮原位放大展开、关闭原路缩回
- **0.15** 快捷键占用可视化：顶部警示条列出被占用的快捷键并支持「一键改用可用快捷键」；设置页每个快捷键显示注册状态，并提示「底层键盘钩子抢占」这类注册机制检测不到的冲突
- **0.14** 界面底部新增状态栏：左侧 GitHub 仓库链接（系统浏览器打开）、中间显示版本号；外链统一交给系统浏览器
- **0.13** 语音转写修复：百炼兼容模式没有 `/audio/transcriptions`（报 404 Api not found），改走 DashScope 原生多模态接口；默认转写模型改 `qwen-audio-3.0-asr-flash`；音轨按 4 分钟切片，支持长视频
- **0.12** 文档完善：README 补全功能总览 / 技术实现 / 已知限制；新增面向使用者的《使用说明.md》操作手册
- **0.11** AI 服务多套配置档案（命名保存 / 下拉自动填入 / 一键启用 / 删除）
- **0.10** 模型选择改为自绘下拉面板（原生 datalist 无法滚动）；修复面板定位被顶出屏幕
- **0.09** 设置页 Esc 关闭；翻译免费通道（MyMemory）；右键 OCR 支持远程图片；插入统一改为末尾追加；修复浮动翻译按钮选区异常
- **0.08** 设置页填入密钥后自动获取模型列表 + 下拉选择
- **0.07** 模型列表自动获取（`GET /models`）+ 下拉
- **0.06** 修复截图/录屏/剪藏插入后不落盘（根因 `vditor.ir` 不存在导致保存被中断）；截图同时写剪贴板；残留覆盖层清理
- **0.05** 捕获时立即隐藏自身窗口；录制状态条内容保护
- **0.04** 悬浮条贴边隐藏 / 划过滑出 / 拖动吸附
- **0.03** 最小化悬浮条（打开/截图/录屏/剪藏）；捕获后自动恢复主窗口
- **0.02** 打包 exe；双击启动；数据目录改为 文档\MakenoteMD
- **0.01** 首版：截图 / 录屏 / 剪藏 / OCR / 翻译 / 转写 / 文件树

## 1.37.1 · 2026-12-07 · 元数据补全
- 2026-12-07 08:53(北京时间) 全局统一给所有自制项目补全 SKILL.md/README.md/CHANGELOG.md/HANDOFF.md/INSTALL.md/PIPELINE.md/PUBLISHING.md/VERSION/version.json 的 version、display_name、display_name_en、description_zh、description_en 五个字段；版本号按全局规则 0.37 → 1.37.1。
