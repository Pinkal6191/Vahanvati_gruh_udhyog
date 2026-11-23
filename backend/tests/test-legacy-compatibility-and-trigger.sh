#!/usr/bin/env bash
set -euo pipefail

DB_NAME="vahanvati_prod_verified_live_20261123"

echo "=========================================================="
echo "TESTING LEGACY 77ef77b COMPATIBILITY AGAINST MIGRATED DATABASE"
echo "Database: $DB_NAME"
echo "=========================================================="

psql -d "$DB_NAME" -v ON_ERROR_STOP=1 << 'EOSQL'
DO $$
DECLARE
  v_customer_id UUID;
  v_user_id UUID;
  v_product_id UUID;
  v_unit_id UUID;
  v_sale_id UUID;
  v_legacy_prod_id UUID;
  v_revised_prod_id UUID;
  v_trigger_blocked BOOLEAN := false;
BEGIN
  -- Fetch existing master data:
  SELECT id INTO v_customer_id FROM customers LIMIT 1;
  SELECT id INTO v_user_id FROM users LIMIT 1;
  SELECT id INTO v_product_id FROM products LIMIT 1;
  SELECT id INTO v_unit_id FROM units LIMIT 1;

  RAISE NOTICE 'Using Customer: %, User: %, Product: %', v_customer_id, v_user_id, v_product_id;

  -- 1. TEST LEGACY SALE CREATION (Only legacy columns, no due_date, no idempotency_key, no payload_hash)
  INSERT INTO sales (
    id, bill_number, customer_id, customer_name_snapshot, customer_type_snapshot,
    total_items_count, subtotal_amount, discount_amount, tax_amount,
    final_total_amount, paid_amount, change_returned, payment_status,
    sale_status, created_by, updated_at, sale_type
  ) VALUES (
    gen_random_uuid(), 'TEST-LEGACY-001', v_customer_id, 'Walk-in Customer', 'INDIAN',
    1, 250.00, 0.00, 0.00,
    250.00, 250.00, 0.00, 'PAID',
    'COMPLETED', v_user_id, CURRENT_TIMESTAMP, 'RETAIL'
  ) RETURNING id INTO v_sale_id;

  RAISE NOTICE 'TEST 1 PASS: Legacy sale created successfully (id: %)', v_sale_id;

  -- 2. TEST LEGACY PAYMENT CREATION (No receipt_number, no idempotency_key)
  INSERT INTO payments (
    id, sale_id, payment_mode, amount
  ) VALUES (
    gen_random_uuid(), v_sale_id, 'CASH', 250.00
  );

  RAISE NOTICE 'TEST 2 PASS: Legacy payment created successfully.';

  -- 3. TEST LEGACY SALE CANCELLATION
  UPDATE sales SET sale_status = 'CANCELLED' WHERE id = v_sale_id;
  RAISE NOTICE 'TEST 3 PASS: Legacy sale cancellation succeeded.';

  -- 4. TEST LEGACY PRODUCTION ENTRY (No effective_quantity, is_revised defaults to false)
  INSERT INTO production_entries (
    id, production_number, product_id, quantity_produced, unit_id,
    base_weight_added, production_date, status, created_by
  ) VALUES (
    gen_random_uuid(), 'PRD-LEGACY-001', v_product_id, 10.000, v_unit_id,
    10.000, CURRENT_DATE, 'COMPLETED', v_user_id
  ) RETURNING id INTO v_legacy_prod_id;

  RAISE NOTICE 'TEST 4 PASS: Legacy production entry created (is_revised = false).';

  -- 5. TEST LEGACY CANCELLATION OF UNREVISED PRODUCTION ENTRY
  UPDATE production_entries SET status = 'CANCELLED' WHERE id = v_legacy_prod_id;
  RAISE NOTICE 'TEST 5 PASS: Legacy cancellation of unrevised production entry succeeded.';

  -- 6. TEST TRIGGER PROTECTION: REVISED PRODUCTION ENTRY
  INSERT INTO production_entries (
    id, production_number, product_id, quantity_produced, unit_id,
    base_weight_added, effective_quantity_produced, effective_base_weight,
    is_revised, production_date, status, created_by
  ) VALUES (
    gen_random_uuid(), 'PRD-REVISED-001', v_product_id, 10.000, v_unit_id,
    10.000, 15.000, 15.000,
    true, CURRENT_DATE, 'COMPLETED', v_user_id
  ) RETURNING id INTO v_revised_prod_id;

  -- Attempt cancellation WITHOUT setting app.effective_cancellation_verified
  BEGIN
    UPDATE production_entries SET status = 'CANCELLED' WHERE id = v_revised_prod_id;
  EXCEPTION WHEN OTHERS THEN
    v_trigger_blocked := true;
    RAISE NOTICE 'TEST 6 PASS: Trigger trg_guard_cancellation_of_revised_entries correctly blocked legacy cancellation: %', SQLERRM;
  END;

  IF NOT v_trigger_blocked THEN
    RAISE EXCEPTION 'TEST 6 FAILED: Trigger failed to block unsafe cancellation of revised entry!';
  END IF;

  -- 7. TEST SAFE CANCELLATION WITH SESSION FLAG (DATA-PRESERVING RECOVERY PATH)
  PERFORM set_config('app.effective_cancellation_verified', 'true', true);
  UPDATE production_entries SET status = 'CANCELLED' WHERE id = v_revised_prod_id;
  RAISE NOTICE 'TEST 7 PASS: Safe cancellation with verified session flag succeeded.';

  -- 8. TEST LEGACY SALES RETURN (Using legacy columns)
  INSERT INTO sales_returns (
    id, return_number, original_sale_id, customer_id, sale_type_snapshot,
    total_return_amount, refund_payment_mode, status, reason, created_by,
    created_at, updated_at
  ) VALUES (
    gen_random_uuid(), 'SR-LEGACY-TEST-001', v_sale_id, v_customer_id, 'RETAIL',
    50.00, 'CASH', 'COMPLETED', 'Legacy return test', v_user_id,
    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  );
  RAISE NOTICE 'TEST 8 PASS: Legacy sales return created successfully.';

  -- Cleanup test records:
  DELETE FROM sales_returns WHERE return_number = 'SR-LEGACY-TEST-001';
  DELETE FROM payments WHERE sale_id = v_sale_id;
  DELETE FROM sales WHERE id = v_sale_id;
  DELETE FROM production_entries WHERE id IN (v_legacy_prod_id, v_revised_prod_id);

  RAISE NOTICE 'ALL 8 LEGACY COMPATIBILITY TESTS PASSED 100%%';
END $$;
EOSQL
