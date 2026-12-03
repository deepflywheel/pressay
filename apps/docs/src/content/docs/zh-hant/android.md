---
title: 建置與執行 Pressay Android 應用程式
description: 建置 Pressay Dev，在 Android 模擬器中啟動並連線至本機 API。
sidebar:
  label: Android
---

:::note[驗證範圍]
本指南依據儲存庫的 Android 開發說明編寫。模擬器的完整建置與登入流程仍待實測。
:::

從公開儲存庫建置 Android 開發版及其輸入法。

## 事前準備

安裝 Git、Node.js 24.15 或更新版本、pnpm 11.7.0、Python 3 與 Make，並準備支援 Compose 的 Docker 以執行本機 API。Android 原生建置還需要 JDK 17、Android SDK Platform 36、Build Tools 36.0.0、NDK 27.1.12297006、CMake 與 Ninja。將 `JAVA_HOME` 與 `ANDROID_HOME` 指向相應的安裝目錄。在 Android Studio 的 Device Manager 建立並啟動 Android 虛擬裝置。

## 建置與執行

1. **建置行動端工作區的相依套件。** 依鎖定檔安裝後，在儲存庫根目錄執行。

   ```sh
   pnpm --filter '@pressay/mobile^...' --sort --if-present run build
   ```

2. **在不同的終端機啟動本機 API 與 Metro。** 保持兩者執行。啟動模擬器應用程式前，在主機確認 `/readyz` 傳回 HTTP 200。

   ```sh
   pnpm run dev:server
   ```

   ```sh
   pnpm run dev:mobile
   ```

3. **建置並啟動 Pressay Dev。** 確認 `adb devices` 列出模擬器。首次建置會編譯原生相依套件。

   ```sh
   pnpm run android:mobile -- --no-packager
   ```

## 連線至 API

模擬器透過 `http://10.0.2.2:10040` 存取主機 API。在 Pressay Dev 使用測試用電子郵件地址索取驗證碼。預設的郵件接收工具會在 API 終端機的 `[DF MAIL SINK]` 記錄中顯示驗證碼。輸入驗證碼即可進入初始設定。

如果應用程式無法載入 JavaScript，請檢查同一份 checkout 的 Metro 是否在連接埠 `8081` 執行。登入問題請參閱[通用疑難排解](../troubleshooting/)。
