import { prisma } from '../src/config/database.js';
import { SalesService } from '../src/modules/sales/sales.service.js';
import { StockService } from '../src/modules/inventory/stock.service.js';
import { PricingService } from '../src/modules/pricing/pricing.service.js';
import { BadRequestError } from '../src/common/errors/app-error.js';
import { Role, CustomerType, SaleType, PaymentMode, PaymentStatus, SaleStatus } from '@prisma/client';

async function runCreditSalesAndCollectionsTests() {
  console.log('💳 ========================================================');
  console.log('💳 POS CREDIT SALES & COLLECTIONS VERIFICATION SUITE');
  console.log('💳 ========================================================\n');

  let passed = 0;
  let total = 0;

  // 0. Setup test user, customer, and product
  const testUser = await prisma.user.findFirst({ where: { role: Role.ADMIN } });
  if (!testUser) throw new Error('No admin user found for tests');

  // Create isolated registered customer for testing
  const testCustomer = await prisma.customer.create({
    data: {
      name: `Test Credit Customer ${Date.now()}`,
      mobile: `98${Math.floor(10000000 + Math.random() * 90000000)}`,
      customerType: CustomerType.INDIAN,
      city: 'Ahmedabad',
    },
  });

  // Pick an active retail product with active price and sufficient stock
  const activePrice = await prisma.productPrice.findFirst({
    where: {
      isActive: true,
      pricingTier: SaleType.RETAIL,
      product: { isActive: true, stock: { currentBalance: { gt: 100 } } },
    },
    include: { product: { include: { stock: true } }, packConfig: true },
  });
  if (!activePrice || !activePrice.product) throw new Error('No product with active retail price found');
  const product = activePrice.product;
  const packConfigId = activePrice.packConfigId || undefined;

  const unitRate = 100; // Let's use 1 kg at rate
  console.log(`Using product: ${product.name} (Current Stock: ${product.stock?.currentBalance})`);
  console.log(`Using customer: ${testCustomer.name} (ID: ${testCustomer.id})\n`);

  // Helper assertion
  const assert = (condition: boolean, msg: string) => {
    total++;
    process.stdout.write(`▶ [${total}] ${msg}... `);
    if (!condition) {
      console.log('❌ FAILED');
      throw new Error(`Assertion failed: ${msg}`);
    }
    console.log('✅ PASSED');
    passed++;
  };

  // -------------------------------------------------------------
  // TEST 1: Walk-in Customer Credit Rejection
  // -------------------------------------------------------------
  const WALK_IN_ID = '00000000-0000-0000-0000-000000000099';
  let walkInRejected = false;
  try {
    await SalesService.createSale(
      testUser.id,
      'ADMIN',
      {
        customerId: WALK_IN_ID,
        saleType: SaleType.RETAIL,
        items: [{ productId: product.id, packConfigId, quantity: 1 }],
        paidAmount: 0, // Attempt 100% credit for Walk-in
        payments: [],
      }
    );
  } catch (err: any) {
    if (err instanceof BadRequestError && err.message.includes('registered customer')) {
      walkInRejected = true;
    }
  }
  assert(walkInRejected, 'Walk-in customer must be strictly rejected for credit / unpaid sales');

  // -------------------------------------------------------------
  // TEST 2: 100% Full Credit Sale with Registered Customer
  // -------------------------------------------------------------
  const initialStock = Number((await prisma.stock.findUnique({ where: { productId: product.id } }))?.currentBalance);

  const creditSale = await SalesService.createSale(
    testUser.id,
    'ADMIN',
    {
      customerId: testCustomer.id,
      saleType: SaleType.RETAIL,
      items: [{ productId: product.id, packConfigId, quantity: 2 }],
      paidAmount: 0,
      payments: [],
      dueDate: '2026-12-31',
      idempotencyKey: `CREDIT-SALE-${Date.now()}`,
    }
  );

  assert(creditSale.paymentStatus === PaymentStatus.UNPAID, '100% Credit sale has paymentStatus UNPAID');
  assert(Number(creditSale.paidAmount) === 0, 'Credit sale paidAmount is ₹0.00');
  assert(Number(creditSale.finalTotalAmount) > 0, 'Credit sale has positive finalTotalAmount');
  assert(creditSale.payments.length === 0, 'Credit sale has 0 upfront payment records');

  const stockAfterCreditSale = Number((await prisma.stock.findUnique({ where: { productId: product.id } }))?.currentBalance);
  assert(
    stockAfterCreditSale < initialStock,
    `Stock was deducted authoritatively on sale creation (${initialStock} -> ${stockAfterCreditSale})`
  );

  // -------------------------------------------------------------
  // TEST 3: Partial Payment Sale (e.g. 40% upfront, 60% credit balance)
  // -------------------------------------------------------------
  const quote = await PricingService.resolveCart({
    customerId: testCustomer.id,
    saleType: SaleType.RETAIL,
    items: [{ productId: product.id, packConfigId, quantity: 5 }],
  });
  const partialBillTotal = quote.finalTotalAmount;
  const upfrontPaid = Math.floor(partialBillTotal * 0.4); // 40% upfront
  const expectedRemaining = partialBillTotal - upfrontPaid;

  console.log(`Partial bill total: ₹${partialBillTotal}, Upfront Paid: ₹${upfrontPaid}, Remaining: ₹${expectedRemaining}`);

  const partialSale = await SalesService.createSale(
    testUser.id,
    'ADMIN',
    {
      customerId: testCustomer.id,
      saleType: SaleType.RETAIL,
      items: [{ productId: product.id, packConfigId, quantity: 5 }],
      paidAmount: upfrontPaid,
      payments: [{ paymentMode: PaymentMode.CASH, amount: upfrontPaid }],
      dueDate: '2026-12-15',
      idempotencyKey: `PARTIAL-SALE-${Date.now()}`,
    }
  );

  assert(partialSale.paymentStatus === PaymentStatus.PARTIAL, 'Partial sale has paymentStatus PARTIAL');
  assert(Number(partialSale.paidAmount) === upfrontPaid, `Partial sale paidAmount is ₹${upfrontPaid}`);
  assert(partialSale.payments.length === 1, 'Partial sale recorded upfront payment');
  assert(
    Number(partialSale.finalTotalAmount) > upfrontPaid,
    `Remaining balance exists (Total: ₹${partialSale.finalTotalAmount}, Paid: ₹${partialSale.paidAmount})`
  );

  // -------------------------------------------------------------
  // TEST 4: Payment Collection on Partial Sale (Zero Stock Change)
  // -------------------------------------------------------------
  const preCollectionStock = Number((await prisma.stock.findUnique({ where: { productId: product.id } }))?.currentBalance);
  const remainingOnPartial = Number(partialSale.finalTotalAmount) - upfrontPaid;
  const collectAmount1 = Math.round((remainingOnPartial / 2) * 100) / 100;

  const collection1 = await SalesService.collectPayment(
    testUser.id,
    'ADMIN',
    partialSale.id,
    {
      amount: collectAmount1,
      paymentMode: PaymentMode.UPI,
      transactionReference: 'UPI-TEST-12345',
      notes: 'Test collection instalment 1',
      idempotencyKey: `COLLECT-KEY-1-${Date.now()}`,
    }
  );

  assert(collection1.success === true, 'Payment collection succeeded');
  assert(collection1.receiptNumber.startsWith('REC-'), `Receipt generated with sequential format: ${collection1.receiptNumber}`);
  assert(collection1.sale.paymentStatus === PaymentStatus.PARTIAL, 'Sale status remains PARTIAL after partial instalment');
  assert(
    Number(collection1.sale.paidAmount) === upfrontPaid + collectAmount1,
    `Paid amount updated atomically (₹${upfrontPaid + collectAmount1})`
  );

  const postCollectionStock = Number((await prisma.stock.findUnique({ where: { productId: product.id } }))?.currentBalance);
  assert(
    preCollectionStock === postCollectionStock,
    `CRITICAL INVARIANT: Zero stock change during payment collection (${preCollectionStock} === ${postCollectionStock})`
  );

  // -------------------------------------------------------------
  // TEST 5: Idempotency Protection on Collection
  // -------------------------------------------------------------
  const dupCollection = await SalesService.collectPayment(
    testUser.id,
    'ADMIN',
    partialSale.id,
    {
      amount: collectAmount1,
      paymentMode: PaymentMode.UPI,
      transactionReference: 'UPI-TEST-12345',
      idempotencyKey: collection1.payment.idempotencyKey,
    }
  );
  assert(dupCollection.isIdempotentReplay === true, 'Duplicate collection request safely returned idempotent replay');
  assert(dupCollection.receiptNumber === collection1.receiptNumber, 'Idempotent replay returns same receipt number');

  // -------------------------------------------------------------
  // TEST 6: Overpayment Rejection
  // -------------------------------------------------------------
  let overpaymentRejected = false;
  try {
    await SalesService.collectPayment(
      testUser.id,
      'ADMIN',
      partialSale.id,
      {
        amount: 999999, // Exceeds remaining balance
        paymentMode: PaymentMode.CASH,
      }
    );
  } catch (err: any) {
    if (err instanceof BadRequestError && err.message.includes('exceeds')) {
      overpaymentRejected = true;
    }
  }
  assert(overpaymentRejected, 'Collection amount exceeding remaining balance is strictly rejected');

  // -------------------------------------------------------------
  // TEST 7: Full Settlement of Remaining Balance
  // -------------------------------------------------------------
  const remainingFinal = Math.round((Number(partialSale.finalTotalAmount) - Number(collection1.sale.paidAmount)) * 100) / 100;
  const settlement = await SalesService.collectPayment(
    testUser.id,
    'ADMIN',
    partialSale.id,
    {
      amount: remainingFinal,
      paymentMode: PaymentMode.CARD,
      notes: 'Final settlement',
    }
  );
  assert(settlement.sale.paymentStatus === PaymentStatus.PAID, 'Sale transitions to PAID upon full settlement');
  assert(
    Number(settlement.sale.paidAmount) === Number(partialSale.finalTotalAmount),
    'Paid amount equals finalTotalAmount on settlement'
  );

  // Settle attempt after already fully settled
  let settledReattemptRejected = false;
  try {
    await SalesService.collectPayment(
      testUser.id,
      'ADMIN',
      partialSale.id,
      {
        amount: 10,
        paymentMode: PaymentMode.CASH,
      }
    );
  } catch (err: any) {
    if (err instanceof BadRequestError && err.message.includes('already fully settled')) {
      settledReattemptRejected = true;
    }
  }
  assert(settledReattemptRejected, 'Collection re-attempt on fully settled invoice is rejected');

  // -------------------------------------------------------------
  // TEST 8: Customer Outstanding Aggregation Query
  // -------------------------------------------------------------
  const outstandingReport = await SalesService.getCustomerOutstanding({ search: testCustomer.name });
  assert(outstandingReport.customers.length >= 1, 'Customer outstanding report includes active customer');
  const custSummary = outstandingReport.customers.find((c) => c.customerId === testCustomer.id);
  assert(
    custSummary !== undefined && custSummary.totalOutstanding > 0,
    `Customer aggregate outstanding calculated accurately (₹${custSummary?.totalOutstanding})`
  );

  // -------------------------------------------------------------
  // TEST 9: Invoice Payment History
  // -------------------------------------------------------------
  const history = await SalesService.getInvoicePayments(partialSale.id);
  assert(history.payments.length === 3, 'Invoice payment history contains upfront payment + 2 collections');
  assert(history.payments[1].receiptNumber !== null, 'Collection payment contains sequential receipt number');

  // -------------------------------------------------------------
  // TEST 10: Cancellation Safety of Credit Sale
  // -------------------------------------------------------------
  const stockBeforeCancel = Number((await prisma.stock.findUnique({ where: { productId: product.id } }))?.currentBalance);
  const cancelResult = await SalesService.cancelSale(
    creditSale.id,
    testUser.id,
    'ADMIN',
    { reason: 'Customer requested cancellation of credit purchase' }
  );
  assert(cancelResult.saleStatus === SaleStatus.CANCELLED, 'Cancelled credit sale has status CANCELLED');

  const stockAfterCancel = Number((await prisma.stock.findUnique({ where: { productId: product.id } }))?.currentBalance);
  assert(
    stockAfterCancel > stockBeforeCancel,
    `Stock reversed back to inventory on credit sale cancellation (${stockBeforeCancel} -> ${stockAfterCancel})`
  );

  // Re-check outstanding report: cancelled sale must not be collectible
  const postCancelReport = await SalesService.getCustomerOutstandingInvoices(testCustomer.id);
  const isCancelledInOpen = postCancelReport.some((inv) => inv.id === creditSale.id);
  assert(!isCancelledInOpen, 'Cancelled credit sale is excluded from active outstanding receivables');

  console.log(`\n📊 Summary: ${passed}/${total} test checks passed successfully!\n`);
}

runCreditSalesAndCollectionsTests()
  .catch((err) => {
    console.error('Fatal test error:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
