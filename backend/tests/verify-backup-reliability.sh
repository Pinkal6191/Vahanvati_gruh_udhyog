#!/bin/bash
set -e
umask 077

TEST_DIR="/tmp/vahanvati_backup_reliability_test"
PERM_BACKUP_DIR="backups_preflight_verified"
rm -rf "$TEST_DIR"
mkdir -p "$TEST_DIR" "$PERM_BACKUP_DIR"
chmod 700 "$TEST_DIR" "$PERM_BACKUP_DIR"

echo "=== 1. Secure Key Generation (umask 077) ==="
openssl rand -hex 32 > "$TEST_DIR/backup.key"
chmod 600 "$TEST_DIR/backup.key"
echo "Keyfile generated with 0600 permissions."

echo "=== 2. Low-Resource Plaintext Dump (Strict Restrictive Permissions) ==="
nice -n 19 pg_dump -U pinkalkachhia -h localhost -d vahanvati_db -Fc --no-owner --no-privileges -f "$TEST_DIR/vahanvati.dump"
# Verify permissions: must be -rw------- (0600)
PERMS=$(ls -l "$TEST_DIR/vahanvati.dump" | awk '{print $1}')
echo "Dump file permissions verified: $PERMS"
if [[ "$PERMS" != "-rw-------"* ]]; then
  echo "ERROR: Unsafe dump permissions: $PERMS"
  exit 1
fi

echo "=== 3. Baseline Audit on Live Database ==="
psql -U pinkalkachhia -h localhost -d vahanvati_db -c "
SELECT 
  'LIVE_BASELINE' AS source,
  COUNT(*) AS sales_count,
  COALESCE(SUM(final_total_amount), 0) AS total_billed,
  COALESCE(SUM(paid_amount), 0) AS total_collected,
  COALESCE(SUM(final_total_amount - paid_amount), 0) AS total_outstanding
FROM sales;
"

echo "=== 4. SHA-256 Checksum Generation ==="
ORIG_HASH=$(shasum -a 256 "$TEST_DIR/vahanvati.dump" | awk '{print $1}')
echo "$ORIG_HASH" > "$TEST_DIR/vahanvati.dump.sha256"
echo "Original SHA256: $ORIG_HASH"

echo "=== 5. AES-256-CBC Encryption with Keyfile ==="
openssl enc -aes-256-cbc -salt -pbkdf2 -pass file:"$TEST_DIR/backup.key" -in "$TEST_DIR/vahanvati.dump" -out "$TEST_DIR/vahanvati.dump.enc"
# Securely remove plaintext dump from source immediately
rm -f "$TEST_DIR/vahanvati.dump"
echo "Plaintext dump removed immediately. Only encrypted artifact remains."

echo "=== 6. Decryption & Integrity Verification on Target ==="
openssl enc -d -aes-256-cbc -pbkdf2 -pass file:"$TEST_DIR/backup.key" -in "$TEST_DIR/vahanvati.dump.enc" -out "$TEST_DIR/restored.dump"
NEW_HASH=$(shasum -a 256 "$TEST_DIR/restored.dump" | awk '{print $1}')
echo "Restored SHA256: $NEW_HASH"

if [ "$ORIG_HASH" != "$NEW_HASH" ]; then
  echo "Checksum mismatch!"
  exit 1
fi
echo "SHA-256 checksum 100% matched!"

echo "=== 7. Isolated pg_restore Execution ==="
dropdb -U pinkalkachhia -h localhost --if-exists vahanvati_restore_proof
createdb -U pinkalkachhia -h localhost vahanvati_restore_proof
pg_restore -U pinkalkachhia -h localhost -d vahanvati_restore_proof "$TEST_DIR/restored.dump"
echo "pg_restore exit code: 0"

echo "=== 8. Deep Reconciliation on Restored Snapshot ==="
psql -U pinkalkachhia -h localhost -d vahanvati_restore_proof -c "
SELECT 
  'RESTORED_SNAPSHOT' AS source,
  COUNT(*) AS sales_count,
  COALESCE(SUM(final_total_amount), 0) AS total_billed,
  COALESCE(SUM(paid_amount), 0) AS total_collected,
  COALESCE(SUM(final_total_amount - paid_amount), 0) AS total_outstanding
FROM sales;

SELECT 
  payment_mode,
  COUNT(*) AS payment_records,
  COALESCE(SUM(amount), 0) AS total_by_mode
FROM payments
GROUP BY payment_mode
ORDER BY payment_mode;

SELECT 
  COUNT(*) AS total_stock_rows,
  COALESCE(SUM(current_balance), 0) AS stock_balance_sum
FROM stocks;

SELECT 
  status,
  COUNT(*) AS production_batches,
  COALESCE(SUM(quantity_produced), 0) AS total_qty_produced
FROM production_entries
GROUP BY status;

SELECT COUNT(*) AS production_revisions_count FROM production_revisions;
SELECT COUNT(*) AS sales_returns_count, COALESCE(SUM(total_return_amount), 0) AS total_return_amount FROM sales_returns;
SELECT COUNT(*) AS audit_logs_count FROM audit_logs;
"

echo "=== 9. Preserving Encrypted Recoverable Backup ==="
cp "$TEST_DIR/vahanvati.dump.enc" "$PERM_BACKUP_DIR/vahanvati_preflight_verified.dump.enc"
cp "$TEST_DIR/vahanvati.dump.sha256" "$PERM_BACKUP_DIR/vahanvati_preflight_verified.dump.sha256"
cp "$TEST_DIR/backup.key" "$PERM_BACKUP_DIR/vahanvati_preflight_verified.key"
chmod 600 "$PERM_BACKUP_DIR"/*
echo "Encrypted backup preserved at: $PERM_BACKUP_DIR/vahanvati_preflight_verified.dump.enc"

dropdb -U pinkalkachhia -h localhost vahanvati_restore_proof
rm -rf "$TEST_DIR"
echo "=== Test Completed Successfully ==="
