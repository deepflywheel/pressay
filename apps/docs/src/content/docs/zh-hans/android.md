---
title: 构建与运行 Pressay Android 客户端
description: 构建 Pressay Dev，在 Android 模拟器中启动并连接本地 API。
sidebar:
  label: Android
---

:::note[验证范围]
本指南依据仓库的 Android 开发说明编写。模拟器的完整构建和登录流程待实测。
:::

从公开仓库构建 Android 开发版和配套输入法。

## 前置要求

安装 Git、Node.js 24.15 或更高版本、pnpm 11.7.0、Python 3 和 Make，并准备带 Compose 的 Docker 运行本地 API。Android 原生构建还需要 JDK 17、Android SDK Platform 36、Build Tools 36.0.0、NDK 27.1.12297006、CMake 和 Ninja。将 `JAVA_HOME` 和 `ANDROID_HOME` 指向相应安装目录。在 Android Studio 的 Device Manager 中创建并启动 Android 虚拟设备。

## 构建与运行

1. **构建移动端工作区依赖。** 按锁文件安装后，在仓库根目录运行。

   ```sh
   pnpm --filter '@pressay/mobile^...' --sort --if-present run build
   ```

2. **在不同终端启动本地 API 和 Metro。** 保持两者运行。启动模拟器应用前，从宿主机确认 `/readyz` 返回 HTTP 200。

   ```sh
   pnpm run dev:server
   ```

   ```sh
   pnpm run dev:mobile
   ```

3. **构建并启动 Pressay Dev。** 确认 `adb devices` 列出模拟器。首次构建会编译原生依赖。

   ```sh
   pnpm run android:mobile -- --no-packager
   ```

## 连接 API

模拟器通过 `http://10.0.2.2:10040` 访问宿主机 API。在 Pressay Dev 中使用测试邮箱请求验证码。默认邮件接收器会把验证码打印到 API 终端的 `[DF MAIL SINK]` 条目。输入验证码后继续完成引导。

如果应用无法加载 JavaScript，检查同一份 checkout 的 Metro 是否在 `8081` 端口运行。登录问题见[通用故障排查](../troubleshooting/)。
