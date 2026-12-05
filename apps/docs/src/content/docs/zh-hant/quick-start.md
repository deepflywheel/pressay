---
title: 快速開始
description: 啟動本機 Pressay API，並在 macOS 的 TextEdit 中寫入第一句語音。
---

從公開儲存庫建置 Pressay，在 TextEdit（文字編輯）里說一句話並看到寫入結果。API 與 PostgreSQL 在本機運行，Soniox 負責語音辨識，文字模型負責整理輸出。

## 開始前

安裝 Git、Node.js 26.14.0 或更高版本、pnpm 11.29.0，以及帶 Compose 的 Docker。在 macOS 上安裝 Xcode，確保終端機能找到 Python 3、CMake 與 Make。準備 Soniox API 金鑰與一個[支援的文字模型](../self-hosting/#文字模型供應商)所需的憑證。

## 寫入第一句話

1. **安裝鎖定的相依套件。** 克隆後，從儲存庫根目錄執行後續指令。

   ```sh
   git clone https://github.com/deepflywheel/pressay.git
   cd pressay
   pnpm install --frozen-lockfile
   ```

2. **設定模型。** 參考[開發環境範本](https://github.com/deepflywheel/pressay/blob/main/env/server/dev.env.example)，在儲存庫根目錄的 `.env.local` 設定 `PRESSAY_SPEECH_SONIOX_API_KEY` 與一組編號的文字模型設定。將憑證留在版本控制範圍之外。

3. **啟動 API 與 PostgreSQL。** 保持 API 在目前終端機運行。

   ```sh
   pnpm run dev:server
   ```

   在另一個終端機檢查兩個端點。預期都傳回 HTTP 200。

   ```sh
   curl --fail http://127.0.0.1:10040/livez
   curl --fail http://127.0.0.1:10040/readyz
   ```

   :::note[再做一次錄音驗證]
   開發環境的就緒檢查驗證服務狀態。回應中的 `"writing": null` 表示缺少文字模型。第 5 步的錄音會一起驗證模型調用與寫入。
   :::

4. **啟動 Pressay Dev 並登入。** 輸入測試電子郵件位址，如 `pressay-local@example.com`，使用 API 終端機中 `[DF MAIL SINK]` 顯示的驗證碼。

   ```sh
   pnpm run dev:desktop
   ```

5. **在 TextEdit 中聽寫。** 按 [macOS 建置指南](../macos/#建置與執行)，給終端機應用程式授予麥克風權限，給 Pressay Dev 授予輔助使用權限，然後重新啟動 Pressay Dev。在 TextEdit 中打開空白文檔，將光標移到內文區，輕按聽寫快速鍵。macOS Pressay Dev 預設使用右 Option 鍵。說一句話，再按一次。保持 TextEdit 焦點，直到文字出現在光標處。

## 下一步

- 查看 [macOS 建置指南](../macos/)，瞭解權限與寫入疑難排解。
- 按照 [iOS 建置指南](../ios/)，在 iPhone 模擬器登入，或在 iPhone 實體裝置上聽寫。
- 查看[自行託管](../self-hosting/)，瞭解伺服器設定、用戶端連線與維運。
