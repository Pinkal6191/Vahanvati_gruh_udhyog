-- Migration: 20261117000000_add_production_revision_and_idempotency
-- Description: Add idempotency_key and payload_hash to sales; add revision tracking and effective quantities to production_entries; create production_revisions table.

-- 1. Sales Idempotency
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "idempotency_key" VARCHAR(100);
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "payload_hash" VARCHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS "sales_idempotency_key_key" ON "sales"("idempotency_key");

-- 2. Production Entries Effective Tracking
ALTER TABLE "production_entries" ADD COLUMN IF NOT EXISTS "effective_quantity_produced" DECIMAL(10,3);
ALTER TABLE "production_entries" ADD COLUMN IF NOT EXISTS "effective_base_weight" DECIMAL(10,3);
ALTER TABLE "production_entries" ADD COLUMN IF NOT EXISTS "is_revised" BOOLEAN NOT NULL DEFAULT false;

-- Backfill existing production entries with effective quantities
UPDATE "production_entries"
SET "effective_quantity_produced" = "quantity_produced",
    "effective_base_weight" = "base_weight_added"
WHERE "effective_quantity_produced" IS NULL;

-- 3. Production Revisions Audit Table
CREATE TABLE IF NOT EXISTS "production_revisions" (
    "id" UUID NOT NULL,
    "production_entry_id" UUID NOT NULL,
    "revision_number" INTEGER NOT NULL,
    "previous_quantity" DECIMAL(10,3) NOT NULL,
    "revised_quantity" DECIMAL(10,3) NOT NULL,
    "quantity_delta" DECIMAL(10,3) NOT NULL,
    "previous_base_weight" DECIMAL(10,3) NOT NULL,
    "revised_base_weight" DECIMAL(10,3) NOT NULL,
    "base_weight_delta" DECIMAL(10,3) NOT NULL,
    "reason" VARCHAR(255) NOT NULL,
    "revised_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "production_revisions_pkey" PRIMARY KEY ("id")
);

-- Indexes for Production Revisions
CREATE INDEX IF NOT EXISTS "production_revisions_production_entry_id_revision_number_idx" ON "production_revisions"("production_entry_id", "revision_number");
CREATE INDEX IF NOT EXISTS "production_revisions_created_at_idx" ON "production_revisions"("created_at");

-- Foreign Keys with ON DELETE RESTRICT
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'production_revisions_production_entry_id_fkey'
    ) THEN
        ALTER TABLE "production_revisions" 
        ADD CONSTRAINT "production_revisions_production_entry_id_fkey" 
        FOREIGN KEY ("production_entry_id") REFERENCES "production_entries"("id") 
        ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'production_revisions_revised_by_fkey'
    ) THEN
        ALTER TABLE "production_revisions" 
        ADD CONSTRAINT "production_revisions_revised_by_fkey" 
        FOREIGN KEY ("revised_by") REFERENCES "users"("id") 
        ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

-- 4. Idempotency Reservations Table & Race Protection
DO $$ BEGIN
    CREATE TYPE "IdempotencyStatus" AS ENUM ('PROCESSING', 'COMPLETED', 'DISCARDED');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS "idempotency_reservations" (
    "idempotency_key" VARCHAR(100) NOT NULL PRIMARY KEY,
    "payload_hash" VARCHAR(64) NOT NULL,
    "status" "IdempotencyStatus" NOT NULL DEFAULT 'PROCESSING',
    "sale_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "idempotency_reservations_status_idx" ON "idempotency_reservations"("status");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'idempotency_reservations_sale_id_fkey'
    ) THEN
        ALTER TABLE "idempotency_reservations" 
        ADD CONSTRAINT "idempotency_reservations_sale_id_fkey" 
        FOREIGN KEY ("sale_id") REFERENCES "sales"("id") 
        ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

-- 5. Safe Cancellation Guard Trigger for Production Entries (Fail-Closed Legacy Protection)
CREATE OR REPLACE FUNCTION trg_guard_cancellation_of_revised_entries()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.status = 'CANCELLED' AND OLD.status = 'COMPLETED' AND OLD.is_revised = true THEN
    -- Check if modern code has set the session flag confirming effective quantity reversal:
    IF current_setting('app.effective_cancellation_verified', true) IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'BLOCKED_UNSAFE_LEGACY_CANCELLATION: Production entry % is revised (effective base weight: % KG, original: % KG). Raw legacy code will over-deduct inventory. Cancellation must be executed via compatible release with effective quantity verification.',
        OLD.production_number, OLD.effective_base_weight, OLD.base_weight_added;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_guard_cancellation_on_production_entries ON production_entries;
CREATE TRIGGER trg_guard_cancellation_on_production_entries
BEFORE UPDATE ON production_entries
FOR EACH ROW
EXECUTE FUNCTION trg_guard_cancellation_of_revised_entries();
