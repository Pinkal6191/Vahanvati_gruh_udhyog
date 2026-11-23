#!/usr/bin/env bash
set -euo pipefail

RUN_ID="$$_${RANDOM}"
SRC_DB="vahanvati_syn_src_${RUN_ID}"
DEST_DB="vahanvati_syn_dest_${RUN_ID}"
TEST_DIR="/tmp/vahanvati_e2e_${RUN_ID}"

mkdir -p "$TEST_DIR/keys" "$TEST_DIR/backups"
chmod 700 "$TEST_DIR" "$TEST_DIR/keys" "$TEST_DIR/backups"

cleanup() {
  dropdb --if-exists "$SRC_DB" 2>/dev/null || true
  dropdb --if-exists "$DEST_DB" 2>/dev/null || true
  rm -rf "$TEST_DIR"
}
trap cleanup EXIT INT TERM

echo "=========================================================="
echo "STEP 1: CREATING SYNTHETIC SOURCE DATABASE WITH RICH DATA"
echo "=========================================================="
createdb "$SRC_DB"

psql -d "$SRC_DB" -v ON_ERROR_STOP=1 << 'EOSQL'
CREATE TYPE "PaymentMode" AS ENUM ('CASH', 'UPI', 'CARD', 'OTHER');
CREATE TYPE "SaleStatus" AS ENUM ('COMPLETED', 'CANCELLED');
CREATE TYPE "PaymentStatus" AS ENUM ('PAID', 'PARTIAL', 'UNPAID');

CREATE TABLE customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL
);

CREATE TABLE sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_number VARCHAR(50) NOT NULL UNIQUE,
  customer_id UUID REFERENCES customers(id),
  final_total_amount NUMERIC(10,2) NOT NULL,
  paid_amount NUMERIC(10,2) NOT NULL,
  change_returned NUMERIC(10,2) NOT NULL DEFAULT 0,
  sale_status "SaleStatus" NOT NULL DEFAULT 'COMPLETED',
  payment_status "PaymentStatus" NOT NULL DEFAULT 'PAID',
  due_date DATE,
  cancellation_reason VARCHAR(255)
);

CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID REFERENCES sales(id),
  payment_mode "PaymentMode" NOT NULL,
  amount NUMERIC(10,2) NOT NULL,
  receipt_number VARCHAR(50) UNIQUE
);

CREATE TABLE products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL,
  unit_symbol VARCHAR(10) NOT NULL
);

CREATE TABLE stocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID REFERENCES products(id),
  current_balance NUMERIC(10,3) NOT NULL
);

CREATE TABLE sales_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  return_number VARCHAR(50) NOT NULL UNIQUE,
  original_sale_id UUID REFERENCES sales(id),
  total_return_amount NUMERIC(10,2) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'COMPLETED'
);

-- Seed Synthetic Data:
INSERT INTO customers (id, name) VALUES ('00000000-0000-0000-0000-000000000001', 'Walk-in Customer');
INSERT INTO sales (id, bill_number, customer_id, final_total_amount, paid_amount, change_returned, sale_status, payment_status)
VALUES ('00000000-0000-0000-0000-000000000010', 'SYN-20261123-0001', '00000000-0000-0000-0000-000000000001', 500.00, 500.00, 0.00, 'COMPLETED', 'PAID');
INSERT INTO payments (sale_id, payment_mode, amount) VALUES ('00000000-0000-0000-0000-000000000010', 'CASH', 500.00);

-- ₹230 UPI Tender with ₹100 Cash Change Returned
INSERT INTO sales (id, bill_number, customer_id, final_total_amount, paid_amount, change_returned, sale_status, payment_status)
VALUES ('00000000-0000-0000-0000-000000000020', 'SYN-20261123-0002', '00000000-0000-0000-0000-000000000001', 130.00, 230.00, 100.00, 'COMPLETED', 'PAID');
INSERT INTO payments (sale_id, payment_mode, amount) VALUES ('00000000-0000-0000-0000-000000000020', 'UPI', 230.00);

-- Credit Sale - 100% UNPAID
INSERT INTO customers (id, name) VALUES ('00000000-0000-0000-0000-000000000002', 'Credit Customer Alpha');
INSERT INTO sales (id, bill_number, customer_id, final_total_amount, paid_amount, change_returned, sale_status, payment_status, due_date)
VALUES ('00000000-0000-0000-0000-000000000030', 'SYN-20261123-0003', '00000000-0000-0000-0000-000000000002', 1200.00, 0.00, 0.00, 'COMPLETED', 'UNPAID', CURRENT_DATE + 15);

-- Credit Sale - PARTIALLY PAID with subsequent collection
INSERT INTO sales (id, bill_number, customer_id, final_total_amount, paid_amount, change_returned, sale_status, payment_status, due_date)
VALUES ('00000000-0000-0000-0000-000000000040', 'SYN-20261123-0004', '00000000-0000-0000-0000-000000000002', 2000.00, 1500.00, 0.00, 'COMPLETED', 'PARTIAL', CURRENT_DATE + 30);
INSERT INTO payments (sale_id, payment_mode, amount) VALUES ('00000000-0000-0000-0000-000000000040', 'CASH', 500.00);
INSERT INTO payments (sale_id, payment_mode, amount, receipt_number) VALUES ('00000000-0000-0000-0000-000000000040', 'UPI', 1000.00, 'REC-20261123-0001');

-- Cancelled Invoice
INSERT INTO sales (id, bill_number, customer_id, final_total_amount, paid_amount, change_returned, sale_status, payment_status, cancellation_reason)
VALUES ('00000000-0000-0000-0000-000000000050', 'SYN-20261123-0005', '00000000-0000-0000-0000-000000000001', 350.00, 350.00, 0.00, 'CANCELLED', 'PAID', 'Cancelled at counter');
INSERT INTO payments (sale_id, payment_mode, amount) VALUES ('00000000-0000-0000-0000-000000000050', 'CASH', 350.00);

-- Sales Return
INSERT INTO sales_returns (return_number, original_sale_id, total_return_amount)
VALUES ('RET-20261123-0001', '00000000-0000-0000-0000-000000000050', 350.00);

-- Stocks & Products
INSERT INTO products (id, name, unit_symbol) VALUES ('00000000-0000-0000-0000-000000000100', 'Bhavnagari Gathiya', 'kg');
INSERT INTO stocks (product_id, current_balance) VALUES ('00000000-0000-0000-0000-000000000100', 45200.000);
EOSQL

echo "Source database created and populated."

echo "=========================================================="
echo "STEP 2: AUTHENTICATED ENCRYPT-THEN-MAC BACKUP PIPELINE"
echo "=========================================================="
OLD_UMASK=$(umask)
umask 077
ENC_KEY_FILE="$TEST_DIR/keys/backup_${RUN_ID}.enc.key"
MAC_KEY_FILE="$TEST_DIR/keys/backup_${RUN_ID}.mac.key"

openssl rand -base64 32 > "$ENC_KEY_FILE"
openssl rand -hex 32 > "$MAC_KEY_FILE"
chmod 600 "$ENC_KEY_FILE" "$MAC_KEY_FILE"
umask "$OLD_UMASK"

BACKUP_TMP="$TEST_DIR/backups/syn_${RUN_ID}.dump.enc.tmp"
BACKUP_FINAL="$TEST_DIR/backups/syn_${RUN_ID}.dump.enc"
HMAC_FILE="${BACKUP_FINAL}.hmac"

set +e
pg_dump -d "$SRC_DB" --format=custom | \
  openssl enc -aes-256-cbc -salt -pbkdf2 -iter 100000 \
    -pass "file:$ENC_KEY_FILE" \
    -out "$BACKUP_TMP"
PIPE_STATUS=("${PIPESTATUS[@]}")
set -e

PG_STATUS=${PIPE_STATUS[0]}
ENC_STATUS=${PIPE_STATUS[1]}

if [ "$PG_STATUS" -ne 0 ] || [ "$ENC_STATUS" -ne 0 ]; then
  echo "FATAL: Backup failed: pg_dump=$PG_STATUS, enc=$ENC_STATUS"
  exit 1
fi

mv -n "$BACKUP_TMP" "$BACKUP_FINAL"

# Compute HMAC-SHA256 (MAC over Ciphertext):
MAC_KEY_VAL=$(cat "$MAC_KEY_FILE")
openssl dgst -sha256 -mac HMAC -macopt "hexkey:$MAC_KEY_VAL" -r "$BACKUP_FINAL" | awk '{print $1}' > "$HMAC_FILE"

echo "Backup created successfully with Authenticated Encrypt-then-MAC."
echo "Ciphertext: $BACKUP_FINAL"
echo "HMAC-SHA256: $(cat "$HMAC_FILE")"

echo "=========================================================="
echo "STEP 3: TESTING SECURITY & TAMPERING DETECTION"
echo "=========================================================="
# A. Wrong MAC Key
WRONG_MAC_KEY=$(openssl rand -hex 32)
CALC_WRONG_MAC=$(openssl dgst -sha256 -mac HMAC -macopt "hexkey:$WRONG_MAC_KEY" -r "$BACKUP_FINAL" | awk '{print $1}')
STORED_MAC=$(cat "$HMAC_FILE")

if [ "$CALC_WRONG_MAC" = "$STORED_MAC" ]; then
  echo "SECURITY FAILURE: Wrong MAC key matched!"
  exit 1
else
  echo "SECURITY TEST 1 PASSED: Wrong MAC key correctly rejected."
fi

# B. Tampered Ciphertext Detection (Flip 1 byte)
TAMPERED_BACKUP="$TEST_DIR/backups/tampered.dump.enc"
cp "$BACKUP_FINAL" "$TAMPERED_BACKUP"
node -e "
const fs = require('fs');
const buf = fs.readFileSync('$TAMPERED_BACKUP');
buf[50] ^= 0xFF;
fs.writeFileSync('$TAMPERED_BACKUP', buf);
"

CALC_TAMPERED_MAC=$(openssl dgst -sha256 -mac HMAC -macopt "hexkey:$MAC_KEY_VAL" -r "$TAMPERED_BACKUP" | awk '{print $1}')
if [ "$CALC_TAMPERED_MAC" = "$STORED_MAC" ]; then
  echo "SECURITY FAILURE: Tampered ciphertext matched HMAC!"
  exit 1
else
  echo "SECURITY TEST 2 PASSED: 1-byte tampered ciphertext failed HMAC authentication before decryption."
fi

# C. Truncated Archive Detection
TRUNC_BACKUP="$TEST_DIR/backups/trunc.dump.enc"
head -c 100 "$BACKUP_FINAL" > "$TRUNC_BACKUP"
CALC_TRUNC_MAC=$(openssl dgst -sha256 -mac HMAC -macopt "hexkey:$MAC_KEY_VAL" -r "$TRUNC_BACKUP" | awk '{print $1}')
if [ "$CALC_TRUNC_MAC" = "$STORED_MAC" ]; then
  echo "SECURITY FAILURE: Truncated file matched HMAC!"
  exit 1
else
  echo "SECURITY TEST 3 PASSED: Truncated archive failed HMAC authentication."
fi

echo "=========================================================="
echo "STEP 4: OFF-VPS MAC-THEN-DECRYPT RESTORE INTO ISOLATED DB"
echo "=========================================================="
RECEIVED_MAC=$(cat "$HMAC_FILE")
EXPECTED_MAC=$(openssl dgst -sha256 -mac HMAC -macopt "hexkey:$MAC_KEY_VAL" -r "$BACKUP_FINAL" | awk '{print $1}')

if [ "$RECEIVED_MAC" != "$EXPECTED_MAC" ]; then
  echo "AUTHENTICATION ERROR: Ciphertext HMAC does not match! Aborting restore."
  exit 1
fi
echo "Ciphertext HMAC authenticity verified."

createdb "$DEST_DB"

set +e
openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 \
  -pass "file:$ENC_KEY_FILE" \
  -in "$BACKUP_FINAL" | \
  pg_restore -d "$DEST_DB" --no-owner --no-privileges
RESTORE_PIPE=("${PIPESTATUS[@]}")
set -e

DEC_STATUS=${RESTORE_PIPE[0]}
RESTORE_STATUS=${RESTORE_PIPE[1]}

if [ "$DEC_STATUS" -ne 0 ] || [ "$RESTORE_STATUS" -ne 0 ]; then
  echo "FATAL: Restore pipeline failed: Decrypt=$DEC_STATUS, pg_restore=$RESTORE_STATUS"
  exit 1
fi
echo "Restore completed successfully into $DEST_DB."

echo "=========================================================="
echo "STEP 5: DEEP FINANCIAL & DATA RECONCILIATION AUDIT"
echo "=========================================================="
psql -d "$DEST_DB" -v ON_ERROR_STOP=1 << 'EOSQL'
-- 1. Gross Tender Equality (paid_amount == sum(payments.amount))
DO $$
DECLARE
  v_discrepancy_count INT;
BEGIN
  SELECT COUNT(*) INTO v_discrepancy_count
  FROM (
    SELECT s.id
    FROM sales s
    LEFT JOIN payments p ON s.id = p.sale_id
    GROUP BY s.id, s.paid_amount
    HAVING s.paid_amount <> COALESCE(SUM(p.amount), 0)
  ) t;
  
  IF v_discrepancy_count > 0 THEN
    RAISE EXCEPTION 'RECONCILIATION FAILED: Equation 1 (Gross Tender) had % discrepancy rows!', v_discrepancy_count;
  ELSE
    RAISE NOTICE 'RECONCILIATION PASS: Equation 1 (Gross Tender) exact match on all sales.';
  END IF;
END $$;

-- 2. Net Retained Revenue on Completed Invoices
DO $$
DECLARE
  v_net_discrepancy_count INT;
BEGIN
  SELECT COUNT(*) INTO v_net_discrepancy_count
  FROM sales s
  WHERE s.sale_status = 'COMPLETED' 
    AND (s.paid_amount - s.change_returned) <> (s.final_total_amount - (CASE WHEN s.payment_status IN ('UNPAID', 'PARTIAL') THEN (s.final_total_amount - s.paid_amount) ELSE 0 END));
    
  IF v_net_discrepancy_count > 0 THEN
    RAISE EXCEPTION 'RECONCILIATION FAILED: Equation 2 (Net Retained) had % discrepancy rows!', v_net_discrepancy_count;
  ELSE
    RAISE NOTICE 'RECONCILIATION PASS: Equation 2 (Net Retained Revenue) exact match across all invoices.';
  END IF;
END $$;

-- 3. SPECIFIC VERIFICATION OF THE ₹230 UPI / ₹100 CASH CHANGE INVOICE
DO $$
DECLARE
  v_bill RECORD;
BEGIN
  SELECT * INTO v_bill FROM sales WHERE bill_number = 'SYN-20261123-0002';
  IF v_bill.final_total_amount <> 130.00 OR v_bill.paid_amount <> 230.00 OR v_bill.change_returned <> 100.00 THEN
    RAISE EXCEPTION 'SYN-20261123-0002 verification failed!';
  END IF;
  RAISE NOTICE 'RECONCILIATION PASS: Invoice SYN-20261123-0002 (₹230 UPI / ₹100 change) verified perfectly.';
END $$;

-- 4. CREDIT SALE & OUTSTANDING VERIFICATION
DO $$
DECLARE
  v_unpaid_outstanding NUMERIC;
  v_partial_outstanding NUMERIC;
BEGIN
  SELECT (final_total_amount - paid_amount) INTO v_unpaid_outstanding FROM sales WHERE bill_number = 'SYN-20261123-0003';
  IF v_unpaid_outstanding <> 1200.00 THEN
    RAISE EXCEPTION 'Unpaid outstanding calculation incorrect: %', v_unpaid_outstanding;
  END IF;

  SELECT (final_total_amount - paid_amount) INTO v_partial_outstanding FROM sales WHERE bill_number = 'SYN-20261123-0004';
  IF v_partial_outstanding <> 500.00 THEN
    RAISE EXCEPTION 'Partial outstanding calculation incorrect: %', v_partial_outstanding;
  END IF;
  
  RAISE NOTICE 'RECONCILIATION PASS: Customer Outstanding calculations exact.';
END $$;

-- 5. CANCELLATION & REFUND VERIFICATION
DO $$
DECLARE
  v_cancelled_count INT;
  v_returns_count INT;
BEGIN
  SELECT COUNT(*) INTO v_cancelled_count FROM sales WHERE sale_status = 'CANCELLED';
  SELECT COUNT(*) INTO v_returns_count FROM sales_returns WHERE status = 'COMPLETED';
  
  IF v_cancelled_count <> 1 OR v_returns_count <> 1 THEN
    RAISE EXCEPTION 'Cancellation/Returns count mismatch!';
  END IF;
  RAISE NOTICE 'RECONCILIATION PASS: Cancellations and Returns verified.';
END $$;
EOSQL

echo "=========================================================="
echo "ALL END-TO-END VALIDATION TESTS PASSED WITH 100% SUCCESS!"
echo "=========================================================="
