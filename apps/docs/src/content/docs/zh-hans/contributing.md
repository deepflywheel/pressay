---
title: 参与贡献
description: 找到对应的工作区、运行检查，并提交对 Pressay 的贡献。
---

## 找到对应的工作区

| 工作区                                         | 职责                                                      |
| ---------------------------------------------- | --------------------------------------------------------- |
| `apps/desktop`                                 | Electron 客户端及 macOS、Windows 的快捷键和写回辅助程序。 |
| `apps/mobile`                                  | React Native 应用、iOS 键盘扩展和 Android 输入法。        |
| `apps/server`                                  | 登录、语音会话、服务商集成和计费 API。                    |
| `apps/web`、`apps/admin`、`apps/docs`          | 官网、运营控制台和开发者文档。                            |
| `packages/contracts`、`packages/local-storage` | 共享 API 契约和客户端存储结构。                           |

## 语音与数据流

客户端采集音频并向 API 创建语音会话。根据配置的路由，客户端可以凭服务器发放的限域授权直接向语音供应商发送音频。整理普通口述时，多家已配置的文本供应商可能同时收到转写文字、拼写提示和上下文。客户端负责写回和本地历史记录，服务器在 PostgreSQL 中保存账号和服务记录。

普通口述直接写入后，在同一输入框内小幅修改文字，可能触发单独的[词典请求](https://pressay.ai/zh-hans/data-controls/#dictionary-learning)。API 可能收到写入的文字、修改前后的局部文字快照，以及可获取的应用名称和标识符。快照可能包含短输入框内的全部文字。API 会把写入的文字、快照和可获取的应用名称发给文本供应商，不会转交这次请求中的应用标识符。

语音、转录和存储的数据流见[架构说明](https://github.com/deepflywheel/pressay/blob/main/docs/architecture.md)。面向用户的数据处理方式见[数据控制](https://pressay.ai/zh-hans/data-controls/)。

## 修改和验证

1. 按照[快速开始](../quick-start/)或相应平台指南配置本地仓库。
2. 保持改动聚焦。首次安装或修改共享包后运行 `pnpm run build:packages`，用 `pnpm --filter <package> run test` 检查受影响的包。格式化和原生检查见[仓库贡献指南](https://github.com/deepflywheel/pressay/blob/main/CONTRIBUTING.md)。
3. 修改开发者文档时，在 `apps/docs/src/content/docs/` 更新受影响的语言版本。运行 `pnpm --filter @pressay/docs run build` 构建，用 `pnpm --filter @pressay/docs run dev` 在本地查看 `/docs/`。
4. 在 PR 中说明用户影响和验证方法。涉及多个客户端或 API 的改动，先开 Issue 讨论。

## 报告问题

在 [GitHub Issues](https://github.com/deepflywheel/pressay/issues) 提交公开问题和改进建议。安全漏洞按[安全政策](https://github.com/deepflywheel/pressay/blob/main/SECURITY.md)中的渠道私下报告。
