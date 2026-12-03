---
title: 构建与运行 Pressay iOS 客户端
description: 使用 Xcode 27 构建 iOS 应用和键盘扩展，在 Device Hub 中启动模拟器，并登录本地 Pressay API。
sidebar:
  label: iOS
---

从公开仓库构建 Pressay Debug 应用和键盘扩展，在 iPhone 模拟器中运行应用并登录本地 API。

## 前置要求

- 安装了 Xcode 27 和 iOS 模拟器运行时的 Mac。
- Git、Node.js 24.15 或更高版本，以及 pnpm 11.7.0。
- 终端的 `PATH` 中可以找到 CocoaPods、Python 3、CMake、Make 和 Ninja。
- 已运行的 Docker 引擎和 Docker Compose，用于启动本地 PostgreSQL。

## 构建与运行

1. 克隆 Pressay 并构建移动端的工作区依赖。克隆后，从仓库根目录运行后续命令。

   ```sh
   git clone https://github.com/deepflywheel/pressay.git
   cd pressay
   pnpm install --frozen-lockfile
   pnpm --filter '@pressay/mobile^...' --sort --if-present run build
   ```

2. 启动 API，命令会同时启动这份 checkout 的 PostgreSQL 容器。保持 API 运行，在另一个终端检查服务状态。

   ```sh
   pnpm run dev:server
   ```

   ```sh
   curl --fail http://127.0.0.1:10040/livez
   curl --fail http://127.0.0.1:10040/readyz
   ```

3. 在单独的终端启动 Metro 并保持运行。Metro 通过 `8081` 端口提供应用的 JavaScript。

   ```sh
   pnpm run dev:mobile
   ```

4. 在另一个终端里构建 `librime`、安装 Pods，并打开工作区。

   ```sh
   node apps/mobile/scripts/build-librime.mjs ios
   (cd apps/mobile/ios && pod install)
   open apps/mobile/ios/PressayMobile.xcworkspace
   ```

5. 在 Xcode 中选择 **PressayMobile** scheme 和一台 iPhone 模拟器，点击 **Product > Run**。Xcode 会构建并安装 Debug 应用和键盘扩展，然后在 Device Hub 中打开模拟器。需要新增模拟器时，打开 **Xcode > Open Developer Tool > Device Hub**。[Apple 的 Device Hub 指南](https://developer.apple.com/documentation/xcode/managing-your-simulated-and-physical-devices-in-device-hub)

## 验证本地登录

1. 在 Pressay 中输入测试邮箱，例如 `pressay-ios@example.com`，并请求验证码。
2. 在 API 终端的 `[DF MAIL SINK]` 日志中找到验证码。默认开发配置会把验证码输出到终端。
3. 在模拟器输入验证码并登录。应用应进入隐私引导页。Debug 客户端连接的是 `http://127.0.0.1:10040`。

已在公开提交 `755f6fa` 上用 Xcode 27.2、CocoaPods 1.17.0 和运行 iOS 26.5 的 iPhone 17 Pro 模拟器验证。两项 API 健康检查、验证码请求、会话创建和 `GET /api/v1/me` 均返回 HTTP 200。本次验证覆盖 Debug 构建、启动和登录。

## 故障排查

### 启动脚本找不到 Simulator.app

实测提交里的 `ios:mobile` 脚本会查找独立的 `Simulator.app`。使用 Xcode 27 时，在工作区里选择 **Product > Run**，通过 Device Hub 打开模拟器。

### CocoaPods 拒绝 Podfile 校验和

在 `apps/mobile/ios` 运行 `pod install`。实测时，`pod install --deployment` 因校验和过期而失败。普通安装更新了校验和，依赖版本一致。

### Xcode 找不到 Node 或 CMake

Xcode 构建脚本使用的 `PATH` 可能和终端不同。运行 `command -v node cmake ninja` 查看工具路径。如果看到 `node: command not found` 或 `spawnSync cmake ENOENT`，请把这些路径加入 checkout 本地的 Xcode 配置。

创建 `artifacts/mobile/xcode-node`，将示例目录换成本机的工具路径，再给脚本添加执行权限。

```sh
#!/bin/sh
export PATH="/path/to/node/bin:/path/to/native-tools/bin:$PATH"
exec /path/to/node/bin/node "$@"
```

```sh
chmod +x artifacts/mobile/xcode-node
```

在 `apps/mobile/ios/Config/Local.xcconfig` 中把 `NODE_BINARY` 设为包装脚本的绝对路径。在 `apps/mobile/ios/.xcode.env.local` 中保留 CocoaPods 生成的 `NODE_BINARY`，并把相同的目录加到 `PATH`。然后重新运行 Xcode scheme。

### 应用无法请求验证码

确认 API 监听 `127.0.0.1:10040`，且 `/readyz` 返回 HTTP 200。如果应用无法加载 JavaScript，再检查 Metro 是否从同一份 checkout 启动并监听 `8081`。

## 下一步

查看[平台支持](../platform-support/)了解模拟器实测范围。要验证语音模型和写回的完整流程，请在 macOS 上跟随[快速开始](../quick-start/)。
