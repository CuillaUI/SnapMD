// start.js —— 启动器：清除宿主可能注入的 ELECTRON_RUN_AS_NODE（否则 Electron 退化为纯 Node 无法启动 GUI），再拉起应用
delete process.env.ELECTRON_RUN_AS_NODE; // 删除该环境变量，确保 Electron 以完整 GUI 模式运行
const fs = require('fs'); // 文件系统模块：探测候选运行时是否存在
const { spawn } = require('child_process'); // 子进程模块
const path = require('path'); // 路径模块
// 候选 Electron 运行时：环境变量 > 本地 node_modules > 本机全局（本地已删时共享全局）
const candidates = [
  process.env.SNAPMD_ELECTRON, // 优先用环境变量指定的运行时
  path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe'), // 本地 electron（未删时优先）
  'D:\\Programs\\electron\\electron.exe' // 兜底：共享本机全局 electron
].filter(Boolean); // 去掉空值（环境变量未设置时）
const electronPath = candidates.find((p) => fs.existsSync(p)); // 取第一个存在的运行时
if (!electronPath) { console.error('找不到 Electron 运行时，请设置 SNAPMD_ELECTRON 或安装 electron'); process.exit(1); } // 全都不存在则明确报错
// detached + 忽略 stdio：应用完全独立于当前控制台，启动器立即退出，不会留下 node.exe 黑窗
// 注意不要加 windowsHide：它会把 SW_HIDE 传给 Electron，导致主窗口启动后不可见
try {
  const child = spawn(electronPath, [path.join(__dirname, '..')], {
    detached: true, // 脱离父进程（关闭控制台不影响应用）
    stdio: 'ignore', // 不继承标准输入输出（避免占用控制台）
    env: process.env // 继承清理过的环境变量
  });
  child.unref(); // 不再引用子进程，Node 可立即退出
} catch (err) {
  console.error('启动失败：' + err.message); // 同步抛错时给出提示
  process.exit(1);
}
process.exit(0); // 启动器使命完成，直接退出（黑窗随之关闭）
