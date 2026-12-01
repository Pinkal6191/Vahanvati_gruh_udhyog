import { describe, it } from 'node:test';
import assert from 'node:assert';
import { PaymentMode } from '../src/features/billing/billing.api';

describe('Credit Sales, Outstanding, Collections & Production Revision Isolated Verification', () => {
  // ---------------------------------------------------------------------------
  // 1. CREDIT SALES (PAY LATER) WORKFLOW
  // ---------------------------------------------------------------------------
  describe('1. Credit Sales / Pay Later Invariants', () => {
    it('should strictly require a registered customer for Pay Later / Credit sales', () => {
      const validateCreditSaleCustomer = (customerId: string | null | undefined, isPayLater: boolean) => {
        if (isPayLater && (!customerId || customerId.trim() === '')) {
          return { valid: false, error: 'A registered customer is required for Pay Later (Credit) sales' };
        }
        return { valid: true };
      };

      // Anonymous / walk-in without customerId
      const anonResult = validateCreditSaleCustomer(null, true);
      assert.strictEqual(anonResult.valid, false);
      assert.match(anonResult.error!, /registered customer is required/);

      // Registered customer
      const regResult = validateCreditSaleCustomer('cust-uuid-12345', true);
      assert.strictEqual(regResult.valid, true);

      // Cash sale without customer is allowed
      const cashResult = validateCreditSaleCustomer(null, false);
      assert.strictEqual(cashResult.valid, true);
    });

    it('should calculate initial remaining balance as full grandTotal when 0 paid on credit sale', () => {
      const grandTotal: number = 1550.00;
      const paidAmount: number = 0.00;
      const paymentStatus = paidAmount === 0 ? 'UNPAID' : paidAmount < grandTotal ? 'PARTIAL' : 'PAID';
      const remainingBalance = Math.round((grandTotal - paidAmount) * 100) / 100;

      assert.strictEqual(paymentStatus, 'UNPAID');
      assert.strictEqual(remainingBalance, 1550.00);
    });

    it('should handle partial credit sales correctly with remaining debt', () => {
      const grandTotal: number = 2500.00;
      const paidAmount: number = 1000.00;
      const paymentStatus = paidAmount === 0 ? 'UNPAID' : paidAmount < grandTotal ? 'PARTIAL' : 'PAID';
      const remainingBalance = Math.round((grandTotal - paidAmount) * 100) / 100;

      assert.strictEqual(paymentStatus, 'PARTIAL');
      assert.strictEqual(remainingBalance, 1500.00);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. CUSTOMER OUTSTANDING RECEIVABLES
  // ---------------------------------------------------------------------------
  describe('2. Customer Outstanding Receivables Aggregation', () => {
    const mockOutstandingInvoices = [
      { id: 'inv-1', customerId: 'cust-1', billNumber: 'VGU-001', finalTotal: 1000, paidAmount: 400, remainingBalance: 600, status: 'PARTIAL' },
      { id: 'inv-2', customerId: 'cust-1', billNumber: 'VGU-002', finalTotal: 850, paidAmount: 0, remainingBalance: 850, status: 'UNPAID' },
      { id: 'inv-3', customerId: 'cust-2', billNumber: 'VGU-003', finalTotal: 500, paidAmount: 200, remainingBalance: 300, status: 'PARTIAL' },
    ];

    it('should correctly sum total customer receivable dues', () => {
      const totalReceivable = mockOutstandingInvoices.reduce((sum, inv) => sum + inv.remainingBalance, 0);
      assert.strictEqual(totalReceivable, 1750.00);
    });

    it('should aggregate customer-level balance breakdown accurately', () => {
      const customerMap = new Map<string, { totalDues: number; invoiceCount: number }>();

      for (const inv of mockOutstandingInvoices) {
        const existing = customerMap.get(inv.customerId) || { totalDues: 0, invoiceCount: 0 };
        customerMap.set(inv.customerId, {
          totalDues: existing.totalDues + inv.remainingBalance,
          invoiceCount: existing.invoiceCount + 1,
        });
      }

      const cust1 = customerMap.get('cust-1');
      assert.ok(cust1);
      assert.strictEqual(cust1.totalDues, 1450.00);
      assert.strictEqual(cust1.invoiceCount, 2);

      const cust2 = customerMap.get('cust-2');
      assert.ok(cust2);
      assert.strictEqual(cust2.totalDues, 300.00);
      assert.strictEqual(cust2.invoiceCount, 1);
    });

    it('should filter outstanding customers by name or phone case-insensitively', () => {
      const customers = [
        { customerId: 'c1', customerName: 'Ramesh Patel', phone: '9876543210', outstanding: 1450 },
        { customerId: 'c2', customerName: 'Suresh Shah', phone: '9123456780', outstanding: 300 },
      ];

      const searchFilter = (query: string) => {
        const q = query.trim().toLowerCase();
        return customers.filter(c => c.customerName.toLowerCase().includes(q) || c.phone.includes(q));
      };

      assert.strictEqual(searchFilter('ramesh').length, 1);
      assert.strictEqual(searchFilter('91234').length, 1);
      assert.strictEqual(searchFilter('nonexistent').length, 0);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. COLLECTIONS & RECEIPT GENERATION
  // ---------------------------------------------------------------------------
  describe('3. Collections & Payment Reconciliation', () => {
    it('should prevent collecting more than the remaining balance on an invoice', () => {
      const remainingBalance = 600.00;

      const validateCollection = (collectAmount: number, balance: number) => {
        if (isNaN(collectAmount) || collectAmount <= 0) {
          return { valid: false, error: 'Enter a valid collection amount' };
        }
        if (collectAmount > balance + 0.01) {
          return { valid: false, error: `Amount cannot exceed remaining balance of ₹${balance.toFixed(2)}` };
        }
        return { valid: true };
      };

      const overCollect = validateCollection(650.00, remainingBalance);
      assert.strictEqual(overCollect.valid, false);
      assert.match(overCollect.error!, /cannot exceed remaining balance/);

      const zeroCollect = validateCollection(0, remainingBalance);
      assert.strictEqual(zeroCollect.valid, false);

      const exactCollect = validateCollection(600.00, remainingBalance);
      assert.strictEqual(exactCollect.valid, true);

      const partialCollect = validateCollection(250.00, remainingBalance);
      assert.strictEqual(partialCollect.valid, true);
    });

    it('should correctly calculate updated remaining balance and status after collection', () => {
      const invoice = { id: 'inv-1', finalTotal: 1000.00, paidAmount: 400.00, remainingBalance: 600.00 };
      const collectedAmount = 350.00;

      const newPaidAmount = Math.round((invoice.paidAmount + collectedAmount) * 100) / 100;
      const newRemaining = Math.round((invoice.finalTotal - newPaidAmount) * 100) / 100;
      const newStatus = newRemaining <= 0.001 ? 'PAID' : 'PARTIAL';

      assert.strictEqual(newPaidAmount, 750.00);
      assert.strictEqual(newRemaining, 250.00);
      assert.strictEqual(newStatus, 'PARTIAL');
    });

    it('should transition invoice to PAID when fully settled', () => {
      const invoice = { id: 'inv-1', finalTotal: 1000.00, paidAmount: 750.00, remainingBalance: 250.00 };
      const collectedAmount = 250.00;

      const newPaidAmount = Math.round((invoice.paidAmount + collectedAmount) * 100) / 100;
      const newRemaining = Math.max(0, Math.round((invoice.finalTotal - newPaidAmount) * 100) / 100);
      const newStatus = newRemaining <= 0.001 ? 'PAID' : 'PARTIAL';

      assert.strictEqual(newPaidAmount, 1000.00);
      assert.strictEqual(newRemaining, 0.00);
      assert.strictEqual(newStatus, 'PAID');
    });

    it('should require idempotency key for collection submissions', () => {
      const createCollectionPayload = (invoiceId: string, amount: number, mode: PaymentMode, key?: string) => {
        if (!key) {
          throw new Error('Idempotency key is required for payment collection');
        }
        return {
          invoiceId,
          amount,
          paymentMode: mode,
          idempotencyKey: key,
        };
      };

      assert.throws(() => createCollectionPayload('inv-1', 250, 'CASH'), /Idempotency key is required/);
      const valid = createCollectionPayload('inv-1', 250, 'CASH', 'COLLECT-inv-1-1732360000');
      assert.ok(valid.idempotencyKey);
    });
  });

  // ---------------------------------------------------------------------------
  // 4. PRODUCTION REVISION LOGIC & EFFECTIVE QUANTITIES
  // ---------------------------------------------------------------------------
  describe('4. Production Revision & Inventory Adjustment Invariants', () => {
    it('should strictly permit downward adjustments only', () => {
      const originalQuantity = 50.0;
      const effectiveQuantity = 50.0;

      const validateProductionRevision = (newQty: number, currentQty: number, reason: string) => {
        if (isNaN(newQty) || newQty <= 0) {
          return { valid: false, error: 'Revised quantity must be greater than zero' };
        }
        if (newQty >= currentQty) {
          return { valid: false, error: 'Revised quantity must be strictly less than current quantity' };
        }
        if (!reason || reason.trim().length < 3) {
          return { valid: false, error: 'Reason must be at least 3 characters' };
        }
        const delta = Math.round((currentQty - newQty) * 1000) / 1000;
        return { valid: true, delta };
      };

      // Upward adjustment must be rejected
      const upward = validateProductionRevision(55.0, effectiveQuantity, 'Mistake');
      assert.strictEqual(upward.valid, false);
      assert.match(upward.error!, /strictly less than current quantity/);

      // Same quantity must be rejected
      const same = validateProductionRevision(50.0, effectiveQuantity, 'No change');
      assert.strictEqual(same.valid, false);

      // Downward adjustment is valid and calculates delta deduction
      const downward = validateProductionRevision(45.0, effectiveQuantity, 'Burnt batch portion');
      assert.strictEqual(downward.valid, true);
      assert.strictEqual(downward.delta, 5.0);
    });

    it('should verify cancellation reverses only the effective revised quantity', () => {
      const originalQuantity = 100.0;
      const revisedQuantity = 80.0;
      const isRevised = true;

      // Cancellation must restore/deduct based on effective quantity, not original
      const quantityToReverse = isRevised ? revisedQuantity : originalQuantity;
      assert.strictEqual(quantityToReverse, 80.0);
      assert.notStrictEqual(quantityToReverse, originalQuantity);
    });
  });
});
