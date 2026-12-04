---
title: 故障排查
description: 排查 Pressay 开发环境的 API、验证码、数据库及模型问题。
---

## API 无法启动

如果端口 `10040` 已被占用，先确认监听进程，再到启动旧开发 API 的终端停止它。

```sh
lsof -nP -iTCP:10040 -sTCP:LISTEN
```

只验证桌面端时，可以改用其他端口。请在两个终端分别运行下列命令。模拟器指南仍使用端口 `10040`。

```sh
PORT=10140 pnpm run dev:server
```

```sh
PRESSAY_API_BASE_URL=http://127.0.0.1:10140 pnpm run dev:desktop
```

如果 Docker 提示预定义地址池已耗尽，为当前 checkout 的 Compose 网络配置一个空闲且不重叠的子网。用 `docker network ls` 列出网络，再用 `docker network inspect <network>` 检查子网。当前 checkout 使用 `config/docker-compose.dev.yml`。调整网络时保留 PostgreSQL 数据目录。处理经过见[验证记录](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification)。

## 客户端无法登录

确认[当前客户端和设备](../self-hosting/#连接客户端)使用的 API 地址，并从开发机确认 `/readyz` 返回 HTTP 200。使用默认开发邮件接收器时，重新请求验证码，在 API 终端的 `[DF MAIL SINK]` 日志中查看。

## API 就绪但听写失败

开发环境的就绪响应中出现 `"writing": null` 表示未配置文本模型。检查仓库根目录 `.env.local` 中的语音密钥和编号文本模型配置，再重启 API。试录一小段话并查看服务端错误。如果更换了模型 ID，请查阅[价格配置要求](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#text-model-providers)。

## 平台问题

- [macOS 权限和直接写回](../macos/#故障排查)
- [iOS Device Hub、CocoaPods 和 Xcode 构建路径](../ios/#故障排查)

## 报告问题

提供提交号、系统和工具链版本、客户端构建类型、复现步骤、期望结果、实际结果和相关日志片段。移除密钥、验证码、个人信息、录音和转录数据。公开 Issue 使用合成示例。提交渠道见[贡献指南](../contributing/)。
