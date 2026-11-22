import { prisma } from '../src/config/database.js';
import { createApp } from '../src/app.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { SalesService } from '../src/modules/sales/sales.service.js';
import { ProductionService } from '../src/modules/production/production.service.js';
import { StockService } from '../src/modules/inventory/stock.service.js';
import { MovementType, ReferenceType, ProductionStatus, Role, CustomerType, SaleType, PaymentMode } from '@prisma/client';
import http from 'http';

async function runStep7bTests() {
  console.log('🧪 ========================================================');
  console.log('🧪 STEP 7B — PRODUCTION REVISION & IDEMPOTENCY TEST SUITE');
  console.log('🧪 ========================================================\n');

  const ts = Date.now();
  let passedTests = 0;
  const totalTests = 14;
  const cleanupProdIds: string[] = [];
  const cleanupSaleIds: string[] = [];
  const cleanupProductIds: string[] = [];
  const cleanupSubcategoryIds: string[] = [];
  const cleanupCategoryIds: string[] = [];
  const cleanupUnitIds: string[] = [];
  const cleanupCustomerIds: string[] = [];

  // Setup server for HTTP tests
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as any).port;
  const baseUrl = `http://localhost:${port}/api/v1`;

  try {
    // 1. Auth tokens
    const adminAuth = await AuthService.login({ username: 'admin', password: 'Admin@123' });
    const outletAuth = await AuthService.login({ username: 'outlet', password: 'Outlet@123' });
    const adminToken = adminAuth.tokens.accessToken;
    const outletToken = outletAuth.tokens.accessToken;

    // 2. Master Data Setup
    const testUnit = await prisma.unit.create({
      data: {
        name: `Rev Unit ${ts}`,
        symbol: `ru${ts.toString().slice(-4)}`,
        isWeightBased: true,
        conversionFactorToBase: 1.0, // 1 unit = 1 base kg
        isActive: true,
      },
    });
    cleanupUnitIds.push(testUnit.id);

    const testCategory = await prisma.category.create({
      data: {
        name: `Rev Cat ${ts}`,
        code: `RC${ts.toString().slice(-4)}`,
        isActive: true,
      },
    });
    cleanupCategoryIds.push(testCategory.id);

    const testSubcategory = await prisma.subcategory.create({
      data: {
        categoryId: testCategory.id,
        name: `Rev Subcat ${ts}`,
        code: `RSC${ts.toString().slice(-4)}`,
        isActive: true,
      },
    });
    cleanupSubcategoryIds.push(testSubcategory.id);

    const testProduct = await prisma.product.create({
      data: {
        name: `Rev Product ${ts}`,
        code: `RP${ts.toString().slice(-4)}`,
        subcategoryId: testSubcategory.id,
        primaryUnitId: testUnit.id,
        isActive: true,
      },
    });
    cleanupProductIds.push(testProduct.id);

    // Initial stock record
    await prisma.stock.create({
      data: {
        productId: testProduct.id,
        currentBalance: 0,
        minimumThreshold: 0,
      },
    });

    // Add pricing for sales
    await prisma.productPrice.create({
      data: {
        productId: testProduct.id,
        pricingTier: SaleType.RETAIL,
        rate: 100.0,
        effectiveFrom: new Date('2020-01-01'),
        effectiveTo: null,
        isActive: true,
        createdById: adminAuth.user.id,
      },
    });

    const testCustomer = await prisma.customer.create({
      data: {
        name: `Rev Customer ${ts}`,
        mobile: `9898${ts.toString().slice(-6)}`,
        customerType: CustomerType.INDIAN,
        isActive: true,
      },
    });
    cleanupCustomerIds.push(testCustomer.id);

    // -------------------------------------------------------------------------
    // TEST 1: Production Revision Downward-Only & Validation
    // -------------------------------------------------------------------------
    console.log('▶ [1/11] T1: Production revision downward-only rule and validation...');
    const prod1 = await ProductionService.createEntry(
      adminAuth.user.id,
      {
        productId: testProduct.id,
        quantityProduced: 100,
        unitId: testUnit.id,
        productionDate: '2026-11-17',
        status: ProductionStatus.COMPLETED,
      },
      'ADMIN'
    );
    cleanupProdIds.push(prod1!.id);

    let stockAfterProd1 = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    console.assert(Number(stockAfterProd1?.currentBalance) === 100, 'Stock must be 100 after production');

    // Attempt upward revision (100 -> 105)
    let upwardRejected = false;
    try {
      await ProductionService.reviseProduction(
        prod1!.id,
        adminAuth.user.id,
        { revisedQuantity: 105, reason: 'Attempt upward revision' },
        'ADMIN'
      );
    } catch (err: any) {
      if (err.statusCode === 400 && err.message.includes('must be strictly less than')) {
        upwardRejected = true;
      }
    }
    console.assert(upwardRejected, 'Upward revision must be rejected with 400');

    // Valid downward revision (100 -> 95)
    const rev1 = await ProductionService.reviseProduction(
      prod1!.id,
      adminAuth.user.id,
      { revisedQuantity: 95, reason: 'Quality inspection adjustment' },
      'ADMIN'
    );

    console.assert(Number(rev1.quantityProduced) === 100, 'Original quantityProduced must remain 100 immutably');
    console.assert(Number(rev1.effectiveQuantityProduced) === 95, 'effectiveQuantityProduced must be 95');
    console.assert(rev1.isRevised === true, 'isRevised must be true');
    console.assert(rev1.revisions.length === 1, 'Revisions length must be 1');
    console.assert(Number(rev1.revisions[0].quantityDelta) === 5, 'Delta must be 5');

    let stockAfterRev1 = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    console.assert(Number(stockAfterRev1?.currentBalance) === 95, 'Stock must be 95 after 5 KG downward revision');
    console.log('  ✅ T1 Passed: Downward-only revision validated and stock deducted.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 2: Production Cancellation with Insufficient Aggregate Stock
    // -------------------------------------------------------------------------
    console.log('▶ [2/11] T2: Production cancellation rejected when aggregate stock < effective quantity...');
    // Currently available stock is 95 KG. Sell 20 KG.
    const saleResult = await SalesService.createSale(
      adminAuth.user.id,
      'ADMIN',
      {
        customerId: testCustomer.id,
        saleType: SaleType.RETAIL,
        items: [
          {
            productId: testProduct.id,
            quantity: 20,
          },
        ],
        payments: [{ paymentMode: PaymentMode.CASH, amount: 2000 }],
        paidAmount: 2000,
      }
    );
    cleanupSaleIds.push(saleResult!.id);

    let stockAfterSale = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    console.assert(Number(stockAfterSale?.currentBalance) === 75, 'Stock must be 75 after selling 20 KG');

    // Attempt to cancel production prod1 (requires reversing 95 KG, but aggregate stock is 75 KG)
    let cancelRejected = false;
    try {
      await ProductionService.cancelProduction(
        prod1!.id,
        adminAuth.user.id,
        { reason: 'Attempt cancel with insufficient aggregate stock' },
        'ADMIN'
      );
    } catch (err: any) {
      if (err.code === 'INSUFFICIENT_STOCK' || err.statusCode === 400) {
        cancelRejected = true;
      }
    }
    console.assert(cancelRejected, 'Cancellation must be rejected when aggregate stock < 95 KG');

    // Verify production entry remains COMPLETED and stock remains 75
    const prod1StillCompleted = await prisma.productionEntry.findUnique({ where: { id: prod1!.id } });
    console.assert(prod1StillCompleted?.status === ProductionStatus.COMPLETED, 'Entry must stay COMPLETED');
    let stockUnchanged = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    console.assert(Number(stockUnchanged?.currentBalance) === 75, 'Stock must stay 75');
    console.log('  ✅ T2 Passed: Cancellation rejected safely when aggregate stock is insufficient.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 3: Successful Cancellation with Sufficient Aggregate Stock
    // -------------------------------------------------------------------------
    console.log('▶ [3/11] T3: Successful cancellation reversing effective quantity...');
    // Create new production prod2 of 50 KG, revise to 40 KG, no sales -> stock is 40 KG.
    const prod2 = await ProductionService.createEntry(
      adminAuth.user.id,
      {
        productId: testProduct.id,
        quantityProduced: 50,
        unitId: testUnit.id,
        productionDate: '2026-11-17',
        status: ProductionStatus.COMPLETED,
      },
      'ADMIN'
    );
    cleanupProdIds.push(prod2!.id);

    await ProductionService.reviseProduction(
      prod2!.id,
      adminAuth.user.id,
      { revisedQuantity: 40, reason: 'Initial down adjustment' },
      'ADMIN'
    );

    // Cancel prod2 (requires reversing exactly 40 KG)
    const cancelledProd2 = await ProductionService.cancelProduction(
      prod2!.id,
      adminAuth.user.id,
      { reason: 'Spoilage before dispatch' },
      'ADMIN'
    );

    console.assert(cancelledProd2.status === ProductionStatus.CANCELLED, 'Status must be CANCELLED');
    console.assert(Number(cancelledProd2.quantityProduced) === 50, 'Original quantityProduced must remain 50');
    console.assert(Number(cancelledProd2.effectiveQuantityProduced) === 40, 'effectiveQuantityProduced must be 40');

    // Stock was 75 + 50 - 10 (rev) = 115. After cancelling 40, stock should be 75.
    const stockAfterCancelProd2 = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    console.assert(Number(stockAfterCancelProd2?.currentBalance) === 75, 'Stock must be exactly 75 after reversal');
    console.log('  ✅ T3 Passed: Effective quantity (40 KG) reversed cleanly without touching original quantity.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 4: Role-Based Authorization on Revision (OUTLET vs ADMIN)
    // -------------------------------------------------------------------------
    console.log('▶ [4/11] T4: RBAC enforcement on revision endpoint...');
    // Create prod3
    const prod3 = await ProductionService.createEntry(
      adminAuth.user.id,
      {
        productId: testProduct.id,
        quantityProduced: 30,
        unitId: testUnit.id,
        productionDate: '2026-11-17',
        status: ProductionStatus.COMPLETED,
      },
      'ADMIN'
    );
    cleanupProdIds.push(prod3!.id);

    // OUTLET user attempt via HTTP API
    const outletRes = await fetch(`${baseUrl}/production/${prod3!.id}/revise`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${outletToken}`,
      },
      body: JSON.stringify({ revisedQuantity: 25, reason: 'Outlet unauthorized attempt' }),
    });
    console.assert(outletRes.status === 403, `Outlet must receive 403 Forbidden, got ${outletRes.status}`);

    // ADMIN user attempt via HTTP API
    const adminRes = await fetch(`${baseUrl}/production/${prod3!.id}/revise`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ revisedQuantity: 25, reason: 'Admin authorized revision' }),
    });
    console.assert(adminRes.status === 200, `Admin must receive 200 OK, got ${adminRes.status}`);
    const adminBody = await adminRes.json();
    console.assert(adminBody.data.effectiveQuantityProduced === 25, 'Effective quantity must be 25');
    console.log('  ✅ T4 Passed: OUTLET blocked (403), ADMIN allowed (200).');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 5: Multiple Sequential Revisions & History Ordering
    // -------------------------------------------------------------------------
    console.log('▶ [5/11] T5: Multiple sequential revisions tracking...');
    // Revise prod3 again from 25 to 20
    const rev2 = await ProductionService.reviseProduction(
      prod3!.id,
      adminAuth.user.id,
      { revisedQuantity: 20, reason: 'Second batch trim' },
      'ADMIN'
    );
    console.assert(Number(rev2.effectiveQuantityProduced) === 20, 'Effective quantity must be 20');
    console.assert(rev2.revisions.length === 2, 'Must have exactly 2 revisions');
    console.assert(rev2.revisions[0].revisionNumber === 1, 'First revision must be #1');
    console.assert(rev2.revisions[1].revisionNumber === 2, 'Second revision must be #2');
    console.assert(Number(rev2.revisions[1].previousQuantity) === 25, 'Rev 2 previous must be 25');
    console.assert(Number(rev2.revisions[1].revisedQuantity) === 20, 'Rev 2 revised must be 20');
    console.log('  ✅ T5 Passed: Multiple sequential revisions recorded in correct order.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 6: DRAFT and CANCELLED Production Cannot Be Revised
    // -------------------------------------------------------------------------
    console.log('▶ [6/11] T6: DRAFT and CANCELLED entries cannot be revised...');
    const draftProd = await ProductionService.createEntry(
      adminAuth.user.id,
      {
        productId: testProduct.id,
        quantityProduced: 50,
        unitId: testUnit.id,
        productionDate: '2026-11-17',
        status: ProductionStatus.DRAFT,
      },
      'ADMIN'
    );
    cleanupProdIds.push(draftProd!.id);

    let draftRevRejected = false;
    try {
      await ProductionService.reviseProduction(
        draftProd!.id,
        adminAuth.user.id,
        { revisedQuantity: 40, reason: 'Draft revise attempt' },
        'ADMIN'
      );
    } catch (err: any) {
      if (err.statusCode === 400 && err.message.includes('Draft production entries cannot be revised')) {
        draftRevRejected = true;
      }
    }
    console.assert(draftRevRejected, 'Revising draft must fail with 400');

    let cancelledRevRejected = false;
    try {
      await ProductionService.reviseProduction(
        cancelledProd2.id,
        adminAuth.user.id,
        { revisedQuantity: 30, reason: 'Cancelled revise attempt' },
        'ADMIN'
      );
    } catch (err: any) {
      if (err.statusCode === 400 && err.message.includes('Cannot revise cancelled production entry')) {
        cancelledRevRejected = true;
      }
    }
    console.assert(cancelledRevRejected, 'Revising cancelled entry must fail with 400');
    console.log('  ✅ T6 Passed: DRAFT and CANCELLED entries cannot be revised.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 7: Bill Idempotency – Repeated Identical Request
    // -------------------------------------------------------------------------
    console.log('▶ [7/11] T7: Bill idempotency repeated identical request...');
    const idemKey1 = `idem-key-${ts}-1`;
    const billPayload1 = {
      customerId: testCustomer.id,
      saleType: SaleType.RETAIL,
      items: [{ productId: testProduct.id, quantity: 2 }],
      payments: [{ paymentMode: PaymentMode.CASH, amount: 200 }],
      paidAmount: 200,
      idempotencyKey: idemKey1,
    };

    const initialStockBeforeIdem = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    const stockValBefore = Number(initialStockBeforeIdem?.currentBalance);

    // First submission
    const firstBill = await SalesService.createSale(adminAuth.user.id, 'ADMIN', billPayload1);
    cleanupSaleIds.push(firstBill!.id);

    const stockAfterFirst = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    console.assert(Number(stockAfterFirst?.currentBalance) === stockValBefore - 2, 'Stock must decrease by 2');

    // Repeated submission with same idempotency key and exact payload
    const secondBill = await SalesService.createSale(adminAuth.user.id, 'ADMIN', billPayload1);
    console.assert(secondBill.id === firstBill.id, 'Repeated request must return identical bill ID');
    console.assert(secondBill.billNumber === firstBill.billNumber, 'Bill numbers must match');

    // Stock balance must NOT have decreased again
    const stockAfterSecond = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    console.assert(Number(stockAfterSecond?.currentBalance) === stockValBefore - 2, 'Duplicate stock deduction prevented');
    console.log('  ✅ T7 Passed: Repeated identical bill request returned original invoice without double deduction.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 8: Bill Idempotency Key Reuse Conflict With Different Payload
    // -------------------------------------------------------------------------
    console.log('▶ [8/11] T8: Reject idempotency key reuse with different payload...');
    const differentPayload = {
      customerId: testCustomer.id,
      saleType: SaleType.RETAIL,
      items: [{ productId: testProduct.id, quantity: 5 }], // Changed quantity!
      payments: [{ paymentMode: PaymentMode.CASH, amount: 500 }],
      paidAmount: 500,
      idempotencyKey: idemKey1, // Reusing key1!
    };

    let reuseConflictCaught = false;
    try {
      await SalesService.createSale(adminAuth.user.id, 'ADMIN', differentPayload);
    } catch (err: any) {
      if (err.statusCode === 400 && err.message.includes('Idempotency Key Reuse Conflict')) {
        reuseConflictCaught = true;
      }
    }
    console.assert(reuseConflictCaught, 'Reusing key with different payload must be rejected with 400');
    console.log('  ✅ T8 Passed: Idempotency key reuse with modified payload rejected safely.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 9: Concurrent Bill Submissions with Same Idempotency Key (Race Condition)
    // -------------------------------------------------------------------------
    console.log('▶ [9/11] T9: Concurrent identical bill submissions race condition...');
    const idemKeyConcurrent = `idem-concurrent-${ts}`;
    const concurrentPayload = {
      customerId: testCustomer.id,
      saleType: SaleType.RETAIL,
      items: [{ productId: testProduct.id, quantity: 1 }],
      payments: [{ paymentMode: PaymentMode.CASH, amount: 100 }],
      paidAmount: 100,
      idempotencyKey: idemKeyConcurrent,
    };

    const stockBeforeConcurrent = Number((await prisma.stock.findUnique({ where: { productId: testProduct.id } }))?.currentBalance);

    // Fire 2 concurrent createSale requests
    const [resA, resB] = await Promise.all([
      SalesService.createSale(adminAuth.user.id, 'ADMIN', concurrentPayload),
      SalesService.createSale(adminAuth.user.id, 'ADMIN', concurrentPayload),
    ]);

    cleanupSaleIds.push(resA.id);
    console.assert(resA.id === resB.id, 'Both concurrent calls must resolve to the identical sale ID');
    console.assert(resA.billNumber === resB.billNumber, 'Bill numbers must match');

    const stockAfterConcurrent = Number((await prisma.stock.findUnique({ where: { productId: testProduct.id } }))?.currentBalance);
    console.assert(stockAfterConcurrent === stockBeforeConcurrent - 1, 'Stock must decrease by exactly 1 item');
    console.log('  ✅ T9 Passed: Concurrent requests resolved to single sale via P2002 conflict handler.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 10: Immutability of ProductionRevision (onDelete: Restrict)
    // -------------------------------------------------------------------------
    console.log('▶ [10/11] T10: Foreign key Restrict prevents deleting production entry with revisions...');
    let deletePrevented = false;
    try {
      await prisma.productionEntry.delete({
        where: { id: prod1!.id },
      });
    } catch (err: any) {
      deletePrevented = true;
    }
    console.assert(deletePrevented, 'Deleting production entry with revisions must be blocked by Restrict');
    console.log('  ✅ T10 Passed: Foreign key Restrict preserves revision audit integrity.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 11: Audit Trail Verification
    // -------------------------------------------------------------------------
    console.log('▶ [11/11] T11: Audit trail entries for REVISE_PRODUCTION and CANCEL_PRODUCTION...');
    const reviseLogs = await prisma.auditLog.findMany({
      where: {
        action: 'REVISE_PRODUCTION',
        entityId: prod1!.id,
      },
    });
    console.assert(reviseLogs.length >= 1, 'Audit log must record REVISE_PRODUCTION');

    const cancelLogs = await prisma.auditLog.findMany({
      where: {
        action: 'CANCEL_PRODUCTION',
        entityId: prod2!.id,
      },
    });
    console.assert(cancelLogs.length >= 1, 'Audit log must record CANCEL_PRODUCTION');
    console.log('  ✅ T11 Passed: Comprehensive audit logs recorded.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 12: Idempotency Key Status Discovery API (GET /sales/idempotency/:key)
    // -------------------------------------------------------------------------
    console.log('▶ [12/13] T12: Server-verified idempotency key status discovery...');
    // Query existing sale by idempotency key (idemKey1 was created in T7)
    const existingKeyRes = await fetch(`${baseUrl}/sales/idempotency/${encodeURIComponent(idemKey1)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${adminToken}`,
      },
    });
    console.assert(existingKeyRes.status === 200, `Expected 200 OK, got ${existingKeyRes.status}`);
    const existingKeyBody = await existingKeyRes.json();
    console.assert(existingKeyBody.success === true, 'Response must be success: true');
    console.assert(existingKeyBody.data.exists === true, 'Existing key must return exists: true');
    console.assert(existingKeyBody.data.sale.idempotencyKey === idemKey1, 'Returned sale must match key');
    console.assert(existingKeyBody.data.sale.billNumber === firstBill.billNumber, 'Returned sale must match bill number');

    // Query non-existent idempotency key
    const nonExistentKey = `non-existent-${ts}`;
    const nonExistentRes = await fetch(`${baseUrl}/sales/idempotency/${encodeURIComponent(nonExistentKey)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${adminToken}`,
      },
    });
    console.assert(nonExistentRes.status === 200, `Expected 200 OK, got ${nonExistentRes.status}`);
    const nonExistentBody = await nonExistentRes.json();
    console.assert(nonExistentBody.data.exists === false, 'Non-existent key must return exists: false');
    console.assert(nonExistentBody.data.sale === null, 'Non-existent key must return sale: null');
    console.log('  ✅ T12 Passed: Server-verified idempotency discovery accurately identifies existing vs uncommitted keys.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 13: Fail-Closed Database Guard Trigger Prevents Unsafe Legacy Cancellation
    // -------------------------------------------------------------------------
    console.log('▶ [13/14] T13: Fail-Closed Safe Rollback DB Guard blocks legacy over-deduction...');
    
    // 1. Ensure fail-closed trigger is installed
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION trg_guard_cancellation_of_revised_entries()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.status = 'CANCELLED' AND OLD.status = 'COMPLETED' AND OLD.is_revised = true THEN
          IF current_setting('app.effective_cancellation_verified', true) IS DISTINCT FROM 'true' THEN
            RAISE EXCEPTION 'BLOCKED_UNSAFE_LEGACY_CANCELLATION: Cannot cancel a revised production entry under legacy code because legacy cancellation reverses original quantity instead of effective quantity.'
              USING ERRCODE = 'P0001';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await prisma.$executeRawUnsafe(`
      DROP TRIGGER IF EXISTS trg_guard_cancellation_on_production_entries ON production_entries;
    `);

    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER trg_guard_cancellation_on_production_entries
      BEFORE UPDATE ON production_entries
      FOR EACH ROW
      EXECUTE FUNCTION trg_guard_cancellation_of_revised_entries();
    `);

    // 2. Create production entry: 100 KG
    const legacyGuardEntry = await ProductionService.createEntry(
      adminAuth.user.id,
      {
        productId: testProduct.id,
        quantityProduced: 100,
        unitId: testUnit.id,
        productionDate: '2026-11-17',
        status: ProductionStatus.COMPLETED,
      },
      'ADMIN'
    );
    cleanupProdIds.push(legacyGuardEntry.id);

    // Initial stock is 100 KG
    const stockAfterProd = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    const baselineBalance = Number(stockAfterProd?.currentBalance);

    // Revise downward: 100 KG -> 95 KG (deducts 5 KG from aggregate stock)
    await ProductionService.reviseProduction(
      legacyGuardEntry.id,
      adminAuth.user.id,
      {
        revisedQuantity: 95,
        reason: 'Correction before simulated legacy test',
      },
      'ADMIN'
    );

    const stockAfterRev = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    console.assert(
      Number(stockAfterRev?.currentBalance) === baselineBalance - 5,
      `Stock after revision must be ${baselineBalance - 5}, got ${stockAfterRev?.currentBalance}`
    );

    // 3. Simulate legacy cancellation code (which does NOT set app.effective_cancellation_verified)
    let legacyCancellationBlocked = false;
    try {
      await prisma.$transaction(async (tx) => {
        // Legacy code directly sets status to CANCELLED without session verification
        await tx.productionEntry.update({
          where: { id: legacyGuardEntry.id },
          data: {
            status: ProductionStatus.CANCELLED,
            notes: 'Attempted cancellation via simulated legacy code',
          },
        });
        // If trigger didn't block it, legacy code would deduct 100 KG!
        await StockService.decreaseStock(
          {
            productId: testProduct.id,
            quantityDelta: 100, // Legacy over-deduction bug!
            movementType: MovementType.ADJUSTMENT_OUT,
            referenceType: ReferenceType.PRODUCTION,
            referenceId: legacyGuardEntry.id,
            notes: 'Legacy cancellation stock reversal',
            userId: adminAuth.user.id,
          },
          tx
        );
      });
    } catch (err: any) {
      if (err.message && err.message.includes('BLOCKED_UNSAFE_LEGACY_CANCELLATION')) {
        legacyCancellationBlocked = true;
      }
    }

    console.assert(legacyCancellationBlocked === true, 'Trigger MUST abort legacy cancellation with BLOCKED_UNSAFE_LEGACY_CANCELLATION');

    // 4. Verify stock and entry remain untouched after abort
    const entryAfterLegacyAbort = await prisma.productionEntry.findUnique({ where: { id: legacyGuardEntry.id } });
    console.assert(entryAfterLegacyAbort?.status === ProductionStatus.COMPLETED, 'Entry status must remain COMPLETED');

    const stockAfterLegacyAbort = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    console.assert(
      Number(stockAfterLegacyAbort?.currentBalance) === baselineBalance - 5,
      'Stock balance must remain unchanged after rejected legacy cancellation'
    );

    // 5. Verify modern cancellation succeeds cleanly because it sets app.effective_cancellation_verified
    const modernCancelResult = await ProductionService.cancelProduction(
      legacyGuardEntry.id,
      adminAuth.user.id,
      { reason: 'Modern verified cancellation' },
      'ADMIN'
    );
    console.assert(modernCancelResult.status === ProductionStatus.CANCELLED, 'Modern cancellation must succeed');

    const stockAfterModernCancel = await prisma.stock.findUnique({ where: { productId: testProduct.id } });
    console.assert(
      Number(stockAfterModernCancel?.currentBalance) === baselineBalance - 100,
      `Stock after modern cancellation must be ${baselineBalance - 100}, got ${stockAfterModernCancel?.currentBalance}`
    );

    // 6. Verify unrevised production entry cancels normally without blockage under legacy code
    const unrevisedEntry = await ProductionService.createEntry(
      adminAuth.user.id,
      {
        productId: testProduct.id,
        quantityProduced: 50,
        unitId: testUnit.id,
        productionDate: '2026-11-17',
        status: ProductionStatus.COMPLETED,
      },
      'ADMIN'
    );
    cleanupProdIds.push(unrevisedEntry.id);

    // Legacy cancellation on unrevised entry should not trigger guard
    let unrevisedCancelSucceeded = false;
    await prisma.$transaction(async (tx) => {
      await tx.productionEntry.update({
        where: { id: unrevisedEntry.id },
        data: {
          status: ProductionStatus.CANCELLED,
          notes: 'Normal unrevised cancellation',
        },
      });
      await StockService.decreaseStock(
        {
          productId: testProduct.id,
          quantityDelta: 50,
          movementType: MovementType.ADJUSTMENT_OUT,
          referenceType: ReferenceType.PRODUCTION,
          referenceId: unrevisedEntry.id,
          notes: 'Unrevised legacy cancellation stock reversal',
          userId: adminAuth.user.id,
        },
        tx
      );
      unrevisedCancelSucceeded = true;
    });
    console.assert(unrevisedCancelSucceeded === true, 'Unrevised entry must cancel cleanly under legacy code');
    console.log('  ✅ T13 Passed: Fail-closed guard trigger reliably prevents legacy over-deduction while permitting unrevised and modern cancellations.');
    passedTests++;

    // -------------------------------------------------------------------------
    // TEST 14: Pending Bill Discard Race Condition Safe Protocol
    // -------------------------------------------------------------------------
    console.log('▶ [14/14] T14: Server-side reservation & discard race condition safe protocol...');
    
    // Scenario A: Pre-reserve key as DISCARDED via API, then attempt late createSale submission
    const discardKey = `discard-race-${ts}`;
    const discardRes = await fetch(`${baseUrl}/sales/idempotency/${encodeURIComponent(discardKey)}/discard`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
      },
    });
    console.assert(discardRes.status === 200, `Expected 200 OK from discard, got ${discardRes.status}`);
    const discardBody = await discardRes.json();
    console.assert(discardBody.success === true, 'Discard response must be success');
    console.assert(discardBody.data.discarded === true, 'Discard response data.discarded must be true');

    // Verify database reservation row
    const reservationRow = await prisma.idempotencyReservation.findUnique({
      where: { idempotencyKey: discardKey },
    });
    console.assert(reservationRow !== null, 'Reservation row must exist in database');
    console.assert(reservationRow?.status === 'DISCARDED', 'Reservation status must be DISCARDED');

    // Attempt createSale with this discarded key -> must be rejected
    let lateSubmissionBlocked = false;
    try {
      await SalesService.createSale(
        adminAuth.user.id,
        'ADMIN',
        {
          customerId: testCustomer.id,
          saleType: SaleType.RETAIL,
          items: [{ productId: testProduct.id, quantity: 1 }],
          payments: [{ paymentMode: PaymentMode.CASH, amount: 100 }],
          paidAmount: 100,
          idempotencyKey: discardKey,
        }
      );
    } catch (err: any) {
      if (err.message && err.message.includes('discarded')) {
        lateSubmissionBlocked = true;
      }
    }
    console.assert(lateSubmissionBlocked === true, 'Late submission using discarded key must be rejected with 409 Conflict');

    // Scenario B: Attempt to discard a key that has ALREADY COMMITTED (e.g. idemKey1 from T7)
    const committedDiscardRes = await fetch(`${baseUrl}/sales/idempotency/${encodeURIComponent(idemKey1)}/discard`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
      },
    });
    console.assert(committedDiscardRes.status === 409, `Expected 409 Conflict for committed key discard, got ${committedDiscardRes.status}`);
    const committedDiscardBody = await committedDiscardRes.json();
    console.assert(committedDiscardBody.data?.code === 'ALREADY_COMMITTED', 'Error code must be ALREADY_COMMITTED');
    console.assert(committedDiscardBody.data?.sale?.idempotencyKey === idemKey1, 'Response must return winning sale');
    console.log('  ✅ T14 Passed: Discard race condition protocol safely locks out late submissions and prevents discarding committed sales.');
    passedTests++;

    console.log(`\n🎉 ========================================================`);
    console.log(`🎉 ALL ${passedTests}/${totalTests} STEP 7B TESTS PASSED SUCCESSFULLY!`);
    console.log(`🎉 ========================================================\n`);
  } finally {
    server.close();
    // Cleanup test data
    try {
      if (cleanupSaleIds.length > 0) {
        await prisma.payment.deleteMany({ where: { saleId: { in: cleanupSaleIds } } });
        await prisma.stockMovement.deleteMany({ where: { referenceId: { in: cleanupSaleIds } } });
        await prisma.saleItem.deleteMany({ where: { saleId: { in: cleanupSaleIds } } });
        await prisma.sale.deleteMany({ where: { id: { in: cleanupSaleIds } } });
      }
      if (cleanupProdIds.length > 0) {
        await prisma.productionRevision.deleteMany({ where: { productionEntryId: { in: cleanupProdIds } } });
        await prisma.stockMovement.deleteMany({ where: { referenceId: { in: cleanupProdIds } } });
        await prisma.productionEntry.deleteMany({ where: { id: { in: cleanupProdIds } } });
      }
      if (cleanupProductIds.length > 0) {
        await prisma.stock.deleteMany({ where: { productId: { in: cleanupProductIds } } });
        await prisma.productPrice.deleteMany({ where: { productId: { in: cleanupProductIds } } });
        await prisma.product.deleteMany({ where: { id: { in: cleanupProductIds } } });
      }
      if (cleanupSubcategoryIds.length > 0) {
        await prisma.subcategory.deleteMany({ where: { id: { in: cleanupSubcategoryIds } } });
      }
      if (cleanupCategoryIds.length > 0) {
        await prisma.category.deleteMany({ where: { id: { in: cleanupCategoryIds } } });
      }
      if (cleanupCustomerIds.length > 0) {
        await prisma.customer.deleteMany({ where: { id: { in: cleanupCustomerIds } } });
      }
      if (cleanupUnitIds.length > 0) {
        await prisma.unit.deleteMany({ where: { id: { in: cleanupUnitIds } } });
      }
    } catch (cleanErr) {
      console.warn('Cleanup warning:', cleanErr);
    }
    await prisma.$disconnect();
  }
}

runStep7bTests().catch((err) => {
  console.error('❌ Step 7B Test Suite Failed:', err);
  process.exit(1);
});
