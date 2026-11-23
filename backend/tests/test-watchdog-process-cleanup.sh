#!/usr/bin/env bash
set -euo pipefail

TEST_DIR="/tmp/vahanvati_watchdog_test_$$"
mkdir -p "$TEST_DIR"
trap 'rm -rf "$TEST_DIR"' EXIT

BACKUP_TMP="$TEST_DIR/vahanvati_partial_backup.dump.enc.tmp"

echo "=== STARTING PIPELINE PROCESS ==="
# Enable job control / process group so child processes share the pipeline process group:
set -m
(
  yes "MOCK_DB_STREAM_LINE" | openssl enc -aes-256-cbc -salt -pbkdf2 -pass pass:test -out "$BACKUP_TMP"
) &
PIPELINE_PID=$!
set +m

echo "Pipeline launched with subshell PID: $PIPELINE_PID"
sleep 1

if ! kill -0 "$PIPELINE_PID" 2>/dev/null; then
  echo "FAIL: Pipeline failed to start!"
  exit 1
fi

if [ ! -f "$BACKUP_TMP" ]; then
  echo "FAIL: Temporary backup file was not created!"
  exit 1
fi
echo "Temporary backup file exists ($(wc -c < "$BACKUP_TMP" | tr -d ' ') bytes)."

echo "=== SIMULATING SUSTAINED PHYSIOPROMPT FAILURE (3 CONSECUTIVE FAILS) ==="
FAIL_COUNT=0
MAX_FAILURES=3
ABORT_TRIGGERED=false

for check in 1 2 3 4 5; do
  MOCK_HTTP_CODE=503
  echo "Watchdog Poll $check: Health status = $MOCK_HTTP_CODE"

  if [ "$MOCK_HTTP_CODE" -ne 200 ]; then
    FAIL_COUNT=$((FAIL_COUNT + 1))
    echo "  -> Consecutive failure count: $FAIL_COUNT / $MAX_FAILURES"
    
    if [ "$FAIL_COUNT" -ge "$MAX_FAILURES" ]; then
      echo "SUSTAINED FAILURE THRESHOLD REACHED (3/3). INITIATING SAFE TERMINATION..."
      ABORT_TRIGGERED=true
      
      # Terminate entire process group:
      kill -TERM -"$PIPELINE_PID" 2>/dev/null || kill -TERM "$PIPELINE_PID" 2>/dev/null || true
      sleep 1
      kill -KILL -"$PIPELINE_PID" 2>/dev/null || kill -KILL "$PIPELINE_PID" 2>/dev/null || true
      
      # Clean up partial backup artifact:
      rm -f "$BACKUP_TMP"
      break
    fi
  else
    FAIL_COUNT=0
  fi
  sleep 1
done

echo "=== POST-ABORT VERIFICATION ==="
if [ "$ABORT_TRIGGERED" != "true" ]; then
  echo "FAIL: Watchdog did not trigger abort!"
  exit 1
fi

# Verify pipeline subshell is dead:
if kill -0 "$PIPELINE_PID" 2>/dev/null; then
  echo "FAIL: Pipeline PID $PIPELINE_PID is still running!"
  exit 1
else
  echo "PASS: Pipeline subshell terminated cleanly."
fi

# Verify no leftover openssl or yes processes:
LEFTOVER_COUNT=$(ps -ef | grep "openssl enc -aes-256-cbc -salt -pbkdf2 -pass pass:test" | grep -v grep | wc -l | tr -d ' ' || true)
if [ "$LEFTOVER_COUNT" -gt 0 ]; then
  echo "FAIL: $LEFTOVER_COUNT orphaned openssl processes found!"
  exit 1
else
  echo "PASS: Zero orphaned processes remain."
fi

# Verify partial backup file is DELETED:
if [ -f "$BACKUP_TMP" ]; then
  echo "FAIL: Partial backup artifact $BACKUP_TMP was not removed!"
  exit 1
else
  echo "PASS: Partial backup artifact removed cleanly."
fi

echo "WATCHDOG PROCESS CLEANUP TEST PASSED WITH EXIT CODE 0!"
