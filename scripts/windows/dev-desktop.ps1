<#
.SYNOPSIS
  Start the Pressay desktop app (Electron) from source on Windows.

.DESCRIPTION
  Checks Node.js and pnpm, installs dependencies when node_modules is missing (or -Install is
  given), then runs `pnpm dev:desktop` in this checkout. Stop it with Ctrl+C.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\dev-desktop.ps1
#>
[CmdletBinding()]
param(
  # Run `pnpm install --frozen-lockfile` even when node_modules already exists.
  [switch]$Install
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$manifest = Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json

function Assert-Tool([string]$name, [string]$hint) {
  if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
    throw "找不到 $name。$hint"
  }
}

Assert-Tool 'node' '请安装 Node.js（例如 scoop install nodejs-lts）。'
$required = [version](($manifest.engines.node -replace '[^\d.]', ''))
$current = [version]((node --version).TrimStart('v'))
if ($current -lt $required) { throw "Node.js 版本过低：当前 $current，需要 >= $required。" }

$pnpmVersion = ($manifest.packageManager -split '[@+]')[1]
Assert-Tool 'pnpm' "请安装 pnpm $pnpmVersion（例如 scoop install pnpm，或 corepack enable）。"

# Deep checkouts hit the Windows 260-character path limit during native and Vite builds.
if ($root.Length -gt 40) {
  Write-Warning "当前路径较深（$root）。若构建报路径过长，请把仓库放到较短的位置，例如 D:\pw。"
}

Push-Location $root
try {
  if ($Install -or -not (Test-Path (Join-Path $root 'node_modules'))) {
    pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "依赖安装失败（exit $LASTEXITCODE）。" }
  }
  pnpm dev:desktop
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
