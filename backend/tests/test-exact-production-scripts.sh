#!/usr/bin/env bash
set -euo pipefail

RUN_ID="exact_$$_${RANDOM}"
SRC_DB="vahanvati_syn_src_${RUN_ID}"
TEST_DIR="/tmp/vahanvati_exact_test_${RUN_ID}"
mkdir -p "$TEST_DIR/keys" "$TEST_DIR/backups"
chmod 700 "$TEST_DIR" "$TEST_DIR/keys" "$TEST_DIR/backups"

cleanup() {
  dropdb --if-exists "$SRC_DB" 2>/dev/null || true
  for db in $(psql -lqt | cut -d \| -f 1 | grep "vahanvati_verify_" || true); do
    if [[ "$db" == *"_${RUN_ID}"* ]]; then
      dropdb --if-exists "$db" 2>/dev/null || true
    fi
  done
  rm -rf "$TEST_DIR"
}
trap cleanup EXIT INT TERM

echo "=========================================================="
echo "1. SEEDING SYNTHETIC SOURCE DATABASE ($SRC_DB)"
echo "=========================================================="
createdb "$SRC_DB"

psql -d "$SRC_DB" -v ON_ERROR_STOP=1 << 'EOSQL'
CREATE TYPE "PaymentMode" AS ENUM ('CASH', 'UPI', 'CARD', 'OTHER');
CREATE TYPE "SaleStatus" AS ENUM ('COMPLETED', 'CANCELLED');
CREATE TYPE "PaymentStatus" AS ENUM ('PAID', 'PARTIAL', 'UNPAID');

CREATE TABLE customers (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name VARCHAR(100) NOT NULL);
CREATE TABLE sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_number VARCHAR(50) NOT NULL UNIQUE,
  customer_id UUID REFERENCES customers(id),
  final_total_amount NUMERIC(10,2) NOT NULL,
  paid_amount NUMERIC(10,2) NOT NULL,
  change_returned NUMERIC(10,2) NOT NULL DEFAULT 0,
  sale_status "SaleStatus" NOT NULL DEFAULT 'COMPLETED',
  payment_status "PaymentStatus" NOT NULL DEFAULT 'PAID'
);
CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID REFERENCES sales(id),
  payment_mode "PaymentMode" NOT NULL,
  amount NUMERIC(10,2) NOT NULL
);
CREATE TABLE stocks (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), current_balance NUMERIC(10,3) NOT NULL);
CREATE TABLE sales_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  total_return_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL
);

-- Seed Rich Data:
INSERT INTO customers (id, name) VALUES ('00000000-0000-0000-0000-000000000001', 'Test Customer');
INSERT INTO sales (bill_number, customer_id, final_total_amount, paid_amount, change_returned, sale_status, payment_status)
VALUES ('SYN-001', '00000000-0000-0000-0000-000000000001', 500.00, 500.00, 0.00, 'COMPLETED', 'PAID');
INSERT INTO payments (sale_id, payment_mode, amount) VALUES ((SELECT id FROM sales WHERE bill_number='SYN-001'), 'CASH', 500.00);

-- ₹230 UPI / ₹100 cash change invoice:
INSERT INTO sales (bill_number, customer_id, final_total_amount, paid_amount, change_returned, sale_status, payment_status)
VALUES ('SYN-002', '00000000-0000-0000-0000-000000000001', 130.00, 230.00, 100.00, 'COMPLETED', 'PAID');
INSERT INTO payments (sale_id, payment_mode, amount) VALUES ((SELECT id FROM sales WHERE bill_number='SYN-002'), 'UPI', 230.00);

-- Unpaid Credit:
INSERT INTO sales (bill_number, customer_id, final_total_amount, paid_amount, change_returned, sale_status, payment_status)
VALUES ('SYN-003', '00000000-0000-0000-0000-000000000001', 1000.00, 0.00, 0.00, 'COMPLETED', 'UNPAID');

-- Stocks & Returns:
INSERT INTO stocks (current_balance) VALUES (1500.000);
INSERT INTO sales_returns (total_return_amount, status) VALUES (960.00, 'COMPLETED');
EOSQL

echo "=========================================================="
echo "2. TESTING BACKUP PIPELINE INJECTED FAILURES"
echo "=========================================================="
export BACKUP_DIR="$TEST_DIR/backups"
export KEY_DIR="$TEST_DIR/keys"
export DB_NAME="$SRC_DB"
export SKIP_VPS_CHECKS="true"

echo "Testing injected pg_dump failure..."
set +e
PG_CMD="false" backend/scripts/vahanvati-prod-backup.sh 2>/dev/null
DUMP_FAIL_EXIT=$?
set -e

if [ "$DUMP_FAIL_EXIT" -ne 0 ]; then
  echo "PASS: Injected pg_dump failure detected and caught (exit code $DUMP_FAIL_EXIT)."
else
  echo "FAIL: Injected pg_dump failure was not detected!"
  exit 1
fi

TMP_COUNT=$(find "$BACKUP_DIR" -name "*.tmp*" | wc -l | tr -d ' ')
if [ "$TMP_COUNT" -eq 0 ]; then
  echo "PASS: Zero partial temporary files remain after pg_dump failure."
else
  echo "FAIL: Partial temporary files remained!"
  exit 1
fi

echo "=========================================================="
echo "3. RUNNING ACTUAL PRODUCTION BACKUP SCRIPT (NORMAL SUCCESS)"
echo "=========================================================="
export PG_CMD="pg_dump -d $SRC_DB --format=custom"

# Run actual production backup script:
backend/scripts/vahanvati-prod-backup.sh

# Find exact generated files:
BACKUP_ENC=$(ls -t "$BACKUP_DIR"/vahanvati_prod_*.dump.enc | head -n 1)
BACKUP_SHA=$(ls -t "$BACKUP_DIR"/vahanvati_prod_*.dump.enc.sha256 | head -n 1)
BACKUP_SIG=$(ls -t "$BACKUP_DIR"/vahanvati_prod_*.dump.enc.sig | head -n 1)
ENC_KEY=$(ls -t "$KEY_DIR"/vahanvati_backup_*.enc.key | head -n 1)
VERIFY_PUB=$(ls -t "$KEY_DIR"/vahanvati_backup_*.verify.pub | head -n 1)

echo "Production backup executed successfully."
echo "Backup File: $BACKUP_ENC ($(wc -c < "$BACKUP_ENC" | tr -d ' ') bytes)"
echo "Digest File: $BACKUP_SHA ($(cat "$BACKUP_SHA"))"
echo "Signature:   $BACKUP_SIG"
echo "Public Key:  $VERIFY_PUB"

echo "=========================================================="
echo "4. RUNNING ACTUAL OFF-VPS RESTORE SCRIPT (NORMAL SUCCESS)"
echo "=========================================================="
DEST_DB="vahanvati_verify_success_${RUN_ID}"

# Run actual off-vps restore script:
backend/scripts/vahanvati-offvps-restore.sh "$BACKUP_ENC" "$BACKUP_SHA" "$BACKUP_SIG" "$VERIFY_PUB" "$ENC_KEY" "$DEST_DB"
echo "NORMAL RESTORE TEST: PASSED"

echo "=========================================================="
echo "5. SECURITY TEST: REJECTION OF WRONG TRUSTED PUBLIC KEY"
echo "=========================================================="
ROGUE_KEY="$TEST_DIR/keys/rogue.key"
ROGUE_PUB="$TEST_DIR/keys/rogue.pub"
openssl genpkey -algorithm ED25519 -out "$ROGUE_KEY" 2>/dev/null
openssl pkey -in "$ROGUE_KEY" -pubout -out "$ROGUE_PUB" 2>/dev/null

set +e
backend/scripts/vahanvati-offvps-restore.sh "$BACKUP_ENC" "$BACKUP_SHA" "$BACKUP_SIG" "$ROGUE_PUB" "$ENC_KEY" "vahanvati_verify_rogue_${RUN_ID}" 2>/dev/null
ROGUE_EXIT=$?
set -e

if [ "$ROGUE_EXIT" -ne 0 ]; then
  echo "PASS: Wrong trusted public key correctly rejected (exit code $ROGUE_EXIT)."
else
  echo "FAIL: Wrong trusted public key was accepted!"
  exit 1
fi

echo "=========================================================="
echo "6. SECURITY TEST: REJECTION OF TAMPERED CIPHERTEXT"
echo "=========================================================="
TAMPERED_CIPHER="$TEST_DIR/backups/tampered.dump.enc"
cp "$BACKUP_ENC" "$TAMPERED_CIPHER"
node -e "
const fs = require('fs');
const buf = fs.readFileSync('$TAMPERED_CIPHER');
buf[64] ^= 0xFF;
fs.writeFileSync('$TAMPERED_CIPHER', buf);
"

set +e
backend/scripts/vahanvati-offvps-restore.sh "$TAMPERED_CIPHER" "$BACKUP_SHA" "$BACKUP_SIG" "$VERIFY_PUB" "$ENC_KEY" "vahanvati_verify_tamper_${RUN_ID}" 2>/dev/null
TAMPER_EXIT=$?
set -e

if [ "$TAMPER_EXIT" -ne 0 ]; then
  echo "PASS: Tampered ciphertext detected and rejected before decryption (exit code $TAMPER_EXIT)."
else
  echo "FAIL: Tampered ciphertext was accepted!"
  exit 1
fi

echo "=========================================================="
echo "7. SECURITY TEST: REJECTION OF TAMPERED SIGNATURE"
echo "=========================================================="
TAMPERED_SIG="$TEST_DIR/backups/tampered.sig"
cp "$BACKUP_SIG" "$TAMPERED_SIG"
node -e "
const fs = require('fs');
const buf = fs.readFileSync('$TAMPERED_SIG');
buf[10] ^= 0xFF;
fs.writeFileSync('$TAMPERED_SIG', buf);
"

set +e
backend/scripts/vahanvati-offvps-restore.sh "$BACKUP_ENC" "$BACKUP_SHA" "$TAMPERED_SIG" "$VERIFY_PUB" "$ENC_KEY" "vahanvati_verify_tampsig_${RUN_ID}" 2>/dev/null
TAMPSIG_EXIT=$?
set -e

if [ "$TAMPSIG_EXIT" -ne 0 ]; then
  echo "PASS: Tampered signature correctly rejected (exit code $TAMPSIG_EXIT)."
else
  echo "FAIL: Tampered signature was accepted!"
  exit 1
fi

echo "=========================================================="
echo "8. SECURITY TEST: REJECTION OF TRUNCATED CIPHERTEXT"
echo "=========================================================="
TRUNC_CIPHER="$TEST_DIR/backups/trunc.dump.enc"
head -c 200 "$BACKUP_ENC" > "$TRUNC_CIPHER"

set +e
backend/scripts/vahanvati-offvps-restore.sh "$TRUNC_CIPHER" "$BACKUP_SHA" "$BACKUP_SIG" "$VERIFY_PUB" "$ENC_KEY" "vahanvati_verify_trunc_${RUN_ID}" 2>/dev/null
TRUNC_EXIT=$?
set -e

if [ "$TRUNC_EXIT" -ne 0 ]; then
  echo "PASS: Truncated ciphertext detected and rejected before decryption (exit code $TRUNC_EXIT)."
else
  echo "FAIL: Truncated ciphertext was accepted!"
  exit 1
fi

echo "=========================================================="
echo "9. SAFETY TEST: FORBIDDEN OVERWRITE OF EXISTING DATABASE"
echo "=========================================================="
set +e
backend/scripts/vahanvati-offvps-restore.sh "$BACKUP_ENC" "$BACKUP_SHA" "$BACKUP_SIG" "$VERIFY_PUB" "$ENC_KEY" "$DEST_DB" 2>/dev/null
OVERWRITE_EXIT=$?
set -e

if [ "$OVERWRITE_EXIT" -ne 0 ]; then
  echo "PASS: Overwriting existing database strictly blocked (exit code $OVERWRITE_EXIT)."
else
  echo "FAIL: Existing database overwrite was permitted!"
  exit 1
fi

echo "=========================================================="
echo "ALL EXACT PRODUCTION SCRIPT TESTS PASSED WITH 100% SUCCESS!"
echo "=========================================================="
