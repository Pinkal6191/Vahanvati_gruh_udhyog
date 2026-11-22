import { prisma } from '../src/config/database';
import { SalesService } from '../src/modules/sales/sales.service';
import { ReportsService } from '../src/modules/reports/reports.service';
import { PaymentMode, SaleStatus, PaymentStatus } from '@prisma/client';

async function runRealWorldCreditWorkflows() {
  console.log('================================================================');
  console.log('REAL-WORLD CREDIT WORKFLOW & OPERATOR USABILITY VERIFICATION');
  console.log('================================================================\n');

  // 1. Fetch test users (Admin, Outlet, Production)
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true } });
  const outlet = await prisma.user.findFirst({ where: { role: 'OUTLET', isActive: true } });
  const productionUser = await prisma.user.findFirst({ where: { role: 'PRODUCTION', isActive: true } });
  if (!admin || !outlet || !productionUser) {
    throw new Error('Required test users (ADMIN, OUTLET, PRODUCTION) not found');
  }

  // 2. Fetch or create a dedicated real-world test customer
  const testMobile = `98980${Math.floor(10000 + Math.random() * 90000)}`;
  const customer = await prisma.customer.create({
    data: {
      name: 'Shree Vallabh Traders (Demo Credit)',
      mobile: testMobile,
      city: 'Nadiad',
      customerType: 'INDIAN',
      isActive: true,
    },
  });

  // 3. Find test product with sufficient stock
  const productPrice = await prisma.productPrice.findFirst({
    where: { isActive: true, pricingTier: 'RETAIL' },
    include: { product: true },
  });
  if (!productPrice) {
    throw new Error('No active retail product price found');
  }

  // Ensure ample stock
  await prisma.stock.upsert({
    where: { productId: productPrice.productId },
    update: { currentBalance: 200000 },
    create: { productId: productPrice.productId, currentBalance: 200000, minimumThreshold: 1000 },
  });

  const initialStock = await prisma.stock.findUnique({ where: { productId: productPrice.productId } });
  const initialBalance = Number(initialStock?.currentBalance);

  console.log(`[SETUP] Customer: ${customer.name} (Mobile: ${customer.mobile})`);
  console.log(`[SETUP] Product: ${productPrice.product.name} (Stock: ${initialBalance}g)\n`);

  // ==========================================================================
  // SCENARIO 1: Real-world 3-stage lifecycle (₹5,000 -> ₹2,000 upfront -> ₹1,000 UPI (+3d) -> ₹2,000 Cash (+10d))
  // ==========================================================================
  console.log('--- SCENARIO 1: Multi-stage Partial Credit Sale & Subsequent Collections ---');

  // Step 1.1: Create ₹5,000 Bill with ₹2,000 upfront Cash payment (Leaves ₹3,000 balance)
  const ratePerKg = Number(productPrice.rate) || 200;
  const neededKg = Math.round(5000 / ratePerKg);
  const totalAmountExpected = neededKg * ratePerKg;

  const sale1 = await SalesService.createSale(
    outlet.id,
    outlet.role,
    {
      customerId: customer.id,
      customerType: 'INDIAN',
      saleType: 'RETAIL',
      items: [
        {
          productId: productPrice.productId,
          packConfigId: null,
          quantity: neededKg,
          looseWeightInGrams: 1000,
        },
      ],
      payments: [
        {
          paymentMode: PaymentMode.CASH,
          amount: 2000,
          transactionReference: 'UPFRONT-CASH-REC',
        },
      ],
      paidAmount: 2000,
      dueDate: new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0],
      idempotencyKey: `scen1-sale-${Date.now()}`,
    } as any
  );

  console.log(`Step 1.1: Bill #${sale1.billNumber} created`);
  console.log(`  Grand Total: ₹${sale1.finalTotalAmount}, Paid Upfront: ₹${sale1.paidAmount}, Status: ${sale1.paymentStatus}`);
  
  const balance1 = Number(sale1.finalTotalAmount) - Number(sale1.paidAmount);
  const expectedBalance1 = totalAmountExpected - 2000;
  if (balance1 !== expectedBalance1 || sale1.paymentStatus !== PaymentStatus.PARTIAL) {
    throw new Error(`FAILURE in Step 1.1: Expected balance ₹${expectedBalance1} and PARTIAL, got ₹${balance1} and ${sale1.paymentStatus}`);
  }

  // Stock Verification after sale creation: Stock MUST decrement by neededKg * 1000
  const stockAfterSale = await prisma.stock.findUnique({ where: { productId: productPrice.productId } });
  const balanceAfterSale = Number(stockAfterSale?.currentBalance);
  const expectedDeduction = neededKg * 1000;
  console.log(`  Stock before: ${initialBalance}g -> Stock after bill creation: ${balanceAfterSale}g (Decreased by ${initialBalance - balanceAfterSale}g)`);
  if (initialBalance - balanceAfterSale !== expectedDeduction) {
    throw new Error('FAILURE: Stock was not deducted correctly on bill creation!');
  }

  // Step 1.2: Customer returns 3 days later -> Search customer by mobile in Customer Outstanding
  console.log('\nStep 1.2: Searching Customer Outstanding by Mobile ("' + customer.mobile + '")...');
  const searchResult = await SalesService.getCustomerOutstanding({ search: customer.mobile });
  const foundCust = searchResult.customers.find((c: any) => (c.customerId || c.customer_id) === customer.id);
  if (!foundCust) {
    throw new Error('FAILURE: Customer not found in Customer Outstanding dashboard!');
  }
  const custOutstandingAmt = Number((foundCust as any).totalOutstanding || (foundCust as any).total_outstanding);
  console.log(`  Found Customer: ${(foundCust as any).customerName || (foundCust as any).customer_name}, Total Outstanding: ₹${custOutstandingAmt}`);
  if (custOutstandingAmt !== expectedBalance1) {
    throw new Error(`FAILURE: Expected customer outstanding ₹${expectedBalance1}, got ₹${custOutstandingAmt}`);
  }

  // Inspect invoice-wise outstanding
  const custInvoices = await SalesService.getCustomerOutstandingInvoices(customer.id);
  const targetInvoice = custInvoices.find((inv) => inv.id === sale1.id);
  if (!targetInvoice) {
    throw new Error('FAILURE: Target invoice not found in customer invoice list!');
  }
  console.log(`  Found Invoice #${targetInvoice.billNumber}, Outstanding Balance: ₹${Number(targetInvoice.finalTotalAmount) - Number(targetInvoice.paidAmount)}`);

  // Collect ₹1,000 by UPI (simulating +3 days)
  console.log('\nStep 1.3: Collecting ₹1,000 by UPI against Invoice #' + sale1.billNumber);
  const col1 = await SalesService.collectPayment(outlet.id, outlet.role, sale1.id, {
    amount: 1000,
    paymentMode: PaymentMode.UPI,
    transactionReference: 'UPI-TXN-99887766',
    notes: 'Partial payment received at counter (+3 days)',
    idempotencyKey: `scen1-pay1-${Date.now()}`,
  });

  console.log(`  Collection 1 Success: Receipt #${col1.receiptNumber}, New Paid: ₹${col1.sale.paidAmount}, Status: ${col1.sale.paymentStatus}`);
  const remainingAfterCol1 = Number(col1.sale.finalTotalAmount) - Number(col1.sale.paidAmount);
  const expectedCol1Remaining = expectedBalance1 - 1000;
  console.log(`  Remaining Outstanding: ₹${remainingAfterCol1}`);
  if (remainingAfterCol1 !== expectedCol1Remaining || col1.sale.paymentStatus !== PaymentStatus.PARTIAL) {
    throw new Error(`FAILURE: Expected remaining balance ₹${expectedCol1Remaining} and PARTIAL, got ₹${remainingAfterCol1}`);
  }

  // Stock Verification after Collection 1: Stock MUST NOT CHANGE
  const stockAfterCol1 = await prisma.stock.findUnique({ where: { productId: productPrice.productId } });
  if (Number(stockAfterCol1?.currentBalance) !== balanceAfterSale) {
    throw new Error('FAILURE: Stock changed during payment collection! Stock MUST NOT change during collection.');
  }
  console.log(`  Stock Check: ${stockAfterCol1?.currentBalance}g (Strictly unchanged, 0 stock movement)`);

  // Step 1.4: Customer returns 10 days later -> Collect final remaining balance by Cash
  console.log('\nStep 1.4: Collecting final ₹' + remainingAfterCol1 + ' by Cash against Invoice #' + sale1.billNumber);
  const col2 = await SalesService.collectPayment(outlet.id, outlet.role, sale1.id, {
    amount: remainingAfterCol1,
    paymentMode: PaymentMode.CASH,
    transactionReference: null,
    notes: 'Final settlement in cash (+10 days)',
    idempotencyKey: `scen1-pay2-${Date.now()}`,
  });

  console.log(`  Collection 2 Success: Receipt #${col2.receiptNumber}, New Paid: ₹${col2.sale.paidAmount}, Status: ${col2.sale.paymentStatus}`);
  const remainingAfterCol2 = Number(col2.sale.finalTotalAmount) - Number(col2.sale.paidAmount);
  console.log(`  Final Outstanding: ₹${remainingAfterCol2}`);
  if (remainingAfterCol2 !== 0 || col2.sale.paymentStatus !== PaymentStatus.PAID) {
    throw new Error(`FAILURE: Expected remaining balance ₹0 and PAID, got ₹${remainingAfterCol2}`);
  }

  // Stock Verification after Collection 2: Stock MUST NOT CHANGE
  const stockAfterCol2 = await prisma.stock.findUnique({ where: { productId: productPrice.productId } });
  if (Number(stockAfterCol2?.currentBalance) !== balanceAfterSale) {
    throw new Error('FAILURE: Stock changed during final payment collection!');
  }
  console.log(`  Stock Check: ${stockAfterCol2?.currentBalance}g (Strictly unchanged, 0 stock movement)`);

  // Step 1.5: Confirm complete audit history of all 3 payments on Invoice #1
  const fullSale1 = await prisma.sale.findUnique({
    where: { id: sale1.id },
    include: { payments: { orderBy: { createdAt: 'asc' } } },
  });

  console.log(`\nStep 1.5: Verifying all payment rows recorded on Invoice #${sale1.billNumber}:`);
  console.log(`  Total Payments Recorded: ${fullSale1?.payments.length}`);
  fullSale1?.payments.forEach((p, idx) => {
    console.log(`    Payment [${idx + 1}]: Mode=${p.paymentMode}, Amount=₹${p.amount}, Receipt=${p.receiptNumber || 'None (Upfront)'}, Ref=${p.transactionReference || 'N/A'}, Date=${p.createdAt.toISOString()}`);
  });

  if (fullSale1?.payments.length !== 3) {
    throw new Error(`FAILURE: Expected 3 payment rows, found ${fullSale1?.payments.length}`);
  }
  const sumPayments = fullSale1.payments.reduce((acc, p) => acc + Number(p.amount), 0);
  if (sumPayments !== totalAmountExpected || Number(fullSale1.paidAmount) !== totalAmountExpected) {
    throw new Error(`FAILURE: Mathematical discrepancy! sum(payments)=${sumPayments}, sale.paidAmount=${fullSale1.paidAmount}`);
  }

  // Confirm customer outstanding now excludes this invoice
  const custOutstandingAfter = await SalesService.getCustomerOutstandingInvoices(customer.id);
  const foundInUnpaid = custOutstandingAfter.find((i) => i.id === sale1.id);
  if (foundInUnpaid) {
    throw new Error('FAILURE: Settled invoice still appears in active customer outstanding list!');
  }
  console.log('  Confirmed: Invoice #' + sale1.billNumber + ' successfully dropped off outstanding receivables list.');
  console.log('✅ SCENARIO 1 100% PASSED!\n');

  // ==========================================================================
  // SCENARIO 2: 100% Pay Later (Fully Unpaid) Sale & Settlement
  // ==========================================================================
  console.log('--- SCENARIO 2: 100% Pay Later Credit Sale and Subsequent Settlement ---');
  const sale2 = await SalesService.createSale(
    outlet.id,
    outlet.role,
    {
      customerId: customer.id,
      customerType: 'INDIAN',
      saleType: 'RETAIL',
      items: [
        {
          productId: productPrice.productId,
          packConfigId: null,
          quantity: 1,
          looseWeightInGrams: 1000,
        },
      ],
      payments: [], // 0 payments upfront
      paidAmount: 0,
      dueDate: new Date(Date.now() + 5 * 86400000).toISOString().split('T')[0],
      idempotencyKey: `scen2-sale-${Date.now()}`,
    } as any
  );

  const sale2Total = Number(sale2.finalTotalAmount);
  console.log(`Step 2.1: Created 100% Pay Later Bill #${sale2.billNumber}, Total: ₹${sale2Total}, Status: ${sale2.paymentStatus}`);
  if (Number(sale2.paidAmount) !== 0 || sale2.paymentStatus !== PaymentStatus.UNPAID) {
    throw new Error('FAILURE: 100% Pay later bill must have paidAmount=0 and paymentStatus=UNPAID');
  }

  // Collect in full by Card
  console.log(`Step 2.2: Customer settles full ₹${sale2Total} by Card...`);
  const colCard = await SalesService.collectPayment(admin.id, admin.role, sale2.id, {
    amount: sale2Total,
    paymentMode: PaymentMode.CARD,
    transactionReference: 'POS-SWIPE-44332211',
    idempotencyKey: `scen2-pay-${Date.now()}`,
  });

  console.log(`  Settlement Success: Receipt #${colCard.receiptNumber}, Status: ${colCard.sale.paymentStatus}`);
  if (colCard.sale.paymentStatus !== PaymentStatus.PAID || Number(colCard.sale.paidAmount) !== sale2Total) {
    throw new Error('FAILURE: Full card settlement did not mark sale as PAID');
  }
  console.log('✅ SCENARIO 2 100% PASSED!\n');

  // ==========================================================================
  // SCENARIO 3: Overdue Payment Collection (Aging & Post-Due-Date Handling)
  // ==========================================================================
  console.log('--- SCENARIO 3: Overdue Invoice & Post-Due-Date Collection ---');
  // Create an invoice with a past due date (14 days ago)
  const overdueDueDate = new Date(Date.now() - 14 * 86400000);
  const overdueSale = await prisma.sale.create({
    data: {
      billNumber: `VGU-OVERDUE-${Date.now()}`,
      customerId: customer.id,
      customerNameSnapshot: customer.name,
      customerMobileSnapshot: customer.mobile,
      customerTypeSnapshot: 'INDIAN',
      saleType: 'RETAIL',
      totalItemsCount: 1,
      subtotalAmount: 1200,
      finalTotalAmount: 1200,
      paidAmount: 0,
      paymentStatus: PaymentStatus.UNPAID,
      saleStatus: SaleStatus.COMPLETED,
      dueDate: overdueDueDate,
      createdBy: outlet.id,
      items: {
        create: {
          productId: productPrice.productId,
          quantity: 2,
          unitRate: 600,
          subtotal: 1200,
          total: 1200,
          productNameSnapshot: productPrice.product.name,
          unitSymbolSnapshot: 'kg',
          weightOrPackSnapshot: '1 kg',
          baseWeightDeducted: 2,
        },
      },
    },
  });

  console.log(`Step 3.1: Created Overdue Bill #${overdueSale.billNumber} (Due Date was: ${overdueDueDate.toISOString().split('T')[0]})`);

  // Check Aging in Outstanding Invoices Report
  const agingReport = await ReportsService.getOutstandingInvoicesReport({
    customerId: customer.id,
    agingBucket: 'ALL',
  });

  const reportedOverdue = agingReport.items.find((i) => i.id === overdueSale.id);
  console.log(`  Reported in Aging Report: Aging Days = ${reportedOverdue?.agingDays}, Bucket = ${reportedOverdue?.agingBucket}`);
  if (!reportedOverdue || reportedOverdue.agingDays < 14) {
    throw new Error(`FAILURE: Overdue invoice not categorized properly in aging report!`);
  }

  // Operator collects overdue payment today
  console.log('Step 3.2: Operator collects payment on overdue bill today...');
  const overdueCollection = await SalesService.collectPayment(outlet.id, outlet.role, overdueSale.id, {
    amount: 1200,
    paymentMode: PaymentMode.CASH,
    notes: 'Late payment collected with grace period',
    idempotencyKey: `scen3-overdue-pay-${Date.now()}`,
  });

  console.log(`  Late Payment Collected: Receipt #${overdueCollection.receiptNumber}, Status: ${overdueCollection.sale.paymentStatus}`);
  if (overdueCollection.sale.paymentStatus !== PaymentStatus.PAID) {
    throw new Error('FAILURE: Overdue invoice did not settle to PAID');
  }
  console.log('✅ SCENARIO 3 100% PASSED!\n');

  // ==========================================================================
  // SCENARIO 4: Multiple Unpaid Invoices for Same Customer (Isolated Matching)
  // ==========================================================================
  console.log('--- SCENARIO 4: Multiple Invoices for Same Customer (Zero Cross-Contamination) ---');
  // Create Invoice A (₹1,000)
  const invA = await prisma.sale.create({
    data: {
      billNumber: `VGU-INVA-${Date.now()}`,
      customerId: customer.id,
      customerNameSnapshot: customer.name,
      customerMobileSnapshot: customer.mobile,
      customerTypeSnapshot: 'INDIAN',
      saleType: 'RETAIL',
      totalItemsCount: 1,
      subtotalAmount: 1000,
      finalTotalAmount: 1000,
      paidAmount: 0,
      paymentStatus: PaymentStatus.UNPAID,
      saleStatus: SaleStatus.COMPLETED,
      createdBy: outlet.id,
      items: {
        create: {
          productId: productPrice.productId,
          quantity: 1,
          unitRate: 1000,
          subtotal: 1000,
          total: 1000,
          productNameSnapshot: productPrice.product.name,
          unitSymbolSnapshot: 'kg',
          weightOrPackSnapshot: '1 kg',
          baseWeightDeducted: 1,
        },
      },
    },
  });

  // Create Invoice B (₹2,500)
  const invB = await prisma.sale.create({
    data: {
      billNumber: `VGU-INVB-${Date.now()}`,
      customerId: customer.id,
      customerNameSnapshot: customer.name,
      customerMobileSnapshot: customer.mobile,
      customerTypeSnapshot: 'INDIAN',
      saleType: 'RETAIL',
      totalItemsCount: 1,
      subtotalAmount: 2500,
      finalTotalAmount: 2500,
      paidAmount: 0,
      paymentStatus: PaymentStatus.UNPAID,
      saleStatus: SaleStatus.COMPLETED,
      createdBy: outlet.id,
      items: {
        create: {
          productId: productPrice.productId,
          quantity: 1,
          unitRate: 2500,
          subtotal: 2500,
          total: 2500,
          productNameSnapshot: productPrice.product.name,
          unitSymbolSnapshot: 'kg',
          weightOrPackSnapshot: '1 kg',
          baseWeightDeducted: 1,
        },
      },
    },
  });

  console.log(`Step 4.1: Created Invoice A #${invA.billNumber} (₹1,000) and Invoice B #${invB.billNumber} (₹2,500)`);

  const initialSalesCount = await prisma.sale.count();

  // Collect ₹1,000 against Invoice A specifically
  console.log(`Step 4.2: Applying ₹1,000 payment specifically to Invoice A #${invA.billNumber}...`);
  await SalesService.collectPayment(outlet.id, outlet.role, invA.id, {
    amount: 1000,
    paymentMode: PaymentMode.UPI,
    idempotencyKey: `scen4-pay-A-${Date.now()}`,
  });

  // Verify Invoice A is PAID
  const verifiedInvA = await prisma.sale.findUnique({ where: { id: invA.id } });
  // Verify Invoice B is UNTOUCHED
  const verifiedInvB = await prisma.sale.findUnique({ where: { id: invB.id } });
  const finalSalesCount = await prisma.sale.count();

  console.log(`  Invoice A: paidAmount = ₹${verifiedInvA?.paidAmount}, status = ${verifiedInvA?.paymentStatus}`);
  console.log(`  Invoice B: paidAmount = ₹${verifiedInvB?.paidAmount}, status = ${verifiedInvB?.paymentStatus}`);
  console.log(`  Sales Table Count: Before = ${initialSalesCount}, After = ${finalSalesCount} (Zero new sale created)`);

  if (Number(verifiedInvA?.paidAmount) !== 1000 || verifiedInvA?.paymentStatus !== PaymentStatus.PAID) {
    throw new Error('FAILURE: Invoice A was not updated properly!');
  }
  if (Number(verifiedInvB?.paidAmount) !== 0 || verifiedInvB?.paymentStatus !== PaymentStatus.UNPAID) {
    throw new Error('FAILURE: Cross-contamination! Invoice B was improperly mutated!');
  }
  if (finalSalesCount !== initialSalesCount) {
    throw new Error('FAILURE: A new sale was erroneously created during collection!');
  }
  console.log('✅ SCENARIO 4 100% PASSED: Invoices are strictly isolated, zero new sales created.\n');

  // ==========================================================================
  // SCENARIO 5: Permissions Verification (Admin/Outlet allowed, Production forbidden)
  // ==========================================================================
  console.log('--- SCENARIO 5: Role-based Authorization Matrix ---');
  // Admin collection: ALLOWED
  const adminAllowed = await SalesService.collectPayment(admin.id, admin.role, invB.id, {
    amount: 500,
    paymentMode: PaymentMode.CASH,
    idempotencyKey: `scen5-admin-pay-${Date.now()}`,
  });
  console.log(`  Admin Permission Check: SUCCESS (Receipt #${adminAllowed.receiptNumber})`);

  // Outlet collection: ALLOWED
  const outletAllowed = await SalesService.collectPayment(outlet.id, outlet.role, invB.id, {
    amount: 500,
    paymentMode: PaymentMode.CASH,
    idempotencyKey: `scen5-outlet-pay-${Date.now()}`,
  });
  console.log(`  Outlet Permission Check: SUCCESS (Receipt #${outletAllowed.receiptNumber})`);

  // Production collection: FORBIDDEN
  let productionBlocked = false;
  try {
    await SalesService.collectPayment(productionUser.id, productionUser.role, invB.id, {
      amount: 500,
      paymentMode: PaymentMode.CASH,
      idempotencyKey: `scen5-prod-pay-${Date.now()}`,
    });
  } catch (err: any) {
    if (err.statusCode === 403 || err.name === 'ForbiddenError') {
      productionBlocked = true;
      console.log(`  Production Permission Check: CORRECTLY BLOCKED (${err.message})`);
    } else {
      throw err;
    }
  }

  if (!productionBlocked) {
    throw new Error('FAILURE: Production user was not blocked from collecting payments!');
  }
  console.log('✅ SCENARIO 5 100% PASSED: Admin/Outlet authorized, Production strictly rejected.\n');

  console.log('================================================================');
  console.log('ALL 5 REAL-WORLD CREDIT & USABILITY SCENARIOS PASSED 100%!');
  console.log('================================================================');
}

runRealWorldCreditWorkflows()
  .catch((err) => {
    console.error('VERIFICATION ERROR:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
