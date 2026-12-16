import ExcelJS from 'exceljs';
import {
  round2,
  formatIndianDateTime,
  formatReportPeriodDisplay,
  formatWeightVal,
} from './reports.utils.js';

// Prevent CSV/Excel Formula Injection by prefixing unsafe characters with a single quote
export function sanitizeCellValue(val: any): any {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.startsWith('=') || trimmed.startsWith('+') || trimmed.startsWith('-') || trimmed.startsWith('@')) {
      return `'${val}`;
    }
  }
  return val;
}

export function createBaseWorkbook(): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Vahanvati Gruh Udhyog BMS';
  wb.lastModifiedBy = 'Vahanvati Gruh Udhyog BMS';
  wb.created = new Date();
  wb.modified = new Date();
  return wb;
}

interface ReportHeaderOptions {
  title: string;
  period?: string;
  scope?: string;
  extraMeta?: Record<string, string>;
}

export function addStandardHeader(ws: ExcelJS.Worksheet, options: ReportHeaderOptions, colSpan: number = 6) {
  // Title 1: Company Name
  const row1 = ws.addRow(['VAHANVATI GRUH UDHYOG']);
  row1.font = { name: 'Nirmala UI', size: 16, bold: true, color: { argb: 'FF292D68' } };
  ws.mergeCells(1, 1, 1, Math.max(colSpan, 4));

  // Title 2: Report Title
  const row2 = ws.addRow([options.title.toUpperCase()]);
  row2.font = { name: 'Nirmala UI', size: 12, bold: true, color: { argb: 'FF3F438F' } };
  ws.mergeCells(2, 1, 2, Math.max(colSpan, 4));

  // Title 3: Metadata / Date Range / Scope
  const metaParts: string[] = [];
  const resolvedPeriod = options.period
    ? formatReportPeriodDisplay(undefined, undefined, undefined, options.period)
    : undefined;
  if (resolvedPeriod) metaParts.push(`Period: ${resolvedPeriod}`);
  if (options.scope) metaParts.push(`Scope: ${options.scope}`);
  metaParts.push(`Generated: ${formatIndianDateTime(new Date())}`);
  if (options.extraMeta) {
    for (const [k, v] of Object.entries(options.extraMeta)) {
      metaParts.push(`${k}: ${v}`);
    }
  }

  const row3 = ws.addRow([metaParts.join('  |  ')]);
  row3.font = { name: 'Nirmala UI', size: 9, italic: true, color: { argb: 'FF64748B' } };
  ws.mergeCells(3, 1, 3, Math.max(colSpan, 4));

  // Empty spacer row
  ws.addRow([]);
}

export function styleHeaderRow(row: ExcelJS.Row) {
  row.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF3F438F' }, // Vahanvati Blue
    };
    cell.font = { name: 'Nirmala UI', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF94A3B8' } },
      left: { style: 'thin', color: { argb: 'FF94A3B8' } },
      bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
      right: { style: 'thin', color: { argb: 'FF94A3B8' } },
    };
  });
  row.height = 24;
}

export function styleTotalRow(row: ExcelJS.Row) {
  row.eachCell((cell) => {
    cell.font = { name: 'Nirmala UI', size: 10, bold: true, color: { argb: 'FF0F172A' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF1F5F9' },
    };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF0F172A' } },
      bottom: { style: 'double', color: { argb: 'FF0F172A' } },
    };
  });
  row.height = 20;
}

export function autoFitColumns(ws: ExcelJS.Worksheet, minWidth = 12, maxWidth = 45) {
  ws.columns.forEach((column) => {
    let maxLen = 0;
    column.eachCell?.({ includeEmpty: false }, (cell, rowNumber) => {
      // Ensure universal Indic/Gujarati font on all cells
      if (rowNumber > 3 && !cell.font) {
        cell.font = { name: 'Nirmala UI', size: 10, color: { argb: 'FF1E293B' } };
      } else if (cell.font && (cell.font.name === 'Arial' || !cell.font.name)) {
        cell.font = { ...cell.font, name: 'Nirmala UI' };
      }
      const val = cell.value ? String(cell.value) : '';
      if (val.length > maxLen) {
        maxLen = val.length;
      }
    });
    column.width = Math.min(Math.max(maxLen + 3, minWidth), maxWidth);
  });
}

// ============================================================
// 1. Sales Report Excel Export
// ============================================================
export async function exportSalesReportToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Sales_Report');

  addStandardHeader(ws, {
    title: 'Sales Summary & Trends Report',
    period: data.summary?.period,
    scope: query.saleType ? `SaleType: ${query.saleType}` : undefined,
  }, 5);

  // Summary Metrics Table
  ws.addRow(['METRIC', 'VALUE']);
  styleHeaderRow(ws.lastRow!);

  ws.addRow(['Total Net Sales (₹)', Number(data.summary?.totalSalesAmount || 0)]);
  ws.addRow(['Completed Bills', Number(data.summary?.completedBillsCount || 0)]);
  ws.addRow(['Average Bill Value (₹)', Number(data.summary?.averageBillValue || 0)]);
  ws.addRow(['Total Quantity Sold', Number(data.summary?.totalQuantitySold || 0)]);
  ws.addRow(['Total Weight Sold (gm/kg)', Number(data.summary?.totalWeightSold || 0)]);
  ws.addRow(['Cancelled Bills Count', Number(data.summary?.cancelledBillsCount || 0)]);
  ws.addRow(['Cancelled Sales Amount (₹)', Number(data.summary?.cancelledAmount || 0)]);
  ws.addRow([]);

  // Payment Breakdown
  const hasSalesCashUpiRefunds = Number(data?.refundBreakdown?.totalCashUpiRefunds || 0) > 0;
  ws.addRow([
    hasSalesCashUpiRefunds ? 'PAYMENT MODE (NET OF CASH/UPI REFUNDS)' : 'PAYMENT MODE',
    'AMOUNT (₹)',
  ]);
  styleHeaderRow(ws.lastRow!);
  if (data.paymentBreakdown) {
    for (const [mode, amt] of Object.entries(data.paymentBreakdown)) {
      ws.addRow([mode, Number(amt)]);
    }
  }
  if (hasSalesCashUpiRefunds) {
    ws.addRow([
      `Cash/UPI Refunds Deducted (Cash ₹${Number(data.refundBreakdown.CASH || 0).toFixed(2)}, UPI ₹${Number(data.refundBreakdown.UPI || 0).toFixed(2)})`,
      -Number(data.refundBreakdown.totalCashUpiRefunds || 0),
    ]);
  }
  ws.addRow([]);

  // Time-Series
  if (data.timeSeries && data.timeSeries.length > 0) {
    ws.addRow(['PERIOD', 'BILLS', 'SALES AMOUNT (₹)', 'QUANTITY SOLD']);
    styleHeaderRow(ws.lastRow!);
    for (const ts of data.timeSeries) {
      ws.addRow([ts.periodKey, Number(ts.billsCount), Number(ts.salesAmount), Number(ts.quantitySold)]);
    }
  }

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 2. Product Sales Report Excel Export
// ============================================================
export async function exportProductSalesReportToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Product_Sales');

  const resolvedPeriod = formatReportPeriodDisplay(
    query?.period,
    query?.startDate,
    query?.endDate,
    data.summary?.period
  );

  addStandardHeader(ws, {
    title: 'Product Sales Performance Report',
    period: resolvedPeriod,
    scope: query?.saleType ? `SaleType: ${query.saleType}` : undefined,
  }, 8);

  const headerRow = ws.addRow([
    '#',
    'Product Details',
    'Category / Subcategory',
    'Quantity Sold',
    'Weight Sold',
    'Bills',
    'Avg Rate (₹)',
    'Total Revenue (₹)',
  ]);
  styleHeaderRow(headerRow);

  let totalQty = 0;
  let totalWeight = 0;
  let totalRev = 0;

  const productList = Array.isArray(data.data) ? data.data : (data.products || []);
  productList.forEach((p: any, idx: number) => {
    const qty = Number(p.quantitySold || 0);
    const weightGrams = Number(p.weightSold || 0);
    const rev = Number(p.salesAmount ?? p.totalRevenue ?? 0);
    const avgRate = Number(p.averageSellingRate ?? p.averagePrice ?? (qty > 0 ? rev / qty : 0));
    const isWeightBased = typeof p.isWeightBased === 'boolean'
      ? p.isWeightBased
      : (p.unitSymbol !== 'pc' && p.unitSymbol !== 'Packet' && p.primaryUnit !== 'pc');

    totalQty += qty;
    if (isWeightBased) {
      totalWeight += weightGrams;
    }
    totalRev += rev;

    // Display Gujarati name alongside English name if available
    let displayName = p.productName || p.name || '';
    if (p.gujaratiName && !displayName.includes(p.gujaratiName)) {
      displayName = `${displayName} (${p.gujaratiName})`;
    }

    const code = sanitizeCellValue(p.productCode || p.code || '');
    const productDetails = code ? `${displayName}\nCode: ${code}` : displayName;

    let catSubcat = p.categoryName || '—';
    if (p.subcategoryName && p.subcategoryName !== p.categoryName && p.subcategoryName !== '—') {
      catSubcat = `${p.categoryName}\n${p.subcategoryName}`;
    }

    const addedRow = ws.addRow([
      idx + 1,
      sanitizeCellValue(productDetails),
      sanitizeCellValue(catSubcat),
      qty,
      formatWeightVal(weightGrams, isWeightBased),
      Number(p.billsCount || 0),
      avgRate,
      rev,
    ]);

    // Align and format numeric columns
    addedRow.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    addedRow.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    addedRow.getCell(3).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    addedRow.getCell(4).alignment = { horizontal: 'right', vertical: 'middle' };
    addedRow.getCell(4).numFmt = '#,##0';
    addedRow.getCell(5).alignment = { horizontal: 'right', vertical: 'middle' };
    addedRow.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' };
    addedRow.getCell(6).numFmt = '#,##0';
    addedRow.getCell(7).alignment = { horizontal: 'right', vertical: 'middle' };
    addedRow.getCell(7).numFmt = '₹#,##0.00';
    addedRow.getCell(8).alignment = { horizontal: 'right', vertical: 'middle' };
    addedRow.getCell(8).numFmt = '₹#,##0.00';
  });

  if (data.summary?.totalQuantitySold !== undefined) totalQty = data.summary.totalQuantitySold;
  if (data.summary?.totalWeightSold !== undefined) totalWeight = data.summary.totalWeightSold;
  if (data.summary?.totalRevenue !== undefined) totalRev = data.summary.totalRevenue;

  const totRow = ws.addRow([
    'TOTAL',
    '',
    '',
    round2(totalQty),
    totalWeight > 0 ? formatWeightVal(totalWeight, true) : '—',
    '',
    '',
    round2(totalRev),
  ]);
  styleTotalRow(totRow);

  // Format total row cells
  totRow.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };
  totRow.getCell(4).alignment = { horizontal: 'right', vertical: 'middle' };
  totRow.getCell(4).numFmt = '#,##0';
  totRow.getCell(5).alignment = { horizontal: 'right', vertical: 'middle' };
  totRow.getCell(8).alignment = { horizontal: 'right', vertical: 'middle' };
  totRow.getCell(8).numFmt = '₹#,##0.00';

  autoFitColumns(ws);

  // Set minimum generous widths for multiline columns
  const colDetails = ws.getColumn(2);
  if (colDetails.width && colDetails.width < 28) colDetails.width = 28;
  const colCategory = ws.getColumn(3);
  if (colCategory.width && colCategory.width < 20) colCategory.width = 20;

  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 3. Customer Sales Report Excel Export
// ============================================================
export async function exportCustomerSalesReportToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Customer_Sales');

  addStandardHeader(ws, {
    title: 'Customer Sales & Spending Report',
    period: data.summary?.period,
    scope: query.saleType ? `SaleType: ${query.saleType}` : undefined,
  }, 8);

  const headerRow = ws.addRow([
    '#',
    'Customer Name',
    'Mobile',
    'City',
    'Customer Type',
    'Total Bills',
    'Total Purchases (₹)',
    'Avg Bill Value (₹)',
    'Last Purchase Date',
  ]);
  styleHeaderRow(headerRow);

  let totalSpend = 0;
  let totalBills = 0;

  const customerList = Array.isArray(data.data) ? data.data : (data.customers || []);
  customerList.forEach((c: any, idx: number) => {
    const purchases = Number(c.totalPurchases || 0);
    const bills = Number(c.billsCount ?? c.totalBills ?? 0);
    totalSpend += purchases;
    totalBills += bills;

    ws.addRow([
      idx + 1,
      sanitizeCellValue(c.customerName || c.name || 'Walk-in Customer'),
      sanitizeCellValue(c.mobile || '—'),
      sanitizeCellValue(c.city || '—'),
      sanitizeCellValue(c.customerType || 'INDIAN'),
      bills,
      purchases,
      Number(c.averageBillValue ?? (bills > 0 ? purchases / bills : 0)),
      c.lastPurchaseDate ? new Date(c.lastPurchaseDate).toLocaleDateString('en-IN') : '—',
    ]);
  });

  const totRow = ws.addRow([
    'TOTAL',
    '',
    '',
    '',
    '',
    totalBills,
    round2(totalSpend),
    '',
    '',
  ]);
  styleTotalRow(totRow);

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 4. Customer Purchase History Excel Export
// ============================================================
export async function exportCustomerHistoryToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Customer_History');

  addStandardHeader(ws, {
    title: `Customer Purchase History - ${data.customer?.name || 'Customer'}`,
    extraMeta: {
      Mobile: data.customer?.mobile || '—',
      City: data.customer?.city || '—',
      Type: data.customer?.customerType || '—',
    },
  }, 6);

  const headerRow = ws.addRow([
    'Bill Number',
    'Date & Time',
    'Sale Type',
    'Payment Mode',
    'Items Count',
    'Total Amount (₹)',
  ]);
  styleHeaderRow(headerRow);

  let total = 0;
  const salesList = Array.isArray(data.data) ? data.data : (data.sales || []);
  salesList.forEach((s: any) => {
    const amt = Number(s.finalTotalAmount ?? s.totalAmount ?? 0);
    total += amt;
    const paymentModesStr = s.payments
      ? s.payments.map((p: any) => p.paymentMode).join(', ')
      : (Array.isArray(s.paymentModes) ? s.paymentModes.join(', ') : 'CASH');
    ws.addRow([
      sanitizeCellValue(s.billNumber),
      new Date(s.createdAt || s.date).toLocaleString('en-IN'),
      s.saleType || 'RETAIL',
      paymentModesStr,
      Number(s.totalItemsCount ?? s.itemsCount ?? 0),
      amt,
    ]);
  });

  const totRow = ws.addRow(['TOTAL', '', '', '', '', round2(total)]);
  styleTotalRow(totRow);

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 5. Production Report Excel Export
// ============================================================
export async function exportProductionReportToExcel(data: any, _query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Production_Report');

  addStandardHeader(ws, {
    title: 'Kitchen Production & Batch Report',
    period: data.summary?.period,
  }, 7);

  const headerRow = ws.addRow([
    'Batch #',
    'Date',
    'Product Code',
    'Product Name',
    'Quantity',
    'Unit',
    'Status',
    'Notes',
  ]);
  styleHeaderRow(headerRow);

  let totalQty = 0;
  const batchList = Array.isArray(data.productBreakdown)
    ? data.productBreakdown
    : (Array.isArray(data.batches) ? data.batches : (data.data || []));
  batchList.forEach((b: any) => {
    const qty = Number(b.completedQuantity ?? b.quantity ?? 0);
    totalQty += qty;
    ws.addRow([
      sanitizeCellValue(b.batchNumber || b.productCode || '—'),
      b.date ? new Date(b.date).toLocaleDateString('en-IN') : (data.summary?.period ? String(data.summary.period) : '—'),
      sanitizeCellValue(b.productCode || ''),
      sanitizeCellValue(b.productName || ''),
      qty,
      sanitizeCellValue(b.unit || 'Kg'),
      b.status || 'COMPLETED',
      sanitizeCellValue(b.notes || ''),
    ]);
  });

  const totRow = ws.addRow(['TOTAL', '', '', '', round2(totalQty), '', '', '']);
  styleTotalRow(totRow);

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 6. Stock Report Excel Export
// ============================================================
export async function exportStockReportToExcel(data: any, _query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Current_Stock');

  addStandardHeader(ws, {
    title: 'Inventory Balance & Valuation Report',
  }, 9);

  const headerRow = ws.addRow([
    '#',
    'Code',
    'Product Name',
    'Category',
    'Subcategory',
    'Current Balance',
    'Min Threshold',
    'Unit',
    'Stock Status',
    'Stock Value (₹)',
  ]);
  styleHeaderRow(headerRow);

  let totalVal = 0;
  let totalBal = 0;

  const stockList = Array.isArray(data.data) ? data.data : (data.stock || []);
  stockList.forEach((s: any, idx: number) => {
    const bal = Number(s.currentBalance || 0);
    const val = Number(s.stockValue || 0);
    totalBal += bal;
    totalVal += val;

    ws.addRow([
      idx + 1,
      sanitizeCellValue(s.productCode || s.code || ''),
      sanitizeCellValue(s.productName || ''),
      sanitizeCellValue(s.categoryName || '—'),
      sanitizeCellValue(s.subcategoryName || '—'),
      bal,
      Number(s.minimumThreshold ?? 0),
      sanitizeCellValue(s.unitSymbol || s.unit || 'Kg'),
      s.stockStatus || s.status || 'IN_STOCK',
      val,
    ]);
  });

  const totRow = ws.addRow(['TOTAL', '', '', '', '', round2(totalBal), '', '', '', round2(totalVal)]);
  styleTotalRow(totRow);

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 7. Stock Movements Report Excel Export
// ============================================================
export async function exportStockMovementsToExcel(data: any, _query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Stock_Movements');

  addStandardHeader(ws, {
    title: 'Inventory Movement & Audit Ledger',
    period: data.summary?.period,
  }, 9);

  const headerRow = ws.addRow([
    '#',
    'Date & Time',
    'Product Code',
    'Product Name',
    'Movement Type',
    'Reference Type',
    'Qty Change',
    'Balance After',
    'Unit',
    'Notes',
    'User',
  ]);
  styleHeaderRow(headerRow);

  const movementList = Array.isArray(data.data) ? data.data : (data.movements || []);
  movementList.forEach((m: any, idx: number) => {
    ws.addRow([
      idx + 1,
      new Date(m.createdAt || m.date).toLocaleString('en-IN'),
      sanitizeCellValue(m.product?.code || m.code || ''),
      sanitizeCellValue(m.product?.name || m.productName || ''),
      m.movementType,
      m.referenceType || '—',
      Number(m.quantityDelta || 0),
      Number(m.balanceAfter || 0),
      sanitizeCellValue(m.unit || 'Kg'),
      sanitizeCellValue(m.notes || ''),
      sanitizeCellValue(m.user?.fullName || m.user?.username || 'System'),
    ]);
  });

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 8. Stock Reconciliation Report Excel Export
// ============================================================
export async function exportStockReconciliationToExcel(data: any, _query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Stock_Reconciliation');

  addStandardHeader(ws, {
    title: 'Stock Audit & Reconciliation Variance Report',
  }, 9);

  const headerRow = ws.addRow([
    '#',
    'Product Code',
    'Product Name',
    'Category',
    'System Balance',
    'Physical Count',
    'Variance / Discrepancy',
    'Unit',
    'Status',
    'Audit Date',
  ]);
  styleHeaderRow(headerRow);

  const recList = Array.isArray(data.data) ? data.data : (data.items || []);
  recList.forEach((item: any, idx: number) => {
    const diff = Number(item.discrepancy ?? item.difference ?? 0);
    ws.addRow([
      idx + 1,
      sanitizeCellValue(item.productCode || item.code || ''),
      sanitizeCellValue(item.productName || ''),
      sanitizeCellValue(item.categoryName || '—'),
      Number(item.cachedBalance ?? item.theoreticalBalance ?? 0),
      Number(item.ledgerTotal ?? item.physicalCount ?? item.theoreticalBalance ?? 0),
      diff,
      sanitizeCellValue(item.unit || 'Kg'),
      (diff === 0 || item.isConsistent) ? 'MATCHED' : 'DISCREPANCY',
      item.lastAuditedAt ? new Date(item.lastAuditedAt).toLocaleDateString('en-IN') : '—',
    ]);
  });

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 9. Returns Report Excel Export
// ============================================================
export async function exportReturnsReportToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Sales_Returns');

  addStandardHeader(ws, {
    title: 'Sales Returns & Refunds Register',
    period: data.summary?.period,
    scope: query.saleType ? `SaleType: ${query.saleType}` : undefined,
  }, 9);

  const headerRow = ws.addRow([
    'Return #',
    'Date & Time',
    'Original Bill #',
    'Customer Name',
    'Sale Type',
    'Refund Amount (₹)',
    'Refund Mode',
    'Return Reason',
    'Status',
  ]);
  styleHeaderRow(headerRow);

  let totalRefund = 0;
  const returnList = Array.isArray(data.returns)
    ? data.returns
    : (Array.isArray(data.data) ? data.data : (data.productBreakdown || []));
  returnList.forEach((r: any) => {
    const refundAmt = Number(r.refundAmount || 0);
    totalRefund += refundAmt;
    ws.addRow([
      sanitizeCellValue(r.returnNumber || '—'),
      r.date ? new Date(r.date).toLocaleString('en-IN') : '—',
      sanitizeCellValue(r.billNumber || '—'),
      sanitizeCellValue(r.customerName || 'Walk-in'),
      r.saleType || 'RETAIL',
      refundAmt,
      r.refundPaymentMode || r.refundMode || 'CASH',
      sanitizeCellValue(r.reason || '—'),
      r.status || 'COMPLETED',
    ]);
  });

  const totRow = ws.addRow(['TOTAL', '', '', '', '', round2(totalRefund), '', '', '']);
  styleTotalRow(totRow);

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 10. Business Summary Excel Export
// ============================================================
export async function exportBusinessSummaryToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Business_Summary');

  const periodDisplay = formatReportPeriodDisplay(
    query?.period,
    query?.startDate || query?.date,
    query?.endDate || query?.date,
    data?.period
  );
  const scopeDisplay = data?.scope?.scopeLabel || (query?.saleType ? `SaleType: ${query.saleType}` : undefined);

  addStandardHeader(ws, {
    title: 'Executive Business Summary Dashboard',
    period: periodDisplay,
    scope: scopeDisplay,
  }, 4);

  const totalSalesRevenue = Number(data?.sales?.totalSales ?? data?.netSales ?? data?.today?.sales ?? data?.summary?.totalSalesAmount ?? 0);
  const completedInvoices = Number(data?.sales?.billCount ?? data?.today?.bills ?? data?.summary?.completedBillsCount ?? 0);
  const salesReturnsAmount = Number(data?.returns?.totalReturnsAmount ?? data?.today?.returns ?? 0);
  const completedProductionBatches = Number(data?.production?.productionEntriesCount ?? data?.today?.production ?? 0);
  const netSales = Number(data?.netSales ?? (totalSalesRevenue - salesReturnsAmount));
  const averageBillValue = Number(data?.sales?.averageBillValue ?? (completedInvoices > 0 ? round2(totalSalesRevenue / completedInvoices) : 0));
  const totalProductionWeight = Number(data?.production?.totalProductionWeight ?? 0);

  // Section 1: Executive KPI Metrics
  ws.addRow(['KEY BUSINESS METRIC', 'VALUE']);
  styleHeaderRow(ws.lastRow!);

  ws.addRow(['Net Sales Revenue (₹)', netSales]);
  ws.addRow(['Total Sales Revenue (₹)', totalSalesRevenue]);
  ws.addRow(['Completed Invoices', completedInvoices]);
  ws.addRow(['Average Bill Value (₹)', averageBillValue]);
  ws.addRow(['Sales Returns Amount (₹)', salesReturnsAmount]);
  ws.addRow(['Completed Production Batches', completedProductionBatches]);
  ws.addRow(['Total Production Weight (GM)', totalProductionWeight]);
  ws.addRow([]);

  // Section 2: SaleType Breakdown
  ws.addRow(['SALE TYPE / CHANNEL', 'COMPLETED BILLS', 'AMOUNT (₹)']);
  styleHeaderRow(ws.lastRow!);

  const salesByType = data?.salesByType || {};
  const standardTiers = ['RETAIL', 'NRI', 'WHOLESALE'];
  const presentTiers = Object.keys(salesByType);
  const orderedTiers = Array.from(new Set([...standardTiers, ...presentTiers]));

  for (const st of orderedTiers) {
    const val = salesByType[st];
    const amount = typeof val === 'object' && val !== null
      ? Number(val.totalSales ?? val.totalSalesAmount ?? 0)
      : Number(val || 0);
    const bills = typeof val === 'object' && val !== null
      ? Number(val.billCount ?? val.completedBillsCount ?? 0)
      : 0;
    ws.addRow([st, bills, amount]);
  }
  const tierTotalRow = ws.addRow(['TOTAL', completedInvoices, totalSalesRevenue]);
  styleTotalRow(tierTotalRow);
  ws.addRow([]);

  // Section 3: Payment Breakdown
  const hasSummaryCashUpiRefunds = Number(data?.refundBreakdown?.totalCashUpiRefunds || 0) > 0;
  ws.addRow([
    hasSummaryCashUpiRefunds ? 'PAYMENT CHANNEL (NET OF CASH/UPI REFUNDS)' : 'PAYMENT CHANNEL',
    'TOTAL (₹)',
  ]);
  styleHeaderRow(ws.lastRow!);

  const pb = data?.paymentSummary || data?.paymentModes || data?.paymentBreakdown || {};
  let totalPay = 0;
  const standardModes = ['CASH', 'UPI', 'CARD', 'CHEQUE', 'BANK_TRANSFER', 'CREDIT'];
  const presentKeys = Object.keys(pb);
  const orderedKeys = Array.from(new Set([...standardModes.filter(m => m in pb), ...presentKeys]));

  for (const mode of orderedKeys) {
    const amt = Number(pb[mode] || 0);
    totalPay += amt;
    ws.addRow([mode, amt]);
  }

  const payTotalRow = ws.addRow(['TOTAL', totalPay]);
  styleTotalRow(payTotalRow);

  if (hasSummaryCashUpiRefunds) {
    ws.addRow([
      `Note: Cash Refunds ₹${Number(data.refundBreakdown.CASH || 0).toFixed(2)}, UPI Refunds ₹${Number(data.refundBreakdown.UPI || 0).toFixed(2)} deducted above`,
      '',
    ]);
  }

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 11. Statutory Sales Register Excel Export
// ============================================================
export async function exportStatutorySalesToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Statutory_Sales_Register');

  addStandardHeader(ws, {
    title: 'Statutory Sales Register (CA / GST Compliance)',
    period: query.period || `${query.startDate || ''} to ${query.endDate || ''}`,
    scope: query.saleType ? `SaleType: ${query.saleType}` : undefined,
  }, 14);

  const headerRow = ws.addRow([
    'Invoice #',
    'Date',
    'Customer Name',
    'GSTIN',
    'Customer Type',
    'Sale Type',
    'Payment Mode',
    'Gross (₹)',
    'Discount (₹)',
    'Taxable (₹)',
    'CGST (₹)',
    'SGST (₹)',
    'Total Tax (₹)',
    'Net Total (₹)',
    'Status',
  ]);
  styleHeaderRow(headerRow);

  let totalGross = 0;
  let totalDisc = 0;
  let totalTaxable = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalTax = 0;
  let totalNet = 0;

  const invoices = Array.isArray(data.data) ? data.data : Array.isArray(data.invoices) ? data.invoices : [];
  invoices.forEach((inv: any) => {
    const isCancelled = (inv.saleStatus || inv.status) === 'CANCELLED';
    const subtotal = Number(inv.subtotalAmount ?? inv.subtotal ?? 0);
    const discount = Number(inv.discountAmount ?? inv.discount ?? 0);
    const taxable = Number(inv.taxableAmount ?? inv.taxable ?? (subtotal - discount));
    const tax = Number(inv.taxAmount ?? inv.totalTax ?? 0);
    const cgst = Number(inv.cgst ?? round2(tax / 2));
    const sgst = Number(inv.sgst ?? round2(tax / 2));
    const grandTotal = Number(inv.finalTotalAmount ?? inv.grandTotal ?? 0);
    const pMode = Array.isArray(inv.paymentModes) ? inv.paymentModes.join(', ') : inv.paymentMode || 'CASH';

    if (!isCancelled) {
      totalGross += subtotal;
      totalDisc += discount;
      totalTaxable += taxable;
      totalCgst += cgst;
      totalSgst += sgst;
      totalTax += tax;
      totalNet += grandTotal;
    }

    ws.addRow([
      sanitizeCellValue(inv.billNumber),
      new Date(inv.date || inv.createdAt).toLocaleDateString('en-IN'),
      sanitizeCellValue(inv.customerName || 'Walk-in'),
      sanitizeCellValue(inv.customerGstin || '—'),
      inv.customerType || 'INDIAN',
      inv.saleType || 'RETAIL',
      pMode,
      subtotal,
      discount,
      taxable,
      cgst,
      sgst,
      tax,
      grandTotal,
      inv.saleStatus || inv.status || 'COMPLETED',
    ]);
  });

  const totRow = ws.addRow([
    'TOTAL (Active)',
    '',
    '',
    '',
    '',
    '',
    '',
    round2(totalGross),
    round2(totalDisc),
    round2(totalTaxable),
    round2(totalCgst),
    round2(totalSgst),
    round2(totalTax),
    round2(totalNet),
    '',
  ]);
  styleTotalRow(totRow);

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 12. Statutory Itemized Sales Register Excel Export
// ============================================================
export async function exportStatutoryItemizedToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Statutory_Itemized');

  addStandardHeader(ws, {
    title: 'Statutory Itemized Sales Register (Line-Level GST)',
    period: query.period || `${query.startDate || ''} to ${query.endDate || ''}`,
    scope: query.saleType ? `SaleType: ${query.saleType}` : undefined,
  }, 14);

  const headerRow = ws.addRow([
    'Invoice #',
    'Date',
    'Customer Name',
    'GSTIN',
    'Sale Type',
    'Product Name',
    'HSN Code',
    'Quantity',
    'Unit',
    'Unit Rate (₹)',
    'Taxable (₹)',
    'GST Rate (%)',
    'Tax (₹)',
    'Total (₹)',
    'Status',
  ]);
  styleHeaderRow(headerRow);

  let totalQty = 0;
  let totalTaxable = 0;
  let totalTax = 0;
  let totalAmt = 0;

  const items = Array.isArray(data.data) ? data.data : Array.isArray(data.items) ? data.items : [];
  items.forEach((item: any) => {
    const isCancelled = (item.saleStatus || item.status) === 'CANCELLED';
    const qty = Number(item.quantity || 0);
    const taxable = Number(item.taxableAmount ?? item.taxable ?? item.subtotal ?? 0);
    const tax = Number(item.taxAmount ?? 0);
    const total = Number(item.totalAmount ?? item.total ?? 0);

    if (!isCancelled) {
      totalQty += qty;
      totalTaxable += taxable;
      totalTax += tax;
      totalAmt += total;
    }

    ws.addRow([
      sanitizeCellValue(item.billNumber),
      new Date(item.date || item.createdAt).toLocaleDateString('en-IN'),
      sanitizeCellValue(item.customerName || 'Walk-in'),
      sanitizeCellValue(item.customerGstin || '—'),
      item.saleType || 'RETAIL',
      sanitizeCellValue(item.productName),
      sanitizeCellValue(item.hsnCode || '21069099'),
      qty,
      sanitizeCellValue(item.unit || item.unitSymbol || 'Kg'),
      Number(item.unitRateSnapshot ?? item.unitRate ?? 0),
      taxable,
      Number(item.taxRate || 0),
      tax,
      total,
      item.saleStatus || item.status || 'COMPLETED',
    ]);
  });

  const totRow = ws.addRow([
    'TOTAL (Active)',
    '',
    '',
    '',
    '',
    '',
    '',
    round2(totalQty),
    '',
    '',
    round2(totalTaxable),
    '',
    round2(totalTax),
    round2(totalAmt),
    '',
  ]);
  styleTotalRow(totRow);

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 13. Statutory Returns Register Excel Export
// ============================================================
export async function exportStatutoryReturnsToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Statutory_Returns');

  addStandardHeader(ws, {
    title: 'Statutory Sales Returns Register (Credit Notes)',
    period: query.period || `${query.startDate || ''} to ${query.endDate || ''}`,
    scope: query.saleType ? `SaleType: ${query.saleType}` : undefined,
  }, 9);

  const headerRow = ws.addRow([
    'Return #',
    'Date',
    'Original Bill #',
    'Customer Name',
    'GSTIN',
    'Sale Type',
    'Refund Mode',
    'Refund Amount (₹)',
    'Status',
  ]);
  styleHeaderRow(headerRow);

  let total = 0;
  const returns = Array.isArray(data.data) ? data.data : Array.isArray(data.returns) ? data.returns : [];
  returns.forEach((r: any) => {
    const refund = Number(r.totalReturnAmount ?? r.refundAmount ?? 0);
    total += refund;
    ws.addRow([
      sanitizeCellValue(r.returnNumber),
      new Date(r.date || r.createdAt).toLocaleDateString('en-IN'),
      sanitizeCellValue(r.originalBillNumber || r.billNumber || '—'),
      sanitizeCellValue(r.customerName || 'Walk-in'),
      sanitizeCellValue(r.customerGstin || '—'),
      r.saleType || r.saleTypeSnapshot || 'RETAIL',
      r.refundPaymentMode || r.refundMode || 'CASH',
      refund,
      r.status || 'COMPLETED',
    ]);
  });

  const totRow = ws.addRow(['TOTAL', '', '', '', '', '', '', round2(total), '']);
  styleTotalRow(totRow);

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 14. Statutory GST Summary Excel Export
// ============================================================
export async function exportStatutoryGstSummaryToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('GST_Summary');

  addStandardHeader(ws, {
    title: 'Statutory GST Rate-Wise Summary Report',
    period: query.period || `${query.startDate || ''} to ${query.endDate || ''}`,
  }, 7);

  const headerRow = ws.addRow([
    'GST Rate Slab (%)',
    'Taxable Value (₹)',
    'CGST (₹)',
    'SGST (₹)',
    'IGST (₹)',
    'Total Tax (₹)',
    'Invoice Count',
  ]);
  styleHeaderRow(headerRow);

  if (Array.isArray(data.rateSlabs)) {
    data.rateSlabs.forEach((s: any) => {
      ws.addRow([
        `${s.taxRate}%`,
        Number(s.taxableAmount || 0),
        Number(s.cgst || 0),
        Number(s.sgst || 0),
        Number(s.igst || 0),
        Number(s.totalTax || 0),
        Number(s.invoiceCount || 0),
      ]);
    });
  }

  if (data.totals) {
    const totRow = ws.addRow([
      'TOTAL',
      Number(data.totals.taxableAmount || 0),
      Number(data.totals.cgst || 0),
      Number(data.totals.sgst || 0),
      Number(data.totals.igst || 0),
      Number(data.totals.totalTax || 0),
      Number(data.totals.invoiceCount || 0),
    ]);
    styleTotalRow(totRow);
  }

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ============================================================
// 15. Cash Sales Report Excel Export (ADMIN ONLY)
// ============================================================
export async function exportCashSalesToExcel(data: any, query: any): Promise<Buffer> {
  const wb = createBaseWorkbook();
  const ws = wb.addWorksheet('Cash_Bills');

  addStandardHeader(ws, {
    title: 'Cash Sales & Cash Drawer Register (ADMIN AUDIT)',
    period: query.period || `${query.startDate || ''} to ${query.endDate || ''}`,
    scope: query.saleType ? `SaleType: ${query.saleType}` : undefined,
  }, 10);

  const headerRow = ws.addRow([
    'Bill #',
    'Date & Time',
    'Customer Name',
    'Mobile',
    'Sale Type',
    'Items',
    'Subtotal (₹)',
    'Discount (₹)',
    'Net Cash (₹)',
    'Tender Paid (₹)',
    'Change (₹)',
    'Biller',
  ]);
  styleHeaderRow(headerRow);

  let totalSub = 0;
  let totalDisc = 0;
  let totalNet = 0;
  let totalPaid = 0;
  let totalChange = 0;

  const salesList = Array.isArray(data.items) ? data.items : Array.isArray(data.sales) ? data.sales : [];
  salesList.forEach((s: any) => {
    const subtotal = Number(s.subtotalAmount ?? s.subtotal ?? 0);
    const discount = Number(s.discountAmount ?? s.discount ?? 0);
    const finalTotal = Number(s.finalTotalAmount ?? s.finalTotal ?? 0);
    const paidAmount = Number(s.paidAmount ?? 0);
    const changeReturned = Number(s.changeReturned ?? 0);
    const itemsCount = Number(s.totalItemsCount ?? s.itemsCount ?? 0);
    const dateVal = s.createdAt ?? s.date;

    totalSub += subtotal;
    totalDisc += discount;
    totalNet += finalTotal;
    totalPaid += paidAmount;
    totalChange += changeReturned;

    ws.addRow([
      sanitizeCellValue(s.billNumber),
      new Date(dateVal).toLocaleString('en-IN'),
      sanitizeCellValue(s.customerName || 'Walk-in'),
      sanitizeCellValue(s.customerMobile || '—'),
      s.saleType || 'RETAIL',
      itemsCount,
      subtotal,
      discount,
      finalTotal,
      paidAmount,
      changeReturned,
      sanitizeCellValue(s.billerName || 'Staff'),
    ]);
  });

  const totRow = ws.addRow([
    'TOTAL',
    '',
    '',
    '',
    '',
    '',
    round2(totalSub),
    round2(totalDisc),
    round2(totalNet),
    round2(totalPaid),
    round2(totalChange),
    '',
  ]);
  styleTotalRow(totRow);

  autoFitColumns(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
