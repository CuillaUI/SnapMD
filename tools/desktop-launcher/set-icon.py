# -*- coding: utf-8 -*-
"""给 exe 注入图标资源（纯 Windows API，无第三方依赖）。

    来源：复用 AIReverseProxy/tools/set-exe-icon.py 的成熟实现，内置到本项目消除跨项目依赖。
    用途：Rust 启动器每次 cargo build 重编译后，exe 的图标资源会被清空（资源段 RVA=0），
          必须重新注入，否则资源管理器显示系统默认空白 exe 图标。
    用法：python set-icon.py <exe路径> <ico路径>
"""
import ctypes  # Windows API 调用模块
import struct  # 二进制结构解析模块
from pathlib import Path  # 路径处理模块

RT_ICON = 3  # 图标资源类型常量
RT_GROUP_ICON = 14  # 图标组资源类型常量
LANG_CHINESE_SIMPLIFIED = 0x0404  # 简体中文资源语言
LANG_ENGLISH_US = 0x0409  # 英文资源语言

# 加载 Windows 内核库并声明资源更新 API 的调用签名（x64 下必须显式声明，否则指针被截断）
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
kernel32.BeginUpdateResourceW.argtypes = [ctypes.c_wchar_p, ctypes.c_int]
kernel32.BeginUpdateResourceW.restype = ctypes.c_void_p
kernel32.UpdateResourceW.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ushort, ctypes.c_void_p, ctypes.c_uint]
kernel32.UpdateResourceW.restype = ctypes.c_int
kernel32.EndUpdateResourceW.argtypes = [ctypes.c_void_p, ctypes.c_int]
kernel32.EndUpdateResourceW.restype = ctypes.c_int


def resource_id(value):  # 把整数资源 ID 转成 Windows API 需要的指针形式
    return ctypes.cast(ctypes.c_void_p(value), ctypes.c_void_p)


def read_ico(path):  # 读取 ICO 文件，解析出每个尺寸的图标图像数据
    data = Path(path).read_bytes()  # 读 ICO 原始字节
    count = struct.unpack_from("<H", data, 4)[0]  # 图标数量在第 5-6 字节
    icons = []  # 收集所有图标
    for i in range(count):  # 遍历 ICO 目录项
        width, height, colors, reserved, planes, bits, size, offset = struct.unpack_from(
            "<BBBBHHII", data, 6 + 16 * i)  # 解析目录项（宽高/颜色/位平面/位深/数据大小/偏移）
        icons.append((width, height, colors, planes, bits, data[offset:offset + size]))  # 保存图像数据
    return icons


def build_group(icons):  # 构造 RT_GROUP_ICON 资源（图标组目录）
    group = struct.pack("<HHH", 0, 1, len(icons))  # 组头：保留=0/类型=1/数量
    for index, (width, height, colors, planes, bits, data) in enumerate(icons, start=1):  # 逐图标生成目录项
        group += struct.pack("<BBBBHHIH", width, height, colors, 0, planes, bits, len(data), index)
    return group


def set_icon(exe_path, ico_path):  # 把 ICO 图标写入 exe 的资源段
    icons = read_ico(ico_path)  # 读取图标
    if not icons:
        raise RuntimeError("ICO 文件没有图标数据")
    handle = kernel32.BeginUpdateResourceW(str(exe_path), 0)  # 开始更新资源（0=创建/覆盖）
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    for index, icon in enumerate(icons, start=1):  # 写入每个图标图像
        data = icon[5]  # 取图像字节
        buffer = ctypes.create_string_buffer(data)  # 转成可写缓冲区
        for lang in (LANG_CHINESE_SIMPLIFIED, LANG_ENGLISH_US, 0):  # 覆盖常见语言，最后一个必须成功
            ok = kernel32.UpdateResourceW(handle, resource_id(RT_ICON), resource_id(index), lang, buffer, len(data))
            if not ok and lang == 0:
                raise ctypes.WinError(ctypes.get_last_error())
    group = build_group(icons)  # 构造图标组
    group_buffer = ctypes.create_string_buffer(group)
    for lang in (LANG_CHINESE_SIMPLIFIED, LANG_ENGLISH_US, 0):  # 写入图标组
        ok = kernel32.UpdateResourceW(handle, resource_id(RT_GROUP_ICON), resource_id(1), lang, group_buffer, len(group))
        if not ok and lang == 0:
            raise ctypes.WinError(ctypes.get_last_error())
    if not kernel32.EndUpdateResourceW(handle, 0):  # 提交资源修改（0=立即写盘）
        raise ctypes.WinError(ctypes.get_last_error())


if __name__ == "__main__":  # 命令行入口
    import sys
    if len(sys.argv) != 3:
        raise SystemExit("用法：set-icon.py <exe路径> <ico路径>")
    set_icon(sys.argv[1], sys.argv[2])  # 执行注入
    print("exe 图标已更新：" + sys.argv[1])
