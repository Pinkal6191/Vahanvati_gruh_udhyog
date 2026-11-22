import { Router } from 'express';
import { SalesController } from './sales.controller.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { authorize } from '../../middlewares/role.middleware.js';
import { createSaleSchema, cancelSaleSchema, salesQuerySchema, collectPaymentSchema } from './sales.validation.js';

const router = Router();

// Authentication required for all billing endpoints
router.use(authenticate);

// ============================================================
// OUTLET & ADMIN ACCESS: POS Checkout, Listing, and Bill Details
// ============================================================

// Complete a sale / checkout
router.post(
  '/',
  authorize(['ADMIN', 'OUTLET']),
  validate({ body: createSaleSchema }),
  SalesController.createSale
);

// List / search sales history
router.get(
  '/',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: salesQuerySchema }),
  SalesController.listSales
);

// Fetch sale by unique sequential bill number
router.get(
  '/bill/:billNumber',
  authorize(['ADMIN', 'OUTLET']),
  SalesController.getSaleByBillNumber
);

// Get 3-inch thermal print receipt payload
router.get(
  '/:id/print',
  authorize(['ADMIN', 'OUTLET']),
  SalesController.getPrintPayload
);

// Download A4 Wholesale Tax Invoice PDF
router.get(
  '/:id/pdf',
  authorize(['ADMIN', 'OUTLET']),
  SalesController.getSalePdf
);

// Cancel sale and reverse stock (Admin only)
router.post(
  '/:id/cancel',
  authorize(['ADMIN']),
  validate({ body: cancelSaleSchema }),
  SalesController.cancelSale
);

// Outstanding customer balances & collection summary
router.get(
  '/outstanding/customers',
  authorize(['ADMIN', 'OUTLET']),
  SalesController.getCustomerOutstanding
);

router.get(
  '/outstanding/customers/:customerId',
  authorize(['ADMIN', 'OUTLET']),
  SalesController.getCustomerOutstandingInvoices
);

// Collect payment on outstanding sale (creates payment & receipt, zero stock change)
router.post(
  '/:id/collect',
  authorize(['ADMIN', 'OUTLET']),
  validate({ body: collectPaymentSchema }),
  SalesController.collectPayment
);

// Payment history for a sale
router.get(
  '/:id/payments',
  authorize(['ADMIN', 'OUTLET']),
  SalesController.getInvoicePayments
);

// Check sale status by idempotency key (safe resolution of pending submissions)
router.get(
  '/idempotency/:key',
  authorize(['ADMIN', 'OUTLET']),
  SalesController.checkIdempotency
);

// Discard idempotency key reservation (server-side race-safe cancellation)
router.post(
  '/idempotency/:key/discard',
  authorize(['ADMIN', 'OUTLET']),
  SalesController.discardIdempotency
);

// Fetch sale by UUID ID
router.get(
  '/:id',
  authorize(['ADMIN', 'OUTLET']),
  SalesController.getSaleById
);

export default router;
