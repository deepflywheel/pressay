---
title: 參與貢獻
description: 找到對應的工作區、運行檢查，並提交對 Pressay 的貢獻。
---

## 找到對應的工作區

| 工作區                                         | 職責                                                       |
| ---------------------------------------------- | ---------------------------------------------------------- |
| `apps/desktop`                                 | Electron 用戶端及 macOS、Windows 的快速鍵與寫入輔助程式。  |
| `apps/mobile`                                  | React Native 應用程式、iOS 鍵盤延伸功能與 Android 輸入法。 |
| `apps/server`                                  | 登入、語音工作階段、服務供應商整合與計費 API。             |
| `apps/web`、`apps/admin`、`apps/docs`          | 官網、運營控制台與開發人員文檔。                           |
| `packages/contracts`、`packages/local-storage` | 共享 API 契約與用戶端存儲結構。                            |

## 語音與資料流

用戶端擷取音訊，並向 API 建立語音工作階段。依設定的路由，用戶端可使用伺服器核發且限定用途的授權，直接將音訊傳給語音服務供應商。整理一般口述時，多家已設定的文字供應商可能同時收到轉錄文字、拼寫提示和上下文。用戶端負責文字寫入與本機歷史記錄，伺服器則將帳號與服務記錄存入 PostgreSQL。

一般口述直接寫入後，在同一欄位內小幅修改文字，可能觸發獨立的[詞典請求](https://pressay.ai/zh-hant/data-controls/#dictionary-learning)。API 可能收到寫入的文字、修改前後的局部文字快照，以及可取得的 App 名稱和識別碼。快照可能包含短欄位內的全部文字。API 會把寫入的文字、快照和可取得的 App 名稱傳給文字供應商，不會轉交這次請求中的 App 識別碼。

語音、轉錄與存儲的資料流見[架構說明](https://github.com/deepflywheel/pressay/blob/main/docs/architecture.md)。面向用戶的資料處理方式見[資料控制](https://pressay.ai/zh-hant/data-controls/)。

## 修改與驗證

1. 按照[快速開始](../quick-start/)或相應平台指南設定本機儲存庫。
2. 保持改動聚焦。首次安裝或修改共享包後運行 `pnpm run build:packages`，用 `pnpm --filter <package> run test` 檢查受影響的包。格式化與原生檢查見[儲存庫貢獻指南](https://github.com/deepflywheel/pressay/blob/main/CONTRIBUTING.md)。
3. 修改開發人員文檔時，在 `apps/docs/src/content/docs/` 更新受影響的語言版本。運行 `pnpm --filter @pressay/docs run build` 建置，用 `pnpm --filter @pressay/docs run dev` 在本機查看 `/docs/`。
4. 在 PR 中說明用戶影響與驗證方法。涉及多個用戶端或 API 的改動，先開 Issue 討論。

## 回報問題

在 [GitHub Issues](https://github.com/deepflywheel/pressay/issues) 提交公開問題與改善建議。安全漏洞按[安全政策](https://github.com/deepflywheel/pressay/blob/main/SECURITY.md)中的渠道私下報告。
