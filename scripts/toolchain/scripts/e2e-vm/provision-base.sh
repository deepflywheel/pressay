#!/bin/bash
# One-time provisioning executed within the Tart aircraft; sent and invoked via df-macos-e2e init-base using scp.
# The toolchain version is derived from the host's facts in the repository (.nvmrc, packageManager) and passed through environment variables. The same installer can update the toolchain in a disposable dependency seed.
set -euo pipefail
NODE_VERSION="${DF_NODE_VERSION:?缺少 DF_NODE_VERSION（由 df-macos-e2e init-base 从 .nvmrc 派生）}"
PNPM_VERSION="${DF_PNPM_VERSION:?缺少 DF_PNPM_VERSION（由 df-macos-e2e init-base 从 packageManager 派生）}"

install_toolchain() {
  export PATH=/usr/local/bin:$PATH
  if [[ "$(/usr/local/bin/node --version 2>/dev/null || true)" != "v${NODE_VERSION}" ]]; then
    local archive="node-v${NODE_VERSION}-darwin-arm64.tar.gz" toolchain_dir
    toolchain_dir="$(mktemp -d "${TMPDIR:-/tmp}/df-macos-e2e-toolchain.XXXXXX")"
    (
      trap 'sudo rm -rf -- "$toolchain_dir"' EXIT
      cd "$toolchain_dir"
      curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/$archive"
      curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
      awk -v file="$archive" '$2 == file' SHASUMS256.txt | shasum -a 256 -c -
      sudo mkdir -p /usr/local
      # Keep bundled npm dependencies isolated from an older Node installation.
      if [[ -d /usr/local/lib/node_modules/npm ]]; then
        sudo mv /usr/local/lib/node_modules/npm "$toolchain_dir/npm.previous"
      fi
      sudo tar -xzf "$archive" -C /usr/local --strip-components=1
    )
  fi
  if [[ "$(/usr/local/bin/pnpm --version 2>/dev/null || true)" != "$PNPM_VERSION" ]]; then
    # A Node 24 installation may have left Corepack's pnpm shim in this prefix.
    sudo /usr/local/bin/npm install --global --prefix /usr/local "pnpm@${PNPM_VERSION}" --force
  fi
  test "$(/usr/local/bin/node --version)" = "v${NODE_VERSION}"
  test "$(/usr/local/bin/pnpm --version)" = "$PNPM_VERSION"
}

if [[ "${1:-}" == --toolchain-only ]]; then
  install_toolchain
  exit
fi

echo "== [1/6] APFS container 扩容 =="
sudo diskutil apfs resizeContainer disk0s2 0 >/dev/null 2>&1 || echo "  (已是最大，跳过)"
/bin/df -h / | tail -1

echo "== [2–3/6] Install Node ${NODE_VERSION} and pnpm ${PNPM_VERSION} =="
install_toolchain

echo "== [4/6] 关掉一切会干扰无人值守的系统行为 =="
sudo systemsetup -setsleep Never >/dev/null 2>&1 || true
sudo systemsetup -setcomputersleep Never >/dev/null 2>&1 || true
sudo systemsetup -setdisplaysleep Never >/dev/null 2>&1 || true
sudo pmset -a sleep 0 displaysleep 0 disksleep 0 >/dev/null 2>&1 || true
defaults -currentHost write com.apple.screensaver idleTime -int 0 || true
sudo softwareupdate --schedule off >/dev/null 2>&1 || true
defaults write com.apple.CrashReporter DialogType none || true
sudo defaults write /Library/Preferences/com.apple.CrashReporter DialogType none || true
# Do not display the "App downloaded" isolation dialog box in unattended mode.
defaults write com.apple.LaunchServices LSQuarantine -bool false || true

echo "== [4.5/6] 常驻 caffeinate =="
# The guest never triggers events, and the HID idle time keeps increasing; even if the pmset is turned off for sleep.
# The system will still identify itself as idle and reduce its enthusiasm for synthesis/scheduling. Caffeinate has blocked this path.
mkdir -p ~/Library/LaunchAgents
cat > ~/Library/LaunchAgents/ai.deepflywheel.df-macos-e2e.awake.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ai.deepflywheel.df-macos-e2e.awake</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/caffeinate</string><string>-disu</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>
PLIST
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/ai.deepflywheel.df-macos-e2e.awake.plist 2>/dev/null || true
pgrep -fl caffeinate | head -1

echo "== [4.6/6] 名字即地址：guest 主机名对齐 tart VM 名 =="
# The namespace of tart and the mDNS namespace must be the same; otherwise, the screen-sharing list will not recognize which device it is.
# The factory name is "Manageds-Virtual-Machine", which is a built-in feature and has nothing to do with the actual machine.
# After alignment, $DF_VM_NAME.local becomes the stable entry point, eliminating the need to constantly switch IP addresses due to DHCP changes.
VM_NAME="${DF_VM_NAME:-df-macos-e2e-live}"
sudo scutil --set LocalHostName "$VM_NAME"
sudo scutil --set ComputerName  "$VM_NAME"
dscacheutil -flushcache 2>/dev/null || true
echo "  LocalHostName = $(scutil --get LocalHostName)"

echo "== [5/6] PATH 写进非交互 shell =="
echo 'export PATH=/usr/local/bin:$PATH' | sudo tee /etc/zshenv >/dev/null

echo "== [6/6] 工作目录 =="
mkdir -p ~/work
echo "provisioned $(date -u +%Y-%m-%dT%H:%M:%SZ)" > ~/.df-macos-e2e-provisioned
cat ~/.df-macos-e2e-provisioned
