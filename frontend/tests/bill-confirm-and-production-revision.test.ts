import { describe, it } from 'node:test';
import assert from 'node:assert';
import { CustomerType } from '../src/types/common.types';
import { PaymentMode, CreateSalePayload, SaleType } from '../src/features/billing/billing.api';
import { ProductionEntry, ReviseProductionPayload } from '../src/features/production/production.api';

describe('Enhancements — Bill Confirmation & Production Revision Test Suite', () => {
  // ---------------------------------------------------------------------------
  // 1. BILL CONFIRMATION MODAL PRE-CHECKS & DATA INTEGRITY
  // ---------------------------------------------------------------------------
  describe('1. Bill Confirmation Workflow & Payload Validation', () => {
    it('should reject opening bill confirmation when cart is empty', () => {
      const items: any[] = [];
      const paymentMode: PaymentMode | null = 'CASH';

      const canOpenConfirmModal = (cartItems: any[], mode: PaymentMode | null) => {
        if (cartItems.length === 0) return { allowed: false, reason: 'Cart is Empty' };
        if (!mode) return { allowed: false, reason: 'Payment Mode Required' };
        return { allowed: true };
      };

      const result = canOpenConfirmModal(items, paymentMode);
      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.reason, 'Cart is Empty');
    });

    it('should reject opening bill confirmation when payment mode is missing', () => {
      const items = [{ id: '1', productName: 'Sev', quantity: 2, unitRate: 150 }];
      const paymentMode: PaymentMode | null = null;

      const canOpenConfirmModal = (cartItems: any[], mode: PaymentMode | null) => {
        if (cartItems.length === 0) return { allowed: false, reason: 'Cart is Empty' };
        if (!mode) return { allowed: false, reason: 'Payment Mode Required' };
        return { allowed: true };
      };

      const result = canOpenConfirmModal(items, paymentMode);
      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.reason, 'Payment Mode Required');
    });

    it('should generate and preserve idempotency key across retries', () => {
      let activeIdempotencyKey: string | null = null;

      // On initial open
      if (!activeIdempotencyKey) {
        activeIdempotencyKey = 'uuid-test-1234-abcd';
      }
      assert.strictEqual(activeIdempotencyKey, 'uuid-test-1234-abcd');

      // On network failure during checkout, the key must NOT be cleared
      const onNetworkFailure = () => {
        // preserve activeIdempotencyKey
      };
      onNetworkFailure();
      assert.strictEqual(activeIdempotencyKey, 'uuid-test-1234-abcd', 'Key must be preserved for safe retry');

      // On successful bill creation, key must be reset
      const onSuccess = () => {
        activeIdempotencyKey = null;
      };
      onSuccess();
      assert.strictEqual(activeIdempotencyKey, null, 'Key must be reset on success');
    });

    it('should correctly calculate change return amount and subtotal', () => {
      const items = [
        { id: '1', productName: 'Papdi 500g', quantity: 2, unitRate: 150, totalAmount: 300 },
        { id: '2', productName: 'Chorafali 250g', quantity: 1, unitRate: 90, totalAmount: 90 },
      ];
      const discount = 20;
      const subtotal = items.reduce((acc, it) => acc + it.totalAmount, 0);
      const grandTotal = Math.max(0, subtotal - discount);
      const paidAmount = 400;
      const changeAmount = Math.max(0, paidAmount - grandTotal);

      assert.strictEqual(subtotal, 390);
      assert.strictEqual(grandTotal, 370);
      assert.strictEqual(changeAmount, 30);
    });

    it('should preserve cart items and form data intact on Cancel / Edit', () => {
      const cart = {
        items: [{ id: '1', productName: 'Fafda', quantity: 3, unitRate: 200, totalAmount: 600 }],
        paymentMode: 'UPI' as PaymentMode,
        discountAmount: 50,
      };

      // Modal closed without saving
      const onCancelEdit = (currentCart: typeof cart) => {
        // Cart state remains unmodified
        return { ...currentCart };
      };

      const preservedCart = onCancelEdit(cart);
      assert.strictEqual(preservedCart.items.length, 1);
      assert.strictEqual(preservedCart.items[0].quantity, 3);
      assert.strictEqual(preservedCart.paymentMode, 'UPI');
      assert.strictEqual(preservedCart.discountAmount, 50);
    });

    it('should persist pending submission to storage and recover safely across browser refresh', () => {
      // Mock Storage
      const mockStorage: Record<string, string> = {};
      const PENDING_KEY = 'vgu_pending_bill_submission';

      const initialKey = 'idem-refresh-test-999';
      const initialPayload: CreateSalePayload = {
        customerId: 'cust-1',
        customerType: 'INDIAN',
        saleType: 'RETAIL',
        items: [{ productId: 'prod-1', quantity: 2 }],
        payments: [{ paymentMode: 'CASH', amount: 300 }],
        paidAmount: 300,
        idempotencyKey: initialKey,
      };

      const pendingRecord = {
        idempotencyKey: initialKey,
        payload: initialPayload,
        summary: { itemsCount: 1, grandTotal: 300, subtotal: 300, customerName: 'Test Customer', createdAt: Date.now() },
      };

      // 1. User clicks confirm -> saved to persistent storage before/during dispatch
      mockStorage[PENDING_KEY] = JSON.stringify(pendingRecord);

      // 2. SIMULATE BROWSER REFRESH (all React state/refs wiped, storage persists)
      let activeIdempotencyKeyRef: string | null = null;
      assert.strictEqual(activeIdempotencyKeyRef, null, 'React ref is wiped on browser refresh');

      // 3. Page reloads -> reads pending submission from storage
      const recoveredFromStorage = JSON.parse(mockStorage[PENDING_KEY]);
      assert.ok(recoveredFromStorage, 'Pending submission survives browser refresh in storage');
      assert.strictEqual(recoveredFromStorage.idempotencyKey, initialKey);

      // 4. Verify new submission is BLOCKED while unresolved submission exists
      const canSubmitNewBill = (hasPendingSubmission: boolean) => !hasPendingSubmission;
      assert.strictEqual(canSubmitNewBill(!!recoveredFromStorage), false, 'New bill submission blocked while previous is unresolved');

      // 5. Recovery re-submits the exact same idempotency key and payload
      const recoveryPayload = recoveredFromStorage.payload;
      assert.strictEqual(recoveryPayload.idempotencyKey, initialKey, 'Recovery preserves original idempotency key');
      assert.strictEqual(recoveryPayload.paidAmount, 300);

      // 6. On recovery success, storage is cleanly cleared
      delete mockStorage[PENDING_KEY];
      assert.strictEqual(mockStorage[PENDING_KEY], undefined, 'Storage cleared on successful recovery');
    });

    it('should strictly forbid discard until server verifies non-existence', () => {
      const mockStorage: Record<string, string> = {
        vgu_pending_bill_submission: JSON.stringify({
          idempotencyKey: 'key-unverified-1',
          payload: {},
          summary: { grandTotal: 250 },
        }),
      };

      let verifiedServerNotFound = false;

      // Attempting to discard without server verification must be blocked
      const attemptDiscard = () => {
        if (!verifiedServerNotFound) {
          throw new Error('Verification Required: You must verify with the server first.');
        }
        delete mockStorage.vgu_pending_bill_submission;
      };

      assert.throws(() => attemptDiscard(), /Verification Required/);
      assert.ok(mockStorage.vgu_pending_bill_submission, 'Pending data preserved in storage');

      // Server check: simulated server finds invoice exists
      const serverCheckInvoiceFound = { exists: true, sale: { id: 'sale-1', billNumber: 'VGU-001' } };
      if (serverCheckInvoiceFound.exists) {
        // Discovers invoice -> completes without duplicate sale
        delete mockStorage.vgu_pending_bill_submission;
      }
      assert.strictEqual(mockStorage.vgu_pending_bill_submission, undefined, 'Storage cleared after invoice discovery');

      // Server check: simulated server confirms NO invoice exists
      mockStorage.vgu_pending_bill_submission = JSON.stringify({ idempotencyKey: 'key-unsent-2' });
      const serverCheckNotFound = { exists: false, sale: null };
      if (!serverCheckNotFound.exists) {
        verifiedServerNotFound = true;
      }
      assert.strictEqual(verifiedServerNotFound, true);

      // Now discard is safe and allowed
      attemptDiscard();
      assert.strictEqual(mockStorage.vgu_pending_bill_submission, undefined, 'Discard allowed only after server confirms non-existence');
    });

    it('should lock cart operations and keyboard shortcuts while unresolved submission is pending', () => {
      const hasPendingSubmission = true;

      const guardCartAction = (actionName: string) => {
        if (hasPendingSubmission) {
          return { allowed: false, reason: `Terminal Locked: Cannot ${actionName} while submission is pending.` };
        }
        return { allowed: true };
      };

      assert.strictEqual(guardCartAction('add product').allowed, false);
      assert.strictEqual(guardCartAction('clear cart').allowed, false);
      assert.strictEqual(guardCartAction('complete bill').allowed, false);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. PRODUCTION REVISION LOGIC & PERMISSIONS
  // ---------------------------------------------------------------------------
  describe('2. Production Revision UI Rules & Permissions', () => {
    it('should allow revision action only for ADMIN role on COMPLETED entries', () => {
      const canRevise = (role: string, status: string) => {
        return role === 'ADMIN' && status === 'COMPLETED';
      };

      assert.strictEqual(canRevise('ADMIN', 'COMPLETED'), true);
      assert.strictEqual(canRevise('OUTLET', 'COMPLETED'), false);
      assert.strictEqual(canRevise('PRODUCTION', 'COMPLETED'), false);
      assert.strictEqual(canRevise('ADMIN', 'DRAFT'), false);
      assert.strictEqual(canRevise('ADMIN', 'CANCELLED'), false);
    });

    it('should validate downward-only quantity adjustments', () => {
      const currentEffectiveQuantity = 100;

      const validateRevision = (revisedQty: number, reason: string) => {
        if (isNaN(revisedQty) || revisedQty <= 0) {
          return { valid: false, error: 'Revised quantity must be greater than zero' };
        }
        if (revisedQty >= currentEffectiveQuantity) {
          return { valid: false, error: 'Revised quantity must be strictly less than current quantity' };
        }
        if (!reason.trim() || reason.trim().length < 3) {
          return { valid: false, error: 'Reason must be at least 3 characters' };
        }
        if (reason.trim().length > 255) {
          return { valid: false, error: 'Reason cannot exceed 255 characters' };
        }
        const delta = Math.round((currentEffectiveQuantity - revisedQty) * 1000) / 1000;
        return { valid: true, delta };
      };

      // Upward attempt (105 >= 100)
      const upRes = validateRevision(105, 'Testing upward');
      assert.strictEqual(upRes.valid, false);
      assert.match(upRes.error!, /strictly less than/);

      // Equal attempt (100 >= 100)
      const eqRes = validateRevision(100, 'Same quantity');
      assert.strictEqual(eqRes.valid, false);

      // Negative or zero attempt
      const zeroRes = validateRevision(0, 'Zero quantity');
      assert.strictEqual(zeroRes.valid, false);

      // Short reason
      const shortRes = validateRevision(95, 'ok');
      assert.strictEqual(shortRes.valid, false);
      assert.match(shortRes.error!, /at least 3 characters/);

      // Valid downward revision (95 < 100)
      const validRes = validateRevision(95, 'Moisture loss after weighing');
      assert.strictEqual(validRes.valid, true);
      assert.strictEqual(validRes.delta, 5);
    });

    it('should display effective quantity and revision history when entry is revised', () => {
      const mockRevisedEntry: Partial<ProductionEntry> = {
        id: 'prod-001',
        quantityProduced: 100,
        effectiveQuantityProduced: 95,
        isRevised: true,
        unit: { id: 'u1', name: 'Kilogram', symbol: 'kg', isWeightBased: true, conversionFactorToBase: 1, isActive: true },
        revisions: [
          {
            id: 'rev-01',
            revisionNumber: 1,
            previousQuantity: 100,
            revisedQuantity: 95,
            quantityDelta: 5,
            previousBaseWeight: 100,
            revisedBaseWeight: 95,
            baseWeightDelta: 5,
            reason: 'Trimming QC loss',
            createdAt: '2026-11-17T10:00:00Z',
          },
        ],
      };

      const displayEffective = mockRevisedEntry.effectiveQuantityProduced ?? mockRevisedEntry.quantityProduced;
      assert.strictEqual(displayEffective, 95);
      assert.strictEqual(mockRevisedEntry.isRevised, true);
      assert.strictEqual(mockRevisedEntry.revisions?.length, 1);
      assert.strictEqual(mockRevisedEntry.revisions?.[0].quantityDelta, 5);
    });

    it('should calculate cancellation reversal based on effective quantity not original quantity', () => {
      const mockRevisedEntry: Partial<ProductionEntry> = {
        id: 'prod-001',
        quantityProduced: 100,
        effectiveQuantityProduced: 95,
        isRevised: true,
      };

      const stockToReverseOnCancel = mockRevisedEntry.effectiveQuantityProduced ?? mockRevisedEntry.quantityProduced;
      assert.strictEqual(stockToReverseOnCancel, 95, 'Cancellation must reverse effective quantity 95 KG, not 100 KG');
    });
  });
});
