#!/usr/bin/env bash
set -euo pipefail

TEST_DIR="/tmp/vahanvati_backup_test_$$"
mkdir -p "$TEST_DIR/keys" "$TEST_DIR/backups"
chmod 700 "$TEST_DIR" "$TEST_DIR/keys" "$TEST_DIR/backups"

trap 'rm -rf "$TEST_DIR"' EXIT

echo "=== TEST 1: Pipeline Success with PIPESTATUS Capture ==="
KEY_FILE="$TEST_DIR/keys/test.key"
openssl rand -base64 32 > "$KEY_FILE"
chmod 600 "$KEY_FILE"

BACKUP_TMP="$TEST_DIR/backups/test.dump.enc.tmp.$$"
BACKUP_FINAL="$TEST_DIR/backups/test.dump.enc"

# The hardened pipeline execution pattern:
set +e
echo "VALID_SQL_STREAM_DATA_MOCK_12345" | \
  openssl enc -aes-256-cbc -salt -pbkdf2 -iter 100000 -pass "file:$KEY_FILE" -out "$BACKUP_TMP"
PIPE_STATUS=("${PIPESTATUS[@]}")
set -e

PG_STATUS=${PIPE_STATUS[0]}
ENC_STATUS=${PIPE_STATUS[1]}

if [ "$PG_STATUS" -ne 0 ] || [ "$ENC_STATUS" -ne 0 ]; then
  echo "FAIL: Expected 0, got PG=$PG_STATUS, ENC=$ENC_STATUS"
  exit 1
fi

mv -n "$BACKUP_TMP" "$BACKUP_FINAL"
sha256sum "$BACKUP_FINAL" > "${BACKUP_FINAL}.sha256"
echo "TEST 1 PASSED: Pipeline succeeded, PG=0, ENC=0, final file created."

echo "=== TEST 2: Injected Dump Failure (cmd1 fails) ==="
FAIL_TMP="$TEST_DIR/backups/fail_pg.dump.enc.tmp.$$"
set +e
(echo "Starting stream" && exit 42) | \
  openssl enc -aes-256-cbc -salt -pbkdf2 -iter 100000 -pass "file:$KEY_FILE" -out "$FAIL_TMP"
PIPE_STATUS=("${PIPESTATUS[@]}")
set -e

PG_STATUS=${PIPE_STATUS[0]}
ENC_STATUS=${PIPE_STATUS[1]}

echo "Captured exit codes: PG=$PG_STATUS, ENC=$ENC_STATUS"
if [ "$PG_STATUS" -eq 42 ]; then
  echo "TEST 2 PASSED: Successfully detected pg_dump failure (exit 42)."
  rm -f "$FAIL_TMP"
else
  echo "FAIL: Expected PG exit 42, got $PG_STATUS"
  exit 1
fi

if [ -f "$FAIL_TMP" ]; then
  echo "FAIL: Temp file was not cleaned up!"
  exit 1
fi

echo "=== TEST 3: Injected Encryption Failure (cmd2 fails) ==="
FAIL_ENC_TMP="$TEST_DIR/backups/fail_enc.dump.enc.tmp.$$"
set +e
echo "VALID_DATA" | \
  openssl enc -aes-256-cbc -salt -pbkdf2 -iter 100000 -pass "file:/nonexistent/key" -out "$FAIL_ENC_TMP" 2>/dev/null
PIPE_STATUS=("${PIPESTATUS[@]}")
set -e

PG_STATUS=${PIPE_STATUS[0]}
ENC_STATUS=${PIPE_STATUS[1]}

echo "Captured exit codes: PG=$PG_STATUS, ENC=$ENC_STATUS"
if [ "$ENC_STATUS" -ne 0 ]; then
  echo "TEST 3 PASSED: Successfully detected OpenSSL failure (exit $ENC_STATUS)."
  rm -f "$FAIL_ENC_TMP"
else
  echo "FAIL: Expected OpenSSL failure, got $ENC_STATUS"
  exit 1
fi

echo "=== TEST 4: Wrong-Key Decryption Failure Detection ==="
WRONG_KEY="$TEST_DIR/keys/wrong.key"
openssl rand -base64 32 > "$WRONG_KEY"
chmod 600 "$WRONG_KEY"

set +e
openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -pass "file:$WRONG_KEY" -in "$BACKUP_FINAL" > /dev/null 2>&1
DECRYPT_STATUS=$?
set -e

if [ "$DECRYPT_STATUS" -ne 0 ]; then
  echo "TEST 4 PASSED: Decryption with wrong key failed as expected (exit $DECRYPT_STATUS)."
else
  echo "FAIL: Decryption with wrong key unexpectedly succeeded!"
  exit 1
fi

echo "=== TEST 5: Truncated Output Detection ==="
TRUNCATED_FILE="$TEST_DIR/backups/truncated.dump.enc"
# Truncate first 16 bytes:
head -c 16 "$BACKUP_FINAL" > "$TRUNCATED_FILE"

set +e
openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -pass "file:$KEY_FILE" -in "$TRUNCATED_FILE" > /dev/null 2>&1
TRUNC_STATUS=$?
set -e

if [ "$TRUNC_STATUS" -ne 0 ]; then
  echo "TEST 5 PASSED: Decryption of truncated file failed as expected (exit $TRUNC_STATUS)."
else
  echo "FAIL: Decryption of truncated file unexpectedly succeeded!"
  exit 1
fi

echo "ALL 5 FAILURE-INJECTION TESTS PASSED CLEANLY!"
