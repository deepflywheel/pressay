#!/bin/bash
# Regression testing for guard-e2e.sh. Note that it must be run as a script.
# Writing these test cases directly in the command line of the Bash tool will be blocked by the guard (which indicates that it is working).
#
# The criterion must be consistent with the three questions in the verification rules: only when "E2E is executed" and "the target can interact with people".
# Only blocking; E2E non-interactive sessions for web and browser plugins, always allowed.
G="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/guard-e2e.sh"
fail=0

check() { # check <expected_exit> <command_string> [cwd]
  local want="$1" cmd="$2" cwd="${3:-}" got
  got=$(python3 -c 'import json,sys;print(json.dumps({"tool_name":"Bash","tool_input":{"command":sys.argv[1]},"cwd":sys.argv[2]}))' "$cmd" "$cwd" \
        | "$G" >/dev/null 2>&1; echo $?)
  if [[ "$got" == "$want" ]]; then
    printf '  ✅ %-70s %s\n' "$cmd" "${cwd:+(cwd=$cwd)}"
  else
    printf '  ❌ %-70s %s (期望 exit %s，实得 %s)\n' "$cmd" "${cwd:+(cwd=$cwd)}" "$want" "$got"; fail=1
  fi
}

echo "应拦截（E2E 执行且目标动会话）："
# Desktop/Mobile directory, package name, Electron as target
check 2 'pnpm -C apps/desktop test:e2e'
check 2 'pnpm --filter @pressay/desktop test:e2e'
check 2 'pnpm --dir apps/desktop run test:e2e'
check 2 'cd apps/desktop && npx playwright test'
check 2 'npx playwright test --config playwright.config.ts --project electron'
check 2 'pnpm --filter @example/desktop run test:e2e'
# The cwd itself is located in the desktop/mobile directory.
check 2 'npx playwright test' '/repo/apps/desktop'
check 2 './node_modules/.bin/playwright test' '/repo/apps/mobile'
# Unintended recursive execution, worst-case scenario
check 2 'pnpm -r test:e2e'
check 2 'pnpm --recursive run test:e2e'
check 2 'turbo run test:e2e'
# The mobile toolchain and the guest internal entrance are the actions themselves.
check 2 'xcodebuild -scheme App test'
check 2 'detox test -c ios'
check 2 'maestro test flow.yaml'
check 2 'npx cypress run'
check 2 'npx wdio run wdio.conf.js'
check 2 'flutter test integration_test'
check 2 'node scripts/verification/e2e/run-desktop-e2e.mjs --guest desktop'
# Direct SSH access to the E2E client involves bypassing the routing mechanism
check 2 'IP=$(tart ip df-macos-e2e-live); ssh admin@$IP "npx playwright test"'
check 2 'ssh admin@df-macos-e2e-live.local "npx playwright test"'
# Script-driven login manual testing identity
check 2 'DF_DEV_TEST_ACCOUNT_EMAIL=dev@df.test npx playwright test --project chromium'

# Testing the script before execution is the easiest way to bypass the check, by scanning the script content to avoid issues.
TMPD="$(mktemp -d)"; trap 'rm -rf "$TMPD"' EXIT
printf '#!/bin/bash\ncd apps/desktop\nnpx playwright test\n' > "$TMPD/wrapped.sh"
printf '#!/bin/bash\npnpm run build\npnpm run typecheck\n'   > "$TMPD/innocent.sh"
chmod +x "$TMPD"/*.sh
check 2 "bash $TMPD/wrapped.sh"
check 2 "sh $TMPD/wrapped.sh"

echo "应放行："
# E2E static session for web and browser plugins
check 0 'pnpm run test:e2e'
check 0 'npx playwright test'
check 0 'pnpm --filter @pressay/browser-extension run test:e2e'
check 0 'pnpm --dir apps/web run test:e2e'
check 0 'turbo run test:e2e --filter=@pressay/web'
check 0 'npx playwright test' '/repo/apps/web'
check 0 "bash $TMPD/innocent.sh"
check 0 'bash /nonexistent/foo.sh'
# These words must appear in the channel's own script; it cannot be self-locked.
check 0 'bash ./scripts/toolchain/scripts/e2e-vm/guard-selftest.sh'
check 0 "bash $G"
# Reading files, searching is not execution
check 0 'cat foo.e2e.spec.ts'
check 0 'grep -rn e2e src/'
check 0 'grep -rn "dev@df.test playwright" src/'
check 0 'pnpm run test'
check 0 'pnpm run build:e2e'
check 0 'pnpm run typecheck'
check 0 'ls apps/desktop/e2e'
# Enter the passenger plane through the passage or access door
check 0 "./scripts/toolchain/scripts/e2e-vm/df-macos-e2e run x --build 'pnpm run build:e2e' -- npx playwright test"
check 0 "pnpm run pressay:ops:e2e-vm run apps/desktop --build 'pnpm run build:e2e' -- npx playwright test"
check 0 'pnpm run verify --gate e2e'
check 0 'pnpm run verify --gate macos-update'
check 0 'pnpm run verify --gate ios-host'

echo
(( fail )) && { echo "有用例不通过"; exit 1; } || echo "全部通过"
