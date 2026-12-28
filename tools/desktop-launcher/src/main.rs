#![windows_subsystem = "windows"] // 声明 Windows 图形子系统，双击启动时不弹出命令行窗口
use std::env; // 引入环境变量模块，用于读取可选的自定义路径
use std::fs; // 引入文件系统模块，用于写入启动失败说明
use std::os::windows::process::CommandExt; // 引入 Windows 专属扩展：设置子进程创建标志
use std::path::{Path, PathBuf}; // 引入路径类型，用于拼接候选路径
use std::process::{Command, Stdio}; // 引入命令模块，用于启动 Electron 应用
use std::thread::sleep; // 引入线程休眠，用于等待旧实例退出
const CREATE_NO_WINDOW: u32 = 0x08000000; // 子进程创建标志：0x08000000 表示不显示控制台窗口
fn first_existing(paths: &[PathBuf]) -> Option<PathBuf> { // 定义返回第一个存在路径的函数
    for p in paths { // 遍历所有候选路径
        if p.exists() { return Some(p.clone()); } // 找到存在路径时立即返回
    } // 遍历结束
    None // 所有候选路径都不存在时返回空值
} // 函数结束
fn is_project_dir(p: &Path) -> bool { // 定义判断目录是否为 SnapMD 项目根的函数
    p.join("package.json").exists() && p.join("src").join("main").join("main.js").exists() // 同时存在 package.json 与主进程入口才认定为项目根
} // 函数结束
fn project_candidates(exe_dir: &Path) -> Vec<PathBuf> { // 定义生成项目目录候选列表的函数
    let mut paths = Vec::new(); // 创建候选路径列表
    if let Ok(v) = env::var("SNAPMD_HOME") { paths.push(PathBuf::from(v)); } // 优先使用环境变量指定项目路径
    paths.push(exe_dir.to_path_buf()); // 支持启动器直接放在项目根目录
    paths.push(exe_dir.join("SnapMD")); // 支持桌面旁的便携目录
    paths.push(PathBuf::from(r"D:\Programs\SnapMD")); // 支持当前项目的固定安装位置
    paths // 返回候选路径列表
} // 函数结束
fn electron_candidates(project: &Path, exe_dir: &Path) -> Vec<PathBuf> { // 定义生成 Electron 候选路径的函数
    let mut paths = Vec::new(); // 创建候选路径列表
    if let Ok(v) = env::var("SNAPMD_ELECTRON") { paths.push(PathBuf::from(v)); } // 优先使用环境变量指定运行时
    paths.push(project.join("node_modules").join("electron").join("dist").join("electron.exe")); // 支持项目源码模式的本地运行时
    paths.push(exe_dir.join("node_modules").join("electron").join("dist").join("electron.exe")); // 支持启动器与项目同目录时的运行时
    paths.push(PathBuf::from(r"D:\Programs\SnapMD\node_modules\electron\dist\electron.exe")); // 支持当前电脑上的固定项目位置
    paths.push(PathBuf::from(r"D:\Programs\electron\electron.exe")); // 兜底：共享本机全局 Electron（本地 node_modules 删掉后仍能启动）
    paths // 返回候选路径列表
} // 函数结束
// 精准结束本项目的旧 electron 进程：驻留托盘的旧实例会占住单实例锁，导致双击后看不到新代码；按命令行参数里的项目路径匹配（兼容本地与共享全局 electron），不影响其它 Electron 应用
fn kill_stale_instances(project: &Path) {
    let proj = project.display(); // 取项目根目录绝对路径（如 D:\Programs\SnapMD）
    // 按命令行参数含项目路径、且排除 --type= 子进程（只杀主进程，子进程随之退出），精准匹配本项目实例
    let script = format!("Get-CimInstance Win32_Process -Filter \"name='electron.exe'\" -ErrorAction SilentlyContinue | Where-Object {{ $_.CommandLine -like '*{0}*' -and $_.CommandLine -notlike '*--type=*' }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}", proj);
    let _ = Command::new("powershell") // 执行清理命令
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script]) // 无界面快速执行
        .creation_flags(CREATE_NO_WINDOW) // 清理脚本自身不闪黑窗
        .stdin(Stdio::null()) // 丢弃标准输入
        .stdout(Stdio::null()) // 丢弃标准输出
        .stderr(Stdio::null()) // 丢弃标准错误
        .status(); // 执行结果不关心：清理失败也不阻塞启动（最坏情况等同旧行为）
}
fn write_failure(exe_dir: &Path, message: &str) { // 定义写入启动失败说明的函数
    let file = exe_dir.join("SnapMD 启动失败.txt"); // 拼接失败说明文件路径
    let _ = fs::write(file, message); // 忽略写入失败，避免启动器再次报错
} // 函数结束
fn main() { // 定义程序入口
    let exe = env::current_exe().unwrap_or_else(|_| PathBuf::from("snapmd-launcher.exe")); // 取得启动器自身路径
    let exe_dir = exe.parent().unwrap_or_else(|| Path::new(".")); // 取得启动器所在目录
    let project = match first_existing(&project_candidates(exe_dir).iter().filter(|p| is_project_dir(p)).cloned().collect::<Vec<_>>()) { // 查找可用的项目根目录
        Some(p) => p, // 找到项目目录时使用它
        None => { write_failure(exe_dir, "找不到 SnapMD 项目目录。请设置 SNAPMD_HOME 指向包含 package.json 的项目根目录。"); return; } // 找不到时写入说明并退出
    }; // 项目目录查找结束
    let electron = match first_existing(&electron_candidates(&project, exe_dir)) { // 查找可用的 Electron 运行时
        Some(p) => p, // 找到运行时时使用它
        None => { write_failure(exe_dir, "找不到 Electron 运行时。请先在项目目录执行 npm install，或设置 SNAPMD_ELECTRON 指向 electron.exe。"); return; } // 运行时查找结束时写入说明并退出
    }; // 运行时查找结束
    kill_stale_instances(&project); // 先结束驻留托盘的旧实例，释放单实例锁（否则双击只会唤起旧窗口，新代码不生效）
    sleep(std::time::Duration::from_millis(600)); // 等待旧进程退出与单实例锁释放
    let spawned = Command::new(electron) // 创建 Electron 启动命令
        .arg(&project) // 传入项目根目录作为应用路径（与 npm start 等价）
        .current_dir(&project) // 设置工作目录为项目根目录
        .env_remove("ELECTRON_RUN_AS_NODE") // 清除可能继承的 Node 模式环境变量，确保以 GUI 模式运行
        .creation_flags(CREATE_NO_WINDOW) // 启动过程不闪控制台窗
        .stdin(Stdio::null()) // 丢弃标准输入
        .stdout(Stdio::null()) // 丢弃标准输出
        .stderr(Stdio::null()) // 丢弃标准错误
        .spawn(); // 启动 Electron 子进程
    if spawned.is_err() { write_failure(exe_dir, "Electron 启动失败，请检查运行时文件是否完整。"); } // 启动失败时写入说明
} // 程序入口结束
