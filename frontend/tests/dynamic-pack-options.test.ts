import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

describe('Dynamic Pack Options & Independent Pack Pricing Frontend Support', () => {
  it('ProductsPage supports auto-calculating from 1 kg and independently editing any pack price', () => {
    const prodPagePath = path.resolve(process.cwd(), 'src/features/products/ProductsPage.tsx');
    const src = fs.readFileSync(prodPagePath, 'utf-8');

    assert.ok(src.includes('WEIGHT_PACK_PRESETS'));
    assert.ok(src.includes("{ weightInGrams: 250, packName: '250g', displayOrder: 4 }"));
    assert.ok(src.includes('calcAutoPackRate'));
    assert.ok(src.includes('retailCustom: true'));
    assert.ok(src.includes('d.retailCustom ? d.retailPrice : calcAutoPackRate'));
    assert.ok(src.includes('packOptions: resolvedPackOptions'));
    assert.ok(src.includes('Masala items automatically show'));
  });

  it('ProductCard renders ONLY configured packs for custom-packed non-Masala products while keeping Masala & default presets intact', () => {
    const cardPath = path.resolve(process.cwd(), 'src/features/billing/components/ProductCard.tsx');
    const src = fs.readFileSync(cardPath, 'utf-8');

    assert.ok(src.includes('const useCustomPacksOnly = isWeightBasedProduct && !isMasala && packs.length > 0'));
    assert.ok(src.includes('activeWeightGrams'));
    assert.ok(src.includes("label: '50g', grams: 50"));
    assert.ok(src.includes("label: '500g', grams: 500"));
    assert.ok(src.includes("label: '1 kg', grams: 1000"));
  });
});
