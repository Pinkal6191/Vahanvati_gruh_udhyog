#!/bin/bash
set -e

TEST_DIR="/tmp/vahanvati_backup_reliability_test"
rm -rf "$TEST_DIR"
mkdir -p "$TEST_DIR"
chmod 700 "$TEST_DIR"

echo "=== 1. Secure Key Generation ==="
openssl rand -hex 32 > "$TEST_DIR/backup.key"
chmod 600 "$TEST_DIR/backup.key"
echo "Keyfile generated with 0600 permissions."

echo "=== 2. Low-Resource Dump ==="
nice -n 19 pg_dump -U pinkalkachhia -h localhost -d vahanvati_db -Fc --no-owner --no-privileges -f "$TEST_DIR/vahanvati.dump"
ls -lh "$TEST_DIR/vahanvati.dump"

echo "=== 3. SHA-256 Checksum Generation ==="
ORIG_HASH=$(shasum -a 256 "$TEST_DIR/vahanvati.dump" | awk '{print $1}')
echo "$ORIG_HASH" > "$TEST_DIR/vahanvati.dump.sha256"
echo "Original SHA256: $ORIG_HASH"

echo "=== 4. AES-256-CBC Encryption with Keyfile ==="
openssl enc -aes-256-cbc -salt -pbkdf2 -pass file:"$TEST_DIR/backup.key" -in "$TEST_DIR/vahanvati.dump" -out "$TEST_DIR/vahanvati.dump.enc"
# Securely remove plaintext dump from source
rm -f "$TEST_DIR/vahanvati.dump"
echo "Plaintext dump removed."

echo "=== 5. Decryption & Integrity Verification on Target ==="
openssl enc -d -aes-256-cbc -pbkdf2 -pass file:"$TEST_DIR/backup.key" -in "$TEST_DIR/vahanvati.dump.enc" -out "$TEST_DIR/restored.dump"
NEW_HASH=$(shasum -a 256 "$TEST_DIR/restored.dump" | awk '{print $1}')
echo "Restored SHA256: $NEW_HASH"

if [ "$ORIG_HASH" != "$NEW_HASH" ]; then
  echo "Checksum mismatch!"
  exit 1
fi
echo "SHA-256 checksum 100% matched!"

echo "=== 6. Isolated pg_restore Execution ==="
dropdb -U pinkalkachhia -h localhost --if-exists vahanvati_restore_proof
createdb -U pinkalkachhia -h localhost vahanvati_restore_proof
pg_restore -U pinkalkachhia -h localhost -d vahanvati_restore_proof "$TEST_DIR/restored.dump"
echo "pg_restore exit code: 0"

echo "=== 7. Reconciliation on Restored Snapshot ==="
psql -U pinkalkachhia -h localhost -d vahanvati_restore_proof -c "
SELECT 'sales' AS table_name, count(*) AS row_count FROM sales
UNION ALL
SELECT 'payments', count(*) FROM payments
UNION ALL
SELECT 'stocks', count(*) FROM stocks;
"

dropdb -U pinkalkachhia -h localhost vahanvati_restore_proof
rm -rf "$TEST_DIR"
echo "=== Test Completed Successfully ==="
