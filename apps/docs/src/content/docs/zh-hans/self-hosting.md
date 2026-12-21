---
title: 自托管 Pressay
description: 在本地试跑 Pressay，配置自己的 API 和模型，并确认客户端连接方式。
sidebar:
  label: 自托管
---

使用自己的 PostgreSQL 和服务凭据运行 Pressay API。已实测的客户端流程见[平台支持](../platform-support/)。

## 本地试跑

从[快速开始](../quick-start/)或 [iOS 构建指南](../ios/)入手。`pnpm run dev:server` 会启动 PostgreSQL 和端口为 `10040` 的开发 API，默认邮件接收器会把验证码打印到 API 终端。用 Ctrl+C 停止 API，再用 `pnpm run db:stop` 停止数据库容器并保留数据。

## 文本模型供应商

用 `PRESSAY_ASR_1_API_KEY` 配置语音识别。文本处理需要设置 `PRESSAY_LLM_1_PROVIDER`、`PRESSAY_LLM_1_MODEL` 和对应供应商的配置。

| 供应商              | 配置                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `openai-compatible` | `PRESSAY_LLM_1_BASE_URL` 指向 Chat Completions API 的基础地址。如果服务要求鉴权，再设置 `PRESSAY_LLM_1_API_KEY`。 |
| `bailian`           | 设置适配器支持的工作空间对应的 `PRESSAY_LLM_1_BASE_URL` 和 `PRESSAY_LLM_1_API_KEY`。                              |
| `bedrock`           | `PRESSAY_LLM_1_REGION` 使用受支持的美国区域，并通过 AWS SDK 凭据链提供凭据。                                      |

工作空间限制、多模型和价格配置见[供应商配置参考](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#text-model-providers)。修改设置后重启 API。

请核对每家已配置供应商的数据留存规则。整理普通口述时，多家供应商可能同时收到文字和上下文。[自动添加词条](https://pressay.ai/zh-hans/data-controls/#dictionary-learning)时，供应商可能收到写入的文字、可获取的应用名称和修改前后的局部文字快照。快照可能包含短输入框内的全部文字。只有未能取得有效结果时，另一家已配置的供应商才可能收到相同内容。

## 配置服务器

:::note[验证范围]
公开仓库的干净 checkout 已用开发 API 实测。以下生产配置来自仓库部署参考，生产端到端部署和恢复流程仍待验证。
:::

1. **准备 PostgreSQL 和运行环境。** 以[生产环境模板](https://github.com/deepflywheel/pressay/blob/main/env/server/prod.env.example)为起点，设置 `NODE_ENV=production`、`DATABASE_URL`、`PRESSAY_AUTH_SESSION_SIGNING_KEY`（至少 32 个字符），以及语音和文本模型。远程 PostgreSQL 连接需要 `sslmode=verify-full` 和 `sslrootcert`。
2. **配置邮件。** 设置 `PRESSAY_MAIL_PROVIDER`、`PRESSAY_MAIL_FROM` 和对应邮件供应商的凭据。支持的供应商和其余参数见[部署参考](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#production-configuration)。发送登录或删除账户时验证身份所需的验证码、必要的隐私政策更新通知时，邮件供应商会收到收件地址和相应的邮件内容。
3. **构建、迁移并启动。** 把生产配置载入进程环境，然后在仓库根目录运行。

   ```sh
   pnpm --filter '@pressay/server...' run build
   pnpm --filter @pressay/server run migrate apply
   pnpm --filter @pressay/server start
   ```

## 连接客户端

| 客户端                   | API 地址                                                                          |
| ------------------------ | --------------------------------------------------------------------------------- |
| 桌面 Pressay Dev         | 默认 `http://127.0.0.1:10040`，开发版可通过 `PRESSAY_API_BASE_URL` 指定其他地址。 |
| iOS Debug 模拟器         | 本地流程使用 `http://127.0.0.1:10040`。                                           |
| iOS Debug 真机           | 使用构建时记录的 Mac 局域网地址和端口 `10040`。API 需以 `HOST=0.0.0.0` 运行。     |
| Android 开发模拟器       | 通过 `http://10.0.2.2:10040` 访问宿主机 API。                                     |
| 官方桌面安装包和商店版本 | 使用 `https://api.pressay.ai`。                                                   |

## 运维与升级

对外提供 API 前，规划 HTTPS 终止并确认反向代理能转发 WebSocket。检查 `/livez`、`/readyz` 和验证码邮件，并使用预期客户端完成一次真实录音写回。重启后再跑一次端到端检查。

升级前记录当前版本，查看发布说明和数据库迁移变更。备份 PostgreSQL，并在独立数据库上演练还原。在预发环境验证升级和迁移兼容性。如果回滚需要撤销数据库结构变更，提前规划如何恢复匹配的备份和应用版本。
