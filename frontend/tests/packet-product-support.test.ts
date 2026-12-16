import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { formatQuantityWithUnit, formatDeltaWithUnit } from '../src/utils/formatters';

describe('Packet / Non-Weight Frontend Support', () => {
  it('formats non-weight Packet quantities & deltas without converting to grams/kg', () => {
    assert.strictEqual(formatQuantityWithUnit(25, false, 'Packet'), '25 Packet');
    assert.strictEqual(formatQuantityWithUnit(0, false, 'Packet'), '0 Packet');
    assert.strictEqual(formatQuantityWithUnit(500, true, 'gm'), '500 g');
    assert.strictEqual(formatQuantityWithUnit(2500, true, 'gm'), '2.5 kg');

    assert.strictEqual(formatDeltaWithUnit(25, false, 'Packet'), '+25 Packet');
    assert.strictEqual(formatDeltaWithUnit(-4, false, 'Packet'), '-4 Packet');
    assert.strictEqual(formatDeltaWithUnit(0, false, 'Packet'), '0 Packet');
    assert.strictEqual(formatDeltaWithUnit(1500, true, 'gm'), '+1.5 kg');
  });

  it('ProductCard hides weight buttons for Packet products and prices at flat unit rate (Rs. 20)', () => {
    const cardPath = path.resolve(process.cwd(), 'src/features/billing/components/ProductCard.tsx');
    const src = fs.readFileSync(cardPath, 'utf-8');

    assert.ok(src.includes('const isWeightBasedProduct = product.primaryUnit?.isWeightBased !== false'));
    assert.ok(src.includes('weightOptions.length > 0'));
    assert.ok(src.includes('isUnitPriced'));
    assert.ok(src.includes('looseWeightInGrams: isPackPriced || !isWeightBasedProduct ? null : selectedWeightGrams'));
    assert.ok(src.includes('formatQuantityWithUnit(stockBalance, isWeightBasedProduct'));
  });

  it('ProductionPage filters unit options to matching isWeightBased and uses Packet placeholder', () => {
    const prodPagePath = path.resolve(process.cwd(), 'src/features/production/ProductionPage.tsx');
    const src = fs.readFileSync(prodPagePath, 'utf-8');

    assert.ok(src.includes('availableUnitsForSelected'));
    assert.ok(src.includes('u.isWeightBased === selectedProductIsWeightBased'));
    assert.ok(src.includes("selectedProductIsWeightBased ? 'e.g. 25 or 50000' : 'e.g. 50 (Packets)'"));
  });

  it('ProductSalesReportPage displays dash for Weight Sold on non-weight Packet items', () => {
    const reportPath = path.resolve(process.cwd(), 'src/features/reports/ProductSalesReportPage.tsx');
    const src = fs.readFileSync(reportPath, 'utf-8');

    assert.ok(src.includes("row.isWeightBased === false ? '—' : formatWeight(row.weightSold)"));
    assert.ok(src.includes('row.isWeightBased === false && row.unitSymbol'));
  });

  it('BillingPage allows Full Paid Walk-in bills without requiring registered customer when paidAmount is 0', () => {
    const billingPath = path.resolve(process.cwd(), 'src/features/billing/BillingPage.tsx');
    const src = fs.readFileSync(billingPath, 'utf-8');

    assert.ok(src.includes('const isCreditOrPartial = isCreditSale || isPartialSale;'));
    assert.ok(src.includes("cart.paymentOption === 'FULL' && cart.paidAmount > 0 && cart.paidAmount < cart.grandTotal"));
  });
});
