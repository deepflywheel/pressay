---
title: 平台支持
description: 查找各客户端的源码构建入口，并了解本地 API 的验证范围。
---

macOS 和 iOS 模拟器使用公开提交 `755f6fa` 验证了连接本地 API 的流程。macOS 和 iPhone 真机又使用 `6b39250` 做了复验，Windows 和 Android 真机也用同一提交做了验证。环境和结果见[验证记录](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification)。

| 平台       | 源码构建入口                                 | 本地 API 验证范围                                                                    |
| ---------- | -------------------------------------------- | ------------------------------------------------------------------------------------ |
| macOS      | [macOS 构建指南](../macos/)                  | 构建、登录、录音并写回 TextEdit。                                                    |
| iOS 模拟器 | [iOS 构建指南](../ios/)                      | 构建并安装 Debug 应用和键盘扩展，在 Device Hub 启动并完成登录。键盘听写待验证。      |
| iOS 真机   | [iOS 构建指南](../ios/#在-iphone-真机上运行) | 构建并安装 Debug 应用和键盘扩展，完成登录，并通过 Pressay 键盘把听写文字写入备忘录。 |
| Windows    | [Windows 构建指南](../windows/)              | 已在 Windows 11 干净 checkout 上验证构建、登录和听写。                               |
| Android    | [Android 构建指南](../android/)              | 已在真机上验证，模拟器待验证。                                                       |

官方桌面安装包和商店应用使用 Pressay 服务。开发版的 API 地址见[连接客户端](../self-hosting/#连接客户端)。
