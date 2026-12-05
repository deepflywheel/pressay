---
title: 建置與執行 Pressay Windows 用戶端
description: 準備 Windows 工具鏈、建置 Pressay Dev，並連線至開發 API。
sidebar:
  label: Windows
---

:::note[驗證範圍]
2026 年 12 月 3 日以公開提交 `6b39250`，在 Windows 11 上使用 Visual Studio 2026 C++ 工具與 .NET 10、11 SDK 完成驗證：Pressay Dev 與 Windows helper 建置成功，本機登入成功，聽寫結果直接寫入原生文字欄位。
:::

## 事前準備

安裝 Git、Node.js 26.14.0 或更新版本、pnpm 11.29.0、Python 3 與 .NET 8 或更新版本的 SDK。Windows helper 以 .NET 8 為目標，並以自封式（self-contained）發佈。安裝 Visual Studio C++ Build Tools，包含原生錄音程式庫所需的 x64、ARM64 編譯器與 CMake 元件。若 API 也在 Windows 上執行，請準備支援 Compose 的 Docker 來啟動 PostgreSQL。

## 開發環境

1. **複製儲存庫並安裝相依套件。** 在 PowerShell 中使用 `pnpm.cmd`。若目前政策禁止執行 `pnpm.ps1`，仍可使用此啟動程式。

   ```powershell
   git clone https://github.com/deepflywheel/pressay.git
   Set-Location pressay
   pnpm.cmd install --frozen-lockfile
   ```

2. **啟動開發 API。** 按照[自行託管](../self-hosting/)設定語音與文字模型，再啟動 API。當 API 在同一台電腦上執行時，Pressay Dev 預設連線至 `http://127.0.0.1:10040`。若要使用 Windows 可存取的其他位址，請在啟動 Pressay Dev 前設定 `$env:PRESSAY_API_BASE_URL`。

3. **啟動 Pressay Dev。** 在儲存庫根目錄執行。

   ```powershell
   pnpm.cmd run dev:desktop
   ```

4. **檢查登入與聽寫。** 使用測試用電子郵件地址及 API 終端機的驗證碼登入。開啟 Windows 的麥克風取用權限，在記事本等編輯器內放置游標，使用 Pressay 顯示的快速鍵錄音，並讓編輯器保持焦點，直到文字寫入。

## 疑難排解

- **Pressay Dev 啟動後立即結束。** 同一時間只能執行一個 Pressay Dev。如果另一份 checkout 的 Pressay Dev 已在執行，新啟動的執行個體會結束，並將既有視窗帶到前景，而該視窗可能連線至另一個 API。請先結束另一個執行個體。
- **Pressay Dev 啟動後 API 停止。** `dev:desktop` 會重新建置共用的工作區套件。如果 `dev:server` 已在執行，其檔案監看可能在某個套件的 `dist` 輸出缺少時重新啟動 API，之後 API 停在「Waiting for file changes」。Pressay Dev 啟動後重新啟動 `dev:server` 即可。
