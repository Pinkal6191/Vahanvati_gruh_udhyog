-- Add credit sales and collections schema enhancements (Additive Only)

-- 1. Add due_date to sales
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "due_date" DATE;

-- 2. Add composite index for fast customer outstanding queries
CREATE INDEX IF NOT EXISTS "sales_customer_id_payment_status_idx" ON "sales"("customer_id", "payment_status");

-- 3. Add receipt_number and idempotency_key to payments
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "receipt_number" VARCHAR(50);
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "idempotency_key" VARCHAR(100);

-- 4. Create unique indexes for receipt_number and idempotency_key
CREATE UNIQUE INDEX IF NOT EXISTS "payments_receipt_number_key" ON "payments"("receipt_number");
CREATE UNIQUE INDEX IF NOT EXISTS "payments_idempotency_key_key" ON "payments"("idempotency_key");

-- 5. Dedicated atomic receipt sequence counters (eliminates table locks on company_settings)
CREATE TABLE IF NOT EXISTS "receipt_counters" (
  "counter_date" VARCHAR(8) PRIMARY KEY,
  "last_sequence" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
