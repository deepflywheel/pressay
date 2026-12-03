---
title: 构建与运行 Pressay Windows 客户端
description: 准备 Windows 工具链、构建 Pressay Dev，并连接开发 API。
sidebar:
  label: Windows
---

:::note[验证范围]
本指南依据仓库的 Windows 开发说明编写。构建和听写流程待实测。
:::

## 前置要求

安装 Git、Node.js 24.15 或更高版本、pnpm 11.7.0、Python 3 和 .NET 8 SDK。安装 Visual Studio C++ Build Tools，包含原生录音库需要的 x64、ARM64 编译器和 CMake 组件。如果 API 也在 Windows 上运行，准备带 Compose 的 Docker 来启动 PostgreSQL。

## 开发环境

1. **克隆并安装依赖。** 在 PowerShell 中使用 `pnpm.cmd`。即使当前策略禁止执行 `pnpm.ps1`，也可以使用此启动器。

   ```powershell
   git clone https://github.com/deepflywheel/pressay.git
   Set-Location pressay
   pnpm.cmd install --frozen-lockfile
   ```

2. **启动开发 API。** 按[自托管](../self-hosting/)配置语音和文本模型，再启动 API。API 在同一台机器运行时，Pressay Dev 默认连接 `http://127.0.0.1:10040`。要连接 Windows 能访问的其他地址，在启动 Pressay Dev 前设置 `$env:PRESSAY_API_BASE_URL`。

3. **启动 Pressay Dev。** 在仓库根目录运行。

   ```powershell
   pnpm.cmd run dev:desktop
   ```

4. **检查登录和听写。** 使用测试邮箱和 API 终端中的验证码登录。开启 Windows 麦克风权限，在记事本等文本编辑器中放置光标，使用 Pressay 显示的快捷键录音，保持编辑器焦点，直到文字写入。
