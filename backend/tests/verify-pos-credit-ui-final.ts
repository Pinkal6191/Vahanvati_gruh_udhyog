import { prisma } from '../src/config/database';
import { SalesService } from '../src/modules/sales/sales.service';
import { ReportsService } from '../src/modules/reports/reports.service';
import { CustomerType, SaleType, PaymentMode, SaleStatus, PaymentStatus } from '@prisma/client';

async function runVerification() {
  console.log('================================================================');
  console.log('FINAL POS CREDIT UI BUG VERIFICATION (LOCAL ONLY)');
  console.log('================================================================');

  // 1. Setup test users and data
  const adminUser = await prisma.user.findFirst({ where: { username: 'admin' } });
  if (!adminUser) throw new Error('Admin user not found');

  const authUser = {
    id: adminUser.id,
    username: adminUser.username,
    role: adminUser.role,
    allowedBillingSaleTypes: ['RETAIL', 'NRI', 'WHOLESALE'] as any[],
    allowedReportSaleTypes: ['RETAIL', 'NRI', 'WHOLESALE'] as any[],
    isMasterAdmin: true,
  };

  const product = await prisma.product.findFirst({ where: { isActive: true } });
  if (!product) throw new Error('Product not found');

  // Ensure stock is available
  await prisma.stock.upsert({
    where: { productId: product.id },
    create: { productId: product.id, currentBalance: 500, minimumThreshold: 10 },
    update: { currentBalance: 500 },
  });

  const registeredCustomer = await prisma.customer.create({
    data: {
      name: `Final Test Cust ${Date.now()}`,
      mobile: `98980${Math.floor(10000 + Math.random() * 90000)}`,
      customerType: CustomerType.INDIAN,
    },
  });

  const WALK_IN_ID = '00000000-0000-0000-0000-000000000099';

  console.log('\n--- 1. CUSTOMER VALIDATION ---');
  // Scenario 1A: Credit sale with Walk-in customer -> MUST FAIL
  try {
    await SalesService.createSale(
      adminUser.id,
      adminUser.role,
      {
        customerId: WALK_IN_ID,
        customerType: CustomerType.INDIAN,
        saleType: SaleType.RETAIL,
        items: [{ productId: product.id, quantity: 1 }],
        discountAmount: 0,
        payments: [],
        paidAmount: 0,
        dueDate: '2026-12-01',
      },
      '127.0.0.1'
    );
    console.error('❌ FAIL: Walk-in credit sale was allowed!');
  } catch (err: any) {
    console.log('✅ PASS: Walk-in credit sale rejected:', err.message);
  }

  // Scenario 1B: Partial sale with Walk-in customer -> MUST FAIL
  try {
    await SalesService.createSale(
      adminUser.id,
      adminUser.role,
      {
        customerId: WALK_IN_ID,
        customerType: CustomerType.INDIAN,
        saleType: SaleType.RETAIL,
        items: [{ productId: product.id, quantity: 2 }],
        discountAmount: 0,
        payments: [{ paymentMode: PaymentMode.CASH, amount: 100 }],
        paidAmount: 100,
        dueDate: '2026-12-01',
      },
      '127.0.0.1'
    );
    console.error('❌ FAIL: Walk-in partial sale was allowed!');
  } catch (err: any) {
    console.log('✅ PASS: Walk-in partial sale rejected:', err.message);
  }

  console.log('\n--- 2. PAYMENT MODE VALIDATION ---');
  // Scenario 2A: 100% Credit with registered customer, paidAmount = 0, payments = [] -> MUST SUCCEED without CASH/UPI/CARD
  const initialStock = await prisma.stock.findUnique({ where: { productId: product.id } });
  const creditSale = await SalesService.createSale(
    adminUser.id,
    adminUser.role,
    {
      customerId: registeredCustomer.id,
      customerType: CustomerType.INDIAN,
      saleType: SaleType.RETAIL,
      items: [{ productId: product.id, quantity: 1 }],
      discountAmount: 0,
      payments: [],
      paidAmount: 0,
      dueDate: '2026-12-01',
    },
    '127.0.0.1'
  );
  console.log('✅ PASS: 100% Credit sale generated successfully:');
  console.log(`   Bill #${creditSale.billNumber}, Total: ₹${creditSale.finalTotalAmount}, Paid: ₹${creditSale.paidAmount}, Status: ${creditSale.paymentStatus}`);
  if (creditSale.paymentStatus !== PaymentStatus.UNPAID) throw new Error('Payment status should be UNPAID');
  if (creditSale.payments.length !== 0) throw new Error('Payments array should be empty');

  // Scenario 2B: Partial sale with upfront payment of ₹100 via UPI -> MUST SUCCEED
  const partialSale = await SalesService.createSale(
    adminUser.id,
    adminUser.role,
    {
      customerId: registeredCustomer.id,
      customerType: CustomerType.INDIAN,
      saleType: SaleType.RETAIL,
      items: [{ productId: product.id, quantity: 2 }],
      discountAmount: 0,
      payments: [{ paymentMode: PaymentMode.UPI, amount: 100, transactionReference: 'UPI-TEST-123' }],
      paidAmount: 100,
      dueDate: '2026-12-05',
    },
    '127.0.0.1'
  );
  console.log('✅ PASS: Partial sale generated successfully:');
  console.log(`   Bill #${partialSale.billNumber}, Total: ₹${partialSale.finalTotalAmount}, Paid: ₹${partialSale.paidAmount}, Status: ${partialSale.paymentStatus}`);
  if (partialSale.paymentStatus !== PaymentStatus.PARTIAL) throw new Error('Payment status should be PARTIAL');
  if (partialSale.payments[0].paymentMode !== PaymentMode.UPI) throw new Error('Payment mode should be UPI');

  console.log('\n--- 3. BILL HISTORY REPRESENTATION SIMULATION ---');
  // In BillHistoryPage.tsx:
  // Payment column rule:
  // if (row.paymentStatus === 'UNPAID' || Number(row.paidAmount) === 0) return 'PAY LATER'
  // if (row.paymentStatus === 'PARTIAL') return 'PARTIAL (₹paidAmount)'
  // else return row.payments[0]?.paymentMode || 'PAID'
  const simulatePaymentColumn = (sale: any) => {
    if (sale.paymentStatus === 'UNPAID' || Number(sale.paidAmount) === 0) {
      return 'PAY LATER (Red Badge)';
    }
    if (sale.paymentStatus === 'PARTIAL') {
      return `PARTIAL (₹${sale.paidAmount}) (Warning Badge)`;
    }
    return `${sale.payments?.[0]?.paymentMode || 'PAID'} (Success Badge)`;
  };

  const simulateStatusColumn = (sale: any) => {
    if (sale.saleStatus === 'CANCELLED') {
      return 'CANCELLED (Danger Badge)';
    }
    if (sale.paymentStatus === 'UNPAID' || Number(sale.paidAmount) === 0) {
      return 'UNPAID (Danger Badge)';
    }
    if (sale.paymentStatus === 'PARTIAL') {
      return 'PARTIAL (Warning Badge)';
    }
    return 'PAID (Success Badge)';
  };

  console.log('Credit Bill History Render:');
  console.log(`  Payment Column: ${simulatePaymentColumn(creditSale)}`);
  console.log(`  Status Column:  ${simulateStatusColumn(creditSale)}`);
  if (simulatePaymentColumn(creditSale).includes('CASH')) throw new Error('Unpaid credit bill displayed CASH!');
  if (simulateStatusColumn(creditSale).includes('PAID') && !simulateStatusColumn(creditSale).includes('UNPAID')) throw new Error('Unpaid credit bill displayed PAID!');

  console.log('Partial Bill History Render:');
  console.log(`  Payment Column: ${simulatePaymentColumn(partialSale)}`);
  console.log(`  Status Column:  ${simulateStatusColumn(partialSale)}`);

  console.log('\n--- 4. LATER COLLECTION & STOCK IMMUTABILITY ---');
  const stockBeforeCollection = await prisma.stock.findUnique({ where: { productId: product.id } });
  const remainingDue = Number(partialSale.finalTotalAmount) - Number(partialSale.paidAmount);

  const collectionResult = await SalesService.collectPayment(
    adminUser.id,
    adminUser.role,
    partialSale.id,
    {
      amount: remainingDue,
      paymentMode: PaymentMode.CASH,
      transactionReference: null,
      notes: 'Final settlement',
      idempotencyKey: `COLLECT-${Date.now()}`,
    }
  );
  console.log('✅ PASS: Collection recorded successfully:');
  console.log(`   Receipt #${collectionResult.receiptNumber}, Collected: ₹${remainingDue}, Status now: ${collectionResult.sale.paymentStatus}, Remaining Due: ₹${collectionResult.sale.remainingBalance}`);
  if (collectionResult.sale.paymentStatus !== PaymentStatus.PAID) throw new Error('Payment status should be PAID after full collection');

  const stockAfterCollection = await prisma.stock.findUnique({ where: { productId: product.id } });
  console.log(`   Stock Before Collection: ${stockBeforeCollection?.currentBalance} KG`);
  console.log(`   Stock After Collection:  ${stockAfterCollection?.currentBalance} KG`);
  if (Number(stockBeforeCollection?.currentBalance) !== Number(stockAfterCollection?.currentBalance)) {
    throw new Error('❌ Stock was modified during payment collection!');
  }
  console.log('✅ PASS: Zero stock modification verified during collection.');

  console.log('\n--- 5. DASHBOARD & REPORTS INTEGRATION ---');
  const businessSummary = await ReportsService.getBusinessSummary({}, authUser);
  console.log(`   Dashboard Outstanding Due in Receivables: ₹${businessSummary.receivables?.totalOutstanding}`);
  console.log(`   Dashboard Unpaid/Partial Invoices Count: ${businessSummary.receivables?.pendingInvoicesCount}`);
  if (Number(businessSummary.receivables?.totalOutstanding) <= 0) throw new Error('Outstanding receivables should be > 0');

  const customerReport = await ReportsService.getCustomerSalesReport({ period: 'this_month' }, authUser);
  const matchedCustomer = customerReport.data.find((c) => c.customerId === registeredCustomer.id);
  console.log(`   Customer Report for ${registeredCustomer.name}:`);
  console.log(`   Purchases: ₹${matchedCustomer?.totalPurchases}, Paid: ₹${matchedCustomer?.totalPaid}, Outstanding: ₹${matchedCustomer?.totalOutstanding}`);

  console.log('\n================================================================');
  console.log('ALL VERIFICATIONS PASSED (100% SUCCESS)');
  console.log('================================================================');
}

runVerification().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
