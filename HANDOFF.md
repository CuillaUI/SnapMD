---
version: 1.37.1
display_name: SnapMD
display_name_en: SnapMD
description_zh: Windows 桌面 Markdown 笔记本：随手捕获，即刻落盘。支持截图、区域录屏、网页剪藏一键进入当前 Markdown；图片/视频离线 OCR 提取文字；选中文字中英互译；数据纯 .md 文件 + assets/ 附件，无数据库、无私有格式。
description_en: Windows desktop Markdown note-taking app: capture on the fly, save instantly. Screenshot, region screen recording, and web clipping one-click into current Markdown; image/video offline OCR text extraction; Chinese-English translation of selected text; pure .md files + assets/ attachments, no database, no proprietary format.
author: CuillaUI
homepage: https://cuillaui.github.io/
---
# Handoff — SnapMD

本文件记录跨会话交接信息，配合 README.md（使用说明）与 CHANGELOG.md（版本变更）使用。

## 当前状态

- 版本：v0.37，版本号写在 `package.json` 的 `version` 字段与 README 标题。
- 运行方式：源码模式（Node.js ≥ 20 + `npm start`）与打包模式（`npm run pack` → `dist\SnapMD-win32-x64\SnapMD.exe`）并存。

## v0.37 改动（2026-12-06）

- 重新撰写 README 头部介绍：新增徽章、价值主张、快速开始表、功能一览、文档索引，面向 GitHub 访客；修正设置路径为 `%APPDATA%\snap-md\settings.json`，目录结构补 `tools/desktop-launcher/`。
- 同步使用说明适用版本至 v0.37。
- `.gitignore` 新增 `tools/desktop-launcher/target/`、`_probe.txt`，避免编译中间产物与探针入库。
- 版本号由 0.36 叠加至 0.37。

## 启动器（v0.36 新增）

- 项目根 `SnapMD.exe` 是 Rust 编译的**源码启动器**，与 AIReverseProxy 的 `AIReverseProxy 控制台.exe` 同方案：双击直接用 `node_modules\electron\dist\electron.exe` 拉起项目根源码，改代码后双击即生效，**无需重新打包**。
- 源码在 `tools/desktop-launcher/`（`Cargo.toml` + `src/main.rs`，每行中文注释）。
- 查找顺序：`SNAPMD_HOME` / `SNAPMD_ELECTRON` 环境变量 → exe 同目录便携结构（`exe_dir\SnapMD`）→ 固定位置 `D:\Programs\SnapMD`。
- 找不到项目目录或 Electron 运行时会在 exe 同目录落盘 `SnapMD 启动失败.txt` 说明原因。
- 图标用 `assets/icon.ico`，注入脚本复用 `D:\Programs\AIReverseProxy\tools\set-exe-icon.py`。
- 重新编译（仅启动器自身逻辑改动时需要）：
  `cd tools/desktop-launcher && cargo build --release`，
  然后把 `target\release\snapmd-launcher.exe` 覆盖为项目根 `SnapMD.exe` 并重新注入图标。
- 单实例锁在 `src/main/main.js:543`（`app.requestSingleInstanceLock()`），启动器不重复实现。

## 与打包版的区别

| 文件 | 模式 | 改代码后 |
| --- | --- | --- |
| 项目根 `SnapMD.exe` | 源码启动器 | 双击即生效 |
| `dist\SnapMD-win32-x64\SnapMD.exe` | 打包版（electron-packager） | 需 `npm run pack` 重新打包 |

## 备份约定

- 改动前镜像备份到 `D:\Programs\_backup\snapmd-<版本>-<时间>`，执行 `python D:\Programs\_backup\prune_backups.py` 清理超额备份。
