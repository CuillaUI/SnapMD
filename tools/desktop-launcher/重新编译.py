# -*- coding: utf-8 -*-
"""一键重编译 SnapMD 启动器：cargo 编译 → 覆盖项目根 SnapMD.exe → 注入图标。

    存在的意义：Rust 每次 cargo build 都会清空 exe 的图标资源（资源段 RVA=0），
    若只编译不注入，资源管理器就会显示系统默认空白 exe 图标（2026-12-13 踩过）。
    本脚本把三步合一，杜绝重编译后忘记注入图标。
    用法：python tools/desktop-launcher/重新编译.py
"""
import ctypes  # Windows API：刷新 Shell 图标缓存
import os  # 路径操作
import shutil  # 文件复制
import subprocess  # 调用 cargo / 注入脚本
import sys  # 命令行参数

HERE = os.path.dirname(os.path.abspath(__file__))  # 本脚本所在目录：tools/desktop-launcher
PROJ = os.path.dirname(os.path.dirname(HERE))  # 项目根目录（上两级）
BUILT = os.path.join(HERE, "target", "release", "snapmd-launcher.exe")  # cargo 产物路径
TARGET = os.path.join(PROJ, "SnapMD.exe")  # 项目根目标 exe
ICO = os.path.join(PROJ, "assets", "icon.ico")  # 图标源
SET_ICON = os.path.join(HERE, "set-icon.py")  # 图标注入脚本


def main():  # 主流程
    cargo = shutil.which("cargo")  # 优先从 PATH 找 cargo
    if not cargo:  # PATH 找不到时退到用户目录固定位置
        cargo = os.path.join(os.environ.get("USERPROFILE", ""), ".cargo", "bin", "cargo.exe")
    print("① 编译启动器（cargo build --release）...")
    r = subprocess.call([cargo, "build", "--release"], cwd=HERE)  # 在 Rust 源码目录编译
    if r != 0:  # 编译失败则中止，不动正式 exe
        print("编译失败，已中止（exe 未改动）。")
        sys.exit(r)
    if not os.path.exists(BUILT):  # 产物缺失保护
        print("找不到编译产物：" + BUILT)
        sys.exit(1)
    print("② 覆盖项目根 SnapMD.exe ...")
    shutil.copy2(BUILT, TARGET)  # 编译产物覆盖正式 exe（此时图标为空）
    print("③ 注入图标 assets/icon.ico ...")
    subprocess.check_call([sys.executable, SET_ICON, TARGET, ICO])  # 调用注入脚本补回图标
    ctypes.windll.shell32.SHChangeNotify(0x08000000, 0, None, None)  # 刷新缓存让资源管理器立即更新
    print("完成：SnapMD.exe 已重新编译并注入图标。")


if __name__ == "__main__":  # 命令行入口
    main()
