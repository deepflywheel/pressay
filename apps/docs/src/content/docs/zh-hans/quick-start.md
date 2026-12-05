---
title: 快速开始
description: 启动本地 Pressay API，并在 macOS 的 TextEdit 中写入第一句语音。
---

从公开仓库构建 Pressay，在 TextEdit（文本编辑）里说一句话并看到写回结果。API 和 PostgreSQL 在本机运行，Soniox 负责语音识别，文本模型负责整理输出。

## 开始前

安装 Git、Node.js 26.14.0 或更高版本、pnpm 11.29.0，以及带 Compose 的 Docker。在 macOS 上安装 Xcode，确保终端能找到 Python 3、CMake 和 Make。准备 Soniox API 密钥和一个[受支持的文本模型](../self-hosting/#文本模型供应商)所需的凭据。

## 写入第一句话

1. **安装锁定的依赖。** 克隆后，从仓库根目录执行后续命令。

   ```sh
   git clone https://github.com/deepflywheel/pressay.git
   cd pressay
   pnpm install --frozen-lockfile
   ```

2. **配置模型。** 参考[开发环境模板](https://github.com/deepflywheel/pressay/blob/main/env/server/dev.env.example)，在仓库根目录的 `.env.local` 设置 `PRESSAY_SPEECH_SONIOX_API_KEY` 和一组编号的文本模型配置。将凭据留在版本控制之外。

3. **启动 API 和 PostgreSQL。** 保持 API 在当前终端运行。

   ```sh
   pnpm run dev:server
   ```

   在另一个终端检查两个端点。预期都返回 HTTP 200。

   ```sh
   curl --fail http://127.0.0.1:10040/livez
   curl --fail http://127.0.0.1:10040/readyz
   ```

   :::note[再做一次录音验证]
   开发环境的就绪检查验证服务状态。响应中的 `"writing": null` 表示缺少文本模型。第 5 步的录音会一起验证模型调用和写回。
   :::

4. **启动 Pressay Dev 并登录。** 输入测试邮箱，如 `pressay-local@example.com`，使用 API 终端中 `[DF MAIL SINK]` 打印的验证码。

   ```sh
   pnpm run dev:desktop
   ```

5. **在 TextEdit 中听写。** 按 [macOS 构建指南](../macos/#构建与运行)，给终端应用授予麦克风权限，给 Pressay Dev 授予辅助功能权限，然后重启 Pressay Dev。在 TextEdit 中打开空白文档，将光标放入正文，轻按听写快捷键。macOS Pressay Dev 默认使用右 Option 键。说一句话，再按一次。保持 TextEdit 焦点，直到文字出现在光标处。

## 下一步

- 查看 [macOS 构建指南](../macos/)，了解权限和写回排查。
- 按照 [iOS 构建指南](../ios/)，在 iPhone 模拟器登录，或在 iPhone 真机上听写。
- 查看[自托管](../self-hosting/)，了解服务器配置、客户端连接和运维。
