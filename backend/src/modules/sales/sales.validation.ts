import { z } from 'zod';
import { CustomerType, PaymentMode, SaleStatus, SaleType } from '@prisma/client';

export const createSaleItemSchema = z
  .object({
    productId: z.string().uuid('Valid Product ID is required'),
    packConfigId: z.string().uuid('Valid Pack Config ID is required').optional().nullable(),
    quantity: z
      .number({ required_error: 'Quantity is required' })
      .positive('Quantity must be positive')
      .max(10000, 'Quantity cannot exceed 10,000'),
    looseWeightInGrams: z
      .number()
      .positive('Loose weight must be positive')
      .max(1000000, 'Loose weight cannot exceed 1,000,000 grams')
      .optional()
      .nullable(),
  })
  .superRefine((data: any, ctx) => {
    // Explicitly reject untrusted client-supplied financial fields
    const disallowedFinancialFields = ['unitRate', 'lineAmount', 'subtotal', 'discount', 'total'];
    for (const field of disallowedFinancialFields) {
      if (field in data && data[field] !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Client financial field "${field}" is disallowed on sale items. Pricing is resolved authoritatively by the backend.`,
          path: [field],
        });
      }
    }
  });

export const salePaymentSchema = z.object({
  paymentMode: z.nativeEnum(PaymentMode, {
    errorMap: () => ({ message: 'Payment mode must be CASH, UPI, CARD, or OTHER' }),
  }),
  amount: z
    .number({ required_error: 'Payment amount is required' })
    .positive('Payment amount must be positive')
    .refine(
      (val) => {
        const str = val.toString();
        const decimalPart = str.split('.')[1];
        return !decimalPart || decimalPart.length <= 2;
      },
      { message: 'Payment amount cannot have more than 2 decimal places' }
    ),
  transactionReference: z.string().max(100).optional().nullable(),
  notes: z.string().max(255).optional().nullable(),
});

export const createSaleSchema = z
  .object({
    customerId: z.string().uuid('Valid Customer ID is required').optional().nullable(),
    customerType: z.nativeEnum(CustomerType).optional().nullable(), // Demographic
    saleType: z.nativeEnum(SaleType, {
      errorMap: () => ({ message: 'Sale type must be RETAIL, NRI, or WHOLESALE' }),
    }).optional(), // Authoritative pricing & transaction selector
    items: z.array(createSaleItemSchema).min(1, 'Cart cannot be empty'),
    discountAmount: z
      .number()
      .min(0, 'Discount cannot be negative')
      .default(0)
      .refine(
        (val) => {
          const str = val.toString();
          const decimalPart = str.split('.')[1];
          return !decimalPart || decimalPart.length <= 2;
        },
        { message: 'Discount cannot have more than 2 decimal places' }
      ),
    payments: z.array(salePaymentSchema).default([]),
    paidAmount: z
      .number({ required_error: 'Paid amount is required' })
      .min(0, 'Paid amount cannot be negative'),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Due date must be in YYYY-MM-DD format').optional().nullable(),
    idempotencyKey: z.string().min(1).max(100).optional().nullable(),
  })
  .superRefine((data: any, ctx) => {
    // Explicitly reject untrusted client-supplied header totals
    const disallowedHeaderFields = ['subtotalAmount', 'taxAmount', 'finalTotalAmount'];
    for (const field of disallowedHeaderFields) {
      if (field in data && data[field] !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Client financial field "${field}" is disallowed on sale header. Totals are calculated authoritatively by the backend.`,
          path: [field],
        });
      }
    }

    // Payment validation relative to paidAmount
    if (data.paidAmount > 0 && (!data.payments || data.payments.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Payment mode and details are required when paid amount is greater than zero.',
        path: ['payments'],
      });
    }

    if (data.paidAmount === 0 && data.payments && data.payments.length > 0) {
      const sum = data.payments.reduce((acc: number, p: any) => acc + (p.amount || 0), 0);
      if (sum > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Payment entries cannot exceed paid amount of zero for credit sale.',
          path: ['payments'],
        });
      }
    }
  });

export const collectPaymentSchema = z.object({
  amount: z
    .number({ required_error: 'Collection amount is required' })
    .positive('Collection amount must be positive')
    .refine(
      (val) => {
        const str = val.toString();
        const decimalPart = str.split('.')[1];
        return !decimalPart || decimalPart.length <= 2;
      },
      { message: 'Collection amount cannot have more than 2 decimal places' }
    ),
  paymentMode: z.nativeEnum(PaymentMode, {
    errorMap: () => ({ message: 'Payment mode must be CASH, UPI, CARD, or OTHER' }),
  }),
  transactionReference: z.string().max(100).optional().nullable(),
  notes: z.string().max(255).optional().nullable(),
  idempotencyKey: z.string().min(1).max(100).optional().nullable(),
});

export const cancelSaleSchema = z.object({
  reason: z
    .string({ required_error: 'Cancellation reason is required' })
    .min(3, 'Cancellation reason must be at least 3 characters')
    .max(255, 'Cancellation reason cannot exceed 255 characters'),
});

export const salesQuerySchema = z.object({
  billNumber: z.string().optional(),
  customerId: z.string().uuid().optional(),
  customerType: z.nativeEnum(CustomerType).optional(),
  saleType: z.nativeEnum(SaleType).optional(),
  paymentMode: z.nativeEnum(PaymentMode).optional(),
  saleStatus: z.nativeEnum(SaleStatus).optional(),
  date: z.string().optional(), // YYYY-MM-DD
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  createdBy: z.string().uuid().optional(),
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(100).default(20),
});

export type CreateSaleItemInput = z.infer<typeof createSaleItemSchema>;
export type SalePaymentInput = z.infer<typeof salePaymentSchema>;
export type CreateSaleInput = z.infer<typeof createSaleSchema>;
export type CollectPaymentInput = z.infer<typeof collectPaymentSchema>;
export type CancelSaleInput = z.infer<typeof cancelSaleSchema>;
export type SalesQueryInput = z.infer<typeof salesQuerySchema>;
