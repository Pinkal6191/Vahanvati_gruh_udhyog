import { describe, it, after } from 'node:test';
import assert from 'node:assert';
import { PrismaClient, SaleType, PaymentMode } from '@prisma/client';
import { ProductsService } from '../src/modules/products/products.service.js';
import { PricingService } from '../src/modules/pricing/pricing.service.js';
import { SalesService } from '../src/modules/sales/sales.service.js';

const prisma = new PrismaClient();

describe('Dynamic Pack Options & Independent Pack Pricing', () => {
  let createdProductId: string | null = null;
  let createdSaleId: string | null = null;

  after(async () => {
    try {
      if (createdSaleId) {
        await prisma.stockMovement.deleteMany({ where: { referenceId: createdSaleId } });
        await prisma.payment.deleteMany({ where: { saleId: createdSaleId } });
        await prisma.saleItem.deleteMany({ where: { saleId: createdSaleId } });
        await prisma.sale.deleteMany({ where: { id: createdSaleId } });
      }
      if (createdProductId) {
        await prisma.stockMovement.deleteMany({ where: { productId: createdProductId } });
        await prisma.stock.deleteMany({ where: { productId: createdProductId } });
        await prisma.productPrice.deleteMany({ where: { productId: createdProductId } });
        await prisma.productPackConfiguration.deleteMany({ where: { productId: createdProductId } });
        await prisma.product.deleteMany({ where: { id: createdProductId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('creates product with 250g/500g/1kg pack options, independent 250g custom price, POS billing, and safe pack update', async () => {
    const kgUnit = await prisma.unit.findFirst({ where: { symbol: 'kg', isWeightBased: true } });
    const subcat = await prisma.subcategory.findFirst({
      where: { category: { code: { not: 'CAT_MASALA' } } },
    });
    const admin = await prisma.user.findFirst({ where: { role: 'ADMIN' } });

    assert.ok(kgUnit && subcat && admin);

    const product = await ProductsService.createProduct(
      {
        subcategoryId: subcat!.id,
        primaryUnitId: kgUnit!.id,
        name: 'Test Dynamic Pack Sev',
        gujaratiName: 'ટેસ્ટ ડાયનેમિક પેક સેવ',
        code: `TEST_DYN_PACK_${Date.now()}`,
        isLooseWeightAllowed: true,
        minimumStockThreshold: 1000,
        packOptions: [
          {
            packName: '250g',
            weightInGrams: 250,
            displayOrder: 1,
            retailPrice: 115, // Auto would be 100, user added +15 independently
            nriPrice: 125,
            wholesalePrice: 95,
          },
          {
            packName: '500g',
            weightInGrams: 500,
            displayOrder: 2,
            retailPrice: 200,
            nriPrice: 250,
            wholesalePrice: 175,
          },
          {
            packName: '1 kg',
            weightInGrams: 1000,
            displayOrder: 3,
            retailPrice: 400,
            nriPrice: 500,
            wholesalePrice: 350,
          },
        ],
      },
      admin!.id,
      admin!.role
    );

    createdProductId = product.id;

    // Also set base 1 kg rates like frontend ProductsApi.create does
    await PricingService.batchUpdatePrices(
      [
        { productId: product.id, pricingTier: SaleType.RETAIL, rate: 400, isActive: true },
        { productId: product.id, pricingTier: SaleType.NRI, rate: 500, isActive: true },
        { productId: product.id, pricingTier: SaleType.WHOLESALE, rate: 350, isActive: true },
      ],
      admin!.id,
      admin!.role
    );

    // Add initial stock so we can test a sale
    await prisma.stock.update({
      where: { productId: product.id },
      data: { currentBalance: 5000 },
    });

    assert.strictEqual(product.packConfigurations.length, 3);
    const pack250 = product.packConfigurations.find((p: any) => Number(p.weightInBaseUnits) === 250)!;
    const pack500 = product.packConfigurations.find((p: any) => Number(p.weightInBaseUnits) === 500)!;
    const pack1kg = product.packConfigurations.find((p: any) => Number(p.weightInBaseUnits) === 1000)!;

    // Verify independent pricing per tier without affecting 500g or 1kg
    const r250 = await PricingService.resolveApplicablePrice({
      productId: product.id,
      packConfigId: pack250.id,
      saleType: SaleType.RETAIL,
      quantity: 2,
    });
    assert.strictEqual(r250.unitRate, 115);
    assert.strictEqual(r250.totalAmount, 230);
    assert.strictEqual(r250.baseWeightDeducted, 500);
    assert.strictEqual(r250.weightOrPackName, '250g');

    const r500 = await PricingService.resolveApplicablePrice({
      productId: product.id,
      packConfigId: pack500.id,
      saleType: SaleType.RETAIL,
      quantity: 1,
    });
    assert.strictEqual(r500.unitRate, 200);

    const r1kg = await PricingService.resolveApplicablePrice({
      productId: product.id,
      packConfigId: pack1kg.id,
      saleType: SaleType.RETAIL,
      quantity: 1,
    });
    assert.strictEqual(r1kg.unitRate, 400);

    const w250 = await PricingService.resolveApplicablePrice({
      productId: product.id,
      packConfigId: pack250.id,
      saleType: SaleType.WHOLESALE,
      quantity: 1,
    });
    assert.strictEqual(w250.unitRate, 95);

    // Execute POS sale for 250g x 2 and verify exact stock deduction & bill snapshot
    const sale = await SalesService.createSale(
      admin!.id,
      admin!.role,
      {
        saleType: SaleType.RETAIL,
        customerType: 'INDIAN',
        items: [{ productId: product.id, packConfigId: pack250.id, quantity: 2 }],
        discountAmount: 0,
        paidAmount: 230,
        payments: [{ paymentMode: PaymentMode.CASH, amount: 230 }],
      }
    );
    createdSaleId = sale.id;

    assert.strictEqual(Number(sale.finalTotalAmount), 230);
    const stockAfter = await prisma.stock.findUnique({ where: { productId: product.id } });
    assert.strictEqual(Number(stockAfter!.currentBalance), 4500);

    // Update 250g rate independently and deactivate 500g while keeping 1kg unchanged
    const updated = await ProductsService.updateProduct(
      product.id,
      {
        packOptions: [
          {
            packName: '250g',
            weightInGrams: 250,
            displayOrder: 1,
            retailPrice: 120,
            nriPrice: 125,
            wholesalePrice: 95,
          },
          {
            packName: '1 kg',
            weightInGrams: 1000,
            displayOrder: 2,
            retailPrice: 400,
            nriPrice: 500,
            wholesalePrice: 350,
          },
        ],
      },
      admin!.id,
      admin!.role
    );

    assert.strictEqual(updated.packConfigurations.length, 2);
    const r250Updated = await PricingService.resolveApplicablePrice({
      productId: product.id,
      packConfigId: pack250.id,
      saleType: SaleType.RETAIL,
      quantity: 1,
    });
    assert.strictEqual(r250Updated.unitRate, 120);

    const r1kgUnchanged = await PricingService.resolveApplicablePrice({
      productId: product.id,
      packConfigId: pack1kg.id,
      saleType: SaleType.RETAIL,
      quantity: 1,
    });
    assert.strictEqual(r1kgUnchanged.unitRate, 400);
  });
});
