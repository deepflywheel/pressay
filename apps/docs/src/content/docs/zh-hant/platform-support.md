---
title: 平台支援
description: 查找各用戶端的原始碼建置入口，並瞭解本機 API 的驗證範圍。
---

macOS 與 iOS 模擬器使用公開提交 `755f6fa` 驗證了連線至本機 API 的流程。macOS 與 iPhone 實體裝置又使用 `6b39250` 進行了複驗，Windows 與 Android 實體裝置也以同一提交完成驗證。環境與結果請見[驗證記錄](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification)。

| 平台         | 原始碼建置入口                                   | 本機 API 驗證範圍                                                                            |
| ------------ | ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| macOS        | [macOS 建置指南](../macos/)                      | 建置、登入、錄音並寫入 TextEdit。                                                            |
| iOS 模擬器   | [iOS 建置指南](../ios/)                          | 建置並安裝 Debug 應用程式與鍵盤延伸功能，在 Device Hub 啟動並完成登入。鍵盤聽寫待驗證。      |
| iOS 實體裝置 | [iOS 建置指南](../ios/#在-iphone-實體裝置上執行) | 建置並安裝 Debug 應用程式與鍵盤延伸功能，完成登入，並透過 Pressay 鍵盤把聽寫文字寫入備忘錄。 |
| Windows      | [Windows 建置指南](../windows/)                  | 已在 Windows 11 乾淨 checkout 上驗證建置、登入與聽寫。                                       |
| Android      | [Android 建置指南](../android/)                  | 已在實體裝置上驗證，模擬器仍待驗證。                                                         |

官方桌面安裝程式與商店應用程式使用 Pressay 服務。開發版的 API 位址見[連線用戶端](../self-hosting/#連線用戶端)。
