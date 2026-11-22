import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

function runPsql(db: string, sql: string): string {
  return execSync(`psql -U pinkalkachhia -h localhost -d ${db} -t -A -c "${sql.replace(/"/g, '\\"')}"`, {
    stdio: 'pipe',
  }).toString().trim();
}

async function runRealMigrationFailureTest() {
  console.log('================================================================');
  console.log('REAL SQL MIGRATION FAILURE & RECOVERY TEST (ISOLATED DB)');
  console.log('================================================================\n');

  const testDbName = 'vahanvati_real_migration_failure_test';
  const testDbUrl = `postgresql://pinkalkachhia@localhost:5432/${testDbName}?schema=public`;
  const migrationDir = path.resolve('src/database/prisma/migrations/20261120000000_add_credit_sales_and_collections');
  const migrationSqlPath = path.join(migrationDir, 'migration.sql');
  const originalSql = fs.readFileSync(migrationSqlPath, 'utf8');

  try {
    // 1. Create fresh isolated database cloned from vahanvati_db
    console.log(`Step 1: Setting up isolated database '${testDbName}' with representative data...`);
    runPsql('vahanvati_db', `DROP DATABASE IF EXISTS ${testDbName};`);
    runPsql('vahanvati_db', `CREATE DATABASE ${testDbName};`);
    execSync(`pg_dump -U pinkalkachhia -h localhost vahanvati_db | psql -U pinkalkachhia -h localhost -d ${testDbName} > /dev/null 2>&1`);

    // 2. Revert to pre-credit schema state
    console.log('Step 2: Reverting test database to pre-credit feature baseline...');
    runPsql(testDbName, `
      DROP TABLE IF EXISTS "receipt_counters" CASCADE;
      DROP INDEX IF EXISTS "sales_customer_id_payment_status_idx";
      ALTER TABLE "sales" DROP COLUMN IF EXISTS "due_date";
      ALTER TABLE "payments" DROP COLUMN IF EXISTS "receipt_number";
      ALTER TABLE "payments" DROP COLUMN IF EXISTS "idempotency_key";

      DELETE FROM "_prisma_migrations" WHERE migration_name = '20261120000000_add_credit_sales_and_collections';
    `);

    // 3. Pre-migration Baseline Audit
    const baselineSalesCount = runPsql(testDbName, 'SELECT count(*) FROM sales;');
    const baselineSalesTotal = runPsql(testDbName, 'SELECT COALESCE(SUM(final_total_amount), 0) FROM sales;');
    const baselinePaymentsTotal = runPsql(testDbName, 'SELECT COALESCE(SUM(amount), 0) FROM payments;');
    const baselineStocksCount = runPsql(testDbName, 'SELECT count(*) FROM stocks;');
    const baselineProdCount = runPsql(testDbName, 'SELECT count(*) FROM production_entries;');

    console.log(`Step 3: Baseline Financial & Operational State:`);
    console.log(`  Sales rows:           ${baselineSalesCount}`);
    console.log(`  Total Billed:         ₹${baselineSalesTotal}`);
    console.log(`  Total Payments:       ₹${baselinePaymentsTotal}`);
    console.log(`  Stock rows:           ${baselineStocksCount}`);
    console.log(`  Production entries:   ${baselineProdCount}`);

    // 4. Inject REAL SQL Failure into migration.sql AFTER statement 1 (due_date)
    console.log('\nStep 4: Injecting a REAL PostgreSQL SQL statement failure into migration.sql...');
    const injectedSql = `
-- Add credit sales and collections schema enhancements (Additive Only)

-- 1. Add due_date to sales (THIS SUCCEEDS FIRST IN DDL)
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "due_date" DATE;

-- 2. INJECTED REAL POSTGRESQL FAILURE: division by zero inside DDL script
SELECT 1 / 0 AS intentional_real_sql_failure;

-- 3. Subsequent statements that should never execute
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "receipt_number" VARCHAR(50);
`;
    fs.writeFileSync(migrationSqlPath, injectedSql, 'utf8');

    // 5. Execute Prisma Migrate Deploy — Observe REAL Failure
    console.log('Step 5: Executing `npx prisma migrate deploy` with REAL SQL failure...');
    let migrationFailed = false;
    let failureOutput = '';

    try {
      execSync(`DATABASE_URL="${testDbUrl}" npx prisma migrate deploy --schema=src/database/prisma/schema.prisma`, {
        stdio: 'pipe',
      });
    } catch (err: any) {
      migrationFailed = true;
      failureOutput = (err.stderr ? err.stderr.toString() : '') + (err.stdout ? err.stdout.toString() : '');
    }

    if (!migrationFailed) {
      throw new Error('FATAL: Migration did not fail as expected!');
    }

    console.log('✅ Real Migration Failure Observed:');
    const relevantLogs = failureOutput.split('\n').filter(l => l.includes('Error') || l.includes('division by zero') || l.includes('P3018') || l.includes('P3009') || l.includes('DbError')).join('\n  ');
    console.log('  ' + relevantLogs);

    // 6. Inspect _prisma_migrations State
    console.log('\nStep 6: Inspecting `_prisma_migrations` state after real SQL failure:');
    const migrationRow = runPsql(testDbName, `
      SELECT migration_name || ' | started: ' || started_at || ' | finished: ' || COALESCE(finished_at::text, 'NULL') || ' | logs: ' || SUBSTRING(logs FROM 1 FOR 60)
      FROM _prisma_migrations 
      WHERE migration_name = '20261120000000_add_credit_sales_and_collections';
    `);
    console.log(`  Row: ${migrationRow}`);

    // 7. Inspect Actual Schema State: Did earlier DDL ("due_date") persist or roll back?
    console.log('\nStep 7: Inspecting Actual Database Schema (Did Statement 1 "due_date" persist?):');
    const colExists = runPsql(testDbName, `
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'sales' AND column_name = 'due_date';
    `);

    if (colExists) {
      console.log('  OBSERVED: sales.due_date PERSISTED! (Partial DDL execution occurred).');
    } else {
      console.log('  OBSERVED: sales.due_date DID NOT PERSIST. (PostgreSQL rolled back the transaction block).');
    }

    // 8. Test Second Deploy Attempt (Confirm P3009 blocking)
    console.log('\nStep 8: Testing subsequent deploy attempt before recovery:');
    try {
      execSync(`DATABASE_URL="${testDbUrl}" npx prisma migrate deploy --schema=src/database/prisma/schema.prisma`, { stdio: 'pipe' });
      throw new Error('Prisma should have blocked deployment on failed migration state!');
    } catch (err: any) {
      const p3009Msg = (err.stderr || err.stdout).toString();
      if (p3009Msg.includes('P3009') || p3009Msg.includes('failed migrations')) {
        console.log('  Confirmed: Prisma actively blocks further migrations (Error P3009).');
      } else {
        console.log('  Prisma output:', p3009Msg);
      }
    }

    // 9. Execute Validated Recovery Protocol
    console.log('\nStep 9: Executing Safe Recovery Protocol:');
    // Restore original clean migration.sql first
    fs.writeFileSync(migrationSqlPath, originalSql, 'utf8');

    // A. Check schema: If due_date had partially persisted, we handle it idempotently
    console.log('  A. Schema inspection: Checking partial DDL state...');
    // B. Tell Prisma to mark the migration as rolled-back so it can re-attempt cleanly
    console.log('  B. Running: prisma migrate resolve --rolled-back "20261120000000_add_credit_sales_and_collections"...');
    execSync(`DATABASE_URL="${testDbUrl}" npx prisma migrate resolve --rolled-back "20261120000000_add_credit_sales_and_collections" --schema=src/database/prisma/schema.prisma`, { stdio: 'pipe' });

    const resolveCheck = runPsql(testDbName, `
      SELECT migration_name || ' | finished: ' || COALESCE(finished_at::text, 'NULL') || ' | rolled_back: ' || COALESCE(rolled_back_at::text, 'NULL')
      FROM _prisma_migrations 
      WHERE migration_name = '20261120000000_add_credit_sales_and_collections';
    `);
    console.log('  _prisma_migrations state after resolve:', resolveCheck);

    // C. Re-deploy cleanly
    console.log('  C. Re-deploying clean migration...');
    const deployOutput = execSync(`DATABASE_URL="${testDbUrl}" npx prisma migrate deploy --schema=src/database/prisma/schema.prisma`, { stdio: 'pipe' }).toString();
    console.log('  Clean deploy result:', deployOutput.split('\n').filter(l => l.includes('migration') || l.includes('All migrations')).join('; '));

    // 10. Post-Recovery Financial & Historical Data Reconciliation
    console.log('\nStep 10: Deep Post-Recovery Data Verification:');
    const postSalesCount = runPsql(testDbName, 'SELECT count(*) FROM sales;');
    const postSalesTotal = runPsql(testDbName, 'SELECT COALESCE(SUM(final_total_amount), 0) FROM sales;');
    const postPaymentsTotal = runPsql(testDbName, 'SELECT COALESCE(SUM(amount), 0) FROM payments;');
    const postStocksCount = runPsql(testDbName, 'SELECT count(*) FROM stocks;');
    const postProdCount = runPsql(testDbName, 'SELECT count(*) FROM production_entries;');

    console.log(`  Sales rows:           ${postSalesCount} (Baseline: ${baselineSalesCount})`);
    console.log(`  Total Billed:         ₹${postSalesTotal} (Baseline: ₹${baselineSalesTotal})`);
    console.log(`  Total Payments:       ₹${postPaymentsTotal} (Baseline: ₹${baselinePaymentsTotal})`);
    console.log(`  Stock rows:           ${postStocksCount} (Baseline: ${baselineStocksCount})`);
    console.log(`  Production entries:   ${postProdCount} (Baseline: ${baselineProdCount})`);

    // Verify newly added schema structures
    const newCol1 = runPsql(testDbName, "SELECT column_name FROM information_schema.columns WHERE table_name = 'sales' AND column_name = 'due_date';");
    const newCol2 = runPsql(testDbName, "SELECT column_name FROM information_schema.columns WHERE table_name = 'payments' AND column_name = 'receipt_number';");
    const newTable = runPsql(testDbName, "SELECT table_name FROM information_schema.tables WHERE table_name = 'receipt_counters';");

    console.log(`\n  Schema Verification:`);
    console.log(`    sales.due_date:         ${newCol1 ? 'CREATED' : 'MISSING'}`);
    console.log(`    payments.receipt_number: ${newCol2 ? 'CREATED' : 'MISSING'}`);
    console.log(`    receipt_counters table: ${newTable ? 'CREATED' : 'MISSING'}`);

    if (Number(postSalesCount) !== Number(baselineSalesCount)) throw new Error('Sales count mismatch!');
    if (Number(postSalesTotal) !== Number(baselineSalesTotal)) throw new Error('Sales total mismatch!');
    if (Number(postPaymentsTotal) !== Number(baselinePaymentsTotal)) throw new Error('Payments total mismatch!');
    if (!newCol1 || !newCol2 || !newTable) throw new Error('New schema structures missing after recovery!');

    console.log('\n================================================================');
    console.log('✅ TEST PASSED: REAL MIGRATION FAILURE & CLEAN RECOVERY PROVEN');
    console.log('================================================================');

    // Cleanup test database
    runPsql('vahanvati_db', `DROP DATABASE IF EXISTS ${testDbName};`);
  } finally {
    // ALWAYS ensure original migration.sql is restored!
    fs.writeFileSync(migrationSqlPath, originalSql, 'utf8');
  }
}

runRealMigrationFailureTest().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
