import { describe, it, after } from 'node:test';
import assert from 'node:assert';
import { PrismaClient, SaleType, PaymentMode, ProductionStatus } from '@prisma/client';
import { PricingService } from '../src/modules/pricing/pricing.service.js';
import { ProductionService } from '../src/modules/production/production.service.js';
import { SalesService } from '../src/modules/sales/sales.service.js';
import { exportProductSalesReportToPdf, exportStockReportToPdf } from '../src/modules/reports/reports.pdf.js';
import { exportProductSalesReportToExcel, exportStockReportToExcel } from '../src/modules/reports/reports.excel.js';

const prisma = new PrismaClient();

describe('Packet / Non-Weight Product Support (Papad na Gulla)', () => {
  let createdProductId: string | null = null;
  let createdSaleId: string | null = null;
  let createdProductionId: string | null = null;

  after(async () => {
    try {
      if (createdSaleId) {
        await prisma.stockMovement.deleteMany({ where: { referenceId: createdSaleId } });
        await prisma.payment.deleteMany({ where: { saleId: createdSaleId } });
        await prisma.saleItem.deleteMany({ where: { saleId: createdSaleId } });
        await prisma.sale.deleteMany({ where: { id: createdSaleId } });
      }
      if (createdProductionId) {
        await prisma.stockMovement.deleteMany({ where: { referenceId: createdProductionId } });
        await prisma.productionEntry.deleteMany({ where: { id: createdProductionId } });
      }
      if (createdProductId) {
        await prisma.stockMovement.deleteMany({ where: { productId: createdProductId } });
        await prisma.stock.deleteMany({ where: { productId: createdProductId } });
        await prisma.productPrice.deleteMany({ where: { productId: createdProductId } });
        await prisma.product.deleteMany({ where: { id: createdProductId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('verifies seeded Papad na Gulla product exists with Packet unit and Rs. 20 across RETAIL/NRI/WHOLESALE', async () => {
    const prod = await prisma.product.findFirst({
      where: { code: 'PAPAD_GULLA' },
      include: {
        primaryUnit: true,
        prices: { where: { isActive: true, packConfigId: null } },
      },
    });

    assert.ok(prod, 'PAPAD_GULLA must exist in database');
    assert.strictEqual(prod!.name, 'Papad na Gulla');
    assert.strictEqual(prod!.gujaratiName, 'પાપડ ના ગુલ્લા');
    assert.strictEqual(prod!.isLooseWeightAllowed, false);
    assert.strictEqual(prod!.primaryUnit.symbol, 'Packet');
    assert.strictEqual(prod!.primaryUnit.isWeightBased, false);

    for (const tier of [SaleType.RETAIL, SaleType.NRI, SaleType.WHOLESALE]) {
      const resolved = await PricingService.resolveApplicablePrice({
        productId: prod!.id,
        saleType: tier,
        quantity: 3,
      });
      assert.strictEqual(resolved.unitRate, 20, `${tier} unitRate should be 20`);
      assert.strictEqual(resolved.totalAmount, 60, `${tier} 3 packets total should be 60`);
      assert.strictEqual(resolved.baseWeightDeducted, 3, 'Packet deduction must equal quantity');
      assert.strictEqual(resolved.weightOrPackName, 'Packet');
      assert.strictEqual(resolved.unitSymbol, 'Packet');
    }
  });

  it('runs end-to-end Production (Packets) -> POS Sale (no looseWeightInGrams) -> Report Exports', async () => {
    const packetUnit = await prisma.unit.findFirst({
      where: { symbol: 'Packet', isWeightBased: false },
    });
    const kgUnit = await prisma.unit.findFirst({
      where: { symbol: 'kg', isWeightBased: true },
    });
    const subcat = await prisma.subcategory.findFirst();
    const admin = await prisma.user.findFirst({ where: { role: 'ADMIN' } });

    assert.ok(packetUnit, 'Packet unit must exist');
    assert.ok(kgUnit, 'kg unit must exist');
    assert.ok(subcat, 'Subcategory must exist');
    assert.ok(admin, 'Admin user must exist');

    const testCode = `TEST_PACKET_${Date.now()}`;
    const product = await prisma.product.create({
      data: {
        name: 'Test Papad Gulla',
        gujaratiName: 'ટેસ્ટ પાપડ ગુલ્લા',
        code: testCode,
        subcategoryId: subcat!.id,
        primaryUnitId: packetUnit!.id,
        isLooseWeightAllowed: false,
        isActive: true,
        stock: {
          create: { currentBalance: 0, minimumThreshold: 5 },
        },
        prices: {
          create: [
            { pricingTier: SaleType.RETAIL, rate: 20, isActive: true, createdById: admin!.id },
            { pricingTier: SaleType.NRI, rate: 20, isActive: true, createdById: admin!.id },
            { pricingTier: SaleType.WHOLESALE, rate: 20, isActive: true, createdById: admin!.id },
          ],
        },
      },
    });
    createdProductId = product.id;

    // 1. Reject weight-based unit (kg) for non-weight Packet product
    await assert.rejects(
      () =>
        ProductionService.createEntry(
          admin!.id,
          {
            productId: product.id,
            quantityProduced: 10,
            unitId: kgUnit!.id,
            productionDate: new Date().toISOString(),
            status: ProductionStatus.COMPLETED,
          },
          admin!.role
        ),
      /Unit incompatibility/i
    );

    // 2. Create COMPLETED production entry in Packets (25 Packets)
    const entry = await ProductionService.createEntry(
      admin!.id,
      {
        productId: product.id,
        quantityProduced: 25,
        unitId: packetUnit!.id,
        productionDate: new Date().toISOString(),
        status: ProductionStatus.COMPLETED,
      },
      admin!.role
    );
    createdProductionId = entry.id;
    assert.strictEqual(Number(entry.quantityProduced), 25);
    assert.strictEqual(Number(entry.baseWeightAdded), 25);

    const stockAfterProd = await prisma.stock.findUnique({ where: { productId: product.id } });
    assert.strictEqual(Number(stockAfterProd!.currentBalance), 25);

    // 3. Create POS sale of 4 Packets (no packConfigId, no looseWeightInGrams)
    const sale = await SalesService.createSale(
      admin!.id,
      admin!.role,
      {
        saleType: SaleType.RETAIL,
        customerType: 'INDIAN',
        items: [
          {
            productId: product.id,
            quantity: 4,
            packConfigId: null,
            looseWeightInGrams: null,
          },
        ],
        discountAmount: 0,
        paidAmount: 80,
        payments: [{ paymentMode: PaymentMode.CASH, amount: 80 }],
      }
    );
    createdSaleId = sale.id;

    assert.strictEqual(Number(sale.finalTotalAmount), 80);
    const stockAfterSale = await prisma.stock.findUnique({ where: { productId: product.id } });
    assert.strictEqual(Number(stockAfterSale!.currentBalance), 21);

    const printPayload = await SalesService.getPrintPayload(sale.id);
    assert.strictEqual(printPayload.items[0].unit, 'Packet');
    assert.strictEqual(printPayload.items[0].variant, 'Packet');
    assert.strictEqual(printPayload.items[0].qty, 4);
    assert.strictEqual(printPayload.items[0].rate, 20);

    // 4. Verify PDF & Excel report exports format Packet cleanly
    const prodReportPdf = await exportProductSalesReportToPdf(
      {
        summary: { period: 'Today', totalProductsCount: 1, totalRevenue: 80, totalQuantitySold: 4, totalWeightSold: 0 },
        data: [
          {
            productId: product.id,
            productName: product.name,
            gujaratiName: product.gujaratiName,
            productCode: product.code,
            categoryName: 'Papad',
            subcategoryName: 'Papad',
            unitSymbol: 'Packet',
            isWeightBased: false,
            quantitySold: 4,
            weightSold: 4,
            billsCount: 1,
            averageSellingRate: 20,
            salesAmount: 80,
          },
        ],
      },
      { period: 'today' }
    );
    assert.strictEqual(prodReportPdf.slice(0, 5).toString('ascii'), '%PDF-');

    const stockReportXlsx = await exportStockReportToExcel(
      {
        summary: { totalProductsCount: 1, inStockCount: 1, lowStockCount: 0, outOfStockCount: 0, totalStockWeight: 0 },
        data: [
          {
            productName: product.name,
            productCode: product.code,
            categoryName: 'Papad',
            subcategoryName: 'Papad',
            unitSymbol: 'Packet',
            isWeightBased: false,
            currentBalance: 21,
            minimumThreshold: 5,
            stockStatus: 'IN_STOCK',
            lastUpdatedAt: new Date().toISOString(),
          },
        ],
      },
      {}
    );
    assert.ok(stockReportXlsx.length > 1000);

    const stockReportPdf = await exportStockReportToPdf(
      {
        summary: { totalProductsCount: 1, inStockCount: 1, lowStockCount: 0, outOfStockCount: 0, totalStockWeight: 0 },
        data: [
          {
            productName: product.name,
            productCode: product.code,
            categoryName: 'Papad',
            subcategoryName: 'Papad',
            unitSymbol: 'Packet',
            isWeightBased: false,
            currentBalance: 21,
            minimumThreshold: 5,
            stockStatus: 'IN_STOCK',
            lastUpdatedAt: new Date().toISOString(),
          },
        ],
      },
      {}
    );
    assert.strictEqual(stockReportPdf.slice(0, 5).toString('ascii'), '%PDF-');

    const prodReportXlsx = await exportProductSalesReportToExcel(
      {
        summary: { period: 'Today', totalProductsCount: 1, totalRevenue: 80, totalQuantitySold: 4, totalWeightSold: 0 },
        data: [
          {
            productName: product.name,
            gujaratiName: product.gujaratiName,
            productCode: product.code,
            categoryName: 'Papad',
            subcategoryName: 'Papad',
            unitSymbol: 'Packet',
            isWeightBased: false,
            quantitySold: 4,
            weightSold: 4,
            billsCount: 1,
            averageSellingRate: 20,
            salesAmount: 80,
          },
        ],
      },
      { period: 'today' }
    );
    assert.ok(prodReportXlsx.length > 1000);
  });
});
