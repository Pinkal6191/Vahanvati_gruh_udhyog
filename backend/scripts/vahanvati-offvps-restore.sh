#!/usr/bin/env bash
# ====================================================================
# Vahanvati Gruh Udhyog - Off-VPS Verification Restore Script (Phase 4A)
# Target: Local / Isolated Staging Environment
# ====================================================================
set -euo pipefail

if [ "$#" -lt 5 ]; then
  echo "Usage: $0 <BACKUP_ENC_FILE> <SHA256_FILE> <SIG_FILE> <TRUSTED_VERIFY_PUB_KEY> <ENC_KEY_FILE> [TARGET_DB]" >&2
  exit 1
fi

BACKUP_FILE="$1"
SHA_FILE="$2"
SIG_FILE="$3"
PUB_KEY_FILE="$4"
ENC_KEY_FILE="$5"
RESTORE_TIMESTAMP=$(date +%Y%m%d_%H%M%S)
RESTORE_DB="${6:-vahanvati_verify_${RESTORE_TIMESTAMP}_$$}"

if [ ! -f "$BACKUP_FILE" ] || [ ! -f "$SHA_FILE" ] || [ ! -f "$SIG_FILE" ] || [ ! -f "$PUB_KEY_FILE" ] || [ ! -f "$ENC_KEY_FILE" ]; then
  echo "FATAL: One or more input files do not exist!" >&2
  exit 1
fi

echo "=== 1. LARGE-FILE-SAFE CRYPTOGRAPHIC ED25519 SIGNATURE VERIFICATION ==="
# A. Verify the Ed25519 digital signature of the 64-byte SHA-256 digest:
set +e
openssl pkeyutl -verify -pubin -inkey "$PUB_KEY_FILE" -rawin -in "$SHA_FILE" -sigfile "$SIG_FILE"
SIG_VERIFY_EXIT=$?
set -e

if [ "$SIG_VERIFY_EXIT" -ne 0 ]; then
  echo "FATAL: Ed25519 digital signature verification failed! Signature is tampered or public key is untrusted." >&2
  exit 1
fi
echo "Signature Verified Successfully: 64-byte SHA-256 digest is cryptographically authentic."

# B. Verify the streaming SHA-256 digest of the ciphertext file:
CALC_SHA=$(sha256sum "$BACKUP_FILE" | awk '{print $1}')
EXPECTED_SHA=$(cat "$SHA_FILE" | awk '{print $1}' | tr -d ' \n\r')

if [ "$CALC_SHA" != "$EXPECTED_SHA" ]; then
  echo "FATAL: Ciphertext SHA-256 digest mismatch! (Calculated: $CALC_SHA, Expected: $EXPECTED_SHA). File is tampered or truncated." >&2
  exit 1
fi
echo "Ciphertext Integrity Verified: SHA-256 digest matches signed digest 100%."

echo "=== 2. ISOLATED TARGET DATABASE CREATION (ZERO OVERWRITE) ==="
if psql -lqt | cut -d \| -f 1 | grep -qw "$RESTORE_DB"; then
  echo "FATAL: Target restore database already exists: $RESTORE_DB. Overwriting existing databases is strictly forbidden!" >&2
  exit 1
fi

echo "Creating brand-new isolated test database: $RESTORE_DB"
createdb "$RESTORE_DB"

echo "=== 3. STREAMING DECRYPTION & PG_RESTORE ==="
set +e
openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 \
  -pass "file:$ENC_KEY_FILE" \
  -in "$BACKUP_FILE" | \
  pg_restore -d "$RESTORE_DB" --no-owner --no-privileges
RESTORE_PIPE=("${PIPESTATUS[@]}")
set -e

DEC_EXIT=${RESTORE_PIPE[0]}
PG_RESTORE_EXIT=${RESTORE_PIPE[1]}

if [ "$DEC_EXIT" -ne 0 ] || [ "$PG_RESTORE_EXIT" -ne 0 ]; then
  echo "FATAL: Restore pipeline failed: Decryption exit=$DEC_EXIT, pg_restore exit=$PG_RESTORE_EXIT" >&2
  exit 1
fi
echo "Database restored successfully into $RESTORE_DB."

echo "=== 4. EXECUTING STRICT MATHEMATICAL FINANCIAL RECONCILIATION (BLOCKING PASS/FAIL) ==="
psql -d "$RESTORE_DB" -v ON_ERROR_STOP=1 << 'EOSQL'
-- 1. EQUATION 1: Gross Tender Equality (paid_amount == sum(payments.amount))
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
    RAISE NOTICE 'RECONCILIATION PASS: Equation 1 (Gross Tender) exact match across all invoices.';
  END IF;
END $$;

-- 2. EQUATION 2: Net Retained Revenue on Completed Invoices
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

-- 3. Stock Balance Validity
DO $$
DECLARE
  v_invalid_stocks INT;
BEGIN
  SELECT COUNT(*) INTO v_invalid_stocks
  FROM stocks s
  WHERE s.current_balance < 0;

  IF v_invalid_stocks > 0 THEN
    RAISE EXCEPTION 'Stock reconciliation found % negative balances!', v_invalid_stocks;
  ELSE
    RAISE NOTICE 'RECONCILIATION PASS: Stock balances valid.';
  END IF;
END $$;
EOSQL

echo "=== 5. INFORMATIONAL AUDIT METRICS (NON-RECONCILING CAPTURE) ==="
echo "NOTE: Informational counts only. Cancellations, manual cash-drawer refunds, production revisions, and audit logs are observational counts and are NOT claimed as verified financial reconciliation checks."
psql -d "$RESTORE_DB" -c "
SELECT 'INFORMATIONAL: SALES SUMMARY' AS metric_type, sale_status, payment_status, COUNT(*), COALESCE(SUM(final_total_amount), 0) AS total_billed, COALESCE(SUM(paid_amount), 0) AS total_paid FROM sales GROUP BY sale_status, payment_status;
SELECT 'INFORMATIONAL: PAYMENTS BY MODE' AS metric_type, payment_mode, COUNT(*), COALESCE(SUM(amount), 0) AS total_collected FROM payments GROUP BY payment_mode;
SELECT 'INFORMATIONAL: STOCKS' AS metric_type, COUNT(*), COALESCE(SUM(current_balance), 0) AS total_balance FROM stocks;
DO \$\$
BEGIN
  IF to_regclass('sales_returns') IS NOT NULL THEN
    PERFORM 1;
  END IF;
END \$\$;
"
if psql -d "$RESTORE_DB" -tAc "SELECT 1 FROM information_schema.tables WHERE table_name='sales_returns'" | grep -q 1; then
  psql -d "$RESTORE_DB" -c "SELECT 'INFORMATIONAL: RETURNS' AS metric_type, status, COUNT(*), COALESCE(SUM(total_return_amount), 0) AS total_returned FROM sales_returns GROUP BY status;"
fi

echo "RESTORATION_VERIFICATION_COMPLETE_AND_SUCCESSFUL: Target DB = $RESTORE_DB"
