import { describe, it } from 'node:test';
import assert from 'node:assert';
import { RefundPaymentMode } from '@prisma/client';
import { ReportsService } from '../src/modules/reports/reports.service.js';
import { exportBusinessSummaryToPdf, exportSalesReportToPdf } from '../src/modules/reports/reports.pdf.js';
import { exportBusinessSummaryToExcel, exportSalesReportToExcel } from '../src/modules/reports/reports.excel.js';

describe('Net Payment Breakdown (Authoritative Receipts minus Cash/UPI Returns)', () => {
  const apply = (ReportsService as any).applyReturnRefundsToBreakdown.bind(ReportsService);

  it('deducts CASH and UPI return refunds from gross payment receipts', () => {
    const gross = { CASH: 1000, UPI: 500, CARD: 250, OTHER: 0, CREDIT_OUTSTANDING: 400 };
    const returns = [
      { totalReturnAmount: 200, refundPaymentMode: RefundPaymentMode.CASH },
      { totalReturnAmount: 150, refundPaymentMode: RefundPaymentMode.UPI },
    ];

    const res = apply(gross, returns);
    assert.strictEqual(res.netBreakdown.CASH, 800);
    assert.strictEqual(res.netBreakdown.UPI, 350);
    assert.strictEqual(res.netBreakdown.CARD, 250);
    assert.strictEqual(res.netBreakdown.CREDIT_OUTSTANDING, 400);
    assert.strictEqual(res.grossBreakdown.CASH, 1000);
    assert.strictEqual(res.grossBreakdown.UPI, 500);
    assert.strictEqual(res.refundBreakdown.CASH, 200);
    assert.strictEqual(res.refundBreakdown.UPI, 150);
    assert.strictEqual(res.refundBreakdown.totalCashUpiRefunds, 350);
  });

  it('does NOT deduct STORE_CREDIT refunds from CASH or UPI tender', () => {
    const gross = { CASH: 1000, UPI: 500, CARD: 0, OTHER: 0 };
    const returns = [
      { totalReturnAmount: 300, refundPaymentMode: RefundPaymentMode.STORE_CREDIT },
      { totalReturnAmount: 100, refundPaymentMode: RefundPaymentMode.CASH },
    ];

    const res = apply(gross, returns);
    assert.strictEqual(res.netBreakdown.CASH, 900);
    assert.strictEqual(res.netBreakdown.UPI, 500);
    assert.strictEqual(res.refundBreakdown.STORE_CREDIT, 300);
    assert.strictEqual(res.refundBreakdown.totalCashUpiRefunds, 100);
    assert.strictEqual(res.refundBreakdown.totalRefunds, 400);
  });

  it('handles refunds exceeding same-day sales in a mode cleanly (negative net balance)', () => {
    const gross = { CASH: 100, UPI: 0, CARD: 0, OTHER: 0 };
    const returns = [
      { totalReturnAmount: 250, refundPaymentMode: RefundPaymentMode.UPI },
    ];

    const res = apply(gross, returns);
    assert.strictEqual(res.netBreakdown.CASH, 100);
    assert.strictEqual(res.netBreakdown.UPI, -250);
    assert.strictEqual(res.refundBreakdown.UPI, 250);
  });

  it('exports Business Summary and Sales Report PDF/Excel cleanly with net payment breakdown & refund metadata', async () => {
    const summaryData = {
      period: 'Today',
      sales: { totalSales: 1500, billCount: 2, averageBillValue: 750 },
      salesByType: {
        RETAIL: { totalSales: 1500, billCount: 2 },
        NRI: { totalSales: 0, billCount: 0 },
        WHOLESALE: { totalSales: 0, billCount: 0 },
      },
      returns: { totalReturnsAmount: 200, returnsCount: 1 },
      netSales: 1300,
      production: { totalProductionWeight: 0, productionEntriesCount: 0 },
      inventory: { totalItems: 10, inStockCount: 10, lowStockCount: 0, outOfStockCount: 0 },
      paymentSummary: { CASH: 800, UPI: 500, CARD: 0, OTHER: 0 },
      grossPaymentSummary: { CASH: 1000, UPI: 500, CARD: 0, OTHER: 0 },
      refundBreakdown: { CASH: 200, UPI: 0, STORE_CREDIT: 0, totalCashUpiRefunds: 200, totalRefunds: 200 },
      topProducts: [],
    };

    const summaryPdf = await exportBusinessSummaryToPdf(summaryData, { period: 'today' });
    const summaryXlsx = await exportBusinessSummaryToExcel(summaryData, { period: 'today' });
    assert.strictEqual(summaryPdf.slice(0, 5).toString('ascii'), '%PDF-');
    assert.ok(summaryXlsx.length > 1000);

    const salesReportData = {
      summary: {
        period: 'Today',
        totalSalesAmount: 1500,
        completedBillsCount: 2,
        averageBillValue: 750,
        totalQuantitySold: 5,
        totalWeightSold: 2500,
        cancelledBillsCount: 0,
        cancelledAmount: 0,
      },
      paymentBreakdown: { CASH: 800, UPI: 500, CARD: 0, OTHER: 0 },
      grossPaymentBreakdown: { CASH: 1000, UPI: 500, CARD: 0, OTHER: 0 },
      refundBreakdown: { CASH: 200, UPI: 0, STORE_CREDIT: 0, totalCashUpiRefunds: 200, totalRefunds: 200 },
      timeSeries: [],
    };

    const salesPdf = await exportSalesReportToPdf(salesReportData, { period: 'today' });
    const salesXlsx = await exportSalesReportToExcel(salesReportData, { period: 'today' });
    assert.strictEqual(salesPdf.slice(0, 5).toString('ascii'), '%PDF-');
    assert.ok(salesXlsx.length > 1000);
  });
});
