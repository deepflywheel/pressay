---
title: 构建与运行 Pressay Windows 客户端
description: 准备 Windows 工具链、构建 Pressay Dev，并连接开发 API。
sidebar:
  label: Windows
---

:::note[验证范围]
2026 年 12 月 3 日基于公开提交 `6b39250`，在 Windows 11 上用 Visual Studio 2026 C++ 工具和 .NET 10、11 SDK 完成验证：Pressay Dev 和 Windows helper 构建成功，本地登录成功，听写结果直接写入了原生文本框。
:::

## 前置要求

安装 Git、Node.js 26.14.0 或更高版本、pnpm 11.29.0、Python 3 和 .NET 8 或更高版本的 SDK。Windows helper 以 .NET 8 为目标，按自包含方式发布。安装 Visual Studio C++ Build Tools，包含原生录音库需要的 x64、ARM64 编译器和 CMake 组件。如果 API 也在 Windows 上运行，准备带 Compose 的 Docker 来启动 PostgreSQL。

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

## 故障排查

- **Pressay Dev 启动后立即退出。** 同一时间只能运行一个 Pressay Dev。如果另一份 checkout 的 Pressay Dev 已在运行，新启动的实例会退出，并把已有窗口切到前台，而那个窗口可能连着另一个 API。请先退出另一个实例。
- **Pressay Dev 启动后 API 停止。** `dev:desktop` 会重新构建共享的工作区包。如果 `dev:server` 已在运行，它的文件监听可能在某个包的 `dist` 输出缺失时重启 API，之后 API 停在「Waiting for file changes」。Pressay Dev 启动后重启 `dev:server` 即可。
