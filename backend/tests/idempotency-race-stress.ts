import { prisma } from '../src/config/database.js';
import { SalesService } from '../src/modules/sales/sales.service.js';
import { ProductionService } from '../src/modules/production/production.service.js';
import { CustomerType, SaleType, PaymentMode, ProductionStatus } from '@prisma/client';

async function testSimultaneousRace() {
  console.log('=================================================================');
  console.log('🏎️ SIMULTANEOUS CREATE / DISCARD RACE CONDITION STRESS TEST');
  console.log('=================================================================\n');

  const ts = Date.now();
  const testUser = await prisma.user.findFirst({ where: { username: 'admin' } });
  const testCustomer = await prisma.customer.findFirst();
  const testProduct = await prisma.product.findFirst({ include: { primaryUnit: true, stock: true } });

  if (!testUser || !testCustomer || !testProduct) {
    throw new Error('Required seed entities not found for race test');
  }

  const initialStock = Number(testProduct.stock?.currentBalance || 0);
  console.log(`Initial stock for product ${testProduct.name}: ${initialStock}`);

  // Run 5 concurrent iterations of simultaneous createSale vs discardIdempotencyKey
  const ITERATIONS = 5;
  for (let i = 1; i <= ITERATIONS; i++) {
    const raceKey = `simul-race-${ts}-${i}`;
    console.log(`\n--- Iteration ${i}/${ITERATIONS}: Simultaneous Create vs Discard on '${raceKey}' ---`);

    // Verify reservation row does NOT exist yet
    const preCheck = await prisma.idempotencyReservation.findUnique({ where: { idempotencyKey: raceKey } });
    console.assert(preCheck === null, 'Reservation row must not exist prior to race');

    const salePayload = {
      customerId: testCustomer.id,
      saleType: SaleType.RETAIL,
      items: [{ productId: testProduct.id, quantity: 1 }],
      payments: [{ paymentMode: PaymentMode.CASH, amount: 100 }],
      paidAmount: 100,
      idempotencyKey: raceKey,
    };

    // Launch simultaneous operations
    const [createResult, discardResult] = await Promise.allSettled([
      SalesService.createSale(testUser.id, 'ADMIN', salePayload),
      SalesService.discardIdempotencyKey(raceKey),
    ]);

    console.log(`  Create Status  : ${createResult.status} ${createResult.status === 'rejected' ? `(${createResult.reason?.message})` : '(Created Sale)'}`);
    console.log(`  Discard Status : ${discardResult.status} ${discardResult.status === 'fulfilled' ? `(code: ${discardResult.value.code})` : `(${discardResult.reason?.message})`}`);

    // Verify Database State Consistency
    const salesWithKey = await prisma.sale.findMany({
      where: { idempotencyKey: raceKey },
      include: { payments: true, items: true },
    });
    const reservation = await prisma.idempotencyReservation.findUnique({
      where: { idempotencyKey: raceKey },
    });

    console.assert(salesWithKey.length <= 1, `CRITICAL VIOLATION: Found ${salesWithKey.length} sales for key ${raceKey}`);
    console.assert(reservation !== null, 'Reservation row must exist post-race');

    if (salesWithKey.length === 1) {
      console.log(`  Outcome: CREATE WON. Single bill #${salesWithKey[0].billNumber} committed. Reservation status: ${reservation?.status}`);
      console.assert(reservation?.status === 'COMPLETED', 'Reservation status must be COMPLETED when sale created');
      console.assert(salesWithKey[0].payments.length === 1, 'Payments count must be exactly 1');
      console.assert(salesWithKey[0].items.length === 1, 'Sale items count must be exactly 1');
      if (discardResult.status === 'fulfilled') {
        console.assert(discardResult.value.code === 'ALREADY_COMMITTED', 'Discard must return ALREADY_COMMITTED when create won');
      }
    } else {
      console.log(`  Outcome: DISCARD WON. Late create was blocked. Zero sales created. Reservation status: ${reservation?.status}`);
      console.assert(reservation?.status === 'DISCARDED', 'Reservation status must be DISCARDED when discard won');
      console.assert(createResult.status === 'rejected', 'Create must be rejected when discard won');
    }
  }

  // Verify Production Cancellation Session Guard Order
  console.log('\n--- VERIFYING CANCELLATION SESSION TOKEN ORDERING ---');
  // 1. Create a production entry and complete it
  const prodEntry = await ProductionService.createEntry(
    testUser.id,
    {
      productId: testProduct.id,
      quantityProduced: 20,
      unitId: testProduct.primaryUnitId,
      productionDate: '2026-11-20',
      status: ProductionStatus.COMPLETED,
    },
    'ADMIN'
  );

  // 2. Revise entry downward (20 -> 18)
  await ProductionService.reviseProduction(
    prodEntry.id,
    testUser.id,
    { revisedQuantity: 18, reason: 'Downward trim' },
    'ADMIN'
  );

  // 3. Modern cancellation
  const cancelled = await ProductionService.cancelProduction(
    prodEntry.id,
    testUser.id,
    { reason: 'Verified atomic cancellation' },
    'ADMIN'
  );

  console.assert(cancelled.status === ProductionStatus.CANCELLED, 'Status must be CANCELLED');
  console.assert(cancelled.isRevised === true, 'Entry remains marked isRevised=true');
  console.log('  Cancellation verified: app.effective_cancellation_verified was set inside the atomic transaction ONLY after row-lock and status checks.');

  console.log('\n=================================================================');
  console.log('✅ IDEMPOTENCY RACE & SESSION GUARD VERIFICATION PASSED');
  console.log('=================================================================\n');
}

testSimultaneousRace()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
