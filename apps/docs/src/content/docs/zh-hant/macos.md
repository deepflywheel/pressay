---
title: 建置與執行 Pressay macOS 用戶端
description: 建置 Pressay Dev、連線本機 API，並在 macOS 上驗證語音寫入。
sidebar:
  label: macOS
---

從原始碼建置 Pressay Dev，並在 macOS 原生文字欄位中驗證聽寫寫入。

## 事前準備

安裝 Xcode、Python 3、CMake 與 Make。按[快速開始](../quick-start/)安裝工作區相依套件，啟動配好語音與文字模型的本機 API。

## 建置與執行

1. **啟動桌面開發版。** 在啟動 API 的同一份 checkout 中運行指令。它會建置共用相依套件與桌面應用程式。

   ```sh
   pnpm run dev:desktop
   ```

2. **登入本機服務。** 使用測試電子郵件位址與 API 終端機 `[DF MAIL SINK]` 顯示的驗證碼。開發版預設連線 `http://127.0.0.1:10040`。需要連線其他 API 時，可在啟動 Pressay Dev 時設定 `PRESSAY_API_BASE_URL`。

3. **授予系統權限。** Pressay Dev 作為啟動它的終端機的子程序執行，因此 macOS 會把權限分開記錄：
   - **麥克風**授予這個終端機應用程式，例如「終端機」。macOS 詢問時，為終端機允許。
   - **輔助使用**授予 Pressay Dev。在 Pressay Dev 中點選「請求輔助使用權限」，在 macOS 彈出視窗中選擇「打開系統設定」，然後在「隱私權與安全性 > 輔助使用」中開啟 Pressay Dev。

   變更權限後，結束 Pressay Dev 並重新執行 `pnpm run dev:desktop`。如果正式版 Pressay 也在執行，請先結束它，因為兩個應用程式預設都使用右 Option 鍵。

4. **驗證直接寫入。** 點選 TextEdit 空白文檔的正文並保持焦點。輕按聽寫快速鍵（預設為右 Option 鍵），說一句話，再按一次。等待文字出現在光標處。

## 疑難排解

- **沒有錄到聲音。** 檢查選中的輸入裝置，以及啟動 Pressay Dev 的終端機應用程式的麥克風取用權限，再試一段短錄音。
- **輔助使用清單中沒有 Pressay Dev。** 開發版使用臨時（ad hoc）簽署，每次重新建置，macOS 都會把它視為新的應用程式。每次重新建置後，從 Pressay Dev 重新請求權限。如果仍然看不到，checkout 可能位於 `/private/tmp` 這類隱藏或暫存目錄。把 `artifacts/desktop/runtime-shells/dev/Pressay Dev.app` 拷貝到 `~/Applications`，再用 **+** 按鈕加入這份拷貝。拷貝的簽署相同，正在執行的應用程式也會取得授權。
- **快速鍵打開了正式版。** 結束正式版 Pressay，或在其中一個應用程式裡更換快速鍵。
- **已轉錄但沒有寫入。** 檢查輔助功能權限，重試時保持光標在 TextEdit 中，直到處理結束。處理中切換窗口可能影響直接寫入。
- **登入或處理失敗。** 參考[通用疑難排解](../troubleshooting/)，檢查 API、驗證碼與模型設定。

## 實測環境

[乾淨 checkout 實測](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification)在 Apple 晶片 Mac 上使用公開提交 `755f6fa` 與 `6b39250`。內建麥克風錄音經 Soniox 辨識與百煉文字模型整理後，文字出現在 TextEdit 中。`6b39250` 的實測在 macOS 27.2.1 上從「終端機」啟動 Pressay Dev。
