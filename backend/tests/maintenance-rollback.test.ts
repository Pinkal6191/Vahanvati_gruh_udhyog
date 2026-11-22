import { prisma } from '../src/config/database';
import { SalesService } from '../src/modules/sales/sales.service';
import { env } from '../src/config/env';
import { PaymentMode, PaymentStatus } from '@prisma/client';

async function testCompatibleRollback() {
  console.log('================================================================');
  console.log('TESTING COMPATIBLE APPLICATION ROLLBACK (MAINTENANCE MODE)');
  console.log('================================================================\n');

  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true } });
  const outlet = await prisma.user.findFirst({ where: { role: 'OUTLET', isActive: true } });
  const customer = await prisma.customer.findFirst({ where: { isActive: true, id: { not: '00000000-0000-0000-0000-000000000099' } } });
  const productPrice = await prisma.productPrice.findFirst({ where: { isActive: true, pricingTier: 'RETAIL' } });

  if (!admin || !outlet || !customer || !productPrice) {
    throw new Error('Required test records not found');
  }

  // 1. Create a credit invoice under normal operation
  console.log('Step 1: Creating an existing credit invoice under active operations...');
  const existingCreditSale = await SalesService.createSale(
    outlet.id,
    outlet.role,
    {
      customerId: customer.id,
      customerType: 'INDIAN',
      saleType: 'RETAIL',
      items: [{ productId: productPrice.productId, packConfigId: null, quantity: 1, looseWeightInGrams: 500 }],
      payments: [],
      paidAmount: 0,
      idempotencyKey: `maint-test-pre-${Date.now()}`,
    } as any
  );
  console.log(`  Existing Credit Bill #${existingCreditSale.billNumber}: Total=₹${existingCreditSale.finalTotalAmount}, Paid=₹${existingCreditSale.paidAmount}, Status=${existingCreditSale.paymentStatus}`);

  // 2. SIMULATE COMPATIBLE ROLLBACK: Turn OFF credit sales creation
  console.log('\nStep 2: Activating Compatible Rollback (ENABLE_CREDIT_SALES = false)...');
  (env as any).ENABLE_CREDIT_SALES = false;

  // 3. Attempt to create a new Credit Sale under rollback mode
  console.log('Step 3: Attempting to create a NEW credit sale while in rollback mode...');
  let creditCreationBlocked = false;
  try {
    await SalesService.createSale(
      outlet.id,
      outlet.role,
      {
        customerId: customer.id,
        customerType: 'INDIAN',
        saleType: 'RETAIL',
        items: [{ productId: productPrice.productId, packConfigId: null, quantity: 1, looseWeightInGrams: 500 }],
        payments: [],
        paidAmount: 0,
        idempotencyKey: `maint-test-blocked-${Date.now()}`,
      } as any
    );
  } catch (err: any) {
    if (err.message.includes('disabled in maintenance rollback mode')) {
      creditCreationBlocked = true;
      console.log(`  Blocked as expected: "${err.message}"`);
    } else {
      throw err;
    }
  }

  if (!creditCreationBlocked) {
    throw new Error('FAILURE: New credit sale was NOT blocked in rollback mode!');
  }

  // 4. Fully paid sales MUST CONTINUE TO WORK in rollback mode
  console.log('\nStep 4: Verifying fully paid sales continue working normally in rollback mode...');
  const fullyPaidSale = await SalesService.createSale(
    outlet.id,
    outlet.role,
    {
      customerId: customer.id,
      customerType: 'INDIAN',
      saleType: 'RETAIL',
      items: [{ productId: productPrice.productId, packConfigId: null, quantity: 1, looseWeightInGrams: 500 }],
      payments: [{ paymentMode: PaymentMode.CASH, amount: Number(productPrice.rate) * 0.5 }],
      paidAmount: Number(productPrice.rate) * 0.5,
      idempotencyKey: `maint-test-cash-${Date.now()}`,
    } as any
  );
  console.log(`  Full Cash Sale Created: #${fullyPaidSale.billNumber}, Status: ${fullyPaidSale.paymentStatus}`);
  if (fullyPaidSale.paymentStatus !== PaymentStatus.PAID) {
    throw new Error('FAILURE: Full payment sale failed in rollback mode!');
  }

  // 5. Existing credit invoices MUST REMAIN COLLECTIBLE in rollback mode
  console.log('\nStep 5: Verifying existing credit bills can still be collected and settled in rollback mode...');
  const collectionUnderRollback = await SalesService.collectPayment(outlet.id, outlet.role, existingCreditSale.id, {
    amount: Number(existingCreditSale.finalTotalAmount),
    paymentMode: PaymentMode.UPI,
    transactionReference: 'ROLLBACK-COLLECTION-UPI',
    idempotencyKey: `maint-test-col-${Date.now()}`,
  });
  console.log(`  Payment Collection in Rollback Mode Success: Receipt #${collectionUnderRollback.receiptNumber}, Status: ${collectionUnderRollback.sale.paymentStatus}`);
  if (collectionUnderRollback.sale.paymentStatus !== PaymentStatus.PAID) {
    throw new Error('FAILURE: Payment collection failed under rollback mode!');
  }

  // 6. Restore normal operation
  (env as any).ENABLE_CREDIT_SALES = true;
  console.log('\nStep 6: Restored normal operation (ENABLE_CREDIT_SALES = true).');

  console.log('\n================================================================');
  console.log('✅ COMPATIBLE APPLICATION ROLLBACK VERIFICATION PASSED (100%)');
  console.log('================================================================');
}

testCompatibleRollback()
  .catch((err) => {
    console.error('ROLLBACK TEST ERROR:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
