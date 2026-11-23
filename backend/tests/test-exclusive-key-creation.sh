#!/usr/bin/env bash
set -euo pipefail

KEY_DIR="/tmp/test_keys_$$"
mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"
trap 'rm -rf "$KEY_DIR"' EXIT

OLD_UMASK=$(umask)
umask 077

KEY_FILE="$KEY_DIR/backup_20261123.key"

echo "=== ATTEMPT 1: Initial exclusive creation ==="
set -C # enable noclobber
openssl rand -base64 32 > "$KEY_FILE"
set +C
umask "$OLD_UMASK"

ORIGINAL_HASH=$(shasum -a 256 "$KEY_FILE" | awk '{print $1}')
ORIGINAL_PERMS=$(ls -l "$KEY_FILE" | awk '{print $1}')
echo "Initial key created with permissions: $ORIGINAL_PERMS"
echo "Initial key SHA-256: $ORIGINAL_HASH"

echo "=== ATTEMPT 2: Repeated creation attempt with same filename ==="
set +e
set -C
openssl rand -base64 32 > "$KEY_FILE" 2>/dev/null
ATTEMPT_EXIT=$?
set +C
set -e

if [ "$ATTEMPT_EXIT" -ne 0 ]; then
  echo "PASS: Overwrite was blocked by exclusive creation (exit code $ATTEMPT_EXIT)."
else
  echo "FAIL: File was overwritten!"
  exit 1
fi

NEW_HASH=$(shasum -a 256 "$KEY_FILE" | awk '{print $1}')
if [ "$ORIGINAL_HASH" = "$NEW_HASH" ]; then
  echo "PASS: Key contents remained 100% UNCHANGED."
else
  echo "FAIL: Key contents changed!"
  exit 1
fi

echo "EXCLUSIVE KEY CREATION TEST PASSED!"
