import { Router } from 'express';
import { ReportsController } from './reports.controller.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { authorize } from '../../middlewares/role.middleware.js';
import {
  salesReportQuerySchema,
  productReportQuerySchema,
  customerReportQuerySchema,
  customerHistoryQuerySchema,
  productionReportQuerySchema,
  stockReportQuerySchema,
  stockMovementsReportQuerySchema,
  stockReconciliationReportQuerySchema,
  returnsReportQuerySchema,
  businessSummaryQuerySchema,
  statutorySalesReportQuerySchema,
  statutoryItemizedReportQuerySchema,
  statutoryReturnsReportQuerySchema,
  statutoryGstSummaryQuerySchema,
  cashReportQuerySchema,
  outstandingInvoicesQuerySchema,
  collectionsReportQuerySchema,
} from './reports.validation.js';

const router = Router();

// Authentication required for all reporting endpoints
router.use(authenticate);

// ============================================================
// 1. SALES REPORTS (ADMIN, OUTLET)
// ============================================================
router.get(
  '/sales',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: salesReportQuerySchema }),
  ReportsController.getSalesReport
);

router.get(
  '/sales/products',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: productReportQuerySchema }),
  ReportsController.getProductSalesReport
);

router.get(
  '/sales/customers',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: customerReportQuerySchema }),
  ReportsController.getCustomerSalesReport
);

router.get(
  '/customers/:customerId',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: customerHistoryQuerySchema }),
  ReportsController.getCustomerPurchaseHistory
);

// ============================================================
// 2. PRODUCTION REPORTS (ADMIN, PRODUCTION)
// ============================================================
router.get(
  '/production',
  authorize(['ADMIN', 'PRODUCTION']),
  validate({ query: productionReportQuerySchema }),
  ReportsController.getProductionReport
);

// ============================================================
// 3. STOCK & INVENTORY REPORTS
// ============================================================
// Current stock report (ADMIN, OUTLET, PRODUCTION)
router.get(
  '/stock',
  authorize(['ADMIN', 'OUTLET', 'PRODUCTION']),
  validate({ query: stockReportQuerySchema }),
  ReportsController.getStockReport
);

// Stock movements ledger report (ADMIN, PRODUCTION)
router.get(
  '/stock/movements',
  authorize(['ADMIN', 'PRODUCTION']),
  validate({ query: stockMovementsReportQuerySchema }),
  ReportsController.getStockMovementsReport
);

// Stock reconciliation audit report (ADMIN only)
router.get(
  '/stock/reconciliation',
  authorize(['ADMIN']),
  validate({ query: stockReconciliationReportQuerySchema }),
  ReportsController.getStockReconciliationReport
);

// ============================================================
// 4. SALES RETURN REPORTS (ADMIN, OUTLET)
// ============================================================
router.get(
  '/returns',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: returnsReportQuerySchema }),
  ReportsController.getReturnsReport
);

// ============================================================
// 5. BUSINESS SUMMARY DASHBOARD (ADMIN, OUTLET)
// Scoped strictly by user's allowedReportSaleTypes / isMasterAdmin
// ============================================================
router.get(
  '/business-summary',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: businessSummaryQuerySchema }),
  ReportsController.getBusinessSummary
);

// ============================================================
// 6. STATUTORY / CA COMPLIANCE REPORTS (ADMIN, OUTLET)
// Scoped strictly by user's allowedReportSaleTypes / isMasterAdmin
// ============================================================
router.get(
  '/statutory/sales',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: statutorySalesReportQuerySchema }),
  ReportsController.getStatutorySales
);

router.get(
  '/statutory/sales/itemized',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: statutoryItemizedReportQuerySchema }),
  ReportsController.getStatutoryItemizedSales
);

router.get(
  '/statutory/returns',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: statutoryReturnsReportQuerySchema }),
  ReportsController.getStatutoryReturns
);

router.get(
  '/statutory/gst-summary',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: statutoryGstSummaryQuerySchema }),
  ReportsController.getStatutoryGstSummary
);

// ============================================================
// 7. OPERATIONAL CASH BILLS REPORT (ADMIN ONLY)
// ============================================================
router.get(
  '/cash-sales',
  authorize(['ADMIN']),
  validate({ query: cashReportQuerySchema }),
  ReportsController.getCashSalesReport
);

// ============================================================
// 8. OUTSTANDING & COLLECTIONS REPORTS (ADMIN, OUTLET)
// ============================================================
router.get(
  '/outstanding/invoices',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: outstandingInvoicesQuerySchema }),
  ReportsController.getOutstandingInvoicesReport
);

router.get(
  '/collections',
  authorize(['ADMIN', 'OUTLET']),
  validate({ query: collectionsReportQuerySchema }),
  ReportsController.getCollectionsReport
);

export default router;
