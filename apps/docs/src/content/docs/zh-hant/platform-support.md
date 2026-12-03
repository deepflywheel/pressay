---
title: 平台支援
description: 查找各用戶端的原始碼建置入口，並瞭解本機 API 的驗證範圍。
---

macOS 與 iOS 使用公開提交 `755f6fa` 驗證了連線至本機 API 的流程。環境與結果請見[驗證記錄](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification)。

| 平台         | 原始碼建置入口                                                                                                | 本機 API 驗證範圍                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| macOS        | [macOS 建置指南](../macos/)                                                                                   | 建置、登入、錄音並寫入 TextEdit。                                                       |
| iOS 模擬器   | [iOS 建置指南](../ios/)                                                                                       | 建置並安裝 Debug 應用程式與鍵盤延伸功能，在 Device Hub 啟動並完成登入。鍵盤聽寫待驗證。 |
| iOS 實體裝置 | [行動端儲存庫說明](https://github.com/deepflywheel/pressay/blob/main/apps/mobile/README.md#checks-and-builds) | 待實體裝置驗證。                                                                        |
| Windows      | [Windows 建置指南](../windows/)                                                                               | 建置與聽寫仍待實測。                                                                    |
| Android      | [Android 建置指南](../android/)                                                                               | 待模擬器與實體裝置驗證。                                                                |

官方桌面安裝程式與商店應用程式使用 Pressay 服務。開發版的 API 位址見[連線用戶端](../self-hosting/#連線用戶端)。
