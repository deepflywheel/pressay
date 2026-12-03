---
title: 疑難排解
description: 排解 Pressay 開發環境的 API、驗證碼、資料庫及模型問題。
---

## API 無法啟動

如果連接埠 `10040` 已被佔用，先確認監聽程序，再到啟動舊開發 API 的終端機停止它。

```sh
lsof -nP -iTCP:10040 -sTCP:LISTEN
```

若只驗證桌面端，可以改用其他連接埠。請在兩個終端機分別執行下列指令。模擬器指南仍使用連接埠 `10040`。

```sh
PORT=10140 pnpm run dev:server
```

```sh
PRESSAY_API_BASE_URL=http://127.0.0.1:10140 pnpm run dev:desktop
```

如果 Docker 提示預先定義位址集區已耗盡，為目前 checkout 的 Compose 網路設定一個空閒且不重疊的子網路。先用 `docker network ls` 列出網路，再用 `docker network inspect <network>` 確認子網路。這份 checkout 使用 `config/docker-compose.dev.yml`。調整網路時，請保留 PostgreSQL 資料目錄。處理經過見[驗證記錄](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification)。

## 用戶端無法登入

確認[目前用戶端與裝置](../self-hosting/#連線用戶端)使用的 API 位址，並從開發電腦確認 `/readyz` 傳回 HTTP 200。使用預設開發用郵件接收工具時，重新請求驗證碼，在 API 終端機的 `[DF MAIL SINK]` 記錄中查看。

## API 就緒但聽寫失敗

開發環境的就緒回應中出現 `"writing": null` 表示尚未設定文字模型。檢查儲存庫根目錄 `.env.local` 中的語音金鑰與編號文字模型設定，再重新啟動 API。試錄一小段語音並查看伺服器端錯誤。如果更換了模型 ID，請參閱[價格設定要求](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#text-model-providers)。

## 平台問題

- [macOS 權限與直接寫入](../macos/#疑難排解)
- [iOS Device Hub、CocoaPods 與 Xcode 建置路徑](../ios/#疑難排解)

## 回報問題

提供提交雜湊、系統與工具鏈版本、用戶端建置類型、重現步驟、預期結果、實際結果與相關記錄片段。移除金鑰、驗證碼、個人資訊、錄音與轉錄資料。公開 Issue 使用合成範例。提交渠道見[貢獻指南](../contributing/)。
