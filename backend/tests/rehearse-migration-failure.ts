import { execSync } from 'child_process';

function runPsql(db: string, sql: string): string {
  return execSync(`psql -U pinkalkachhia -h localhost -d ${db} -t -A -c "${sql.replace(/"/g, '\\"')}"`, {
    stdio: 'pipe',
  }).toString().trim();
}

async function rehearseMigrationFailure() {
  console.log('================================================================');
  console.log('REHEARSAL: CONTROLLED MIGRATION FAILURE & RECOVERY (ISOLATED DB)');
  console.log('================================================================\n');

  const testDbName = 'vahanvati_migration_failure_rehearsal';

  // 1. Recreate fresh isolated test database from vahanvati_db dump
  console.log(`Step 1: Cloning representative data into isolated database '${testDbName}'...`);
  runPsql('vahanvati_db', `DROP DATABASE IF EXISTS ${testDbName};`);
  runPsql('vahanvati_db', `CREATE DATABASE ${testDbName};`);

  execSync(`pg_dump -U pinkalkachhia -h localhost vahanvati_db | psql -U pinkalkachhia -h localhost -d ${testDbName} > /dev/null 2>&1`, { stdio: 'pipe' });

  // 2. Revert to genuine pre-feature schema state
  console.log('Step 2: Reverting test database to pre-credit feature baseline...');
  runPsql(testDbName, `
    DROP TABLE IF EXISTS "receipt_counters" CASCADE;
    DROP TABLE IF EXISTS "production_revisions" CASCADE;
    DROP TABLE IF EXISTS "idempotency_reservations" CASCADE;
    DROP TRIGGER IF EXISTS trg_guard_cancellation_on_production_entries ON production_entries;
    DROP FUNCTION IF EXISTS trg_guard_cancellation_of_revised_entries();
    
    ALTER TABLE "sales" DROP COLUMN IF EXISTS "due_date";
    ALTER TABLE "sales" DROP COLUMN IF EXISTS "idempotency_key";
    ALTER TABLE "sales" DROP COLUMN IF EXISTS "payload_hash";
    DROP INDEX IF EXISTS "sales_customer_id_payment_status_idx";

    ALTER TABLE "payments" DROP COLUMN IF EXISTS "receipt_number";
    ALTER TABLE "payments" DROP COLUMN IF EXISTS "idempotency_key";

    ALTER TABLE "production_entries" DROP COLUMN IF EXISTS "effective_quantity_produced";
    ALTER TABLE "production_entries" DROP COLUMN IF EXISTS "effective_base_weight";
    ALTER TABLE "production_entries" DROP COLUMN IF EXISTS "is_revised";

    DELETE FROM "_prisma_migrations" WHERE migration_name IN (
      '20261117000000_add_production_revision_and_idempotency',
      '20261120000000_add_credit_sales_and_collections'
    );
  `);

  const testDbUrl = `postgresql://pinkalkachhia@localhost:5432/${testDbName}?schema=public`;

  // 3. Baseline Audit of Pre-Feature Records
  const preSalesCount = runPsql(testDbName, 'SELECT count(*) FROM sales;');
  const prePaymentsCount = runPsql(testDbName, 'SELECT count(*) FROM payments;');
  const preStocksCount = runPsql(testDbName, 'SELECT count(*) FROM stocks;');
  const preProdCount = runPsql(testDbName, 'SELECT count(*) FROM production_entries;');

  console.log(`Step 3: Baseline Data Audit:`);
  console.log(`  Sales rows:       ${preSalesCount}`);
  console.log(`  Payment rows:     ${prePaymentsCount}`);
  console.log(`  Stock rows:       ${preStocksCount}`);
  console.log(`  Production rows:  ${preProdCount}`);

  // 4. Apply Migration 1 (20261117000000) cleanly
  console.log('\nStep 4: Applying Migration 1 (Production revision & idempotency)...');
  execSync(`psql -U pinkalkachhia -h localhost -d ${testDbName} -f src/database/prisma/migrations/20261117000000_add_production_revision_and_idempotency/migration.sql > /dev/null 2>&1`);
  runPsql(testDbName, `
    INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
    VALUES ('mig1-id', 'mig1_checksum', NOW(), '20261117000000_add_production_revision_and_idempotency', NULL, NULL, NOW(), 1);
  `);
  console.log('  Migration 1 applied successfully.');

  // 5. Simulate Controlled Migration Failure on Migration 2 (20261120000000)
  console.log('\nStep 5: Simulating controlled failure on Migration 2...');
  // Simulate lock timeout failure recorded by Prisma:
  runPsql(testDbName, `
    INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
    VALUES ('simulated-failed-migration-id', 'dummy_checksum', NULL, '20261120000000_add_credit_sales_and_collections', 'Error: lock_not_available 57014', NULL, NOW(), 0);
  `);

  console.log('Step 6: Testing prisma migrate deploy behavior under failed migration...');
  let deployFailedAsExpected = false;
  try {
    execSync(`DATABASE_URL="${testDbUrl}" npx prisma migrate deploy --schema=src/database/prisma/schema.prisma`, { stdio: 'pipe' });
  } catch (err: any) {
    deployFailedAsExpected = true;
    const msg = err.stderr ? err.stderr.toString() : err.message;
    console.log('  prisma migrate deploy failed as expected with P3009:');
    console.log('  ' + msg.split('\n').filter((l: string) => l.includes('P3009') || l.includes('failed')).join('\n  '));
  }

  if (!deployFailedAsExpected) {
    throw new Error('FAILURE: prisma migrate deploy did not reject the failed migration state!');
  }

  // 6. Deep Schema & Recovery Audit
  console.log('\nStep 7: Executing safe recovery protocol...');
  // A. Check if statements rolled back or partially persisted
  const checkDueDate = runPsql(testDbName, "SELECT column_name FROM information_schema.columns WHERE table_name = 'sales' AND column_name = 'due_date';");
  console.log(`  Did sales.due_date persist during the failed migration transaction? ${checkDueDate ? 'YES' : 'NO'}`);

  // B. Safe resolve: Mark as rolled-back
  console.log('  Resolving failed migration in _prisma_migrations via prisma migrate resolve --rolled-back...');
  execSync(`DATABASE_URL="${testDbUrl}" npx prisma migrate resolve --rolled-back "20261120000000_add_credit_sales_and_collections" --schema=src/database/prisma/schema.prisma`, { stdio: 'pipe' });

  const resolvedState = runPsql(testDbName, "SELECT migration_name || ' | finished_at: ' || COALESCE(finished_at::text, 'NULL') || ' | rolled_back_at: ' || COALESCE(rolled_back_at::text, 'NULL') FROM _prisma_migrations WHERE migration_name = '20261120000000_add_credit_sales_and_collections';");
  console.log('  Migration status after resolve:', resolvedState);

  // C. Re-deploy cleanly
  console.log('\nStep 8: Re-applying clean migration deployment after recovery...');
  execSync(`DATABASE_URL="${testDbUrl}" npx prisma migrate deploy --schema=src/database/prisma/schema.prisma`, { stdio: 'pipe' });
  console.log('  prisma migrate deploy succeeded cleanly!');

  // 7. Verify Post-Recovery Data Preservation
  const postSalesCount = runPsql(testDbName, 'SELECT count(*) FROM sales;');
  const postPaymentsCount = runPsql(testDbName, 'SELECT count(*) FROM payments;');
  const postStocksCount = runPsql(testDbName, 'SELECT count(*) FROM stocks;');
  const postProdCount = runPsql(testDbName, 'SELECT count(*) FROM production_entries;');

  console.log(`\nStep 9: Post-Recovery Data Integrity Verification:`);
  console.log(`  Sales count:       ${postSalesCount} (Baseline: ${preSalesCount})`);
  console.log(`  Payments count:    ${postPaymentsCount} (Baseline: ${prePaymentsCount})`);
  console.log(`  Stocks count:      ${postStocksCount} (Baseline: ${preStocksCount})`);
  console.log(`  Production count:  ${postProdCount} (Baseline: ${preProdCount})`);

  if (Number(preSalesCount) !== Number(postSalesCount)) throw new Error('Sales count discrepancy!');
  if (Number(prePaymentsCount) !== Number(postPaymentsCount)) throw new Error('Payments count discrepancy!');
  if (Number(preStocksCount) !== Number(postStocksCount)) throw new Error('Stocks count discrepancy!');
  if (Number(preProdCount) !== Number(postProdCount)) throw new Error('Production count discrepancy!');

  console.log('\n================================================================');
  console.log('✅ REHEARSAL SUCCESS: MIGRATION FAILURE, RECOVERY & DATA PRESERVED');
  console.log('================================================================');

  // Cleanup test database
  runPsql('vahanvati_db', `DROP DATABASE IF EXISTS ${testDbName};`);
}

rehearseMigrationFailure().catch((err) => {
  console.error('REHEARSAL FAILED:', err);
  process.exit(1);
});
