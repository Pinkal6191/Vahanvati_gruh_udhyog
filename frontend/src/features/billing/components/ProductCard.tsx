import React, { useState } from 'react';
import { Package, AlertTriangle, PackageX, Plus } from 'lucide-react';
import { Product } from '../../products/products.api';
import { CustomerType } from '../../../types/common.types';
import { SaleType } from '../../../types/auth.types';
import { formatQuantityWithUnit } from '../../../utils/formatters';
import { resolveApplicablePackPrice, resolveApplicableBasePrice } from '../utils/pricingUtils';

export interface ProductCardProps {
  product: Product;
  customerType?: CustomerType;
  saleType: SaleType;
  onAddToCart: (
    product: Product,
    options?: {
      packConfigId?: string | null;
      packName?: string | null;
      quantity?: number;
      looseWeightInGrams?: number | null;
    }
  ) => void;
}

export const ProductCard: React.FC<ProductCardProps> = ({
  product,
  saleType,
  onAddToCart,
}) => {
  const isWeightBasedProduct = product.primaryUnit?.isWeightBased !== false;
  const stockBalance = product.stock?.currentBalance ?? 0;
  const isOutOfStock = stockBalance <= 0;
  const isLowStock =
    stockBalance > 0 &&
    stockBalance <= (product.stock?.minimumThreshold ?? (isWeightBasedProduct ? 1000 : 10));

  // Check if product is Masala category/item
  const isMasala =
    isWeightBasedProduct &&
    (product.subcategory?.category?.code === 'CAT_MASALA' ||
      product.subcategory?.category?.name?.includes('મસાલા') ||
      product.subcategory?.category?.name?.toLowerCase().includes('masala') ||
      product.subcategory?.code?.includes('MASALA') ||
      product.subcategory?.name?.includes('મસાલા') ||
      product.subcategory?.name?.toLowerCase().includes('masala') ||
      product.name?.includes('મસાલો') ||
      product.name?.includes('મસાલા') ||
      product.name?.toLowerCase().includes('masala') ||
      product.code?.toUpperCase().startsWith('MASALA') ||
      product.code?.toUpperCase().includes('MASALA'));

  // Fast-touch weight presets (ONLY for weight-based items):
  // For Masala products: 50g, 100g, 200g, 500g, 1 kg
  // For other weight products: 500g, 1 kg
  const basePresets = !isWeightBasedProduct
    ? []
    : isMasala
    ? [
        { label: '50g', grams: 50 },
        { label: '100g', grams: 100 },
        { label: '200g', grams: 200 },
        { label: '500g', grams: 500 },
        { label: '1 kg', grams: 1000 },
      ]
    : [
        { label: '500g', grams: 500 },
        { label: '1 kg', grams: 1000 },
      ];

  // Packs matching product configuration
  const packs = product.packConfigurations || [];

  // Build selectable weight options: start with presets, and include explicit packs if defined
  // without duplicate options for the same weight
  const weightOptions = [...basePresets];
  if (packs.length > 0) {
    for (const pack of packs) {
      const packGrams = Number(pack.weightInBaseUnits);
      if (packGrams > 0 && !weightOptions.some((opt) => opt.grams === packGrams)) {
        weightOptions.push({
          label: pack.packName || `${packGrams}g`,
          grams: packGrams,
        });
      }
    }
    weightOptions.sort((a, b) => a.grams - b.grams);
  }

  // Default selection: 100g for Masala (or first available option), 500g for others
  const defaultTarget = isMasala ? 100 : 500;
  const initialWeight = weightOptions.some((o) => o.grams === defaultTarget)
    ? defaultTarget
    : (weightOptions[0]?.grams ?? 500);

  const [selectedWeightGrams, setSelectedWeightGrams] = useState<number>(initialWeight);

  // Loose / base per-kg rate resolved according to SaleType (never fall back across sale types)
  const basePriceRecord = resolveApplicableBasePrice((product as any).prices, saleType);
  const looseRate =
    basePriceRecord
      ? Number(basePriceRecord.rate)
      : saleType === 'WHOLESALE'
      ? (product.wholesalePrice ?? 0)
      : saleType === 'NRI'
      ? (product.nriPrice ?? 0)
      : (product.retailPrice ?? product.indianPrice ?? 0);

  const isLooseAllowed = product.isLooseWeightAllowed ?? true;
  // For Masala products, keep all weight presets (50g, 100g, 200g, 500g, 1kg) strictly
  // proportional to the active per-kg rate so 100g never drifts from stale pack rows.
  const useLooseProportionalForMasala = isMasala && isLooseAllowed && looseRate > 0;

  // Packs matching selected weight: find all matching packs, prioritizing any pack with an active, effective price for the active saleType
  const matchingPacks = packs.filter((p) => Number(p.weightInBaseUnits) === selectedWeightGrams);
  const matchingPackWithPrice = matchingPacks.find(
    (p) => resolveApplicablePackPrice((product as any).prices, p.id, saleType) !== null
  );
  const matchingPack = matchingPackWithPrice || matchingPacks[0] || null;

  // Pack price record resolved according to SaleType and effective date
  const packPriceRecord = !useLooseProportionalForMasala && matchingPack
    ? resolveApplicablePackPrice((product as any).prices, matchingPack.id, saleType)
    : null;

  // Calculated rate for current selected option
  const packRate = packPriceRecord ? Number(packPriceRecord.rate) : null;
  const isPackPriced = !useLooseProportionalForMasala && packRate !== null && packRate > 0;
  const isUnitPriced = !isWeightBasedProduct && !isPackPriced;
  const applicableRate =
    isPackPriced
      ? packRate
      : isUnitPriced
      ? (looseRate > 0 ? looseRate : 0)
      : isLooseAllowed && looseRate > 0
      ? Math.round(((selectedWeightGrams / 1000) * looseRate) * 100) / 100
      : 0;

  const hasConfiguredPrice =
    isPackPriced || (isUnitPriced && looseRate > 0) || (isLooseAllowed && looseRate > 0);

  const selectedOpt = isWeightBasedProduct
    ? weightOptions.find((o) => o.grams === selectedWeightGrams)
    : undefined;
  const unitDisplayLabel = isWeightBasedProduct
    ? (selectedOpt?.label || `${selectedWeightGrams}g`)
    : (product.primaryUnit?.symbol || 'Packet');

  const handleAddToCart = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!hasConfiguredPrice || isOutOfStock) return;

    onAddToCart(product, {
      packConfigId: isPackPriced ? matchingPack?.id : null,
      packName: unitDisplayLabel,
      looseWeightInGrams: isPackPriced || !isWeightBasedProduct ? null : selectedWeightGrams,
      quantity: 1,
    });
  };

  const handleOptionClick = (grams: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedWeightGrams(grams);
  };

  return (
    <div
      className={`pos-product-card ${isOutOfStock ? 'is-out-of-stock' : ''} ${!hasConfiguredPrice ? 'is-unpriced' : ''}`}
      onClick={() => handleAddToCart()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          handleAddToCart();
        }
      }}
      aria-label={`Add ${product.name} (${selectedOpt?.label}) to cart`}
    >
      <div className="pos-card-header">
        <div className="pos-card-title-group">
          <h4 className="pos-product-name" title={product.name}>{product.name}</h4>
          {product.gujaratiName && (
            <span className="pos-product-gujarati" title={product.gujaratiName}>{product.gujaratiName}</span>
          )}
        </div>
        <span className="pos-product-code" title={product.code}>{product.code}</span>
      </div>

      <div className="pos-card-meta">
        <span className="pos-category-tag" title={product.subcategory?.name || 'General'}>
          {product.subcategory?.name || 'General'}
        </span>
        {product.primaryUnit && (
          <span className="pos-unit-tag">{product.primaryUnit.symbol}</span>
        )}
      </div>

      {/* FAST-TOUCH WEIGHT BUTTONS (ONLY FOR WEIGHT-BASED ITEMS) */}
      {weightOptions.length > 0 && (
        <div className="pos-weight-selector" onClick={(e) => e.stopPropagation()}>
          {weightOptions.map((opt) => {
            const isActive = selectedWeightGrams === opt.grams;
            return (
              <button
                key={opt.grams}
                type="button"
                className={`pos-weight-chip-btn ${isActive ? 'active' : ''}`}
                onClick={(e) => handleOptionClick(opt.grams, e)}
                title={isActive ? `Selected ${opt.label}` : `Select ${opt.label}`}
                aria-pressed={isActive}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}

      <div className="pos-card-footer">
        <div className="pos-price-block">
          {hasConfiguredPrice ? (
            <>
              <span className="pos-currency-symbol">₹</span>
              <span className="pos-price-amount">{applicableRate.toFixed(2)}</span>
              <span className="pos-price-weight-tag">/{unitDisplayLabel}</span>
            </>
          ) : (
            <span
              className="pos-no-price-badge"
              title={`No active ${saleType} price configured for this item`}
            >
              {saleType === 'WHOLESALE' ? 'Wholesale N/A' : saleType === 'NRI' ? 'NRI N/A' : 'Price Not Set'}
            </span>
          )}
        </div>

        <div className="pos-stock-badge-wrapper">
          {isOutOfStock ? (
            <span className="pos-stock-badge out-of-stock" title="Out of Stock">
              <PackageX size={12} />
              <span>Out of Stock</span>
            </span>
          ) : isLowStock ? (
            <span
              className="pos-stock-badge low-stock"
              title={`Low Stock: ${formatQuantityWithUnit(stockBalance, isWeightBasedProduct, product.primaryUnit?.symbol || 'Packet')}`}
            >
              <AlertTriangle size={12} />
              <span>{formatQuantityWithUnit(stockBalance, isWeightBasedProduct, product.primaryUnit?.symbol || 'Packet')}</span>
            </span>
          ) : (
            <span
              className="pos-stock-badge in-stock"
              title={`In Stock: ${formatQuantityWithUnit(stockBalance, isWeightBasedProduct, product.primaryUnit?.symbol || 'Packet')}`}
            >
              <Package size={12} />
              <span>{formatQuantityWithUnit(stockBalance, isWeightBasedProduct, product.primaryUnit?.symbol || 'Packet')}</span>
            </span>
          )}
        </div>

        <button
          type="button"
          className="pos-quick-add-btn"
          disabled={!hasConfiguredPrice || isOutOfStock}
          onClick={(e) => handleAddToCart(e)}
          title={!hasConfiguredPrice ? `No ${saleType} price configured` : `Add ${unitDisplayLabel} to cart`}
          aria-label="Add to cart"
        >
          <Plus size={16} />
        </button>
      </div>
    </div>
  );
};
