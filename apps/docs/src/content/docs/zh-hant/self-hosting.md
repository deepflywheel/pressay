---
title: 自行託管 Pressay
description: 在本機試跑 Pressay，設定自己的 API 與模型，並確認用戶端連線方式。
sidebar:
  label: 自行託管
---

使用自己的 PostgreSQL 與服務憑證執行 Pressay API。已實測的用戶端流程見[平台支援](../platform-support/)。

## 本機試跑

從[快速開始](../quick-start/)或 [iOS 建置指南](../ios/)入手。`pnpm run dev:server` 會啟動 PostgreSQL 與連接埠為 `10040` 的開發 API，預設郵件接收工具會把驗證碼顯示到 API 終端機。用 Ctrl+C 停止 API，再用 `pnpm run db:stop` 停止資料庫容器並保留資料。

## 文字模型供應商

用 `PRESSAY_ASR_1_API_KEY` 設定語音辨識。文字處理需要設定 `PRESSAY_LLM_1_PROVIDER`、`PRESSAY_LLM_1_MODEL` 與對應供應商的設定。

| 供應商              | 設定                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `openai-compatible` | `PRESSAY_LLM_1_BASE_URL` 指向 Chat Completions API 的基礎位址。如果服務要求驗證，再設定 `PRESSAY_LLM_1_API_KEY`。 |
| `bailian`           | 設定適配器支援的工作區對應的 `PRESSAY_LLM_1_BASE_URL` 與 `PRESSAY_LLM_1_API_KEY`。                                |
| `bedrock`           | `PRESSAY_LLM_1_REGION` 使用支援的美國區域，並透過 AWS SDK 憑證鏈提供憑證。                                        |

工作區限制、多模型與價格設定見[供應商設定參考](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#text-model-providers)。修改設定後重新啟動 API。

請確認每家已設定供應商的資料保留規則。整理一般口述時，多家供應商可能同時收到文字和上下文。[自動新增詞條](https://pressay.ai/zh-hant/data-controls/#dictionary-learning)時，供應商可能收到寫入的文字、可取得的 App 名稱和修改前後的局部文字快照。快照可能包含短欄位內的全部文字。只有未能取得有效結果時，另一家已設定的供應商才可能收到相同內容。

## 設定伺服器

:::note[驗證範圍]
公開儲存庫的乾淨 checkout 已用開發 API 實測。以下正式環境設定來自儲存庫部署參考，正式環境的端到端部署與還原流程仍待驗證。
:::

1. **準備 PostgreSQL 與執行環境。** 以[正式環境範本](https://github.com/deepflywheel/pressay/blob/main/env/server/prod.env.example)為起點，設定 `NODE_ENV=production`、`DATABASE_URL`、`PRESSAY_AUTH_SESSION_SIGNING_KEY`（至少 32 個字元），以及語音與文字模型。遠端 PostgreSQL 連線需要 `sslmode=verify-full` 與 `sslrootcert`。
2. **設定郵件。** 設定 `PRESSAY_MAIL_PROVIDER`、`PRESSAY_MAIL_FROM` 與對應郵件服務供應商的憑證。支援的供應商與其餘參數見[部署參考](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#production-configuration)。傳送登入或刪除帳戶時驗證身分所需的驗證碼、必要的隱私權政策更新通知時，郵件供應商會收到收件地址和相應的郵件內容。
3. **建置、遷移並啟動。** 把正式環境設定載入程序環境，然後在儲存庫根目錄執行。

   ```sh
   pnpm --filter '@pressay/server...' run build
   pnpm --filter @pressay/server run migrate apply
   pnpm --filter @pressay/server start
   ```

## 連線用戶端

| 用戶端                     | API 位址                                                                          |
| -------------------------- | --------------------------------------------------------------------------------- |
| 桌面 Pressay Dev           | 預設 `http://127.0.0.1:10040`，開發版可透過 `PRESSAY_API_BASE_URL` 指定其他位址。 |
| iOS Debug 模擬器           | 本機流程使用 `http://127.0.0.1:10040`。                                           |
| iOS Debug 實體裝置         | 使用建置時記錄的 Mac 區域網路位址與連接埠 `10040`。API 需以 `HOST=0.0.0.0` 執行。 |
| Android 開發模擬器         | 透過 `http://10.0.2.2:10040` 存取主機 API。                                       |
| 官方桌面安裝程式與商店版本 | 使用 `https://api.pressay.ai`。                                                   |

## 維運與升級

對外提供 API 前，規劃 HTTPS 終止並確認反向代理能轉發 WebSocket。檢查 `/livez`、`/readyz` 與驗證碼郵件，並使用預期用戶端完成一次真實錄音寫入。重新啟動後再跑一次端到端檢查。

升級前記錄目前版本，查看版本資訊與資料庫遷移變更。備份 PostgreSQL，並在獨立資料庫上演練還原。在預備環境驗證升級與遷移相容性。如果回復舊版需要撤銷資料庫結構變更，提前規劃如何還原相符的備份與應用程式版本。
