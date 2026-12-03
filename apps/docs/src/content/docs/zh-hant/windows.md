---
title: 建置與執行 Pressay Windows 用戶端
description: 準備 Windows 工具鏈、建置 Pressay Dev，並連線至開發 API。
sidebar:
  label: Windows
---

:::note[驗證範圍]
本指南依據儲存庫的 Windows 開發說明編寫。建置與聽寫流程仍待實測。
:::

## 事前準備

安裝 Git、Node.js 24.15 或更新版本、pnpm 11.7.0、Python 3 與 .NET 8 SDK。安裝 Visual Studio C++ Build Tools，包含原生錄音程式庫所需的 x64、ARM64 編譯器與 CMake 元件。若 API 也在 Windows 上執行，請準備支援 Compose 的 Docker 來啟動 PostgreSQL。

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
