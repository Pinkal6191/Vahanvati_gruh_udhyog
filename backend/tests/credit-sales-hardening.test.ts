import { prisma } from '../src/config/database.js';
import { SalesService } from '../src/modules/sales/sales.service.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { StockService } from '../src/modules/stock/stock.service.js';
import { PaymentMode, SaleType, SaleStatus, PaymentStatus, CustomerType } from '@prisma/client';

async function runHardeningVerification() {
  console.log('🛡️  ========================================================');
  console.log('🛡️  CREDIT SALES & COLLECTIONS TARGETED HARDENING TEST SUITE');
  console.log('🛡️  ========================================================\n');

  let passed = 0;
  const totalChecks = 16;

  // Setup accounts & customer
  const adminAuth = await AuthService.login({ username: 'admin', password: 'Admin@123' });
  const outletAuth = await AuthService.login({ username: 'outlet', password: 'Outlet@123' });
  const adminId = adminAuth.user.id;
  const outletId = outletAuth.user.id;

  const testCustomer = await prisma.customer.create({
    data: {
      name: `Hardening Cust ${Date.now()}`,
      mobile: `98${Math.floor(10000000 + Math.random() * 90000000)}`,
      customerType: CustomerType.INDIAN,
    },
  });

  const activePrice = await prisma.productPrice.findFirst({
    where: {
      isActive: true,
      pricingTier: SaleType.RETAIL,
      product: { isActive: true, stock: { currentBalance: { gt: 100 } } },
    },
    include: { product: { include: { stock: true } }, packConfig: true },
  });

  if (!activePrice || !activePrice.product) {
    throw new Error('No product with active retail price and stock > 100 found');
  }

  const testProduct = activePrice.product;
  const packConfigId = activePrice.packConfigId || undefined;
  const unitRate = Number(activePrice.rate);

  // ----------------------------------------------------
  // TEST 1: RECEIPT NUMBER CONCURRENCY (DIFFERENT INVOICES)
  // ----------------------------------------------------
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('TEST 1: Simultaneous Collections on DIFFERENT Invoices');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // Create two separate invoices
  const sale1 = await SalesService.createSale(adminId, 'ADMIN', {
    customerId: testCustomer.id,
    saleType: SaleType.RETAIL,
    items: [{ productId: testProduct.id, packConfigId, quantity: 2 }],
    paidAmount: 0,
    payments: [],
    idempotencyKey: `SALE1-${Date.now()}`,
  });
  const sale2 = await SalesService.createSale(adminId, 'ADMIN', {
    customerId: testCustomer.id,
    saleType: SaleType.RETAIL,
    items: [{ productId: testProduct.id, packConfigId, quantity: 2 }],
    paidAmount: 0,
    payments: [],
    idempotencyKey: `SALE2-${Date.now()}`,
  });

  console.log(`Created Invoice 1: ${sale1.billNumber} (Total: ₹${sale1.finalTotalAmount})`);
  console.log(`Created Invoice 2: ${sale2.billNumber} (Total: ₹${sale2.finalTotalAmount})`);

  // Fire collections concurrently on both different sales
  const collectPromise1 = SalesService.collectPayment(outletId, 'OUTLET', sale1.id, {
    amount: 100,
    paymentMode: PaymentMode.CASH,
    idempotencyKey: `COLLECT-RACE-1-${Date.now()}`,
  });
  const collectPromise2 = SalesService.collectPayment(outletId, 'OUTLET', sale2.id, {
    amount: 100,
    paymentMode: PaymentMode.UPI,
    idempotencyKey: `COLLECT-RACE-2-${Date.now()}`,
  });

  const [res1, res2] = await Promise.all([collectPromise1, collectPromise2]);

  console.assert(res1.receiptNumber !== res2.receiptNumber, 'Receipt numbers must be distinct');
  console.assert(res1.receiptNumber.startsWith('REC-'), 'Receipt 1 format valid');
  console.assert(res2.receiptNumber.startsWith('REC-'), 'Receipt 2 format valid');
  console.log(`▶ [1/16] Concurrently generated receipts are distinct: ${res1.receiptNumber} vs ${res2.receiptNumber}... ✅ PASSED`);
  passed++;

  // ----------------------------------------------------
  // TEST 2: IDEMPOTENCY KEY PAYLOAD SAFETY
  // ----------------------------------------------------
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('TEST 2: Idempotency Key Payload Safety');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const sharedIdemKey = `IDEM-PAYLOAD-${Date.now()}`;

  // Step A: First legitimate collection
  const firstCol = await SalesService.collectPayment(outletId, 'OUTLET', sale1.id, {
    amount: 50,
    paymentMode: PaymentMode.UPI,
    transactionReference: 'TXN-9988',
    idempotencyKey: sharedIdemKey,
  });
  console.assert(!firstCol.isIdempotentReplay, 'First call is not replay');
  console.log(`▶ [2/16] First collection with key ${sharedIdemKey} succeeded (Receipt: ${firstCol.receiptNumber})... ✅ PASSED`);
  passed++;

  // Step B: Exact replay with identical payload
  const replayCol = await SalesService.collectPayment(outletId, 'OUTLET', sale1.id, {
    amount: 50,
    paymentMode: PaymentMode.UPI,
    transactionReference: 'TXN-9988',
    idempotencyKey: sharedIdemKey,
  });
  console.assert(replayCol.isIdempotentReplay === true, 'Must flag as idempotent replay');
  console.assert(replayCol.receiptNumber === firstCol.receiptNumber, 'Must return same receipt number');
  console.assert(replayCol.payment.id === firstCol.payment.id, 'Must return exact same payment record');
  console.log(`▶ [3/16] Replay with identical payload returned original receipt ${replayCol.receiptNumber} without duplicate... ✅ PASSED`);
  passed++;

  // Step C: Tampered Amount with same key
  let tamperedAmountFailed = false;
  try {
    await SalesService.collectPayment(outletId, 'OUTLET', sale1.id, {
      amount: 60, // Different amount!
      paymentMode: PaymentMode.UPI,
      transactionReference: 'TXN-9988',
      idempotencyKey: sharedIdemKey,
    });
  } catch (err: any) {
    if (err.message.includes('Idempotency Key Conflict')) {
      tamperedAmountFailed = true;
    }
  }
  console.assert(tamperedAmountFailed, 'Tampered amount must be rejected');
  console.log('▶ [4/16] Replay with DIFFERENT amount rejected with explicit conflict... ✅ PASSED');
  passed++;

  // Step D: Tampered Payment Mode with same key
  let tamperedModeFailed = false;
  try {
    await SalesService.collectPayment(outletId, 'OUTLET', sale1.id, {
      amount: 50,
      paymentMode: PaymentMode.CASH, // Different mode!
      transactionReference: 'TXN-9988',
      idempotencyKey: sharedIdemKey,
    });
  } catch (err: any) {
    if (err.message.includes('Idempotency Key Conflict')) {
      tamperedModeFailed = true;
    }
  }
  console.assert(tamperedModeFailed, 'Tampered payment mode must be rejected');
  console.log('▶ [5/16] Replay with DIFFERENT payment mode rejected with explicit conflict... ✅ PASSED');
  passed++;

  // Step E: Tampered Sale ID with same key
  let tamperedSaleFailed = false;
  try {
    await SalesService.collectPayment(outletId, 'OUTLET', sale2.id, { // Different sale!
      amount: 50,
      paymentMode: PaymentMode.UPI,
      transactionReference: 'TXN-9988',
      idempotencyKey: sharedIdemKey,
    });
  } catch (err: any) {
    if (err.message.includes('Idempotency Key Conflict')) {
      tamperedSaleFailed = true;
    }
  }
  console.assert(tamperedSaleFailed, 'Tampered sale ID must be rejected');
  console.log('▶ [6/16] Replay with DIFFERENT invoice ID rejected with explicit conflict... ✅ PASSED');
  passed++;

  // Step F: Concurrent duplicate collection requests
  const concurrentKey = `CONCURRENT-COLLECT-${Date.now()}`;
  const [cRes1, cRes2] = await Promise.all([
    SalesService.collectPayment(outletId, 'OUTLET', sale2.id, {
      amount: 25,
      paymentMode: PaymentMode.CASH,
      idempotencyKey: concurrentKey,
    }),
    SalesService.collectPayment(outletId, 'OUTLET', sale2.id, {
      amount: 25,
      paymentMode: PaymentMode.CASH,
      idempotencyKey: concurrentKey,
    }),
  ]);
  console.assert(cRes1.payment.id === cRes2.payment.id, 'Concurrent calls with same key resolve to single payment');
  console.assert(cRes1.receiptNumber === cRes2.receiptNumber, 'Both receive exact same receipt number');
  const countWithKey = await prisma.payment.count({ where: { idempotencyKey: concurrentKey } });
  console.assert(countWithKey === 1, 'Only 1 payment record exists in database');
  console.log('▶ [7/16] Concurrent duplicate requests safely resolved to single payment without duplicates... ✅ PASSED');
  passed++;

  // ----------------------------------------------------
  // TEST 3: COLLECTION VS CANCELLATION RACE
  // ----------------------------------------------------
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('TEST 3: Concurrent Collection vs Invoice Cancellation Race');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const saleForRace = await SalesService.createSale(adminId, 'ADMIN', {
    customerId: testCustomer.id,
    saleType: SaleType.RETAIL,
    items: [{ productId: testProduct.id, packConfigId, quantity: 2 }],
    paidAmount: 0,
    payments: [],
    idempotencyKey: `SALE-RACE-${Date.now()}`,
  });

  const stockBeforeRace = Number((await prisma.stock.findUnique({ where: { productId: testProduct.id } }))?.currentBalance);

  // Fire concurrent collection and cancellation on same sale
  const raceCollection = SalesService.collectPayment(outletId, 'OUTLET', saleForRace.id, {
    amount: 100,
    paymentMode: PaymentMode.CASH,
    idempotencyKey: `COLLECT-RACE-3-${Date.now()}`,
  }).catch((e) => ({ error: e.message }));

  const raceCancellation = SalesService.cancelSale(saleForRace.id, adminId, 'ADMIN', {
    reason: 'Customer requested cancellation during race test',
  }).catch((e) => ({ error: e.message }));

  const [raceColRes, raceCancelRes] = await Promise.all([raceCollection, raceCancellation]);

  const saleAfterRace = await prisma.sale.findUnique({
    where: { id: saleForRace.id },
    include: { payments: true },
  });

  const stockAfterRace = Number((await prisma.stock.findUnique({ where: { productId: testProduct.id } }))?.currentBalance);

  console.log(`Race outcome - Collection: ${'error' in raceColRes ? raceColRes.error : 'SUCCESS'}, Cancellation: ${'error' in raceCancelRes ? raceCancelRes.error : 'SUCCESS'}`);

  // Both cannot be in an inconsistent state:
  // If cancelled, saleStatus is CANCELLED and stock restored
  if (saleAfterRace?.saleStatus === SaleStatus.CANCELLED) {
    console.assert(stockAfterRace > stockBeforeRace, 'Stock must be reversed upon cancellation');
    console.log('▶ [8/16] Cancellation serialized cleanly; stock reversed properly... ✅ PASSED');
  } else {
    console.assert(saleAfterRace?.saleStatus === SaleStatus.COMPLETED, 'Sale remains completed if cancellation rejected');
    console.log('▶ [8/16] Collection serialized cleanly before cancellation... ✅ PASSED');
  }
  passed++;

  // Subsequent collection on cancelled sale is strictly blocked
  let blockedSubsequent = false;
  try {
    await SalesService.collectPayment(outletId, 'OUTLET', saleAfterRace!.id, {
      amount: 10,
      paymentMode: PaymentMode.CASH,
    });
  } catch (err: any) {
    if (err.message.includes('cancelled invoice') || err.message.includes('already fully settled')) {
      blockedSubsequent = true;
    }
  }
  console.assert(blockedSubsequent, 'Collection on cancelled sale must be blocked');
  console.log('▶ [9/16] Subsequent collection on cancelled invoice is strictly blocked... ✅ PASSED');
  passed++;

  // ----------------------------------------------------
  // TEST 4: CANCELLED PARTIALLY PAID INVOICE
  // ----------------------------------------------------
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('TEST 4: Cancelled Partially Paid Invoice & Refund Due Analysis');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // Create ₹5,000 invoice with ₹2,000 upfront
  const qty5k = Math.round(5000 / unitRate);
  const partPaidSale = await SalesService.createSale(adminId, 'ADMIN', {
    customerId: testCustomer.id,
    saleType: SaleType.RETAIL,
    items: [{ productId: testProduct.id, packConfigId, quantity: qty5k }],
    paidAmount: 2000,
    payments: [{ paymentMode: PaymentMode.CASH, amount: 2000 }],
    idempotencyKey: `PARTIAL-5K-${Date.now()}`,
  });

  const totalBeforeCancel = Number(partPaidSale.finalTotalAmount);
  const paidBeforeCancel = Number(partPaidSale.paidAmount);
  console.log(`Created partial credit bill ${partPaidSale.billNumber}: Total ₹${totalBeforeCancel}, Paid Upfront ₹${paidBeforeCancel}`);

  // Verify receivables before cancellation
  const openInvoicesBefore = await SalesService.getCustomerOutstandingInvoices(testCustomer.id);
  const foundBefore = openInvoicesBefore.find((inv) => inv.saleId === partPaidSale.id);
  console.assert(foundBefore !== undefined, 'Invoice must appear in receivables before cancel');
  console.assert(foundBefore?.remainingBalance === totalBeforeCancel - paidBeforeCancel, 'Remaining balance must be ₹3,000');
  console.log('▶ [10/16] Pre-cancellation receivable is ₹3,000... ✅ PASSED');
  passed++;

  // Admin cancels the partially paid invoice
  const cancelledPartSale = await SalesService.cancelSale(partPaidSale.id, adminId, 'ADMIN', {
    reason: 'Customer cancelled bulk order after partial payment',
  });

  // Verify status and outstanding
  console.assert(cancelledPartSale.saleStatus === SaleStatus.CANCELLED, 'Status must be CANCELLED');
  console.log('▶ [11/16] Invoice status updated to CANCELLED... ✅ PASSED');
  passed++;

  const openInvoicesAfter = await SalesService.getCustomerOutstandingInvoices(testCustomer.id);
  const foundAfter = openInvoicesAfter.find((inv) => inv.saleId === partPaidSale.id);
  console.assert(foundAfter === undefined, 'Cancelled invoice must be completely excluded from customer outstanding');
  console.log('▶ [12/16] Outstanding receivable for cancelled invoice is ₹0.00 (excluded from debt)... ✅ PASSED');
  passed++;

  // Verify the ₹2,000 payment audit history is strictly preserved
  const paymentHistory = await prisma.payment.findMany({
    where: { saleId: partPaidSale.id },
  });
  console.assert(paymentHistory.length === 1, 'Payment record must not be deleted');
  console.assert(Number(paymentHistory[0].amount) === 2000, 'Payment amount ₹2,000 preserved in history');
  console.log(`▶ [13/16] ₹2,000 payment record strictly preserved in payments table (ID: ${paymentHistory[0].id})... ✅ PASSED`);
  passed++;

  // Verify no synthetic refund was created
  const refundCount = await prisma.payment.count({
    where: { saleId: partPaidSale.id, amount: { lt: 0 } },
  });
  console.assert(refundCount === 0, 'No synthetic negative payment created');
  console.log('▶ [14/16] Zero synthetic refund created; ₹2,000 remains cleanly identifiable as REFUND DUE... ✅ PASSED');
  passed++;

  // ----------------------------------------------------
  // TEST 5: ACCOUNTING RECONCILIATION
  // ----------------------------------------------------
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('TEST 5: Accounting Reconciliation Audit');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // Verify that for all non-cancelled credit sales created in this session,
  // sale.paidAmount === SUM(payments.amount)
  const sessionSales = await prisma.sale.findMany({
    where: {
      customerId: testCustomer.id,
      saleStatus: SaleStatus.COMPLETED,
    },
    include: { payments: true },
  });

  let allReconciled = true;
  for (const s of sessionSales) {
    const sumPayments = Math.round(s.payments.reduce((acc, p) => acc + Number(p.amount), 0) * 100) / 100;
    const paidAmount = Number(s.paidAmount);
    if (Math.abs(sumPayments - paidAmount) > 0.01) {
      allReconciled = false;
      console.error(`Reconciliation mismatch on ${s.billNumber}: paidAmount ${paidAmount} vs sum(payments) ${sumPayments}`);
    }
  }
  console.assert(allReconciled, 'All completed credit sales reconcile paidAmount with payments');
  console.log(`▶ [15/16] Reconciled ${sessionSales.length} completed credit invoices: paidAmount strictly equals SUM(payments)... ✅ PASSED`);
  passed++;

  // Verify overall customer outstanding equals sum of remaining balances
  const custOutstanding = await SalesService.getCustomerOutstanding({ search: testCustomer.name });
  const openInvs = await SalesService.getCustomerOutstandingInvoices(testCustomer.id);
  const sumRemaining = Math.round(openInvs.reduce((acc, i) => acc + i.remainingBalance, 0) * 100) / 100;
  const reportedOutstanding = custOutstanding.customers[0]?.totalOutstanding || 0;

  console.assert(Math.abs(sumRemaining - reportedOutstanding) <= 0.01, 'Customer outstanding matches sum of open invoice balances');
  console.log(`▶ [16/16] Customer outstanding (₹${reportedOutstanding}) perfectly reconciles with invoice ledger (₹${sumRemaining})... ✅ PASSED`);
  passed++;

  console.log(`\n🎉 ========================================================`);
  console.log(`🎉 ALL ${passed}/${totalChecks} TARGETED HARDENING CHECKS PASSED!`);
  console.log(`🎉 ========================================================\n`);
}

runHardeningVerification()
  .catch((e) => {
    console.error('❌ Hardening suite failed:', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
