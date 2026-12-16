import { useState, useCallback, useMemo, useRef } from 'react';
import { CustomerType } from '../../../types/common.types';
import { Customer } from '../../customers/customers.api';
import { Product } from '../../products/products.api';
import {
  BillingApi,
  PaymentMode,
  SaleRecord,
  CreateSalePayload,
  SaleType,
} from '../billing.api';
import { resolveApplicablePackPrice, resolveApplicableBasePrice } from '../utils/pricingUtils';

export interface CartItem {
  id: string; // Unique key for list: `${productId}_${packConfigId || 'loose'}`
  productId: string;
  productName: string;
  gujaratiName?: string | null;
  productCode: string;
  packConfigId?: string | null;
  packName?: string | null;
  unitName: string;
  quantity: number;
  looseWeightInGrams?: number | null;
  unitRate: number;
  totalAmount: number;
  stockBalance?: number;
  hasPriceError?: boolean;
  priceErrorMessage?: string;
}

export interface UseBillingCartReturn {
  items: CartItem[];
  customer: Customer | null;
  customerType: CustomerType;
  saleType: SaleType;
  discountAmount: number;
  paidAmount: number;
  paymentMode: PaymentMode | null;
  paymentOption: 'FULL' | 'PARTIAL' | 'CREDIT';
  dueDate: string | null;
  transactionRef: string;
  isSubmitting: boolean;
  isResolvingPrices: boolean;
  subtotal: number;
  grandTotal: number;
  changeAmount: number;
  outstandingAmount: number;
  itemCount: number;
  hasMissingPriceItem: boolean;
  missingPriceItemsCount: number;

  // Actions
  setCustomer: (customer: Customer | null) => void;
  setCustomerType: (type: CustomerType) => void;
  setSaleType: (type: SaleType) => void;
  setDiscountAmount: (val: number) => void;
  setPaidAmount: (val: number) => void;
  setPaymentMode: (mode: PaymentMode | null) => void;
  setPaymentOption: (opt: 'FULL' | 'PARTIAL' | 'CREDIT') => void;
  setDueDate: (date: string | null) => void;
  setTransactionRef: (ref: string) => void;
  addToCart: (
    product: Product,
    options?: {
      packConfigId?: string | null;
      packName?: string | null;
      quantity?: number;
      looseWeightInGrams?: number | null;
    }
  ) => Promise<void>;
  updateItemQuantity: (id: string, delta: number) => Promise<void>;
  setItemQuantity: (id: string, qty: number) => Promise<void>;
  updateItemWeight: (id: string, grams: number) => Promise<void>;
  removeItem: (id: string) => Promise<void>;
  clearCart: () => void;
  submitSale: (idempotencyKey?: string | null) => Promise<SaleRecord>;
}

export function useBillingCart(): UseBillingCartReturn {
  const [items, setItems] = useState<CartItem[]>([]);
  const [customer, setCustomerState] = useState<Customer | null>(null);
  const [customerType, setCustomerTypeState] = useState<CustomerType>('INDIAN'); // Demographic
  const [saleType, setSaleTypeState] = useState<SaleType>('RETAIL'); // Authoritative transaction selector
  const [discountAmount, setDiscountAmountState] = useState<number>(0);
  const [paidAmount, setPaidAmountState] = useState<number>(0);
  const [paymentMode, setPaymentMode] = useState<PaymentMode | null>(null);
  const [paymentOption, setPaymentOption] = useState<'FULL' | 'PARTIAL' | 'CREDIT'>('FULL');
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [transactionRef, setTransactionRef] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const submittingLockRef = useRef<boolean>(false);
  const [isResolvingPrices, setIsResolvingPrices] = useState<boolean>(false);

  // Missing price indicators
  const hasMissingPriceItem = useMemo(() => {
    return items.some((it) => it.unitRate <= 0 || it.hasPriceError);
  }, [items]);

  const missingPriceItemsCount = useMemo(() => {
    return items.filter((it) => it.unitRate <= 0 || it.hasPriceError).length;
  }, [items]);

  // Fallback estimated totals until backend sync responds
  const estimatedSubtotal = useMemo(
    () => items.reduce((sum, item) => sum + (item.hasPriceError || item.unitRate <= 0 ? 0 : item.totalAmount), 0),
    [items]
  );
  const [serverSubtotal, setServerSubtotal] = useState<number>(0);

  const subtotal = serverSubtotal > 0 ? serverSubtotal : estimatedSubtotal;
  const grandTotal = Math.max(0, Math.round(subtotal - discountAmount));
  const changeAmount = paymentOption === 'FULL' ? Math.max(0, paidAmount - grandTotal) : 0;
  const outstandingAmount =
    paymentOption === 'CREDIT'
      ? grandTotal
      : paymentOption === 'PARTIAL'
      ? Math.max(0, grandTotal - paidAmount)
      : 0;
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);

  // Sync cart prices with backend authoritative pricing engine
  const syncWithBackendPricing = useCallback(
    async (currentItems: CartItem[], cType: CustomerType, sType: SaleType, cId?: string | null) => {
      if (currentItems.length === 0) {
        setServerSubtotal(0);
        return;
      }

      setIsResolvingPrices(true);
      try {
        const payload = {
          customerId: cId || undefined,
          customerType: cType,
          saleType: sType,
          items: currentItems.map((item) => ({
            productId: item.productId,
            packConfigId: item.packConfigId || null,
            quantity: item.quantity,
            looseWeightInGrams: item.looseWeightInGrams || null,
          })),
        };

        const res = await BillingApi.resolveCart(payload);
        setServerSubtotal(res.subtotalAmount);

        // Update items with backend-resolved rates and snapshots
        setItems((prev) =>
          prev.map((it) => {
            const match = res.items.find(
              (r) =>
                r.productId === it.productId &&
                (r.packConfigId || null) === (it.packConfigId || null) &&
                (it.looseWeightInGrams
                  ? (r.baseWeightDeducted ? Math.round(r.baseWeightDeducted / (r.quantity || 1)) === it.looseWeightInGrams : true)
                  : true)
            );
            if (match) {
              const isInvalid = match.unitRate <= 0;
              return {
                ...it,
                unitRate: match.unitRate,
                totalAmount: match.totalAmount,
                packName: it.packName || match.weightOrPackName,
                hasPriceError: isInvalid,
                priceErrorMessage: isInvalid ? `No active ${sType} price configured` : undefined,
              };
            }
            return it;
          })
        );
      } catch (err: any) {
        console.warn('Backend price resolution failed:', err);
        // Mark items that lack local price as error
        setItems((prev) =>
          prev.map((it) => {
            if (it.unitRate <= 0) {
              return {
                ...it,
                hasPriceError: true,
                priceErrorMessage: `No active ${sType} price configured`,
              };
            }
            return it;
          })
        );
      } finally {
        setIsResolvingPrices(false);
      }
    },
    []
  );

  // Customer Selection: Updates customer demographic ONLY, does NOT change transaction saleType!
  const setCustomer = useCallback(
    (newCust: Customer | null) => {
      setCustomerState(newCust);
      const demographic = newCust?.customerType || 'INDIAN';
      setCustomerTypeState(demographic);
      // Re-resolve existing cart with current items, new demographic, and current saleType
      syncWithBackendPricing(items, demographic, saleType, newCust?.id);
    },
    [items, saleType, syncWithBackendPricing]
  );

  const setCustomerType = useCallback(
    (type: CustomerType) => {
      setCustomerTypeState(type);
      syncWithBackendPricing(items, type, saleType, customer?.id);
    },
    [items, saleType, customer, syncWithBackendPricing]
  );

  // SaleType Selection: Authoritative transaction pricing selector
  // Switching SaleType re-resolves existing cart items without discarding cart
  const setSaleType = useCallback(
    (type: SaleType) => {
      setSaleTypeState(type);
      syncWithBackendPricing(items, customerType, type, customer?.id);
    },
    [items, customerType, customer, syncWithBackendPricing]
  );

  const setDiscountAmount = useCallback((val: number) => {
    const clamped = Math.max(0, Number(val) || 0);
    setDiscountAmountState(clamped);
  }, []);

  const setPaidAmount = useCallback((val: number) => {
    const clamped = Math.max(0, Number(val) || 0);
    setPaidAmountState(clamped);
  }, []);

  // Add Product to Cart (with duplicate line item merging)
  const addToCart = useCallback(
    async (
      product: Product,
      options?: {
        packConfigId?: string | null;
        packName?: string | null;
        quantity?: number;
        looseWeightInGrams?: number | null;
      }
    ) => {
      const qtyToAdd = options?.quantity && options.quantity > 0 ? options.quantity : 1;
      const packId = options?.packConfigId || null;
      const weightGrams = options?.looseWeightInGrams || null;
      const itemId = `${product.id}_${packId || (weightGrams ? `w_${weightGrams}` : 'loose')}`;

      let nextItems: CartItem[];

      const existingIndex = items.findIndex((i) => i.id === itemId);
      if (existingIndex >= 0) {
        // MERGE INTO EXISTING CART LINE
        nextItems = items.map((it, idx) => {
          if (idx === existingIndex) {
            const nextQty = it.quantity + qtyToAdd;
            const singleItemPrice = it.looseWeightInGrams && !it.packConfigId
              ? Math.round(((it.looseWeightInGrams / 1000) * it.unitRate) * 100) / 100
              : it.unitRate;
            return {
              ...it,
              quantity: nextQty,
              totalAmount: Math.round(singleItemPrice * nextQty * 100) / 100,
            };
          }
          return it;
        });
      } else {
        // Resolve initial rate and price authority based on explicit pack vs loose weight configuration
        let defaultRate = 0;
        let singleItemPrice = 0;
        let isMissingPrice = false;
        let priceErrorMessage: string | undefined = undefined;
        let resolvedPackConfigId: string | null = null;
        let resolvedLooseWeight: number | null = null;

        if (packId) {
          // 1. Pack-based pricing: exact active, effective pack price for current sale type
          let packPriceObj = resolveApplicablePackPrice((product as any).prices, packId, saleType);
          let targetPackId = packId;

          if (!packPriceObj) {
            // Check if there is an alternative active pack configuration with the exact same weight that has an active, effective price
            const passedPack = (product.packConfigurations || []).find((p: any) => p.id === packId);
            if (passedPack) {
              const altPacks = (product.packConfigurations || []).filter(
                (p: any) => p.id !== packId && Number(p.weightInBaseUnits) === Number(passedPack.weightInBaseUnits) && p.isActive
              );
              for (const altPack of altPacks) {
                const altPrice = resolveApplicablePackPrice((product as any).prices, altPack.id, saleType);
                if (altPrice) {
                  targetPackId = altPack.id;
                  packPriceObj = altPrice;
                  break;
                }
              }
            }
          }

          if (packPriceObj) {
            defaultRate = Number(packPriceObj.rate);
            singleItemPrice = defaultRate;
            resolvedPackConfigId = targetPackId;
            resolvedLooseWeight = null;
          } else {
            // A pack was requested, but NO active, effective pack price is configured for this sale type.
            // Do NOT silently substitute a per-kg loose price! Return a clear pricing error.
            isMissingPrice = true;
            priceErrorMessage = `No active ${saleType} price configured for this pack`;
            defaultRate = 0;
            singleItemPrice = 0;
            resolvedPackConfigId = packId;
            resolvedLooseWeight = null;
          }
        } else if (weightGrams) {
          // 2. Loose-weight pricing: only allowed if product explicitly allows loose weight
          const isLooseAllowed = product.isLooseWeightAllowed ?? true;
          if (!isLooseAllowed) {
            isMissingPrice = true;
            priceErrorMessage = `Loose weight selling is not allowed for ${product.name}`;
            defaultRate = 0;
            singleItemPrice = 0;
          } else {
            const basePriceObj = resolveApplicableBasePrice((product as any).prices, saleType);
            if (basePriceObj) {
              defaultRate = Number(basePriceObj.rate);
            } else if (saleType === 'WHOLESALE') {
              defaultRate = product.wholesalePrice ?? 0;
            } else if (saleType === 'NRI') {
              defaultRate = product.nriPrice ?? 0;
            } else {
              defaultRate = product.retailPrice ?? product.indianPrice ?? 0;
            }

            if (defaultRate <= 0) {
              isMissingPrice = true;
              priceErrorMessage = `No active ${saleType} price configured for ${product.name}`;
              singleItemPrice = 0;
            } else {
              singleItemPrice = Math.round(((weightGrams / 1000) * defaultRate) * 100) / 100;
              resolvedLooseWeight = weightGrams;
            }
          }
        } else {
          // 3. Standard unit pricing
          const basePriceObj = resolveApplicableBasePrice((product as any).prices, saleType);
          if (basePriceObj) {
            defaultRate = Number(basePriceObj.rate);
          } else if (saleType === 'WHOLESALE') {
            defaultRate = product.wholesalePrice ?? 0;
          } else if (saleType === 'NRI') {
            defaultRate = product.nriPrice ?? 0;
          } else {
            defaultRate = product.retailPrice ?? product.indianPrice ?? 0;
          }

          if (defaultRate <= 0) {
            isMissingPrice = true;
            priceErrorMessage = `No active ${saleType} price configured for ${product.name}`;
            singleItemPrice = 0;
          } else {
            singleItemPrice = defaultRate;
          }
        }

        const newItem: CartItem = {
          id: itemId,
          productId: product.id,
          productName: product.name,
          gujaratiName: product.gujaratiName,
          productCode: product.code,
          packConfigId: resolvedPackConfigId,
          packName:
            options?.packName ||
            (resolvedPackConfigId
              ? 'Pack'
              : resolvedLooseWeight
              ? resolvedLooseWeight >= 1000
                ? `${resolvedLooseWeight / 1000} kg`
                : `${resolvedLooseWeight}g`
              : product.primaryUnit?.symbol || 'Standard'),
          unitName: product.primaryUnit?.symbol || 'kg',
          quantity: qtyToAdd,
          looseWeightInGrams: resolvedLooseWeight,
          unitRate: defaultRate,
          totalAmount: Math.round(singleItemPrice * qtyToAdd * 100) / 100,
          stockBalance: product.stock?.currentBalance,
          hasPriceError: isMissingPrice,
          priceErrorMessage,
        };
        nextItems = [...items, newItem];
      }

      setItems(nextItems);
      await syncWithBackendPricing(nextItems, customerType, saleType, customer?.id);
    },
    [items, customerType, saleType, customer, syncWithBackendPricing]
  );

  // Update item quantity by delta (+1 / -1)
  const updateItemQuantity = useCallback(
    async (id: string, delta: number) => {
      let nextItems: CartItem[] = [];

      for (const it of items) {
        if (it.id === id) {
          const updatedQty = it.quantity + delta;
          if (updatedQty > 0) {
            const singleItemPrice = it.looseWeightInGrams && !it.packConfigId
              ? Math.round(((it.looseWeightInGrams / 1000) * it.unitRate) * 100) / 100
              : it.unitRate;
            nextItems.push({
              ...it,
              quantity: updatedQty,
              totalAmount: Math.round(singleItemPrice * updatedQty * 100) / 100,
            });
          }
          // If updatedQty <= 0, item is removed
        } else {
          nextItems.push(it);
        }
      }

      setItems(nextItems);
      await syncWithBackendPricing(nextItems, customerType, saleType, customer?.id);
    },
    [items, customerType, saleType, customer, syncWithBackendPricing]
  );

  const setItemQuantity = useCallback(
    async (id: string, qty: number) => {
      if (qty <= 0) {
        await updateItemQuantity(id, -9999);
        return;
      }
      const nextItems = items.map((it) => {
        if (it.id === id) {
          const singleItemPrice = it.looseWeightInGrams && !it.packConfigId
            ? Math.round(((it.looseWeightInGrams / 1000) * it.unitRate) * 100) / 100
            : it.unitRate;
          return {
            ...it,
            quantity: qty,
            totalAmount: Math.round(singleItemPrice * qty * 100) / 100,
          };
        }
        return it;
      });
      setItems(nextItems);
      await syncWithBackendPricing(nextItems, customerType, saleType, customer?.id);
    },
    [items, customerType, saleType, customer, syncWithBackendPricing, updateItemQuantity]
  );

  const updateItemWeight = useCallback(
    async (id: string, grams: number) => {
      const nextItems = items.map((it) => {
        if (it.id === id) {
          return {
            ...it,
            looseWeightInGrams: grams,
          };
        }
        return it;
      });
      setItems(nextItems);
      await syncWithBackendPricing(nextItems, customerType, saleType, customer?.id);
    },
    [items, customerType, saleType, customer, syncWithBackendPricing]
  );

  const removeItem = useCallback(
    async (id: string) => {
      const nextItems = items.filter((i) => i.id !== id);
      setItems(nextItems);
      await syncWithBackendPricing(nextItems, customerType, saleType, customer?.id);
    },
    [items, customerType, saleType, customer, syncWithBackendPricing]
  );

  const clearCart = useCallback(() => {
    setItems([]);
    setDiscountAmountState(0);
    setPaidAmountState(0);
    setPaymentMode(null);
    setPaymentOption('FULL');
    setDueDate(null);
    setTransactionRef('');
    setServerSubtotal(0);
  }, []);

  // Complete Bill Checkout with Duplicate Submission Guard
  const submitSale = useCallback(async (idempotencyKey?: string | null): Promise<SaleRecord> => {
    if (submittingLockRef.current || isSubmitting) {
      throw new Error('Transaction is already being processed. Please wait...');
    }

    if (items.length === 0) {
      throw new Error('Cart is empty. Please select products before completing the bill.');
    }

    // Missing price validation: prevent checkout while unpriced
    const unpricedItems = items.filter((it) => it.unitRate <= 0 || it.hasPriceError);
    if (unpricedItems.length > 0) {
      const names = unpricedItems.map((i) => i.productName).join(', ');
      throw new Error(
        `Cannot complete checkout: The following items do not have an active ${saleType} price configured: ${names}. Please remove them or configure their pricing.`
      );
    }

    const WALK_IN_CUSTOMER_ID = '00000000-0000-0000-0000-000000000099';
    let effectiveTender = 0;
    let paymentEntries: Array<{ paymentMode: PaymentMode; amount: number; transactionReference?: string | null }> = [];

    if (paymentOption === 'CREDIT') {
      // 100% Credit / Pay Later
      if (!customer || !customer.id || customer.id === WALK_IN_CUSTOMER_ID) {
        throw new Error('Credit sales (Pay Later) require a registered customer. Please select a customer.');
      }
      effectiveTender = 0;
      paymentEntries = [];
    } else if (paymentOption === 'PARTIAL') {
      // Partial Upfront Payment + Credit Balance
      if (!customer || !customer.id || customer.id === WALK_IN_CUSTOMER_ID) {
        throw new Error('Partial payments with outstanding credit require a registered customer. Please select a customer.');
      }
      if (!paymentMode) {
        throw new Error('Please select a payment mode for the upfront partial payment.');
      }
      if (paidAmount <= 0) {
        throw new Error('Please enter a valid upfront payment amount greater than ₹0.');
      }
      if (paidAmount >= grandTotal) {
        throw new Error(`Upfront payment (₹${paidAmount}) is equal to or exceeds bill total (₹${grandTotal}). Please use Full Payment option.`);
      }
      effectiveTender = paidAmount;
      paymentEntries = [
        {
          paymentMode,
          amount: paidAmount,
          transactionReference: transactionRef.trim() || null,
        },
      ];
    } else {
      // Full Payment (Cash, UPI, Card, Other)
      if (!paymentMode) {
        throw new Error('Please select a payment mode before generating the bill.');
      }
      effectiveTender = paidAmount > 0 ? paidAmount : grandTotal;
      if (effectiveTender < grandTotal) {
        throw new Error(
          `Paid amount (₹${effectiveTender}) cannot be less than the bill total (₹${grandTotal}) for full payment.`
        );
      }
      paymentEntries = [
        {
          paymentMode,
          amount: grandTotal,
          transactionReference: transactionRef.trim() || null,
        },
      ];
    }

    submittingLockRef.current = true;
    setIsSubmitting(true);
    try {
      // Sends ONLY business inputs: no unitRate, no lineAmount, no subtotalAmount, no taxAmount, no finalTotalAmount
      const payload: CreateSalePayload = {
        customerId: customer?.id || null,
        customerType: customerType,
        saleType: saleType,
        items: items.map((i) => ({
          productId: i.productId,
          packConfigId: i.packConfigId || null,
          quantity: i.quantity,
          looseWeightInGrams: i.looseWeightInGrams || null,
        })),
        discountAmount,
        payments: paymentEntries,
        paidAmount: effectiveTender,
        dueDate: (paymentOption === 'CREDIT' || paymentOption === 'PARTIAL') ? dueDate : null,
        idempotencyKey: idempotencyKey || null,
      };

      const completedSale = await BillingApi.createSale(payload);
      return completedSale;
    } finally {
      submittingLockRef.current = false;
      setIsSubmitting(false);
    }
  }, [
    isSubmitting,
    items,
    paidAmount,
    grandTotal,
    customer,
    customerType,
    saleType,
    discountAmount,
    paymentMode,
    paymentOption,
    dueDate,
    transactionRef,
  ]);

  return {
    items,
    customer,
    customerType,
    saleType,
    discountAmount,
    paidAmount,
    paymentMode,
    paymentOption,
    dueDate,
    transactionRef,
    isSubmitting,
    isResolvingPrices,
    subtotal,
    grandTotal,
    changeAmount,
    outstandingAmount,
    itemCount,
    hasMissingPriceItem,
    missingPriceItemsCount,
    setCustomer,
    setCustomerType,
    setSaleType,
    setDiscountAmount,
    setPaidAmount,
    setPaymentMode,
    setPaymentOption,
    setDueDate,
    setTransactionRef,
    addToCart,
    updateItemQuantity,
    setItemQuantity,
    updateItemWeight,
    removeItem,
    clearCart,
    submitSale,
  };
}
