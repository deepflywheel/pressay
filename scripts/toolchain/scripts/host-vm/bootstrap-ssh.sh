#!/bin/bash
# Install a dedicated public key through the named staging VM's Tart guest agent.
# The corresponding private key stays on the Mac outside all shared directories.
set -euo pipefail
name="${1:?}"
SSH_KEY="${2:?}"
deadline=$((SECONDS + 180))
if [[ ! -f "$SSH_KEY" ]]; then
  (umask 077; mkdir -p "$(dirname "$SSH_KEY")")
  ssh-keygen -q -t ed25519 -N '' -C "pressay-macos-ci" -f "$SSH_KEY"
fi
public_key="$(ssh-keygen -y -f "$SSH_KEY")"
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
until tart exec "$name" /usr/bin/sudo -n -H -u admin /bin/sh -c '
  set -eu
  umask 077
  mkdir -p "$HOME/.ssh"
  file="$HOME/.ssh/authorized_keys"
  grep -qxF "$1" "$file" 2>/dev/null || printf "%s\n" "$1" >> "$file"
' sh "$public_key" 2>"$log"; do
  if ((SECONDS >= deadline)); then cat "$log" >&2; exit 1; fi
  sleep 2
done
