// build-win-exe.js —— 一键产出 Windows 独立安装版 + 便携版 exe（产物统一放 dist 目录）
// 复用已有 electron-packager 与缓存的 NSIS，不引入新依赖
const fs = require('fs'); // 文件系统模块：清理临时目录、生成便携标记与说明
const path = require('path'); // 路径模块
const { spawnSync } = require('child_process'); // 子进程模块：调用打包器与 NSIS 编译器

const projRoot = path.join(__dirname, '..'); // 项目根目录
const distDir = path.join(projRoot, 'dist'); // 输出目录
const pkg = require(path.join(projRoot, 'package.json')); // 读取版本与元信息
const version = fs.readFileSync(path.join(projRoot, 'VERSION'), 'utf-8').trim() || pkg.version; // 版本号以 VERSION 文件为准
const packDir = path.join(distDir, 'SnapMD-win32-x64'); // electron-packager 的目录产物，同时作为便携版内容
const setupExe = path.join(distDir, `SnapMD-${version}-Setup.exe`); // 独立安装版 exe

// 定位本机缓存的 NSIS 编译器（electron-builder 缓存里已有，无需额外安装）
function findMakeNsis() {
  const cacheRoot = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache', 'nsis-3.0.4.1'); // 缓存根目录
  if (!fs.existsSync(cacheRoot)) return null; // 缓存不存在时返回空
  for (const name of fs.readdirSync(cacheRoot)) { // 遍历缓存版本目录
    const exe = path.join(cacheRoot, name, 'makensis.exe'); // 拼接编译器路径
    if (fs.existsSync(exe)) return exe; // 找到即返回
  }
  return null; // 未找到返回空
}

// 运行外部命令并在失败时明确报错退出
function run(cmd, args, label) {
  console.log('[' + label + '] ' + cmd + ' ' + args.join(' ')); // 输出命令便于排查
  const r = spawnSync(cmd, args, { cwd: projRoot, stdio: 'inherit', env: process.env }); // 同步执行，继承控制台
  if (r.error) throw new Error(label + ' 启动失败：' + r.error.message); // 启动异常
  if (r.status !== 0) throw new Error(label + ' 失败，退出码 ' + r.status); // 非零退出
}

async function main() {
  // 第一步：electron-packager 产出完整 Electron 运行目录
  run(process.execPath, [path.join(__dirname, 'pack.js')], 'electron-packager');
  // 清理打包时误带入的源码启动器（避免与 Electron 主 exe 混淆）
  const nestedLauncher = path.join(packDir, 'resources', 'app', 'SnapMD.exe');
  if (fs.existsSync(nestedLauncher)) fs.unlinkSync(nestedLauncher);
  // 便携版标记：exe 同级存在 portabledata 目录时，主进程把 userData 指到该目录
  const portableFlag = path.join(packDir, 'portabledata'); // 便携数据目录
  fs.mkdirSync(portableFlag, { recursive: true }); // 预先创建，双击即进入便携模式
  fs.writeFileSync(path.join(portableFlag, '便携模式说明.txt'),
    'SnapMD 便携版数据目录\r\n' +
    '设置与同步状态保存在本目录；笔记默认仍在 文档\\SnapMD。\r\n' +
    '删除本目录即可切回普通安装模式。\r\n', 'utf-8'); // 说明文件

  // 第二步：生成 NSIS 脚本并编译独立安装版 exe
  const makensis = findMakeNsis(); // 查找编译器
  if (!makensis) throw new Error('找不到缓存的 NSIS 编译器，无法生成安装版 exe'); // 缺失时明确报错
  const nsiPath = path.join(__dirname, 'installer.nsi'); // NSIS 脚本路径
  const nsi = [
    '; SnapMD 安装脚本（由 build-win-exe.js 每次生成，请勿手改）', // 文件头注释
    '!include "MUI2.nsh"', // 现代界面
    '!include "x64.nsh"', // 64 位宏
    'Unicode true', // 支持中文
    'SetCompressor /SOLID zlib', // 改用 zlib solid：NSIS 3.04 的 lzma 在 160MB 大包上会触发 mmapping datablock 编译错误
    'Name "SnapMD"', // 安装程序名
    'OutFile "' + setupExe.replace(/\\/g, '/') + '"', // 输出安装版 exe
    'InstallDir "$LOCALAPPDATA\\Programs\\SnapMD"', // 默认用户目录安装，无需管理员
    'InstallDirRegKey HKCU "Software\\SnapMD" "InstallDir"', // 记住安装位置
    'RequestExecutionLevel user', // 用户级权限
    'ShowInstDetails show', // 显示安装明细
    'ShowUninstDetails show', // 显示卸载明细
    '!define ICON "' + path.join(projRoot, 'assets', 'icon.ico').replace(/\\/g, '/') + '"', // 图标
    '!define MUI_ICON "${ICON}"', // 安装图标
    '!define MUI_UNICON "${ICON}"', // 卸载图标
    '!define MUI_ABORTWARNING', // 退出确认
    '!insertmacro MUI_PAGE_WELCOME', // 欢迎页
    '!insertmacro MUI_PAGE_DIRECTORY', // 目录页
    '!insertmacro MUI_PAGE_INSTFILES', // 进度页
    '!insertmacro MUI_PAGE_FINISH', // 完成页
    '!insertmacro MUI_UNPAGE_CONFIRM', // 卸载确认
    '!insertmacro MUI_UNPAGE_INSTFILES', // 卸载进度
    '!insertmacro MUI_LANGUAGE "SimpChinese"', // 简体中文
    'Section "SnapMD" SEC_MAIN', // 安装段
    '  SetOutPath "$INSTDIR"', // 输出目录
    '  File /r "' + packDir.replace(/\\/g, '/') + '\\*.*"', // 打入全部运行文件
    '  WriteRegStr HKCU "Software\\SnapMD" "InstallDir" "$INSTDIR"', // 记录安装路径
    '  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SnapMD" "DisplayName" "SnapMD ' + version + '"', // 卸载显示名
    '  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SnapMD" "DisplayIcon" "$INSTDIR\\SnapMD.exe"', // 卸载图标
    '  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SnapMD" "DisplayVersion" "' + version + '"', // 版本号
    '  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SnapMD" "Publisher" "CuillaUI"', // 发布者
    '  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SnapMD" "NoModify" 1', // 禁止修改
    '  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SnapMD" "NoRepair" 1', // 禁止修复
    '  WriteUninstaller "$INSTDIR\\Uninstall.exe"', // 写出卸载器
    '  CreateDirectory "$SMPROGRAMS\\SnapMD"', // 开始菜单文件夹
    '  CreateShortcut "$SMPROGRAMS\\SnapMD\\SnapMD.lnk" "$INSTDIR\\SnapMD.exe" "" "$INSTDIR\\SnapMD.exe" 0', // 开始菜单快捷方式
    '  CreateShortcut "$DESKTOP\\SnapMD.lnk" "$INSTDIR\\SnapMD.exe" "" "$INSTDIR\\SnapMD.exe" 0', // 桌面快捷方式
    'SectionEnd', // 安装段结束
    'Section "Uninstall"', // 卸载段
    '  Delete "$DESKTOP\\SnapMD.lnk"', // 删桌面快捷方式
    '  Delete "$SMPROGRAMS\\SnapMD\\SnapMD.lnk"', // 删菜单快捷方式
    '  RMDir "$SMPROGRAMS\\SnapMD"', // 删空菜单文件夹
    '  Delete "$INSTDIR\\Uninstall.exe"', // 删卸载器
    '  RMDir /r "$INSTDIR"', // 删安装目录（用户笔记在 文档\\SnapMD，不受影响）
    '  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SnapMD"', // 删卸载注册项
    '  DeleteRegKey HKCU "Software\\SnapMD"', // 删安装路径注册项
    'SectionEnd', // 卸载段结束
    '' // 结尾换行
  ].join('\r\n'); // Windows 换行
  fs.writeFileSync(nsiPath, '\uFEFF' + nsi, 'utf-8'); // NSIS 3.04 要求 UTF-8 带 BOM 才能正确解析中文脚本
  run(makensis, ['/V2', nsiPath], 'NSIS'); // 编译安装版

  console.log(''); // 空行分隔
  console.log('安装版 exe：' + setupExe); // 输出安装版路径
  console.log('便携版 exe：' + path.join(packDir, 'SnapMD.exe') + '（整个 SnapMD-win32-x64 目录拷贝到 U 盘即可）'); // 输出便携版路径
}

main().catch((e) => { console.error('构建失败：' + e.message); process.exit(1); }); // 统一错误处理
