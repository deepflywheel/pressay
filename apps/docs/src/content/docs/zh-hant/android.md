---
title: 建置與執行 Pressay Android 應用程式
description: 建置 Pressay Dev，在 Android 模擬器中啟動並連線至本機 API。
sidebar:
  label: Android
---

:::note[驗證範圍]
2026 年 12 月 3 日以公開提交 `6b39250`，在 OnePlus PJF110（Android 16）實體裝置上驗證了 Debug 建置、本機登入、聽寫，以及寫入其他應用程式的文字欄位。模擬器流程仍待實測。
:::

從公開儲存庫建置 Android 開發版及其輸入法。

## 事前準備

安裝 Git、Node.js 26.14.0 或更新版本、pnpm 11.29.0、Python 3 與 Make，並準備支援 Compose 的 Docker 以執行本機 API。Android 原生建置還需要 JDK 17 或 21、Android SDK Platform 36、Build Tools 36.0.0、NDK 27.1.12297006、CMake 與 Ninja。將 `JAVA_HOME` 與 `ANDROID_HOME` 指向相應的安裝目錄。在 Android Studio 的 Device Manager 建立並啟動 Android 虛擬裝置。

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
   pnpm run dev:mobile:android -- --no-packager
   ```

## 連線至 API

模擬器透過 `http://10.0.2.2:10040` 存取主機 API。在 Pressay Dev 使用測試用電子郵件地址索取驗證碼。預設的郵件接收工具會在 API 終端機的 `[DF MAIL SINK]` 記錄中顯示驗證碼。輸入驗證碼即可進入初始設定。

如果應用程式無法載入 JavaScript，請檢查同一份 checkout 的 Metro 是否在連接埠 `8081` 執行。如果 Metro 回報某個 `@pressay/*` 套件缺少 `dist/index.js`，請先執行第 1 步，再以 `pnpm --filter @pressay/mobile run start --reset-cache` 重新啟動 Metro。若不重設快取，Metro 會持續回報相同的缺少檔案。登入問題請參閱[通用疑難排解](../troubleshooting/)。

## 實體裝置

啟用 USB 偵錯，以 USB 連接裝置，並確認 `adb devices` 列出該裝置。`pnpm run dev:mobile:android` 會執行 `adb reverse tcp:10040 tcp:10040` 對應 API 連接埠，Debug 版在裝置上透過 `http://127.0.0.1:10040` 存取 API。Metro 的連接埠由 React Native CLI 對應。

如果在 WSL 中建置、裝置連接在 Windows 上，WSL 無法看到裝置。此時請在 WSL 的 `apps/mobile/android` 下執行 `./gradlew :app:assembleDebug` 建置 APK，再用 Windows 的 `adb` 執行 `adb install -r` 安裝，並設定 `adb reverse tcp:8081 tcp:8081` 與 `adb reverse tcp:10040 tcp:10040`。如果主機上的連接埠已被佔用，可讓 Metro 或 API 改用其他連接埠，再將裝置的預設連接埠對應過去，例如 `adb reverse tcp:8081 tcp:8082`。

登入後，初始設定會要求切換至 Pressay Dev 鍵盤，並提供聽寫練習欄位。出現提示時請授予麥克風權限。
