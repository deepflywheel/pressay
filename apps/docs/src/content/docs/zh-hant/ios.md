---
title: 建置與執行 Pressay iOS 應用程式
description: 使用 Xcode 27 建置 iOS 應用程式與鍵盤延伸功能，在 Device Hub 或 iPhone 實體裝置上執行，並透過本機 Pressay API 聽寫。
sidebar:
  label: iOS
---

從公開儲存庫建置 Pressay Debug 應用程式與鍵盤延伸功能。在 iPhone 模擬器中驗證登入，或在 iPhone 實體裝置上透過本機 API 聽寫。

## 事前準備

- 已安裝 Xcode 27 與 iOS 模擬器執行環境的 Mac。
- Git、Node.js 26.14.0 或更新版本，以及 pnpm 11.29.0。
- 終端機的 `PATH` 中可找到 CocoaPods、Python 3、CMake、Make 與 Ninja。
- 執行中的 Docker 引擎與 Docker Compose，用於啟動本機 PostgreSQL。

## 建置與執行

1. 複製 Pressay 儲存庫並建置行動端的工作區依賴。複製後，從儲存庫根目錄執行後續指令。

   ```sh
   git clone https://github.com/deepflywheel/pressay.git
   cd pressay
   pnpm install --frozen-lockfile
   pnpm --filter '@pressay/mobile^...' --sort --if-present run build
   ```

2. 啟動 API，這個指令也會啟動此 checkout 的 PostgreSQL 容器。讓 API 繼續執行，並在另一個終端機檢查服務狀態。

   ```sh
   pnpm run dev:server
   ```

   ```sh
   curl --fail http://127.0.0.1:10040/livez
   curl --fail http://127.0.0.1:10040/readyz
   ```

3. 在單獨的終端機啟動 Metro，並讓它繼續執行。Metro 透過連接埠 `8081` 提供應用程式的 JavaScript。

   ```sh
   pnpm run dev:mobile
   ```

4. 在另一個終端機建置 `librime`、安裝 Pods，並開啟工作區。

   ```sh
   node apps/mobile/scripts/build-librime.mjs ios
   (cd apps/mobile/ios && pod install)
   open apps/mobile/ios/PressayMobile.xcworkspace
   ```

5. 在 Xcode 選取 **PressayMobile** scheme 與一台 iPhone 模擬器，選擇 **Product > Run**。Xcode 會建置並安裝 Debug 應用程式與鍵盤延伸功能，再於 Device Hub 開啟模擬器。若要新增模擬器，可開啟 **Xcode > Open Developer Tool > Device Hub**。[Apple 的 Device Hub 指南](https://developer.apple.com/documentation/xcode/managing-your-simulated-and-physical-devices-in-device-hub)

## 驗證本機登入

1. 在 Pressay 中輸入測試用電子郵件地址，例如 `pressay-ios@example.com`，並要求驗證碼。
2. 在 API 終端機的 `[DF MAIL SINK]` 訊息中找到驗證碼。預設的開發設定會將驗證碼輸出至終端機。
3. 在模擬器輸入驗證碼並登入。應用程式應進入隱私權引導畫面。Debug 應用程式連線至 `http://127.0.0.1:10040`。

已在公開提交 `755f6fa` 上使用 Xcode 27.2、CocoaPods 1.17.0，以及執行 iOS 26.5 的 iPhone 17 Pro 模擬器驗證。兩項 API 健康檢查、驗證碼請求、工作階段建立與 `GET /api/v1/me` 皆回傳 HTTP 200。這次驗證涵蓋 Debug 建置、啟動與登入。

## 在 iPhone 實體裝置上執行

實體裝置上的 Debug 建置透過區域網路存取 Metro 與 API。讓 iPhone 與 Mac 連上同一個網路，並先完成[建置與執行](#建置與執行)的第 1 至 4 步。

1. **讓 API 接受區域網路連線。** API 預設只在 `127.0.0.1` 接受連線，iPhone 無法存取。在儲存庫根目錄的 `.env.local` 中加入 `HOST=0.0.0.0`，然後重新啟動 `pnpm run dev:server`。用 Mac 的區域網路位址檢查，例如 `curl --fail http://192.168.1.20:10040/readyz`。只在可信任的網路中這樣做。

2. **設定簽署團隊。** 專案從 `DF_DEVELOPMENT_TEAM` 讀取團隊，儲存庫沒有設定這個值。把它寫入 `apps/mobile/ios/Config/Local.xcconfig`。這個檔案不納入版本控制，會覆寫共用設定。

   ```text
   DF_DEVELOPMENT_TEAM = ABCDE12345
   DF_BUNDLE_PREFIX = com.example.pressay
   ```

   預設的 `DF_BUNDLE_PREFIX` 註冊在 Pressay 團隊名下。使用自己的團隊時，請換成自己的前綴。你的團隊還需要能為兩個 target 配置 App Group `group.<prefix>.shared`，並具備應用程式使用的 Associated Domains 功能。

3. **保持 Metro 執行。** Debug 應用程式從 Mac 上的 Metro（連接埠 `8081`）載入 JavaScript。

4. **在 iPhone 上執行應用程式。** 在 Xcode 中選擇 **PressayMobile** scheme 與你的 iPhone，然後點選 **Product > Run**。首次安裝時，在「設定 > 一般 > VPN 與裝置管理」中信任你的開發者憑證。iOS 詢問是否允許尋找區域網路上的裝置時，選擇允許。

5. **登入。** 與模擬器相同，請求驗證碼並在 `[DF MAIL SINK]` 中讀取。建置時，Xcode 會把 Mac 的 IP 位址寫入應用程式套件中的 `ip.txt`。應用程式與鍵盤都用這個主機與連接埠 `10040` 存取 API。Mac 的位址變更後需要重新建置。Debug 建置沒有修改 API 位址的設定，Release 建置固定使用 `https://api.pressay.ai`。

6. **在備忘錄中聽寫。** 在「設定 > 一般 > 鍵盤 > 鍵盤」中加入 Pressay 鍵盤並允許完整取用。新增一則備忘錄，切換到 Pressay 鍵盤，點選麥克風，說一句話，再點一次。整理後的文字應出現在備忘錄中。

已在公開提交 `6b39250` 上用 Xcode 27.2 與 iPhone 16 Pro Max 連線自行託管的 API 驗證。Mac 喇叭播放的中文測試句經 Soniox 辨識、百煉 `qwen3.8-flash` 整理後，由鍵盤寫入備忘錄。本次建置使用 Pressay 團隊簽署。該裝置先前已加入 Pressay 鍵盤並開啟完整取用，因此沒有重新驗證從零加入鍵盤的步驟。

## 疑難排解

### 啟動指令碼找不到 Simulator.app

實測提交中的 `ios:mobile` 指令碼會尋找獨立的 `Simulator.app`。使用 Xcode 27 時，從工作區選擇 **Product > Run**，透過 Device Hub 開啟模擬器。

### CocoaPods 拒絕 Podfile 檢查碼

在 `apps/mobile/ios` 執行 `pod install`。實測時，`pod install --deployment` 因檢查碼過期而失敗。一般安裝會更新檢查碼，依賴版本一致。

### Xcode 找不到 Node 或 CMake

Xcode 建置指令碼使用的 `PATH` 可能與終端機不同。執行 `command -v node cmake ninja` 查看工具路徑。若看到 `node: command not found` 或 `spawnSync cmake ENOENT`，請將這些路徑加入 checkout 本機的 Xcode 設定。

建立 `artifacts/mobile/xcode-node`，將範例目錄換成本機的工具路徑，再授予指令碼執行權限。

```sh
#!/bin/sh
export PATH="/path/to/node/bin:/path/to/native-tools/bin:$PATH"
exec /path/to/node/bin/node "$@"
```

```sh
chmod +x artifacts/mobile/xcode-node
```

在 `apps/mobile/ios/Config/Local.xcconfig` 中，將 `NODE_BINARY` 設為包裝指令碼的絕對路徑。在 `apps/mobile/ios/.xcode.env.local` 保留 CocoaPods 產生的 `NODE_BINARY`，並將相同的目錄加入 `PATH`。接著重新執行 Xcode scheme。

### 應用程式無法取得驗證碼

確認 API 正在 `127.0.0.1:10040` 接受連線，且 `/readyz` 回傳 HTTP 200。若應用程式無法載入 JavaScript，也請確認 Metro 是從同一份 checkout 啟動，並使用連接埠 `8081`。

在 iPhone 實體裝置上，確認 API 以 `HOST=0.0.0.0` 執行，並能透過 Mac 的區域網路位址存取。也請確認 iPhone 連上同一個網路，且 Pressay 在「設定 > 隱私權與安全性 > 區域網路」中有存取權限。

### 鍵盤在錄音，但沒有出現文字

查看 API 終端機或 `artifacts/devlogs/server.ndjson`。`voice.flow.asr_finalized` 事件的 `final_chars` 為 `0`，表示沒有辨識到語音，請靠近 iPhone 說話後重試。出現 `voice.flow.completed` 事件，表示伺服器已回傳文字，此時請確認文字欄位仍有焦點，且目前鍵盤仍是 Pressay。

## 下一步

查看[平台支援](../platform-support/)瞭解各項實測範圍。若要在 Mac 上驗證語音模型與文字寫入，請按照[快速開始](../quick-start/)操作。
