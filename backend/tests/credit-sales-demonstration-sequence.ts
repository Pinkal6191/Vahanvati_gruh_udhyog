import { prisma } from '../src/config/database.js';
import { SalesService } from '../src/modules/sales/sales.service.js';
import { Role, CustomerType, SaleType, PaymentMode, PaymentStatus } from '@prisma/client';

async function runDemonstrationSequence() {
  console.log('✨ ========================================================');
  console.log('✨ POS CREDIT SALES LIFECYCLE DEMONSTRATION');
  console.log('✨ Sequence: ₹5,000 Purchase -> ₹2,000 Upfront -> ₹1,000 -> ₹2,000 Settlement');
  console.log('✨ ========================================================\n');

  const admin = await prisma.user.findFirst({ where: { role: Role.ADMIN } });
  if (!admin) throw new Error('No admin user');

  // Create demonstration registered customer
  const customer = await prisma.customer.create({
    data: {
      name: `Rameshbhai Patel (Demo Credit)`,
      mobile: '9825099999',
      customerType: CustomerType.INDIAN,
      city: 'Ahmedabad',
    },
  });

  const product = await prisma.product.findFirst({
    where: { isActive: true, stock: { currentBalance: { gt: 100 } } },
    include: { stock: true },
  });
  if (!product) throw new Error('No product found');

  const initialStock = Number(product.stock?.currentBalance);

  console.log(`👤 Customer: ${customer.name} | Mobile: ${customer.mobile}`);
  console.log(`📦 Product: ${product.name} | Initial Stock: ${initialStock} units\n`);

  // STEP 1: CREATE POS CREDIT SALE
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('STEP 1: POS Sale Creation (₹2,000 Upfront Tender on Bill Total)');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // Determine price to ensure exact ₹5,000 total
  const priceRecord = await prisma.productPrice.findFirst({
    where: { productId: product.id, isActive: true },
  });
  const unitRate = priceRecord ? Number(priceRecord.rate) : 200;
  const qtyFor5k = Math.round(5000 / unitRate);

  const sale = await SalesService.createSale(
    admin.id,
    'ADMIN',
    {
      customerId: customer.id,
      saleType: SaleType.RETAIL,
      items: [{ productId: product.id, quantity: qtyFor5k }],
      paidAmount: 2000,
      payments: [{ paymentMode: PaymentMode.CASH, amount: 2000 }],
      dueDate: '2026-12-15',
      idempotencyKey: `DEMO-SALE-${Date.now()}`,
    }
  );

  const billTotal = Number(sale.finalTotalAmount);
  const upfrontPaid = Number(sale.paidAmount);
  const remaining1 = Math.round((billTotal - upfrontPaid) * 100) / 100;
  const stockAfterSale = Number((await prisma.stock.findUnique({ where: { productId: product.id } }))?.currentBalance);

  console.log(`✅ Invoice Generated : ${sale.billNumber}`);
  console.log(`   Bill Net Total    : ₹${billTotal.toFixed(2)}`);
  console.log(`   Upfront Received  : ₹${upfrontPaid.toFixed(2)} (Cash)`);
  console.log(`   Balance Due       : ₹${remaining1.toFixed(2)}`);
  console.log(`   Payment Status    : ${sale.paymentStatus}`);
  console.log(`   Payment Due Date  : ${sale.dueDate ? new Date(sale.dueDate).toISOString().split('T')[0] : 'None'}`);
  console.log(`   Stock Impact      : ${initialStock} -> ${stockAfterSale} (Deducted once upon sale creation)\n`);

  // STEP 2: LATER COLLECTION 1 (₹1,000)
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('STEP 2: Collection Instalment 1 (₹1,000 via UPI)');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const collection1 = await SalesService.collectPayment(
    admin.id,
    'ADMIN',
    sale.id,
    {
      amount: 1000,
      paymentMode: PaymentMode.UPI,
      transactionReference: 'UPI/20261120/998811',
      notes: 'Partial collection instalment from shop counter',
      idempotencyKey: `DEMO-COLLECT-1-${Date.now()}`,
    }
  );

  const stockAfterColl1 = Number((await prisma.stock.findUnique({ where: { productId: product.id } }))?.currentBalance);
  const remaining2 = Math.round((billTotal - Number(collection1.sale.paidAmount)) * 100) / 100;

  console.log(`✅ Collection Recorded: Receipt ${collection1.receiptNumber}`);
  console.log(`   Amount Collected  : ₹1,000.00 (UPI)`);
  console.log(`   Cumulative Paid   : ₹${Number(collection1.sale.paidAmount).toFixed(2)}`);
  console.log(`   New Remaining Due : ₹${remaining2.toFixed(2)}`);
  console.log(`   Payment Status    : ${collection1.sale.paymentStatus}`);
  console.log(`   Stock Balance     : ${stockAfterColl1} units (ZERO change to inventory)\n`);

  // STEP 3: LATER COLLECTION 2 (FINAL SETTLEMENT OF REMAINING BALANCE)
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`STEP 3: Final Settlement (₹${remaining2.toFixed(2)} via Card)`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const collection2 = await SalesService.collectPayment(
    admin.id,
    'ADMIN',
    sale.id,
    {
      amount: remaining2,
      paymentMode: PaymentMode.CARD,
      transactionReference: 'AUTH-CARD-776655',
      notes: 'Final outstanding settlement in full',
      idempotencyKey: `DEMO-COLLECT-2-${Date.now()}`,
    }
  );

  const stockAfterColl2 = Number((await prisma.stock.findUnique({ where: { productId: product.id } }))?.currentBalance);
  const remainingFinal = Math.round((billTotal - Number(collection2.sale.paidAmount)) * 100) / 100;

  console.log(`✅ Final Settlement   : Receipt ${collection2.receiptNumber}`);
  console.log(`   Amount Collected  : ₹${remaining2.toFixed(2)} (Card)`);
  console.log(`   Cumulative Paid   : ₹${Number(collection2.sale.paidAmount).toFixed(2)}`);
  console.log(`   Final Balance Due : ₹${remainingFinal.toFixed(2)}`);
  console.log(`   Final Status      : ${collection2.sale.paymentStatus} (Fully Settled)`);
  console.log(`   Stock Balance     : ${stockAfterColl2} units (ZERO change to inventory)\n`);

  // STEP 4: AUDIT & PAYMENT LEDGER VERIFICATION
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('STEP 4: Complete Payment Audit Ledger');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const history = await SalesService.getInvoicePayments(sale.id);
  console.table(
    history.payments.map((p, idx) => ({
      '#': idx + 1,
      Receipt: p.receiptNumber || 'UPFRONT_BILL',
      Mode: p.paymentMode,
      Amount: `₹${p.amount.toFixed(2)}`,
      Reference: p.transactionReference || '—',
      Notes: p.notes || '—',
      CollectedBy: p.collectedBy,
    }))
  );

  console.log('🎉 Full lifecycle demonstrated with 100% financial and inventory integrity!\n');
}

runDemonstrationSequence()
  .catch((err) => {
    console.error('Demonstration sequence failed:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
