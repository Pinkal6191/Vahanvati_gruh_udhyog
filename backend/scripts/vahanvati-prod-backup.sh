#!/usr/bin/env bash
# ====================================================================
# Vahanvati Gruh Udhyog - Production Backup Script (Phase 4A)
# Target: 148.135.137.247
# ====================================================================
set -euo pipefail

# 1. Collision-Resistant Run Identifier (Timestamp + 4 Random Cryptographic Hex Bytes)
RAND_SUFFIX=$(openssl rand -hex 4)
BACKUP_TIMESTAMP="$(date +%Y%m%d_%H%M%S)_${RAND_SUFFIX}"

BACKUP_DIR="${BACKUP_DIR:-/root/backups_vahanvati}"
KEY_DIR="${KEY_DIR:-/root/.secure_keys}"
DB_NAME="${DB_NAME:-vahanvati_db}"
PG_CMD="${PG_CMD:-sudo -u postgres pg_dump -d $DB_NAME --format=custom}"
SKIP_VPS_CHECKS="${SKIP_VPS_CHECKS:-false}"

IONICE_PREFIX=""
if command -v ionice >/dev/null 2>&1; then
  IONICE_PREFIX="ionice -c 3"
fi

mkdir -p "$BACKUP_DIR" && chmod 700 "$BACKUP_DIR"
mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"

ENC_KEY_FILE="${KEY_DIR}/vahanvati_backup_${BACKUP_TIMESTAMP}.enc.key"
SIGN_KEY_FILE="${KEY_DIR}/vahanvati_backup_${BACKUP_TIMESTAMP}.sign.key"
VERIFY_PUB_FILE="${KEY_DIR}/vahanvati_backup_${BACKUP_TIMESTAMP}.verify.pub"

BACKUP_TMP="${BACKUP_DIR}/vahanvati_prod_${BACKUP_TIMESTAMP}.dump.enc.tmp.$$"
BACKUP_FINAL="${BACKUP_DIR}/vahanvati_prod_${BACKUP_TIMESTAMP}.dump.enc"
BACKUP_SHA="${BACKUP_DIR}/vahanvati_prod_${BACKUP_TIMESTAMP}.dump.enc.sha256"
BACKUP_SIG="${BACKUP_DIR}/vahanvati_prod_${BACKUP_TIMESTAMP}.dump.enc.sig"

WATCHDOG_ALERT="${BACKUP_DIR}/watchdog_alert_${BACKUP_TIMESTAMP}.tmp"
PIPELINE_PID=""
WATCHDOG_PID=""

# Strict cleanup on exit: terminates background jobs, process groups, and partial files
cleanup() {
  local exit_code=$?
  set +e
  if [ -n "$WATCHDOG_PID" ] && kill -0 "$WATCHDOG_PID" 2>/dev/null; then
    kill -TERM "$WATCHDOG_PID" 2>/dev/null || true
    wait "$WATCHDOG_PID" 2>/dev/null || true
  fi
  if [ -n "$PIPELINE_PID" ] && kill -0 "$PIPELINE_PID" 2>/dev/null; then
    kill -TERM -"$PIPELINE_PID" 2>/dev/null || kill -TERM "$PIPELINE_PID" 2>/dev/null || true
    sleep 1
    kill -KILL -"$PIPELINE_PID" 2>/dev/null || kill -KILL "$PIPELINE_PID" 2>/dev/null || true
    wait "$PIPELINE_PID" 2>/dev/null || true
  fi
  rm -f "$BACKUP_TMP" "$WATCHDOG_ALERT"
  if [ "$exit_code" -ne 0 ]; then
    echo "BACKUP_ABORTED: Execution halted with code $exit_code. Partial artifacts safely cleaned up." >&2
  fi
}
trap cleanup EXIT INT TERM

if [ "$SKIP_VPS_CHECKS" != "true" ]; then
  echo "=== 1. PREFLIGHT SHARED-VPS RESOURCE & PHYSIOPROMPT CHECKS ==="
  MEM_AVAIL_MB=$(free -m | awk '/^Mem:/{print $7}')
  DISK_FREE_GB=$(df -BG / | awk 'NR==2{sub("G",""); print $4}')
  LOAD_1MIN=$(uptime | awk -F'load average:' '{print $2}' | awk -F',' '{print $1}' | tr -d ' ')
  PP_CODE_3000=$(curl -s -m 2 -o /dev/null -w "%{http_code}" http://127.0.0.1:3000/ || echo "FAIL")
  PP_CODE_3001=$(curl -s -m 2 -o /dev/null -w "%{http_code}" http://127.0.0.1:3001/ || echo "FAIL")

  echo "VPS Metrics: RAM Available=${MEM_AVAIL_MB}MB, Disk Free=${DISK_FREE_GB}GB, Load=${LOAD_1MIN}, PP3000=${PP_CODE_3000}, PP3001=${PP_CODE_3001}"

  if [ "$MEM_AVAIL_MB" -lt 2048 ]; then
    echo "FATAL: Available RAM (${MEM_AVAIL_MB}MB) is below safety threshold (2048MB)." >&2
    exit 1
  fi

  if [ "$DISK_FREE_GB" -lt 15 ]; then
    echo "FATAL: Free disk space (${DISK_FREE_GB}GB) is below safety threshold (15GB)." >&2
    exit 1
  fi

  if [ "$PP_CODE_3000" != "200" ] || [ "$PP_CODE_3001" != "200" ]; then
    echo "FATAL: PhysioPrompt healthcheck failed before backup! (3000=$PP_CODE_3000, 3001=$PP_CODE_3001)" >&2
    exit 1
  fi
fi

echo "=== 2. EXCLUSIVE NON-OVERWRITING KEY CREATION ==="
OLD_UMASK=$(umask)
umask 077

set -C # noclobber
if ! openssl rand -base64 32 > "$ENC_KEY_FILE"; then
  echo "FATAL: Encryption key file already exists or cannot be created: $ENC_KEY_FILE" >&2
  exit 1
fi

if ! openssl genpkey -algorithm ED25519 -out "$SIGN_KEY_FILE" 2>/dev/null; then
  echo "FATAL: Signing key file already exists or cannot be created: $SIGN_KEY_FILE" >&2
  exit 1
fi
set +C

openssl pkey -in "$SIGN_KEY_FILE" -pubout -out "$VERIFY_PUB_FILE" 2>/dev/null
chmod 600 "$ENC_KEY_FILE" "$SIGN_KEY_FILE" "$VERIFY_PUB_FILE"
umask "$OLD_UMASK"

if [ ! -s "$ENC_KEY_FILE" ] || [ ! -s "$SIGN_KEY_FILE" ] || [ ! -s "$VERIFY_PUB_FILE" ]; then
  echo "FATAL: Generated key files are empty!" >&2
  exit 1
fi
echo "Key files created exclusively with mode 600."

if [ "$SKIP_VPS_CHECKS" != "true" ]; then
  echo "=== 3. LAUNCHING PHYSIOPROMPT CONTINUOUS WATCHDOG ==="
  (
    FAIL_COUNT=0
    MAX_FAILURES=3
    while true; do
      C3000=$(curl -s -m 1 -o /dev/null -w "%{http_code}" http://127.0.0.1:3000/ || echo "FAIL")
      C3001=$(curl -s -m 1 -o /dev/null -w "%{http_code}" http://127.0.0.1:3001/ || echo "FAIL")
      if [ "$C3000" != "200" ] || [ "$C3001" != "200" ]; then
        FAIL_COUNT=$((FAIL_COUNT + 1))
        if [ "$FAIL_COUNT" -ge "$MAX_FAILURES" ]; then
          echo "PHYSIOPROMPT_SUSTAINED_DEGRADATION (3000=$C3000, 3001=$C3001)" > "$WATCHDOG_ALERT"
          exit 2
        fi
      else
        FAIL_COUNT=0
      fi
      sleep 1
    done
  ) &
  WATCHDOG_PID=$!
  echo "Watchdog running with PID: $WATCHDOG_PID"
fi

echo "=== 4. EXECUTING STREAMING ENCRYPTED PG_DUMP ==="
set -m
(
  set -euo pipefail
  set +e
  nice -n 19 $IONICE_PREFIX $PG_CMD | \
    openssl enc -aes-256-cbc -salt -pbkdf2 -iter 100000 \
      -pass "file:$ENC_KEY_FILE" \
      -out "$BACKUP_TMP"
  PIPE_STATUS=("${PIPESTATUS[@]}")
  set -e
  if [ "${PIPE_STATUS[0]}" -ne 0 ] || [ "${PIPE_STATUS[1]}" -ne 0 ]; then
    echo "FATAL: Pipeline component failed: pg_dump=${PIPE_STATUS[0]}, openssl=${PIPE_STATUS[1]}" >&2
    exit 1
  fi
) &
PIPELINE_PID=$!
set +m

# Active monitoring while pipeline is running:
while kill -0 "$PIPELINE_PID" 2>/dev/null; do
  if [ -f "$WATCHDOG_ALERT" ]; then
    echo "WATCHDOG TRIGGERED ABORT: $(cat "$WATCHDOG_ALERT")" >&2
    kill -TERM -"$PIPELINE_PID" 2>/dev/null || kill -TERM "$PIPELINE_PID" 2>/dev/null || true
    sleep 1
    kill -KILL -"$PIPELINE_PID" 2>/dev/null || kill -KILL "$PIPELINE_PID" 2>/dev/null || true
    rm -f "$BACKUP_TMP" "$WATCHDOG_ALERT"
    exit 1
  fi
  sleep 1
done

# Safely capture pipeline exit status:
set +e
wait "$PIPELINE_PID"
PIPELINE_EXIT=$?
set -e

# Stop watchdog cleanly:
if [ "$SKIP_VPS_CHECKS" != "true" ] && [ -n "$WATCHDOG_PID" ]; then
  kill "$WATCHDOG_PID" 2>/dev/null || true
  wait "$WATCHDOG_PID" 2>/dev/null || true
fi

# POST-PIPELINE WATCHDOG RACE VERIFICATION:
# Explicitly check if an alert was triggered during or immediately at pipeline completion:
if [ -f "$WATCHDOG_ALERT" ]; then
  echo "FATAL: Watchdog recorded health degradation during or at completion of backup: $(cat "$WATCHDOG_ALERT")" >&2
  rm -f "$BACKUP_TMP" "$WATCHDOG_ALERT"
  exit 1
fi

if [ "$SKIP_VPS_CHECKS" != "true" ]; then
  echo "Executing post-pipeline PhysioPrompt healthcheck..."
  PP_POST_3000=$(curl -s -m 2 -o /dev/null -w "%{http_code}" http://127.0.0.1:3000/ || echo "FAIL")
  PP_POST_3001=$(curl -s -m 2 -o /dev/null -w "%{http_code}" http://127.0.0.1:3001/ || echo "FAIL")
  if [ "$PP_POST_3000" != "200" ] || [ "$PP_POST_3001" != "200" ]; then
    echo "FATAL: PhysioPrompt healthcheck failed immediately after backup pipeline! (3000=$PP_POST_3000, 3001=$PP_POST_3001)" >&2
    rm -f "$BACKUP_TMP" "$WATCHDOG_ALERT"
    exit 1
  fi
  echo "Post-pipeline PhysioPrompt health verified: 3000=$PP_POST_3000, 3001=$PP_POST_3001."
fi
rm -f "$WATCHDOG_ALERT"

if [ "$PIPELINE_EXIT" -ne 0 ]; then
  echo "FATAL: Streaming backup pipeline failed with exit code $PIPELINE_EXIT" >&2
  rm -f "$BACKUP_TMP"
  exit 1
fi

if [ ! -s "$BACKUP_TMP" ]; then
  echo "FATAL: Backup artifact was created but is empty!" >&2
  rm -f "$BACKUP_TMP"
  exit 1
fi

# Atomic move to final destination:
mv -n "$BACKUP_TMP" "$BACKUP_FINAL"
echo "Encrypted backup created: $BACKUP_FINAL ($(wc -c < "$BACKUP_FINAL" | tr -d ' ') bytes)"

echo "=== 5. LARGE-FILE-SAFE CRYPTOGRAPHIC ED25519 SIGNING ==="
sha256sum "$BACKUP_FINAL" | awk '{print $1}' > "$BACKUP_SHA"
openssl pkeyutl -sign -inkey "$SIGN_KEY_FILE" -rawin -in "$BACKUP_SHA" -out "$BACKUP_SIG"

echo "=== 6. ARTIFACT-SET COMPLETENESS VERIFICATION ==="
for f in "$BACKUP_FINAL" "$BACKUP_SHA" "$BACKUP_SIG" "$VERIFY_PUB_FILE" "$ENC_KEY_FILE"; do
  if [ ! -s "$f" ]; then
    echo "FATAL: Missing or empty artifact in set: $f" >&2
    exit 1
  fi
done

echo "BACKUP_COMPLETED_SUCCESSFULLY:"
echo "Artifact:    $BACKUP_FINAL"
echo "Digest:      $BACKUP_SHA ($(cat "$BACKUP_SHA"))"
echo "Signature:   $BACKUP_SIG"
echo "VerifyPub:   $VERIFY_PUB_FILE"
echo "Timestamp:   $BACKUP_TIMESTAMP"
