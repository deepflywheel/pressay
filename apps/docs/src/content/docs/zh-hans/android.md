---
title: 构建与运行 Pressay Android 客户端
description: 构建 Pressay Dev，在 Android 模拟器中启动并连接本地 API。
sidebar:
  label: Android
---

:::note[验证范围]
2026 年 12 月 3 日基于公开提交 `6b39250`，在 OnePlus PJF110（Android 16）真机上验证了 Debug 构建、本地登录、听写，以及写入其他应用的文本框。模拟器流程待实测。
:::

从公开仓库构建 Android 开发版和配套输入法。

## 前置要求

安装 Git、Node.js 26.14.0 或更高版本、pnpm 11.29.0、Python 3 和 Make，并准备带 Compose 的 Docker 运行本地 API。Android 原生构建还需要 JDK 17 或 21、Android SDK Platform 36、Build Tools 36.0.0、NDK 27.1.12297006、CMake 和 Ninja。将 `JAVA_HOME` 和 `ANDROID_HOME` 指向相应安装目录。在 Android Studio 的 Device Manager 中创建并启动 Android 虚拟设备。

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
   pnpm run dev:mobile:android -- --no-packager
   ```

## 连接 API

模拟器通过 `http://10.0.2.2:10040` 访问宿主机 API。在 Pressay Dev 中使用测试邮箱请求验证码。默认邮件接收器会把验证码打印到 API 终端的 `[DF MAIL SINK]` 条目。输入验证码后继续完成引导。

如果应用无法加载 JavaScript，检查同一份 checkout 的 Metro 是否在 `8081` 端口运行。如果 Metro 报告某个 `@pressay/*` 包缺少 `dist/index.js`，先运行第 1 步，再用 `pnpm --filter @pressay/mobile run start --reset-cache` 重启 Metro。不重置缓存的话，Metro 会继续报告同样的缺失文件。登录问题见[通用故障排查](../troubleshooting/)。

## 真机

开启 USB 调试，用 USB 连接设备，确认 `adb devices` 列出了它。`pnpm run dev:mobile:android` 会执行 `adb reverse tcp:10040 tcp:10040` 映射 API 端口，Debug 版在设备上通过 `http://127.0.0.1:10040` 访问 API。Metro 的端口由 React Native CLI 映射。

如果在 WSL 中构建、设备连在 Windows 上，WSL 看不到设备。此时在 WSL 的 `apps/mobile/android` 下运行 `./gradlew :app:assembleDebug` 构建 APK，再用 Windows 的 `adb` 执行 `adb install -r` 安装，并设置 `adb reverse tcp:8081 tcp:8081` 和 `adb reverse tcp:10040 tcp:10040`。如果宿主机上的端口已被占用，可以让 Metro 或 API 改用其他端口，再把设备的默认端口映射过去，例如 `adb reverse tcp:8081 tcp:8082`。

登录后，引导会要求切换到 Pressay Dev 键盘，并提供听写练习框。出现提示时授予麦克风权限。
