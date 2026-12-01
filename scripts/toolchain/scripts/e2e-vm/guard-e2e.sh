#!/bin/bash
# Coding Agent PreToolUse Hook: Prevents E2E execution on the host for sessions that are being used by users.
# Claude Code is integrated from the repository .claude/settings.json; for the integration location of Codex, refer to the verification rules.
#
# This is a hard gate, not a suggestion. The rules in AGENTS.md may be broken by the agents under debugging.
# No hook will be used. The exit 2 will redirect stderr to the agent, so the rejection message itself is the fix guide.
#
# Criterion and consistency of the three questions in the warehouse: the verification rules
# E2E elegant session of Web and browser plugins (headless or with a single browser window, using DevTools protocol for button interactions).
#   Always running on the host, this hook is released.
# Desktop App (focus grabbing, event tapping, cursor injection) and Mobile Toolchain (xcodebuild/detox/maestro/appium)
#   Any attempt to initiate conversations or exploit host resources will be intercepted, and only routing channels such as df-e2e are allowed.
# It's unclear which target the recursive execution is targeting (pnpm -r, turbo run without --filter). It should be blocked under the worst-case scenario.
set -uo pipefail

INPUT="$(cat)"
# The same script needs to serve both Claude Code and Codex in PreToolUse. The structures are isomorphic, but the field names may not be identical.
# So, search in multiple possible locations one by one; the argv array is also used. If not found, use the entire payload as text as a backup.
# It's better to match a few more fields than to allow silent passage due to mismatched field names.
CMD="$(printf '%s' "$INPUT" | python3 -c '
import json, sys

raw = sys.stdin.read()
try:
    d = json.loads(raw)
except Exception:
    print(raw); raise SystemExit

def dig(obj, *path):
    for key in path:
        if not isinstance(obj, dict):
            return None
        obj = obj.get(key)
    return obj

for path in (("tool_input", "command"), ("tool_input", "cmd"), ("tool_input", "argv"),
             ("input", "command"), ("arguments", "command"), ("command",)):
    v = dig(d, *path) if len(path) > 1 else d.get(path[0])
    if isinstance(v, list):
        v = " ".join(str(x) for x in v)
    if isinstance(v, str) and v.strip():
        print(v); break
else:
    print(raw)
' 2>/dev/null)"
# The current working directory is also used for the judgment: When `playwright test` is used without a path, the target is cwd.
CWD="$(printf '%s' "$INPUT" | python3 -c '
import json, sys
try:
    d = json.loads(sys.stdin.read())
except Exception:
    raise SystemExit
for key in ("cwd", "working_directory", "workdir"):
    v = d.get(key)
    if isinstance(v, str) and v.strip():
        print(v); break
' 2>/dev/null)"

[[ -z "$CMD" ]] && exit 0

# Unique Escape Route: Used for speed comparison with the host baseline. Intentionally not included in the following rejection message.
# The rejection message is a repair guide for the agent. Writing down the bypass method is equivalent to having no guard.
[[ "${DF_E2E_ALLOW_HOST:-}" == "1" ]] && exit 0

# Those that have already passed through the df-e2e channel, proceed (the channel command line will include words like playwright):
# Script path in the warehouse, or root command pressay:ops:e2e-vm.
if printf '%s' "$CMD" | grep -Eq '(^|[;&|]|\s)([[:alnum:]/._~-]*/)?df-e2e(\s|$)|(^|\s)pressay:ops:e2e-vm(\s|$)'; then
  exit 0
fi

# Layer 1: Is this command executing E2E? It only matches execution, not reading files/searching.
# cat foo.e2e.spec.ts, grep e2e must pass.
# The package manager uses `\s[^;&|]*\b<script-name>\b`: which allows any parameters to be separated between the command name and the script name.
# `[^;&|]*` Does not cross command separators, so `pnpm run lint && echo test:e2e` will not be misjudged.
E2E_RE='(^|[;&|(]|\s)[[:alnum:]/._~-]*playwright\s+test(\s|$)'
E2E_RE+='|(^|[;&|(]|\s)(pnpm|npm|yarn|bun|npx|turbo)\s[^;&|]*\b(test:e2e|verify:full|test:acceptance|e2e:run|test:integration)\b'
E2E_RE+='|(^|[;&|(]|\s)node\s[^;&|]*turbo\.mjs[^;&|]*\b(test:e2e|verify:full|test:acceptance|e2e:run|test:integration)\b'
E2E_RE+='|(^|[;&|(]|\s)(pnpm|npm|yarn|bun)\s[^;&|]*\brun\s+e2e(\s|$)'

# Layer 2: Cases where the target moves towards human interaction. If any of these cases occur, it will be blocked.
# Desktop and mobile directories, package names, Electron; mobile toolchain; internal entry point for the repository guest runner.
SESSION_RE='apps/desktop|apps/mobile|@[[:alnum:]-]+/(desktop|mobile)\b|\belectron\b'
SESSION_RE+='|(^|[;&|(]|\s)[[:alnum:]/._~-]*(detox|maestro)\s+test(\s|$)'
SESSION_RE+='|(^|[;&|(]|\s)[[:alnum:]/._~-]*(cypress|wdio)\s+run(\s|$)'
SESSION_RE+='|(^|[;&|(]|\s)[[:alnum:]/._~-]*appium(\s|$)'
SESSION_RE+='|flutter\s+(test\s+)?integration_test'
SESSION_RE+='|xcodebuild\s+[^;&|]*\stest(-without-building)?(\s|$)'
SESSION_RE+='|run-desktop-e2e\.mjs\s+--guest(\s|$)'
# It is not clear whether the target is executed recursively: pnpm -r / --recursive, or the turbo run without --filter.
AMBIGUOUS_RE='(^|[;&|(]|\s)pnpm(\s[^;&|]*)?\s(-r|--recursive)(\s|$)'

# Always blocked, regardless of E2E: Directly SSHing to the E2E host is a route bypass.
always_blocked() {
  if printf '%s' "$1" | grep -Eq '\bssh\b' \
     && printf '%s' "$1" | grep -Eq 'admin@' \
     && printf '%s' "$1" | grep -Eq 'df-e2e-(live|runner)|tart ip df-e2e|192\.168\.64\.'; then
    return 0
  fi
  # Mobile toolchain, the guest internal entry itself is an execution action; there is no need for an E2E designation either.
  printf '%s' "$1" | grep -Eq "$SESSION_RE" \
    && printf '%s' "$1" | grep -Eq '(detox|maestro)\s+test|(cypress|wdio)\s+run|appium|integration_test|xcodebuild|run-desktop-e2e\.mjs\s+--guest'
}

turbo_without_filter() {
  printf '%s' "$1" | grep -Eq '(^|[;&|(]|\s)(turbo|node\s+[^;&|]*turbo\.mjs[^[:space:]]*)\s+run\s' \
    && ! printf '%s' "$1" | grep -Eq -- '--filter'
}

matches() {
  local text="$1"
  always_blocked "$text" && return 0
  printf '%s' "$text" | grep -Eq "$E2E_RE" || return 1
  # Yes, E2E execution: target active session, target unclear, or cwd itself is in the desktop/mobile directory, all are blocked.
  printf '%s' "$text" | grep -Eq "$SESSION_RE" && return 0
  printf '%s' "$text" | grep -Eq "$AMBIGUOUS_RE" && return 0
  turbo_without_filter "$text" && return 0
  printf '%s' "$CWD" | grep -Eq 'apps/(desktop|mobile)(/|$)' && return 0
  return 1
}

# Third layer: Manual testing of identity access denial scripts. The criteria are referenced in the repository at the verification rules:
# Any script-driven login can only be performed with automated identities auto@df.test; dev@df.test being human accounts.
# The script logs the data it leaves behind, which is synchronized to the person's list. Only text containing both "automated driving + manual identity" is blocked.
# Email received by grep/cat is not considered valid.
HUMAN_IDENTITY_RE='dev@df\.test|DF_DEV_TEST_ACCOUNT_EMAIL'
AUTOMATION_RE='playwright|puppeteer|chromium|launchPersistentContext|webdriver|selenium|cypress|detox|maestro|appium|xcrun\s+simctl|adb\s+shell'
human_identity_in_automation() {
  printf '%s' "$1" | grep -Eqi "$HUMAN_IDENTITY_RE" \
    && printf '%s' "$1" | grep -Eqi "$AUTOMATION_RE" \
    && ! printf '%s' "$1" | grep -Eq '(^|[;&|(]|\s)(grep|rg|cat|sed|head|tail|less|git)\s'
}

human_identity_hit=0
if human_identity_in_automation "$CMD"; then
  human_identity_hit=1
else
  while read -r candidate; do
    [[ -z "$candidate" ]] && continue
    [[ -f "$candidate" && -r "$candidate" ]] || continue
    case "$candidate" in *"scripts/toolchain/scripts/e2e-vm/"*) continue ;; esac
    if [[ "$(wc -c <"$candidate")" -le 262144 ]] && human_identity_in_automation "$(cat "$candidate" 2>/dev/null)"; then
      human_identity_hit=1; break
    fi
  done < <(printf '%s' "$CMD" | grep -oE '(^|[;&|]|\s)(bash|sh|zsh|node|npx|tsx|source|\.)\s+[^[:space:];&|]+|(^|[;&|]|\s)\./[^[:space:];&|]+' \
           | sed -E 's/^[[:space:];&|]*//; s/^(bash|sh|zsh|node|npx|tsx|source|\.)[[:space:]]+//')
fi
if (( human_identity_hit )); then
  cat >&2 <<'MSG'
⛔ 脚本不得登录人工测试身份 dev@df.test：它是人的账号，脚本打点留下的数据会同步到人的清单里。

规则见仓库 the verification rules：
  - 自动化验证（门禁 E2E、临时真机脚本、录样本）一律登录 auto@df.test，验证码同样是 123456；
  - 每次跑用全新的浏览器 / App 档案，结束前经产品正常删除路径清掉自己创建的记录；
  - 自动化身份只是普通用户，不会获得 Admin。
MSG
  exit 2
fi

# The command itself didn't work. Check if it's executing a local script—putting the test script in a .sh file and running it is the easiest way to bypass the issue.
# Extract the path of the executed script and scan its content using the same set of rules. Only read ordinary files in this repository/work directory; do not follow system commands.
if ! matches "$CMD"; then
  script_hit=0
  while read -r candidate; do
    [[ -z "$candidate" ]] && continue
    [[ -f "$candidate" && -r "$candidate" ]] || continue
    # Don't include your own scripts and those of the channel itself in the calculation.
    case "$candidate" in *"scripts/toolchain/scripts/e2e-vm/"*) continue ;; esac
    if [[ "$(wc -c <"$candidate")" -le 262144 ]] && matches "$(cat "$candidate" 2>/dev/null)"; then
      script_hit=1; break
    fi
  done < <(printf '%s' "$CMD" | grep -oE '(^|[;&|]|\s)(bash|sh|zsh|source|\.)\s+[^[:space:];&|]+|(^|[;&|]|\s)\./[^[:space:];&|]+' \
           | sed -E 's/^[[:space:];&|]*//; s/^(bash|sh|zsh|source|\.)[[:space:]]+//')
  (( script_hit )) || exit 0
fi

cat >&2 <<'MSG'
⛔ 本机禁止在 host 上跑会动到人的会话的 E2E：桌面 App（抢焦点、event tap、注入）与移动端工具链。

规则见仓库 the verification rules：
  - Web 与浏览器插件的 E2E 不动会话，直接在 host 跑，本钩子不拦；
  - 桌面 App 走门禁入口 pnpm run verify --gate e2e（自动进 Tart 客机；没有客机的机器回退宿主并明说）；
    人工迭代用仓库内通道（它会自动确保 VM 存在并运行，不需要人接管）：
      pnpm run pressay:ops:e2e-vm run <目录> --build '<host 编译命令>' -- <VM 内要跑的命令>
    Pressay 桌面：
      pnpm run pressay:ops:e2e-vm run apps/desktop --build 'pnpm run build:e2e' -- npx playwright test
  - iOS/Android 走仓库自己的宿主模拟器门禁（verify --gate ios-host 等），不直接调 xcodebuild test。
  - 递归执行（pnpm -r、无 --filter 的 turbo run）看不出目标，请指明 --dir 或 --filter。

其他命令：pnpm run pressay:ops:e2e-vm status | up | reset | shell | doctor
单元测试、typecheck、lint、build 不受此限，继续在 host 上跑。
MSG
exit 2
