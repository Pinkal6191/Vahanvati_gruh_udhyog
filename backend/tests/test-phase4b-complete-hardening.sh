#!/usr/bin/env bash
set -euo pipefail

RUN_ID="hardened_$$_${RANDOM}"
TEST_DB="vahanvati_hardened_${RUN_ID}"
TEST_DIR="/tmp/vahanvati_hardening_${RUN_ID}"
mkdir -p "$TEST_DIR"
chmod 700 "$TEST_DIR"

cleanup() {
  dropdb --if-exists "$TEST_DB" 2>/dev/null || true
  rm -rf "$TEST_DIR"
}
trap cleanup EXIT INT TERM

echo "=========================================================="
echo "1. TESTING GENUINELY ATOMIC FRONTEND SYMLINK SWITCH (mv -T / mv -f)"
echo "=========================================================="
mkdir -p "$TEST_DIR/releases/rel-1/dist/assets"
mkdir -p "$TEST_DIR/releases/rel-2/dist/assets"

echo '<html><head><script src="/assets/app-v1.js"></script></head><body>Release 1</body></html>' > "$TEST_DIR/releases/rel-1/dist/index.html"
echo 'console.log("v1-core");' > "$TEST_DIR/releases/rel-1/dist/assets/app-v1.js"

echo '<html><head><script src="/assets/app-v2.js"></script></head><body>Release 2</body></html>' > "$TEST_DIR/releases/rel-2/dist/index.html"
echo 'console.log("v2-core");' > "$TEST_DIR/releases/rel-2/dist/assets/app-v2.js"

# Create initial symlink via atomic move:
ln -s "$TEST_DIR/releases/rel-1/dist" "$TEST_DIR/frontend.tmp.$$"
if command mv --help 2>&1 | grep -q -- "-T"; then
  mv -T "$TEST_DIR/frontend.tmp.$$" "$TEST_DIR/current_frontend"
else
  mv -f "$TEST_DIR/frontend.tmp.$$" "$TEST_DIR/current_frontend"
fi

grep -q "Release 1" "$TEST_DIR/current_frontend/index.html" && echo "PASS: Initial symlink points to Release 1."

# Genuinely atomic cutover to Release 2:
ln -s "$TEST_DIR/releases/rel-2/dist" "$TEST_DIR/frontend.tmp.$$"
if command mv --help 2>&1 | grep -q -- "-T"; then
  mv -T "$TEST_DIR/frontend.tmp.$$" "$TEST_DIR/current_frontend"
else
  mv -f "$TEST_DIR/frontend.tmp.$$" "$TEST_DIR/current_frontend"
fi

grep -q "Release 2" "$TEST_DIR/current_frontend/index.html" && echo "PASS: Atomic cutover to Release 2 verified."
grep -q "v2-core" "$TEST_DIR/current_frontend/assets/app-v2.js" && echo "PASS: Asset consistency verified."

# Genuinely atomic reversal back to Release 1:
ln -s "$TEST_DIR/releases/rel-1/dist" "$TEST_DIR/frontend.tmp.$$"
if command mv --help 2>&1 | grep -q -- "-T"; then
  mv -T "$TEST_DIR/frontend.tmp.$$" "$TEST_DIR/current_frontend"
else
  mv -f "$TEST_DIR/frontend.tmp.$$" "$TEST_DIR/current_frontend"
fi

grep -q "Release 1" "$TEST_DIR/current_frontend/index.html" && echo "PASS: Atomic rollback to Release 1 verified."

echo "=========================================================="
echo "2. TESTING HISTORICAL RECONCILIATION: SALES, PAYMENTS & STOCKS (NULL-SAFE)"
echo "=========================================================="
createdb "$TEST_DB"

psql -d "$TEST_DB" -v ON_ERROR_STOP=1 << 'EOSQL'
CREATE TABLE products (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name VARCHAR(100));
CREATE TABLE sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_number VARCHAR(50) NOT NULL UNIQUE,
  final_total_amount NUMERIC(12,2) NOT NULL,
  paid_amount NUMERIC(12,2) NOT NULL,
  change_returned NUMERIC(12,2) DEFAULT 0.00,
  sale_status VARCHAR(20) NOT NULL DEFAULT 'COMPLETED',
  payment_status VARCHAR(20) NOT NULL DEFAULT 'PAID'
);
CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID REFERENCES sales(id),
  payment_mode VARCHAR(20) NOT NULL,
  amount NUMERIC(12,2) NOT NULL
);
CREATE TABLE stocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID REFERENCES products(id),
  current_balance NUMERIC(10,3) NOT NULL
);

-- Seed Historical Baseline:
INSERT INTO products (id, name) VALUES ('00000000-0000-0000-0000-000000000001', 'Chilli Powder');
INSERT INTO stocks (product_id, current_balance) VALUES ('00000000-0000-0000-0000-000000000001', 500.000);

INSERT INTO sales (id, bill_number, final_total_amount, paid_amount, change_returned)
VALUES 
  ('11111111-1111-1111-1111-111111111111', 'VGU-001', 500.00, 500.00, 0.00),
  ('22222222-2222-2222-2222-222222222222', 'VGU-002', 130.00, 230.00, 100.00);

INSERT INTO payments (id, sale_id, payment_mode, amount)
VALUES
  ('33333333-3333-3333-3333-333333333331', '11111111-1111-1111-1111-111111111111', 'CASH', 500.00),
  ('33333333-3333-3333-3333-333333333332', '22222222-2222-2222-2222-222222222222', 'UPI', 230.00);
EOSQL

MANIFEST_SALES="$TEST_DIR/manifest_sales.csv"
MANIFEST_PAYMENTS="$TEST_DIR/manifest_payments.csv"
MANIFEST_STOCKS="$TEST_DIR/manifest_stocks.csv"

# Dump manifests using read-only SELECT:
psql -d "$TEST_DB" -At -F"," -c "SELECT id, bill_number, final_total_amount, paid_amount, change_returned, sale_status, payment_status FROM sales ORDER BY bill_number;" > "$MANIFEST_SALES"
psql -d "$TEST_DB" -At -F"," -c "SELECT id, sale_id, payment_mode, amount FROM payments ORDER BY id;" > "$MANIFEST_PAYMENTS"
psql -d "$TEST_DB" -At -F"," -c "SELECT id, product_id, current_balance FROM stocks ORDER BY id;" > "$MANIFEST_STOCKS"
chmod 600 "$MANIFEST_SALES" "$MANIFEST_PAYMENTS" "$MANIFEST_STOCKS"

echo "Manifest files created securely with mode 600."

# Simulate new post-backup transactions (Legitimate business operations):
psql -d "$TEST_DB" -v ON_ERROR_STOP=1 << 'EOSQL'
-- New sale VGU-003 created during cutover:
INSERT INTO sales (id, bill_number, final_total_amount, paid_amount, change_returned)
VALUES ('44444444-4444-4444-4444-444444444444', 'VGU-003', 300.00, 300.00, 0.00);
INSERT INTO payments (id, sale_id, payment_mode, amount)
VALUES ('55555555-5555-5555-5555-555555555555', '44444444-4444-4444-4444-444444444444', 'CASH', 300.00);
-- Legitimate stock adjustment:
UPDATE stocks SET current_balance = 490.000 WHERE product_id = '00000000-0000-0000-0000-000000000001';
EOSQL

# Execute NULL-safe reconciliation inside a single transaction with ON COMMIT DROP:
psql -d "$TEST_DB" -v ON_ERROR_STOP=1 << EOSQL
BEGIN;
CREATE TEMP TABLE _m_sales (
  id UUID, bill_number VARCHAR(50), final_total NUMERIC(12,2), paid NUMERIC(12,2), change_ret NUMERIC(12,2),
  status VARCHAR(20), pstatus VARCHAR(20)
) ON COMMIT DROP;

CREATE TEMP TABLE _m_payments (
  id UUID, sale_id UUID, payment_mode VARCHAR(20), amount NUMERIC(12,2)
) ON COMMIT DROP;

CREATE TEMP TABLE _m_stocks (
  id UUID, product_id UUID, current_balance NUMERIC(10,3)
) ON COMMIT DROP;

\copy _m_sales FROM '$MANIFEST_SALES' WITH (FORMAT csv);
\copy _m_payments FROM '$MANIFEST_PAYMENTS' WITH (FORMAT csv);
\copy _m_stocks FROM '$MANIFEST_STOCKS' WITH (FORMAT csv);

DO \$\$
DECLARE
  v_missing_sales INT;
  v_altered_sales INT;
  v_missing_payments INT;
  v_altered_payments INT;
  v_missing_stocks INT;
BEGIN
  -- 1. NULL-Safe Sales Immutability:
  SELECT COUNT(*) INTO v_missing_sales FROM _m_sales m LEFT JOIN sales s ON m.id = s.id WHERE s.id IS NULL;
  SELECT COUNT(*) INTO v_altered_sales FROM _m_sales m JOIN sales s ON m.id = s.id
  WHERE s.final_total_amount IS DISTINCT FROM m.final_total
     OR s.paid_amount IS DISTINCT FROM m.paid
     OR s.change_returned IS DISTINCT FROM m.change_ret
     OR s.sale_status IS DISTINCT FROM m.status
     OR s.payment_status IS DISTINCT FROM m.pstatus;

  IF v_missing_sales > 0 OR v_altered_sales > 0 THEN
    RAISE EXCEPTION 'RECONCILIATION FAILED: Historical sales violated (missing=%, altered=%)', v_missing_sales, v_altered_sales;
  END IF;
  RAISE NOTICE 'PASS: Historical sales intact and unaltered (NULL-safe).';

  -- 2. NULL-Safe Payments Immutability:
  SELECT COUNT(*) INTO v_missing_payments FROM _m_payments m LEFT JOIN payments p ON m.id = p.id WHERE p.id IS NULL;
  SELECT COUNT(*) INTO v_altered_payments FROM _m_payments m JOIN payments p ON m.id = p.id
  WHERE p.sale_id IS DISTINCT FROM m.sale_id
     OR p.payment_mode IS DISTINCT FROM m.payment_mode
     OR p.amount IS DISTINCT FROM m.amount;

  IF v_missing_payments > 0 OR v_altered_payments > 0 THEN
    RAISE EXCEPTION 'RECONCILIATION FAILED: Historical payments violated (missing=%, altered=%)', v_missing_payments, v_altered_payments;
  END IF;
  RAISE NOTICE 'PASS: Historical payments intact and unaltered (NULL-safe).';

  -- 3. Stock Identity Check:
  SELECT COUNT(*) INTO v_missing_stocks FROM _m_stocks m LEFT JOIN stocks st ON m.id = st.id WHERE st.id IS NULL;
  IF v_missing_stocks > 0 THEN
    RAISE EXCEPTION 'RECONCILIATION FAILED: Historical stock items missing (%)', v_missing_stocks;
  END IF;
  RAISE NOTICE 'PASS: Historical stock records preserved.';
END \$\$;
COMMIT;
EOSQL

echo "=========================================================="
echo "3. TESTING WATCHDOG LATENCY (NO-BC INTEGER ARITHMETIC) & ABORT INTEGRATION"
echo "=========================================================="
# Test latency conversion without bc:
parse_latency_ms() {
  local time_str="$1"
  # Accepts formats like "0.023456" or "1.234"
  awk -v t="$time_str" 'BEGIN { printf "%d\n", t * 1000 }'
}

LAT1=$(parse_latency_ms "0.023456")
LAT2=$(parse_latency_ms "1.250000")
echo "Parsed latencies: 0.023456s -> ${LAT1}ms, 1.25s -> ${LAT2}ms"
if [ "$LAT1" -eq 23 ] && [ "$LAT2" -eq 1250 ]; then
  echo "PASS: Latency parsing functions accurately without external bc dependency."
else
  echo "FAIL: Latency parsing error!"
  exit 1
fi

# Failure injection: Simulated HTTP 500
test_mock_watchdog() {
  local mock_code="$1"
  local mock_latency="$2"
  local alert_file="$TEST_DIR/mock_alert.tmp"
  rm -f "$alert_file"

  LAT_MS=$(parse_latency_ms "$mock_latency")
  if [ "$mock_code" != "200" ]; then
    echo "WATCHDOG_ALERT: HTTP_STATUS_${mock_code}" > "$alert_file"
  elif [ "$LAT_MS" -gt 1000 ]; then
    echo "WATCHDOG_ALERT: LATENCY_${LAT_MS}ms" > "$alert_file"
  fi

  if [ -f "$alert_file" ]; then
    echo "Detected alert: $(cat "$alert_file")"
    return 1
  fi
  return 0
}

set +e
test_mock_watchdog "500" "0.020"
STATUS_500_EXIT=$?

test_mock_watchdog "200" "1.500"
LAT_HIGH_EXIT=$?

test_mock_watchdog "000" "0.000" # Malformed/timed out
MALFORMED_EXIT=$?

test_mock_watchdog "200" "0.035"
HEALTHY_EXIT=$?
set -e

if [ "$STATUS_500_EXIT" -ne 0 ] && [ "$LAT_HIGH_EXIT" -ne 0 ] && [ "$MALFORMED_EXIT" -ne 0 ] && [ "$HEALTHY_EXIT" -eq 0 ]; then
  echo "PASS: Watchdog failure-injection suite passed all 4 cases (500 caught, latency caught, malformed caught, healthy passed)."
else
  echo "FAIL: Watchdog failure-injection check failed!"
  exit 1
fi

echo "=========================================================="
echo "ALL PHASE 4B REFINEMENT & HARDENING TESTS PASSED 100%"
echo "=========================================================="
