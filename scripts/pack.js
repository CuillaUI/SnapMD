// pack.js —— exe 打包脚本：electron-packager 编程式调用，产出 dist/SnapMD-win32-x64/SnapMD.exe
const path = require('path'); // 路径模块
const packager = require('electron-packager'); // 打包器

process.env.ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'; // Electron 二进制国内镜像（缓存未命中时下载用）
const projRoot = path.join(__dirname, '..'); // 项目根目录

packager({ // 执行打包
  dir: projRoot, // 源目录
  name: 'SnapMD', // 应用名（exe 文件名）
  platform: 'win32', // Windows 平台
  arch: 'x64', // 64 位
  out: path.join(projRoot, 'dist'), // 输出到 dist 目录
  overwrite: true, // 覆盖旧产物
  icon: path.join(projRoot, 'assets', 'icon.ico'), // exe 图标：与系统托盘/任务栏/界面 LOGO 统一（蓝底三条横杠）
  electronVersion: require('electron/package.json').version, // 锁定已安装的 Electron 版本（复用缓存）
  appVersion: require(path.join(projRoot, 'package.json')).version, // 应用版本号写入 exe 元数据
  appCopyright: 'Copyright © 2026 cuillaui', // 版权信息
  win32metadata: { FileDescription: 'SnapMD Markdown 笔记本', ProductName: 'SnapMD' }, // exe 文件属性
  ignore: [ // 排除开发文件，只打运行时必需内容
    /^\/dist/, // 排除打包输出目录自身
    /^\/SnapMD-harmony/, // 排除鸿蒙端源码（含符号链接，打包器在 Windows 无权限重建）
    /^\/SnapMD-android/, // 排除安卓端源码
    /^\/SnapMD-tauri/, // 排除 Tauri 端源码与 10GB 构建产物，避免误打进 Electron 安装包
    /^\/signing/, // 排除签名材料
    /^\/store-assets/, // 排除商店素材
    /^\/闪记笔记-商店截图/, // 排除商店截图
    /^\/privacy/, // 排除隐私材料
    /^\/tools/, // 排除编译工具与启动器源码
    /^\/notebook/, // 排除旧笔记本数据（数据在用户文档目录）
    /^\/\.ai-memory/, // 排除项目记忆
    /^\/\.git/, // 排除版本库
    /^\/scripts/, // 排除开发脚本
    /^\/\.tmp/, // 排除临时文件
    /^\/VERSION$/, // 排除 VERSION 文件（app.getVersion() 已写入 exe 元数据，避免 readVersion 读到文本拖慢启动）
    /^\/(HANDOFF|CHANGELOG|SKILL|应用介绍|应用市场上架清单|AGC隐私政策填写参考|鸿蒙使用说明|鸿蒙移植规划)\.md$/, // 排除交接/变更/上架/移植等内部文档（含本机路径与备份约定），发行包只留面向用户的 README、使用说明与隐私政策
    /^\/node_modules\/vditor\/(src|README\.md|package\.json|LICENSE)$/, // 排除 vditor 未使用的源码与元信息，运行时只加载 dist/index.css 与 dist/index.min.js
    /^\/node_modules\/vditor\/dist\/(ts|types|index\.d\.ts|method.*|css|images)/, // 排除 vditor 类型声明与未引用的分发文件，避免 600+ 无用文件进包
    /^\/node_modules\/@mixmark-io\/domino\/(test|\.yarn|README\.md|CHANGELOG\.md|CONTRIBUTING\.md|\.gitmodules|\.mocharc\.json|\.nvmrc)/, // 排除 domino 测试夹具与 yarn 缓存（约 7MB、1000+ 文件），运行时只用 lib/
    /^\/node_modules\/.+\/(test|tests|__tests__|docs|examples|benchmark|coverage|\.github)/ // 排除依赖自带测试/示例/文档目录
  ]
}).then((paths) => { // 打包成功
  // 发行版文档裁剪：把仅面向开发/上架的段落从 README 与隐私政策中剔除，避免本机路径和部署备注随安装包外泄
  const appDir = path.join(paths[0], 'SnapMD.app', 'Contents', 'Resources', 'app'); // macOS 结构（本项目不用）
  const winAppDir = path.join(paths[0], 'resources', 'app'); // Windows 结构
  const targetDir = require('fs').existsSync(path.join(winAppDir, 'README.md')) ? winAppDir : appDir; // 取实际存在的目录
  for (const name of ['README.md', '使用说明.md', '隐私政策.md']) { // 遍历三份发行文档
    const f = path.join(targetDir, name); // 拼接文件路径
    if (!require('fs').existsSync(f)) continue; // 不存在则跳过
    const text = require('fs').readFileSync(f, 'utf-8') // 读取原文
      .replace(/\r?\n---\r?\n\r?\n## 部署提示（不随政策发布）[\s\S]*$/, '\n') // 隐私政策末尾部署提示整段删除
      .replace(/（[^）]*D:\\Programs\\electron\\electron\.exe[^）]*）|全局 D:\\Programs\\electron\\electron\.exe/g, '（本机全局 Electron）'); // README 本机路径改成通用表述
    require('fs').writeFileSync(f, text, 'utf-8'); // 回写裁剪后的内容
  }
  console.log('打包完成：' + paths.join(', ')); // 输出产物路径
  console.log('exe 位置：' + path.join(paths[0], 'SnapMD.exe')); // 提示 exe 位置
}).catch((e) => { // 打包失败
  console.error('打包失败：' + e.message); // 输出错误
  process.exit(1); // 非零退出
});
