---
title: 构建与运行 Pressay macOS 客户端
description: 构建 Pressay Dev、连接本地 API，并在 macOS 上验证语音写回。
sidebar:
  label: macOS
---

从源码构建 Pressay Dev，并在 macOS 原生文本框中验证听写写回。

## 前置要求

安装 Xcode、Python 3、CMake 和 Make。按[快速开始](../quick-start/)安装工作区依赖，启动配好语音和文本模型的本地 API。

## 构建与运行

1. **启动桌面开发版。** 在启动 API 的同一份 checkout 中运行命令。它会构建共享依赖和桌面应用。

   ```sh
   pnpm run dev:desktop
   ```

2. **登录本地服务。** 使用测试邮箱和 API 终端 `[DF MAIL SINK]` 打印的验证码。开发版默认连接 `http://127.0.0.1:10040`。需要连接其他 API 时，可在启动 Pressay Dev 时设置 `PRESSAY_API_BASE_URL`。

3. **授予系统权限。** 在系统设置的「隐私与安全性」中，为 Pressay Dev 开启「麦克风」和「辅助功能」权限。按系统提示重新打开应用。

4. **验证直接写回。** 点击 TextEdit 空白文档的正文并保持焦点。轻按听写快捷键（默认为右 Option 键），说一句话，再按一次。等待文字出现在光标处。

## 故障排查

- **没有录到声音。** 检查选中的输入设备和 Pressay Dev 的麦克风权限，再试一段短录音。
- **已转录但没有写回。** 检查辅助功能权限，重试时保持光标在 TextEdit 中，直到处理结束。处理中切换窗口可能影响直接写回。
- **登录或处理失败。** 参考[通用故障排查](../troubleshooting/)，检查 API、验证码和模型配置。

## 实测环境

[干净 checkout 实测](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification)在 Apple 芯片 Mac 上使用公开提交 `755f6fa`。内置麦克风录音经 Soniox 识别和百炼文本模型整理后，文字出现在 TextEdit 中。
