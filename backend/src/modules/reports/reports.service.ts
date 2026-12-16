import { prisma } from '../../config/database.js';
import { SaleStatus, ProductionStatus, ReturnStatus, PaymentMode, PaymentStatus, SaleType, RefundPaymentMode, CustomerType } from '@prisma/client';
import {
  SalesReportQuery,
  ProductReportQuery,
  CustomerReportQuery,
  CustomerHistoryQuery,
  ProductionReportQuery,
  StockReportQuery,
  StockMovementsReportQuery,
  ReturnsReportQuery,
  BusinessSummaryQuery,
  StatutorySalesReportQuery,
  StatutoryItemizedReportQuery,
  StatutoryReturnsReportQuery,
  StatutoryGstSummaryQuery,
  CashReportQuery,
  OutstandingInvoicesQuery,
  CollectionsReportQuery,
} from './reports.validation.js';
import { resolveDateRange, formatPeriodKey, round2, GroupByInterval } from './reports.utils.js';
import {
  statutorySalesToCsv,
  statutoryItemizedToCsv,
  statutoryReturnsToCsv,
  statutoryGstSummaryToCsv,
  cashSalesToCsv,
} from './reports.csv.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { NotFoundError, ForbiddenError } from '../../common/errors/app-error.js';
import { resolveReportSaleTypeScope } from './reports.auth.js';
import { AuthenticatedUser } from '../../middlewares/auth.middleware.js';

export class ReportsService {
  /**
   * Computes net payment receipts by deducting CASH and UPI return refunds from
   * gross POS collections. STORE_CREDIT refunds do not reduce liquid cash/UPI tender.
   */
  private static applyReturnRefundsToBreakdown(
    grossBreakdown: Record<string, number>,
    returns: Array<{ totalReturnAmount: any; refundPaymentMode: RefundPaymentMode }>
  ) {
    const gross: Record<string, number> = {};
    for (const [k, v] of Object.entries(grossBreakdown)) {
      gross[k] = round2(Number(v || 0));
    }

    const refundBreakdown = {
      CASH: 0,
      UPI: 0,
      STORE_CREDIT: 0,
      totalCashUpiRefunds: 0,
      totalRefunds: 0,
    };

    for (const ret of returns) {
      const amt = Number(ret.totalReturnAmount || 0);
      if (ret.refundPaymentMode === RefundPaymentMode.CASH) {
        refundBreakdown.CASH = round2(refundBreakdown.CASH + amt);
      } else if (ret.refundPaymentMode === RefundPaymentMode.UPI) {
        refundBreakdown.UPI = round2(refundBreakdown.UPI + amt);
      } else if (ret.refundPaymentMode === RefundPaymentMode.STORE_CREDIT) {
        refundBreakdown.STORE_CREDIT = round2(refundBreakdown.STORE_CREDIT + amt);
      }
    }

    refundBreakdown.totalCashUpiRefunds = round2(refundBreakdown.CASH + refundBreakdown.UPI);
    refundBreakdown.totalRefunds = round2(
      refundBreakdown.totalCashUpiRefunds + refundBreakdown.STORE_CREDIT
    );

    const netBreakdown: Record<string, number> = {
      ...gross,
      CASH: round2((gross.CASH || 0) - refundBreakdown.CASH),
      UPI: round2((gross.UPI || 0) - refundBreakdown.UPI),
    };

    return {
      netBreakdown,
      grossBreakdown: gross,
      refundBreakdown,
    };
  }

  /**
   * 1. Comprehensive Sales Report
   */
  static async getSalesReport(query: SalesReportQuery, user?: AuthenticatedUser) {
    const { period, startDate, endDate, groupBy, paymentMode, customerId, saleType } = query;
    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const { effectiveSaleType, effectiveSaleTypes } = resolveReportSaleTypeScope(
      user,
      saleType
    );

    const whereSale: any = {
      saleStatus: SaleStatus.COMPLETED,
      ...(effectiveSaleType
        ? { saleType: effectiveSaleType }
        : { saleType: { in: effectiveSaleTypes } }),
    };

    if (start || end) {
      whereSale.createdAt = {};
      if (start) whereSale.createdAt.gte = start;
      if (end) whereSale.createdAt.lte = end;
    }

    if (customerId) {
      whereSale.customerId = customerId;
    }

    if (paymentMode) {
      whereSale.payments = {
        some: { paymentMode },
      };
    }

    // Completed sales query
    const completedSales = await prisma.sale.findMany({
      where: whereSale,
      include: {
        items: true,
        payments: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    // Query cancelled sales in the same period for operational visibility
    const cancelledWhere: any = {
      saleStatus: SaleStatus.CANCELLED,
      ...(effectiveSaleType
        ? { saleType: effectiveSaleType }
        : { saleType: { in: effectiveSaleTypes } }),
    };
    if (start || end) {
      cancelledWhere.createdAt = {};
      if (start) cancelledWhere.createdAt.gte = start;
      if (end) cancelledWhere.createdAt.lte = end;
    }
    if (customerId) cancelledWhere.customerId = customerId;

    const cancelledSales = await prisma.sale.findMany({
      where: cancelledWhere,
      select: { finalTotalAmount: true },
    });

    // Calculate aggregated metrics
    const totalSalesAmount = round2(
      completedSales.reduce((acc, s) => acc + Number(s.finalTotalAmount), 0)
    );
    const completedBillsCount = completedSales.length;
    const averageBillValue =
      completedBillsCount > 0 ? round2(totalSalesAmount / completedBillsCount) : 0;

    let totalQuantitySold = 0;
    let totalWeightSold = 0;

    // Segment sales by SaleType
    const salesByType: Record<SaleType, { totalSalesAmount: number; completedBillsCount: number }> = {
      [SaleType.RETAIL]: { totalSalesAmount: 0, completedBillsCount: 0 },
      [SaleType.NRI]: { totalSalesAmount: 0, completedBillsCount: 0 },
      [SaleType.WHOLESALE]: { totalSalesAmount: 0, completedBillsCount: 0 },
    };

    for (const sale of completedSales) {
      if (salesByType[sale.saleType]) {
        salesByType[sale.saleType].completedBillsCount += 1;
        salesByType[sale.saleType].totalSalesAmount = round2(
          salesByType[sale.saleType].totalSalesAmount + Number(sale.finalTotalAmount)
        );
      }
      for (const item of sale.items) {
        totalQuantitySold += Number(item.quantity);
        totalWeightSold += Number(item.baseWeightDeducted);
      }
    }
    totalQuantitySold = round2(totalQuantitySold);
    totalWeightSold = round2(totalWeightSold);

    const cancelledBillsCount = cancelledSales.length;
    const cancelledAmount = round2(
      cancelledSales.reduce((acc, s) => acc + Number(s.finalTotalAmount), 0)
    );

    // Payment mode breakdown (gross receipts minus completed Cash/UPI refunds)
    const grossPaymentBreakdown: Record<string, number> = {
      CASH: 0,
      UPI: 0,
      CARD: 0,
      OTHER: 0,
    };

    for (const sale of completedSales) {
      for (const p of sale.payments) {
        const mode = p.paymentMode;
        grossPaymentBreakdown[mode] = round2((grossPaymentBreakdown[mode] || 0) + Number(p.amount));
      }
    }

    const returnWhere: any = {
      status: ReturnStatus.COMPLETED,
      ...(effectiveSaleType
        ? { saleTypeSnapshot: effectiveSaleType }
        : { saleTypeSnapshot: { in: effectiveSaleTypes } }),
    };
    if (start || end) {
      returnWhere.createdAt = {};
      if (start) returnWhere.createdAt.gte = start;
      if (end) returnWhere.createdAt.lte = end;
    }
    if (customerId) returnWhere.customerId = customerId;

    let completedReturnsForPayment: Array<{ totalReturnAmount: any; refundPaymentMode: RefundPaymentMode }> = [];
    if (!paymentMode || paymentMode === PaymentMode.CASH || paymentMode === PaymentMode.UPI) {
      if (paymentMode === PaymentMode.CASH) {
        returnWhere.refundPaymentMode = RefundPaymentMode.CASH;
      } else if (paymentMode === PaymentMode.UPI) {
        returnWhere.refundPaymentMode = RefundPaymentMode.UPI;
      }
      completedReturnsForPayment = await prisma.salesReturn.findMany({
        where: returnWhere,
        select: {
          totalReturnAmount: true,
          refundPaymentMode: true,
        },
      });
    }

    const {
      netBreakdown: paymentBreakdown,
      grossBreakdown: resolvedGrossPaymentBreakdown,
      refundBreakdown,
    } = ReportsService.applyReturnRefundsToBreakdown(grossPaymentBreakdown, completedReturnsForPayment);

    // Time-series bucketing
    const timeSeriesMap = new Map<
      string,
      { periodKey: string; billsCount: number; salesAmount: number; quantitySold: number }
    >();

    for (const sale of completedSales) {
      const key = formatPeriodKey(sale.createdAt, groupBy as GroupByInterval);
      const existing = timeSeriesMap.get(key) || {
        periodKey: key,
        billsCount: 0,
        salesAmount: 0,
        quantitySold: 0,
      };

      existing.billsCount += 1;
      existing.salesAmount = round2(existing.salesAmount + Number(sale.finalTotalAmount));
      for (const item of sale.items) {
        existing.quantitySold = round2(existing.quantitySold + Number(item.quantity));
      }
      timeSeriesMap.set(key, existing);
    }

    const timeSeries = Array.from(timeSeriesMap.values()).sort((a, b) =>
      a.periodKey.localeCompare(b.periodKey)
    );

    return {
      summary: {
        period: periodDescription,
        totalSalesAmount,
        completedBillsCount,
        averageBillValue,
        totalQuantitySold,
        totalWeightSold,
        cancelledBillsCount,
        cancelledAmount,
      },
      salesByType,
      paymentBreakdown,
      grossPaymentBreakdown: resolvedGrossPaymentBreakdown,
      refundBreakdown,
      timeSeries,
    };
  }

  /**
   * 2. Product-wise Sales Report & Ranking
   */
  static async getProductSalesReport(query: ProductReportQuery, user?: AuthenticatedUser) {
    const {
      period,
      startDate,
      endDate,
      categoryId,
      subcategoryId,
      saleType,
      sortBy = 'amount',
      order = 'desc',
      limit = 50,
      page = 1,
    } = query;

    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const { effectiveSaleType, effectiveSaleTypes } = resolveReportSaleTypeScope(
      user,
      saleType
    );

    const whereItem: any = {
      sale: {
        saleStatus: SaleStatus.COMPLETED,
        ...(effectiveSaleType
          ? { saleType: effectiveSaleType }
          : { saleType: { in: effectiveSaleTypes } }),
      },
    };

    if (start || end) {
      whereItem.sale.createdAt = {};
      if (start) whereItem.sale.createdAt.gte = start;
      if (end) whereItem.sale.createdAt.lte = end;
    }

    if (subcategoryId) {
      whereItem.product = { subcategoryId };
    } else if (categoryId) {
      whereItem.product = {
        subcategory: { categoryId },
      };
    }

    const saleItems = await prisma.saleItem.findMany({
      where: whereItem,
      include: {
        sale: { select: { id: true } },
        product: {
          include: {
            primaryUnit: true,
            subcategory: {
              include: { category: true },
            },
          },
        },
      },
    });

    const productMap = new Map<
      string,
      {
        productId: string;
        productName: string;
        gujaratiName: string | null;
        productCode: string;
        categoryName: string;
        subcategoryName: string;
        unitSymbol: string;
        isWeightBased: boolean;
        quantitySold: number;
        weightSold: number;
        salesAmount: number;
        billIds: Set<string>;
      }
    >();

    for (const item of saleItems) {
      const pid = item.productId;
      const isWeightBased = (item.product as any)?.primaryUnit
        ? Boolean((item.product as any).primaryUnit.isWeightBased)
        : ((item.product as any)?.isLooseWeightAllowed ?? true);

      const existing = productMap.get(pid) || {
        productId: pid,
        productName: item.productNameSnapshot || item.product.name,
        gujaratiName: item.product.gujaratiName || null,
        productCode: item.product.code,
        categoryName: item.product.subcategory?.category?.name || '—',
        subcategoryName: item.product.subcategory?.name || '—',
        unitSymbol: (item.product as any)?.primaryUnit?.symbol || (isWeightBased ? 'gm' : 'pc'),
        isWeightBased,
        quantitySold: 0,
        weightSold: 0,
        salesAmount: 0,
        billIds: new Set<string>(),
      };

      existing.quantitySold = round2(existing.quantitySold + Number(item.quantity));
      existing.weightSold = round2(existing.weightSold + Number(item.baseWeightDeducted));
      existing.salesAmount = round2(existing.salesAmount + Number(item.total));
      existing.billIds.add(item.sale.id);

      productMap.set(pid, existing);
    }

    let productsList = Array.from(productMap.values()).map((p) => ({
      productId: p.productId,
      productName: p.productName,
      gujaratiName: p.gujaratiName,
      productCode: p.productCode,
      categoryName: p.categoryName,
      subcategoryName: p.subcategoryName,
      unitSymbol: p.unitSymbol,
      isWeightBased: p.isWeightBased,
      quantitySold: p.quantitySold,
      weightSold: p.weightSold,
      salesAmount: p.salesAmount,
      billsCount: p.billIds.size,
      averageSellingRate: p.quantitySold > 0 ? round2(p.salesAmount / p.quantitySold) : 0,
    }));

    // Sorting
    productsList.sort((a, b) => {
      let valA = a.salesAmount;
      let valB = b.salesAmount;
      if (sortBy === 'quantity') {
        valA = a.quantitySold;
        valB = b.quantitySold;
      } else if (sortBy === 'bills') {
        valA = a.billsCount;
        valB = b.billsCount;
      }
      return order === 'asc' ? valA - valB : valB - valA;
    });

    const totalRevenue = round2(productsList.reduce((acc, p) => acc + p.salesAmount, 0));
    const totalQuantitySold = round2(productsList.reduce((acc, p) => acc + p.quantitySold, 0));
    const totalWeightSold = round2(
      productsList.reduce((acc, p) => acc + (p.isWeightBased !== false ? p.weightSold : 0), 0)
    );
    const totalProductsCount = productsList.length;

    // Pagination
    const total = productsList.length;
    const offset = (page - 1) * limit;
    const paginatedProducts = productsList.slice(offset, offset + limit);

    return {
      summary: {
        period: periodDescription,
        totalProductsCount,
        totalRevenue,
        totalQuantitySold,
        totalWeightSold,
      },
      data: paginatedProducts,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * 3. Customer-wise Sales Report & Repeat Customer Metrics
   */
  static async getCustomerSalesReport(query: CustomerReportQuery, user?: AuthenticatedUser) {
    const {
      period,
      startDate,
      endDate,
      customerType,
      saleType,
      minBills,
      sortBy = 'purchases',
      order = 'desc',
      limit = 50,
      page = 1,
    } = query;

    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const { effectiveSaleType, effectiveSaleTypes } = resolveReportSaleTypeScope(
      user,
      saleType
    );

    const whereSale: any = {
      saleStatus: SaleStatus.COMPLETED,
      ...(effectiveSaleType
        ? { saleType: effectiveSaleType }
        : { saleType: { in: effectiveSaleTypes } }),
    };

    if (customerType) {
      whereSale.customerTypeSnapshot = customerType;
    }

    if (start || end) {
      whereSale.createdAt = {};
      if (start) whereSale.createdAt.gte = start;
      if (end) whereSale.createdAt.lte = end;
    }

    const sales = await prisma.sale.findMany({
      where: whereSale,
      include: {
        customer: true,
        items: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const customerMap = new Map<
      string,
      {
        customerId: string;
        customerName: string;
        mobile: string | null;
        customerType: string;
        billsCount: number;
        totalPurchases: number;
        totalPaid: number;
        totalOutstanding: number;
        totalWeight: number;
        lastPurchaseDate: Date;
      }
    >();

    for (const sale of sales) {
      const cid = sale.customerId;
      const existing = customerMap.get(cid) || {
        customerId: cid,
        customerName: sale.customerNameSnapshot || sale.customer.name,
        mobile: sale.customerMobileSnapshot || sale.customer.mobile,
        customerType: sale.customerTypeSnapshot || sale.customer.customerType,
        billsCount: 0,
        totalPurchases: 0,
        totalPaid: 0,
        totalOutstanding: 0,
        totalWeight: 0,
        lastPurchaseDate: sale.createdAt,
      };

      existing.billsCount += 1;
      existing.totalPurchases = round2(existing.totalPurchases + Number(sale.finalTotalAmount));
      existing.totalPaid = round2(existing.totalPaid + Number(sale.paidAmount || 0));
      existing.totalOutstanding = round2(
        existing.totalOutstanding + Math.max(0, Number(sale.finalTotalAmount) - Number(sale.paidAmount || 0))
      );
      for (const item of sale.items) {
        existing.totalWeight = round2(existing.totalWeight + Number(item.baseWeightDeducted));
      }
      if (sale.createdAt > existing.lastPurchaseDate) {
        existing.lastPurchaseDate = sale.createdAt;
      }

      customerMap.set(cid, existing);
    }

    let customersList = Array.from(customerMap.values()).map((c) => ({
      customerId: c.customerId,
      customerName: c.customerName,
      mobile: c.mobile,
      customerType: c.customerType,
      billsCount: c.billsCount,
      totalPurchases: c.totalPurchases,
      totalPaid: c.totalPaid,
      totalOutstanding: c.totalOutstanding,
      totalWeight: c.totalWeight,
      averageBillValue: c.billsCount > 0 ? round2(c.totalPurchases / c.billsCount) : 0,
      lastPurchaseDate: c.lastPurchaseDate,
    }));

    if (minBills && minBills > 1) {
      customersList = customersList.filter((c) => c.billsCount >= minBills);
    }

    // Repeat customer metrics & Outstanding Receivables
    const totalUniqueCustomers = customersList.length;
    const repeatCustomerCount = customersList.filter((c) => c.billsCount > 1).length;
    const singlePurchaseCustomerCount = customersList.filter((c) => c.billsCount === 1).length;
    const repeatPercentage =
      totalUniqueCustomers > 0
        ? round2((repeatCustomerCount / totalUniqueCustomers) * 100)
        : 0;

    const totalReceivable = round2(
      customersList.reduce((acc, c) => acc + c.totalOutstanding, 0)
    );
    const customersWithDuesCount = customersList.filter((c) => c.totalOutstanding > 0).length;

    // Sorting
    customersList.sort((a, b) => {
      let valA = a.totalPurchases;
      let valB = b.totalPurchases;
      if (sortBy === 'bills') {
        valA = a.billsCount;
        valB = b.billsCount;
      } else if (sortBy === 'lastPurchase') {
        valA = a.lastPurchaseDate.getTime();
        valB = b.lastPurchaseDate.getTime();
      }
      return order === 'asc' ? valA - valB : valB - valA;
    });

    const total = customersList.length;
    const offset = (page - 1) * limit;
    const paginatedCustomers = customersList.slice(offset, offset + limit);

    return {
      summary: {
        period: periodDescription,
        totalUniqueCustomers,
        repeatCustomerCount,
        singlePurchaseCustomerCount,
        repeatPercentage,
        totalReceivable,
        customersWithDuesCount,
      },
      data: paginatedCustomers,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * 4. Customer Purchase History
   */
  static async getCustomerPurchaseHistory(
    customerId: string,
    query: CustomerHistoryQuery,
    user?: AuthenticatedUser
  ) {
    const { page = 1, limit = 20, saleType } = query;

    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
    });

    if (!customer) {
      throw new NotFoundError('Customer not found');
    }

    const { effectiveSaleType, effectiveSaleTypes } = resolveReportSaleTypeScope(
      user,
      saleType
    );

    const where: any = {
      customerId,
      saleStatus: SaleStatus.COMPLETED,
      ...(effectiveSaleType
        ? { saleType: effectiveSaleType }
        : { saleType: { in: effectiveSaleTypes } }),
    };

    const [total, sales] = await Promise.all([
      prisma.sale.count({ where }),
      prisma.sale.findMany({
        where,
        include: {
          items: true,
          payments: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const allCustomerSales = await prisma.sale.findMany({
      where,
      select: { finalTotalAmount: true, paidAmount: true, paymentStatus: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });

    const totalPurchases = round2(
      allCustomerSales.reduce((acc, s) => acc + Number(s.finalTotalAmount), 0)
    );
    const totalPaid = round2(
      allCustomerSales.reduce((acc, s) => acc + Number(s.paidAmount || 0), 0)
    );
    const totalOutstanding = round2(
      allCustomerSales.reduce(
        (acc, s) => acc + Math.max(0, Number(s.finalTotalAmount) - Number(s.paidAmount || 0)),
        0
      )
    );
    const firstPurchaseDate = allCustomerSales.length > 0 ? allCustomerSales[0].createdAt : null;
    const lastPurchaseDate =
      allCustomerSales.length > 0 ? allCustomerSales[allCustomerSales.length - 1].createdAt : null;

    return {
      customer: {
        id: customer.id,
        name: customer.name,
        mobile: customer.mobile,
        customerType: customer.customerType,
      },
      summary: {
        totalBills: total,
        totalPurchases,
        totalPaid,
        totalOutstanding,
        firstPurchaseDate,
        lastPurchaseDate,
        averageBillValue: total > 0 ? round2(totalPurchases / total) : 0,
      },
      data: sales,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * 5. Production Report
   */
  static async getProductionReport(query: ProductionReportQuery) {
    const { period, startDate, endDate, productId, status, groupBy = 'DAY' } = query;
    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const where: any = {};

    if (start || end) {
      where.productionDate = {};
      if (start) where.productionDate.gte = start;
      if (end) where.productionDate.lte = end;
    }

    if (productId) where.productId = productId;
    if (status) where.status = status;

    const entries = await prisma.productionEntry.findMany({
      where,
      include: {
        product: { select: { id: true, name: true, code: true } },
        unit: { select: { id: true, name: true, symbol: true, isWeightBased: true } },
      },
      orderBy: { productionDate: 'asc' },
    });

    let completedEntriesCount = 0;
    let draftEntriesCount = 0;
    let cancelledEntriesCount = 0;
    let totalCompletedQuantityProduced = 0;
    let totalCompletedBaseWeightAdded = 0;

    const productMap = new Map<
      string,
      {
        productId: string;
        productName: string;
        productCode: string;
        completedQuantity: number;
        completedBaseWeight: number;
        entriesCount: number;
      }
    >();

    const timeSeriesMap = new Map<
      string,
      { periodKey: string; quantityProduced: number; baseWeightAdded: number; entriesCount: number }
    >();

    for (const entry of entries) {
      if (entry.status === ProductionStatus.COMPLETED) {
        completedEntriesCount += 1;
        const effQty =
          entry.effectiveQuantityProduced != null
            ? Number(entry.effectiveQuantityProduced)
            : Number(entry.quantityProduced);
        const isWeightBased = entry.unit?.isWeightBased !== false;
        const effWeight = isWeightBased
          ? entry.effectiveBaseWeight != null
            ? Number(entry.effectiveBaseWeight)
            : Number(entry.baseWeightAdded)
          : 0;

        totalCompletedQuantityProduced += effQty;
        totalCompletedBaseWeightAdded += effWeight;

        // Product aggregation
        const pid = entry.productId;
        const prod = productMap.get(pid) || {
          productId: pid,
          productName: entry.product.name,
          productCode: entry.product.code,
          completedQuantity: 0,
          completedBaseWeight: 0,
          entriesCount: 0,
        };
        prod.completedQuantity = round2(prod.completedQuantity + effQty);
        prod.completedBaseWeight = round2(prod.completedBaseWeight + effWeight);
        prod.entriesCount += 1;
        productMap.set(pid, prod);

        // Time series
        const key = formatPeriodKey(entry.productionDate, groupBy as GroupByInterval);
        const timePoint = timeSeriesMap.get(key) || {
          periodKey: key,
          quantityProduced: 0,
          baseWeightAdded: 0,
          entriesCount: 0,
        };
        timePoint.quantityProduced = round2(timePoint.quantityProduced + effQty);
        timePoint.baseWeightAdded = round2(timePoint.baseWeightAdded + effWeight);
        timePoint.entriesCount += 1;
        timeSeriesMap.set(key, timePoint);
      } else if (entry.status === ProductionStatus.DRAFT) {
        draftEntriesCount += 1;
      } else if (entry.status === ProductionStatus.CANCELLED) {
        cancelledEntriesCount += 1;
      }
    }

    return {
      summary: {
        period: periodDescription,
        totalEntries: entries.length,
        completedEntriesCount,
        draftEntriesCount,
        cancelledEntriesCount,
        totalCompletedQuantityProduced: round2(totalCompletedQuantityProduced),
        totalCompletedBaseWeightAdded: round2(totalCompletedBaseWeightAdded),
      },
      productBreakdown: Array.from(productMap.values()).sort(
        (a, b) => b.completedBaseWeight - a.completedBaseWeight
      ),
      timeSeries: Array.from(timeSeriesMap.values()).sort((a, b) =>
        a.periodKey.localeCompare(b.periodKey)
      ),
    };
  }

  /**
   * 6. Stock Inventory Report
   */
  static async getStockReport(query: StockReportQuery) {
    const { status = 'ALL', categoryId, subcategoryId, page = 1, limit = 50 } = query;

    const productWhere: any = {
      isActive: true,
    };

    if (subcategoryId) {
      productWhere.subcategoryId = subcategoryId;
    } else if (categoryId) {
      productWhere.subcategory = { categoryId };
    }

    const stocks = await prisma.stock.findMany({
      where: {
        product: productWhere,
      },
      include: {
        product: {
          include: {
            primaryUnit: true,
            subcategory: {
              include: { category: true },
            },
          },
        },
      },
      orderBy: { product: { name: 'asc' } },
    });

    let inStockCount = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let totalStockWeight = 0;

    const categorizedStocks = stocks.map((s) => {
      const balance = Number(s.currentBalance);
      const threshold = Number(s.minimumThreshold);
      const isWeightBased = s.product.primaryUnit.isWeightBased;
      if (isWeightBased) {
        totalStockWeight += balance;
      }

      let stockStatus: 'OUT_OF_STOCK' | 'LOW_STOCK' | 'IN_STOCK';
      if (balance <= 0) {
        stockStatus = 'OUT_OF_STOCK';
        outOfStockCount += 1;
      } else if (balance <= threshold) {
        stockStatus = 'LOW_STOCK';
        lowStockCount += 1;
      } else {
        stockStatus = 'IN_STOCK';
        inStockCount += 1;
      }

      return {
        productId: s.productId,
        productName: s.product.name,
        productCode: s.product.code,
        categoryName: s.product.subcategory.category.name,
        subcategoryName: s.product.subcategory.name,
        unitSymbol: s.product.primaryUnit.symbol,
        isWeightBased,
        currentBalance: balance,
        minimumThreshold: threshold,
        stockStatus,
        lastUpdatedAt: s.lastUpdatedAt,
      };
    });

    let filtered = categorizedStocks;
    if (status !== 'ALL') {
      filtered = categorizedStocks.filter((s) => s.stockStatus === status);
    }

    const total = filtered.length;
    const offset = (page - 1) * limit;
    const paginated = filtered.slice(offset, offset + limit);

    return {
      summary: {
        totalProductsCount: stocks.length,
        inStockCount,
        lowStockCount,
        outOfStockCount,
        totalStockWeight: round2(totalStockWeight),
      },
      data: paginated,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * 7. Stock Movements Report
   */
  static async getStockMovementsReport(query: StockMovementsReportQuery) {
    const { period, startDate, endDate, productId, movementType, page = 1, limit = 50 } = query;
    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const where: any = {};

    if (start || end) {
      where.createdAt = {};
      if (start) where.createdAt.gte = start;
      if (end) where.createdAt.lte = end;
    }

    if (productId) where.productId = productId;
    if (movementType) where.movementType = movementType;

    const [total, movements, allMovements] = await Promise.all([
      prisma.stockMovement.count({ where }),
      prisma.stockMovement.findMany({
        where,
        include: {
          product: {
            select: {
              id: true,
              name: true,
              code: true,
              primaryUnit: { select: { symbol: true, isWeightBased: true } },
            },
          },
          user: { select: { id: true, fullName: true, username: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.stockMovement.findMany({
        where,
        select: { movementType: true, quantityDelta: true },
      }),
    ]);

    const movementSummary: Record<string, { count: number; totalDelta: number }> = {};

    for (const m of allMovements) {
      const type = m.movementType;
      const current = movementSummary[type] || { count: 0, totalDelta: 0 };
      current.count += 1;
      current.totalDelta = round2(current.totalDelta + Number(m.quantityDelta));
      movementSummary[type] = current;
    }

    return {
      summary: {
        period: periodDescription,
        totalMovements: total,
        movementBreakdown: movementSummary,
      },
      data: movements,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * 8. Stock Reconciliation Report (Admin verification, zero drift)
   */
  static async getStockReconciliationReport() {
    const products = await prisma.product.findMany({
      where: { isActive: true },
      select: { id: true, name: true, code: true },
      orderBy: { name: 'asc' },
    });

    const reconciliationList = [];
    let consistentCount = 0;
    let driftCount = 0;

    for (const p of products) {
      try {
        const rec = await InventoryService.reconcileStock(p.id);
        if (rec.isConsistent) {
          consistentCount += 1;
        } else {
          driftCount += 1;
        }
        reconciliationList.push({
          productId: p.id,
          productName: p.name,
          productCode: p.code,
          cachedBalance: rec.cachedBalance,
          ledgerTotal: rec.ledgerTotal,
          difference: rec.discrepancy,
          discrepancy: rec.discrepancy,
          isConsistent: rec.isConsistent,
        });
      } catch (_err) {
        // If product has no stock record yet
        reconciliationList.push({
          productId: p.id,
          productName: p.name,
          productCode: p.code,
          cachedBalance: 0,
          ledgerTotal: 0,
          difference: 0,
          discrepancy: 0,
          isConsistent: true,
        });
        consistentCount += 1;
      }
    }

    return {
      summary: {
        totalAudited: products.length,
        consistentCount,
        driftCount,
        allConsistent: driftCount === 0,
      },
      data: reconciliationList,
    };
  }

  /**
   * 9. Sales Return Report & Return Rate Analytics
   */
  static async getReturnsReport(query: ReturnsReportQuery, user?: AuthenticatedUser) {
    const { period, startDate, endDate, productId, status, refundPaymentMode, saleType } = query;
    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const { effectiveSaleType, effectiveSaleTypes } = resolveReportSaleTypeScope(
      user,
      saleType
    );

    const where: any = {
      ...(effectiveSaleType
        ? { saleTypeSnapshot: effectiveSaleType }
        : { saleTypeSnapshot: { in: effectiveSaleTypes } }),
    };

    if (start || end) {
      where.createdAt = {};
      if (start) where.createdAt.gte = start;
      if (end) where.createdAt.lte = end;
    }

    if (status) where.status = status;
    if (refundPaymentMode) where.refundPaymentMode = refundPaymentMode;
    if (productId) {
      where.items = { some: { productId } };
    }

    const returns = await prisma.salesReturn.findMany({
      where,
      include: {
        items: {
          include: {
            product: { select: { id: true, name: true, code: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Completed sales in same period to compute Return Rate
    const salesWhere: any = {
      saleStatus: SaleStatus.COMPLETED,
      ...(effectiveSaleType
        ? { saleType: effectiveSaleType }
        : { saleType: { in: effectiveSaleTypes } }),
    };
    if (start || end) {
      salesWhere.createdAt = {};
      if (start) salesWhere.createdAt.gte = start;
      if (end) salesWhere.createdAt.lte = end;
    }
    const completedSales = await prisma.sale.findMany({
      where: salesWhere,
      select: { finalTotalAmount: true },
    });
    const completedSalesAmount = round2(
      completedSales.reduce((acc, s) => acc + Number(s.finalTotalAmount), 0)
    );

    let completedReturnsCount = 0;
    let draftReturnsCount = 0;
    let cancelledReturnsCount = 0;
    let totalRefundAmount = 0;
    let totalReturnedQuantity = 0;

    const paymentModeBreakdown: Record<string, number> = {
      CASH: 0,
      UPI: 0,
      CARD: 0,
      CREDIT_NOTE: 0,
    };

    const productMap = new Map<
      string,
      { productId: string; productName: string; returnedQuantity: number; refundAmount: number }
    >();

    for (const ret of returns) {
      if (ret.status === ReturnStatus.COMPLETED) {
        completedReturnsCount += 1;
        totalRefundAmount = round2(totalRefundAmount + Number(ret.totalReturnAmount));
        paymentModeBreakdown[ret.refundPaymentMode] = round2(
          (paymentModeBreakdown[ret.refundPaymentMode] || 0) + Number(ret.totalReturnAmount)
        );

        for (const item of ret.items) {
          totalReturnedQuantity = round2(totalReturnedQuantity + Number(item.returnedQuantity));

          const pid = item.productId;
          const prod = productMap.get(pid) || {
            productId: pid,
            productName: item.product.name,
            returnedQuantity: 0,
            refundAmount: 0,
          };
          prod.returnedQuantity = round2(prod.returnedQuantity + Number(item.returnedQuantity));
          prod.refundAmount = round2(prod.refundAmount + Number(item.refundAmount));
          productMap.set(pid, prod);
        }
      } else if (ret.status === ReturnStatus.DRAFT) {
        draftReturnsCount += 1;
      } else if (ret.status === ReturnStatus.CANCELLED) {
        cancelledReturnsCount += 1;
      }
    }

    const returnRate =
      completedSalesAmount > 0
        ? round2((totalRefundAmount / completedSalesAmount) * 100)
        : 0;

    return {
      summary: {
        period: periodDescription,
        totalReturns: returns.length,
        completedReturnsCount,
        draftReturnsCount,
        cancelledReturnsCount,
        totalRefundAmount,
        totalReturnedQuantity,
        completedSalesAmount,
        returnRate, // Return Percentage Formula: (Completed Return Amount / Completed Sales Amount) * 100
      },
      paymentModeBreakdown,
      productBreakdown: Array.from(productMap.values()).sort(
        (a, b) => b.refundAmount - a.refundAmount
      ),
    };
  }

  /**
   * 10. Real-time Business Summary Dashboard
   */
  static async getBusinessSummary(query: BusinessSummaryQuery, user?: AuthenticatedUser) {
    const { date, period, startDate, endDate, saleType } = query;
    // Default to today if no date range is provided
    const targetPeriod = !date && !startDate && !endDate && !period ? 'today' : period;
    const targetStart = date || startDate;
    const targetEnd = date || endDate;

    const { start, end, periodDescription } = resolveDateRange(targetPeriod, targetStart, targetEnd);

    const { effectiveSaleType, effectiveSaleTypes, isMasterAdmin, isScoped } =
      resolveReportSaleTypeScope(user, saleType);

    const dateFilter: any = {};
    if (start) dateFilter.gte = start;
    if (end) dateFilter.lte = end;

    // 1. Completed sales in period (scoped to authorized SaleTypes)
    const sales = await prisma.sale.findMany({
      where: {
        saleStatus: SaleStatus.COMPLETED,
        createdAt: dateFilter,
        ...(effectiveSaleType
          ? { saleType: effectiveSaleType }
          : { saleType: { in: effectiveSaleTypes } }),
      },
      include: {
        items: true,
        payments: true,
      },
    });

    const salesByType: Record<SaleType, { totalSales: number; billCount: number }> = {
      [SaleType.RETAIL]: { totalSales: 0, billCount: 0 },
      [SaleType.NRI]: { totalSales: 0, billCount: 0 },
      [SaleType.WHOLESALE]: { totalSales: 0, billCount: 0 },
    };

    for (const s of sales) {
      if (salesByType[s.saleType]) {
        salesByType[s.saleType].billCount += 1;
        salesByType[s.saleType].totalSales = round2(
          salesByType[s.saleType].totalSales + Number(s.finalTotalAmount)
        );
      }
    }

    const totalSales = round2(sales.reduce((acc, s) => acc + Number(s.finalTotalAmount), 0));
    const billCount = sales.length;
    const averageBillValue = billCount > 0 ? round2(totalSales / billCount) : 0;

    // 2. Returns in period (scoped to authorized SaleTypes)
    const returns = await prisma.salesReturn.findMany({
      where: {
        status: ReturnStatus.COMPLETED,
        createdAt: dateFilter,
        ...(effectiveSaleType
          ? { saleTypeSnapshot: effectiveSaleType }
          : { saleTypeSnapshot: { in: effectiveSaleTypes } }),
      },
      select: { totalReturnAmount: true, refundPaymentMode: true },
    });

    const totalReturnsAmount = round2(
      returns.reduce((acc, r) => acc + Number(r.totalReturnAmount), 0)
    );
    const returnsCount = returns.length;

    // Net Sales Formula: Completed Sales - Completed Returns
    const netSales = round2(totalSales - totalReturnsAmount);

    // 3. Production in period
    const production = await prisma.productionEntry.findMany({
      where: {
        status: ProductionStatus.COMPLETED,
        productionDate: dateFilter,
      },
      select: {
        baseWeightAdded: true,
        quantityProduced: true,
        effectiveBaseWeight: true,
        effectiveQuantityProduced: true,
        unit: { select: { isWeightBased: true } },
      },
    });

    const totalProductionWeight = round2(
      production.reduce((acc, p) => {
        if (p.unit?.isWeightBased === false) return acc;
        return (
          acc + Number(p.effectiveBaseWeight != null ? p.effectiveBaseWeight : p.baseWeightAdded)
        );
      }, 0)
    );
    const productionEntriesCount = production.length;

    // 4. Inventory counts
    const stocks = await prisma.stock.findMany({
      where: { product: { isActive: true } },
      select: { currentBalance: true, minimumThreshold: true },
    });

    let lowStockCount = 0;
    let outOfStockCount = 0;
    let inStockCount = 0;

    for (const s of stocks) {
      const balance = Number(s.currentBalance);
      const threshold = Number(s.minimumThreshold);
      if (balance <= 0) {
        outOfStockCount += 1;
      } else if (balance <= threshold) {
        lowStockCount += 1;
      } else {
        inStockCount += 1;
      }
    }

    // 5. Payment mode breakdown & Credit Outstanding (Net of Cash/UPI return refunds)
    const grossPaymentSummary: Record<string, number> = {
      CASH: 0,
      UPI: 0,
      CARD: 0,
      OTHER: 0,
      CREDIT_OUTSTANDING: 0,
    };
    for (const s of sales) {
      for (const p of s.payments) {
        grossPaymentSummary[p.paymentMode] = round2(
          (grossPaymentSummary[p.paymentMode] || 0) + Number(p.amount)
        );
      }
      const balance = Number(s.finalTotalAmount) - Number(s.paidAmount);
      if (balance > 0) {
        grossPaymentSummary.CREDIT_OUTSTANDING = round2(
          grossPaymentSummary.CREDIT_OUTSTANDING + balance
        );
      }
    }

    const {
      netBreakdown: paymentSummary,
      grossBreakdown: resolvedGrossPaymentSummary,
      refundBreakdown,
    } = ReportsService.applyReturnRefundsToBreakdown(grossPaymentSummary, returns);

    // 6. Top products by sales revenue
    const productSalesMap = new Map<
      string,
      { productId: string; productName: string; revenue: number; quantity: number }
    >();

    for (const s of sales) {
      for (const item of s.items) {
        const pid = item.productId;
        const current = productSalesMap.get(pid) || {
          productId: pid,
          productName: item.productNameSnapshot,
          revenue: 0,
          quantity: 0,
        };
        current.revenue = round2(current.revenue + Number(item.total));
        current.quantity = round2(current.quantity + Number(item.quantity));
        productSalesMap.set(pid, current);
      }
    }

    const topProducts = Array.from(productSalesMap.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 5);

    // 7. Active Customer Receivables (Outstanding Dues)
    const outstandingAgg = await prisma.sale.aggregate({
      where: {
        saleStatus: SaleStatus.COMPLETED,
        paymentStatus: { in: [PaymentStatus.PARTIAL, PaymentStatus.UNPAID] },
        ...(effectiveSaleType
          ? { saleType: effectiveSaleType }
          : { saleType: { in: effectiveSaleTypes } }),
      },
      _sum: {
        finalTotalAmount: true,
        paidAmount: true,
      },
      _count: {
        id: true,
      },
    });
    const totalOutstandingReceivables = round2(
      Number(outstandingAgg._sum.finalTotalAmount || 0) - Number(outstandingAgg._sum.paidAmount || 0)
    );

    return {
      period: periodDescription,
      scope: {
        isMasterAdmin,
        isScoped,
        scopeLabel: isMasterAdmin
          ? 'Company Total Sales'
          : `Authorized Sales (Scoped: ${effectiveSaleTypes.join(', ')})`,
        allowedSaleTypes: effectiveSaleTypes,
      },
      sales: {
        totalSales,
        billCount,
        averageBillValue,
      },
      salesByType,
      returns: {
        totalReturnsAmount,
        returnsCount,
      },
      netSales,
      production: {
        totalProductionWeight,
        productionEntriesCount,
      },
      inventory: {
        totalItems: stocks.length,
        inStockCount,
        lowStockCount,
        outOfStockCount,
      },
      paymentSummary,
      grossPaymentSummary: resolvedGrossPaymentSummary,
      refundBreakdown,
      receivables: {
        totalOutstanding: totalOutstandingReceivables,
        pendingInvoicesCount: outstandingAgg._count.id,
      },
      topProducts,
    };
  }

  // ============================================================
  // Phase 2F: Statutory / CA Compliance Reporting & Export
  // ============================================================

  /**
   * Statutory Bill-Level Sales Register
   * Fully audited bill-by-bill report honoring RBAC and immutable historical snapshots.
   */
  static async getStatutorySalesRegister(
    query: StatutorySalesReportQuery,
    user?: AuthenticatedUser
  ) {
    const { period, startDate, endDate, saleType, customerType, paymentMode, gstinOnly, status, format } = query;
    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const { effectiveSaleType, effectiveSaleTypes, isScoped, isMasterAdmin } = resolveReportSaleTypeScope(
      user,
      saleType
    );

    const whereSale: any = {
      ...(effectiveSaleType
        ? { saleType: effectiveSaleType }
        : { saleType: { in: effectiveSaleTypes } }),
    };

    if (start || end) {
      whereSale.createdAt = {};
      if (start) whereSale.createdAt.gte = start;
      if (end) whereSale.createdAt.lte = end;
    }

    if (customerType) {
      whereSale.customerTypeSnapshot = customerType;
    }

    if (paymentMode) {
      whereSale.payments = {
        some: { paymentMode },
      };
    }

    if (gstinOnly) {
      whereSale.customerGstinSnapshot = { not: null };
    }

    if (status === 'COMPLETED') {
      whereSale.saleStatus = SaleStatus.COMPLETED;
    } else if (status === 'CANCELLED') {
      whereSale.saleStatus = SaleStatus.CANCELLED;
    }

    const sales = await prisma.sale.findMany({
      where: whereSale,
      include: {
        payments: true,
        user: { select: { fullName: true, username: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Compute statutory metrics
    let completedBills = 0;
    let cancelledBills = 0;
    let subtotalAmount = 0;
    let discountAmount = 0;
    let taxAmount = 0;
    let finalTotalAmount = 0;
    let paidAmount = 0;
    let cancelledAmount = 0;

    for (const s of sales) {
      if (s.saleStatus === SaleStatus.COMPLETED) {
        completedBills += 1;
        subtotalAmount += Number(s.subtotalAmount);
        discountAmount += Number(s.discountAmount);
        taxAmount += Number(s.taxAmount);
        finalTotalAmount += Number(s.finalTotalAmount);
        paidAmount += Number(s.paidAmount);
      } else if (s.saleStatus === SaleStatus.CANCELLED) {
        cancelledBills += 1;
        cancelledAmount += Number(s.finalTotalAmount);
      }
    }

    subtotalAmount = round2(subtotalAmount);
    discountAmount = round2(discountAmount);
    const taxableAmount = round2(subtotalAmount - discountAmount);
    taxAmount = round2(taxAmount);
    finalTotalAmount = round2(finalTotalAmount);
    paidAmount = round2(paidAmount);
    cancelledAmount = round2(cancelledAmount);

    if (format === 'csv') {
      return statutorySalesToCsv(sales);
    }

    const formattedData = sales.map((s) => ({
      id: s.id,
      billNumber: s.billNumber,
      date: s.createdAt.toISOString(),
      saleType: s.saleType,
      customerName: s.customerNameSnapshot,
      customerMobile: s.customerMobileSnapshot,
      customerType: s.customerTypeSnapshot,
      customerGstin: s.customerGstinSnapshot,
      isB2B: Boolean(s.customerGstinSnapshot && s.customerGstinSnapshot.trim().length > 0),
      subtotalAmount: Number(s.subtotalAmount),
      discountAmount: Number(s.discountAmount),
      taxableAmount: round2(Number(s.subtotalAmount) - Number(s.discountAmount)),
      taxAmount: Number(s.taxAmount),
      finalTotalAmount: Number(s.finalTotalAmount),
      paidAmount: Number(s.paidAmount),
      paymentStatus: s.paymentStatus,
      paymentModes: Array.from(new Set(s.payments.map((p) => p.paymentMode))),
      saleStatus: s.saleStatus,
      cancellationReason: s.cancellationReason,
      biller: s.user ? s.user.fullName || s.user.username : 'Unknown',
    }));

    return {
      summary: {
        period: periodDescription,
        totalRecordedBills: sales.length,
        completedBills,
        cancelledBills,
        subtotalAmount,
        discountAmount,
        taxableAmount,
        taxAmount,
        finalTotalAmount,
        paidAmount,
        cancelledAmount,
        isScoped,
        isMasterAdmin,
        visibleSaleTypes: effectiveSaleTypes,
        formulaNotes:
          'Taxable Amount = subtotalAmount - discountAmount; Completed sales calculate turnover; Cancelled sales tracked separately.',
      },
      data: formattedData,
    };
  }

  /**
   * Statutory Itemized Sales Register
   * Line-item level audit report preserving immutable pricing, unit, and item snapshots.
   */
  static async getStatutoryItemizedSalesRegister(
    query: StatutoryItemizedReportQuery,
    user?: AuthenticatedUser
  ) {
    const { period, startDate, endDate, saleType, customerType, gstinOnly, status, format } = query;
    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const { effectiveSaleType, effectiveSaleTypes, isScoped, isMasterAdmin } = resolveReportSaleTypeScope(
      user,
      saleType
    );

    const saleWhere: any = {
      ...(effectiveSaleType
        ? { saleType: effectiveSaleType }
        : { saleType: { in: effectiveSaleTypes } }),
    };

    if (start || end) {
      saleWhere.createdAt = {};
      if (start) saleWhere.createdAt.gte = start;
      if (end) saleWhere.createdAt.lte = end;
    }

    if (customerType) {
      saleWhere.customerTypeSnapshot = customerType;
    }

    if (gstinOnly) {
      saleWhere.customerGstinSnapshot = { not: null };
    }

    if (status === 'COMPLETED') {
      saleWhere.saleStatus = SaleStatus.COMPLETED;
    } else if (status === 'CANCELLED') {
      saleWhere.saleStatus = SaleStatus.CANCELLED;
    }

    const items = await prisma.saleItem.findMany({
      where: {
        sale: saleWhere,
      },
      include: {
        sale: {
          select: {
            id: true,
            billNumber: true,
            createdAt: true,
            saleType: true,
            customerNameSnapshot: true,
            customerTypeSnapshot: true,
            customerGstinSnapshot: true,
            saleStatus: true,
            cancellationReason: true,
          },
        },
      },
      orderBy: [{ sale: { createdAt: 'desc' } }, { id: 'asc' }],
    });

    let completedItemsCount = 0;
    let cancelledItemsCount = 0;
    let totalQuantity = 0;
    let totalSubtotal = 0;
    let totalDiscount = 0;
    let totalAmount = 0;

    for (const it of items) {
      if (it.sale.saleStatus === SaleStatus.COMPLETED) {
        completedItemsCount += 1;
        totalQuantity += Number(it.quantity);
        totalSubtotal += Number(it.subtotal);
        totalDiscount += Number(it.discount);
        totalAmount += Number(it.total);
      } else {
        cancelledItemsCount += 1;
      }
    }

    totalQuantity = round2(totalQuantity);
    totalSubtotal = round2(totalSubtotal);
    totalDiscount = round2(totalDiscount);
    totalAmount = round2(totalAmount);

    if (format === 'csv') {
      return statutoryItemizedToCsv(items);
    }

    const formattedData = items.map((it) => {
      const isB2B = Boolean(
        it.sale.customerGstinSnapshot && it.sale.customerGstinSnapshot.trim().length > 0
      );
      return {
        id: it.id,
        saleId: it.sale.id,
        billNumber: it.sale.billNumber,
        date: it.sale.createdAt.toISOString(),
        saleType: it.saleTypeSnapshot || it.sale.saleType,
        customerName: it.sale.customerNameSnapshot,
        customerType: it.sale.customerTypeSnapshot,
        customerGstin: it.sale.customerGstinSnapshot,
        isB2B,
        productName: it.productNameSnapshot,
        unitSymbol: it.unitSymbolSnapshot,
        weightOrPack: it.weightOrPackSnapshot,
        quantity: Number(it.quantity),
        unitRate: Number(it.unitRate),
        subtotal: Number(it.subtotal),
        discount: Number(it.discount),
        total: Number(it.total),
        saleStatus: it.sale.saleStatus,
        cancellationReason: it.sale.cancellationReason,
      };
    });

    return {
      summary: {
        period: periodDescription,
        totalItemsCount: items.length,
        completedItemsCount,
        cancelledItemsCount,
        totalQuantity,
        totalSubtotal,
        totalDiscount,
        totalAmount,
        isScoped,
        isMasterAdmin,
        visibleSaleTypes: effectiveSaleTypes,
      },
      data: formattedData,
    };
  }

  /**
   * Statutory Sales Returns Register
   * Dedicated return register cross-referencing original sales, refund modes, and restock conditions.
   */
  static async getStatutoryReturnsRegister(
    query: StatutoryReturnsReportQuery,
    user?: AuthenticatedUser
  ) {
    const { period, startDate, endDate, saleType, customerType, refundPaymentMode, status, format } = query;
    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const { effectiveSaleType, effectiveSaleTypes, isScoped, isMasterAdmin } = resolveReportSaleTypeScope(
      user,
      saleType
    );

    const whereReturn: any = {
      ...(effectiveSaleType
        ? { saleTypeSnapshot: effectiveSaleType }
        : { saleTypeSnapshot: { in: effectiveSaleTypes } }),
    };

    if (start || end) {
      whereReturn.createdAt = {};
      if (start) whereReturn.createdAt.gte = start;
      if (end) whereReturn.createdAt.lte = end;
    }

    if (customerType) {
      whereReturn.customer = { customerType };
    }

    if (refundPaymentMode) {
      whereReturn.refundPaymentMode = refundPaymentMode;
    }

    if (status) {
      whereReturn.status = status;
    }

    const returns = await prisma.salesReturn.findMany({
      where: whereReturn,
      include: {
        originalSale: {
          select: {
            billNumber: true,
            customerNameSnapshot: true,
            customerTypeSnapshot: true,
            customerGstinSnapshot: true,
          },
        },
        customer: {
          select: {
            name: true,
            customerType: true,
            gstin: true,
          },
        },
        items: {
          include: {
            saleItem: true,
            product: { select: { id: true, name: true, code: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    let completedReturns = 0;
    let cancelledReturns = 0;
    let draftReturns = 0;
    let totalRefundAmount = 0;
    let totalReturnedQuantity = 0;

    for (const ret of returns) {
      if (ret.status === ReturnStatus.COMPLETED) {
        completedReturns += 1;
        totalRefundAmount += Number(ret.totalReturnAmount);
        for (const item of ret.items) {
          totalReturnedQuantity += Number(item.returnedQuantity);
        }
      } else if (ret.status === ReturnStatus.CANCELLED) {
        cancelledReturns += 1;
      } else if (ret.status === ReturnStatus.DRAFT) {
        draftReturns += 1;
      }
    }

    totalRefundAmount = round2(totalRefundAmount);
    totalReturnedQuantity = round2(totalReturnedQuantity);

    if (format === 'csv') {
      return statutoryReturnsToCsv(returns);
    }

    const formattedData = returns.map((ret) => {
      const custName = ret.customer?.name || ret.originalSale?.customerNameSnapshot || 'Unknown';
      const custType = ret.originalSale?.customerTypeSnapshot || ret.customer?.customerType || CustomerType.INDIAN;
      const gstin = ret.originalSale?.customerGstinSnapshot || ret.customer?.gstin || null;

      return {
        id: ret.id,
        returnNumber: ret.returnNumber,
        originalBillNumber: ret.originalSale?.billNumber || 'Unknown',
        date: ret.createdAt.toISOString(),
        completedAt: ret.completedAt ? ret.completedAt.toISOString() : null,
        customerName: custName,
        customerType: custType,
        customerGstin: gstin,
        isB2B: Boolean(gstin && gstin.trim().length > 0),
        saleType: ret.saleTypeSnapshot,
        refundPaymentMode: ret.refundPaymentMode,
        totalReturnAmount: Number(ret.totalReturnAmount),
        status: ret.status,
        reason: ret.reason,
        cancellationReason: ret.cancellationReason,
        items: ret.items.map((item) => ({
          id: item.id,
          productName: item.saleItem?.productNameSnapshot || item.product?.name || 'Unknown',
          returnedQuantity: Number(item.returnedQuantity),
          unitRate: Number(item.unitRateSnapshot),
          refundAmount: Number(item.refundAmount),
          restockCondition: item.restockCondition,
        })),
      };
    });

    return {
      summary: {
        period: periodDescription,
        totalReturns: returns.length,
        completedReturns,
        cancelledReturns,
        draftReturns,
        totalRefundAmount,
        totalReturnedQuantity,
        isScoped,
        isMasterAdmin,
        visibleSaleTypes: effectiveSaleTypes,
      },
      data: formattedData,
    };
  }

  /**
   * Statutory GST / Tax Summary
   * Segmented by SaleType and GST Classification (B2B vs B2C).
   * Reports aggregate taxAmount without inventing CGST/SGST/IGST splits.
   */
  static async getStatutoryGstSummary(
    query: StatutoryGstSummaryQuery,
    user?: AuthenticatedUser
  ) {
    const { period, startDate, endDate, saleType, customerType, gstinOnly, format } = query;
    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const { effectiveSaleType, effectiveSaleTypes, isScoped, isMasterAdmin } = resolveReportSaleTypeScope(
      user,
      saleType
    );

    // 1. Query Completed Sales
    const saleWhere: any = {
      saleStatus: SaleStatus.COMPLETED,
      ...(effectiveSaleType
        ? { saleType: effectiveSaleType }
        : { saleType: { in: effectiveSaleTypes } }),
    };

    if (start || end) {
      saleWhere.createdAt = {};
      if (start) saleWhere.createdAt.gte = start;
      if (end) saleWhere.createdAt.lte = end;
    }

    if (customerType) {
      saleWhere.customerTypeSnapshot = customerType;
    }

    if (gstinOnly) {
      saleWhere.customerGstinSnapshot = { not: null };
    }

    const completedSales = await prisma.sale.findMany({
      where: saleWhere,
      select: {
        id: true,
        saleType: true,
        customerTypeSnapshot: true,
        customerGstinSnapshot: true,
        subtotalAmount: true,
        discountAmount: true,
        taxAmount: true,
        finalTotalAmount: true,
      },
    });

    // 2. Query Cancelled Sales
    const cancelledWhere: any = {
      saleStatus: SaleStatus.CANCELLED,
      ...(effectiveSaleType
        ? { saleType: effectiveSaleType }
        : { saleType: { in: effectiveSaleTypes } }),
    };

    if (start || end) {
      cancelledWhere.createdAt = {};
      if (start) cancelledWhere.createdAt.gte = start;
      if (end) cancelledWhere.createdAt.lte = end;
    }
    if (customerType) cancelledWhere.customerTypeSnapshot = customerType;
    if (gstinOnly) cancelledWhere.customerGstinSnapshot = { not: null };

    const cancelledSales = await prisma.sale.findMany({
      where: cancelledWhere,
      select: {
        saleType: true,
        customerGstinSnapshot: true,
        finalTotalAmount: true,
      },
    });

    // 3. Query Completed Returns
    const returnWhere: any = {
      status: ReturnStatus.COMPLETED,
      ...(effectiveSaleType
        ? { saleTypeSnapshot: effectiveSaleType }
        : { saleTypeSnapshot: { in: effectiveSaleTypes } }),
    };

    if (start || end) {
      returnWhere.createdAt = {};
      if (start) returnWhere.createdAt.gte = start;
      if (end) returnWhere.createdAt.lte = end;
    }

    if (customerType) {
      returnWhere.customer = { customerType };
    }

    const completedReturns = await prisma.salesReturn.findMany({
      where: returnWhere,
      include: {
        originalSale: {
          select: {
            customerGstinSnapshot: true,
          },
        },
      },
    });

    // Data structures for segmenting
    const emptySegment = () => ({
      billsCount: 0,
      subtotalAmount: 0,
      discountAmount: 0,
      taxableAmount: 0,
      taxAmount: 0,
      finalTotalAmount: 0,
      returnsCount: 0,
      returnAmount: 0,
      netAmount: 0,
      cancelledBillsCount: 0,
      cancelledAmount: 0,
    });

    const bySaleType: Record<SaleType, ReturnType<typeof emptySegment>> = {
      [SaleType.RETAIL]: emptySegment(),
      [SaleType.NRI]: emptySegment(),
      [SaleType.WHOLESALE]: emptySegment(),
    };

    const byGstClassification: Record<'B2B' | 'B2C', ReturnType<typeof emptySegment>> = {
      B2B: emptySegment(),
      B2C: emptySegment(),
    };

    // Overall summary accumulators
    let totalCompletedBills = 0;
    let grossSubtotal = 0;
    let grossDiscount = 0;
    let grossTaxAmount = 0;
    let grossFinalAmount = 0;

    // Process completed sales
    for (const s of completedSales) {
      const sub = Number(s.subtotalAmount);
      const disc = Number(s.discountAmount);
      const tax = Number(s.taxAmount);
      const finalTot = Number(s.finalTotalAmount);
      const isB2B = Boolean(s.customerGstinSnapshot && s.customerGstinSnapshot.trim().length > 0);
      const gstClass = isB2B ? 'B2B' : 'B2C';

      totalCompletedBills += 1;
      grossSubtotal += sub;
      grossDiscount += disc;
      grossTaxAmount += tax;
      grossFinalAmount += finalTot;

      // Update bySaleType
      if (bySaleType[s.saleType]) {
        const seg = bySaleType[s.saleType];
        seg.billsCount += 1;
        seg.subtotalAmount = round2(seg.subtotalAmount + sub);
        seg.discountAmount = round2(seg.discountAmount + disc);
        seg.taxableAmount = round2(seg.subtotalAmount - seg.discountAmount);
        seg.taxAmount = round2(seg.taxAmount + tax);
        seg.finalTotalAmount = round2(seg.finalTotalAmount + finalTot);
      }

      // Update byGstClassification
      const gSeg = byGstClassification[gstClass];
      gSeg.billsCount += 1;
      gSeg.subtotalAmount = round2(gSeg.subtotalAmount + sub);
      gSeg.discountAmount = round2(gSeg.discountAmount + disc);
      gSeg.taxableAmount = round2(gSeg.subtotalAmount - gSeg.discountAmount);
      gSeg.taxAmount = round2(gSeg.taxAmount + tax);
      gSeg.finalTotalAmount = round2(gSeg.finalTotalAmount + finalTot);
    }

    // Process completed returns
    let totalCompletedReturns = 0;
    let totalReturnAmount = 0;

    for (const ret of completedReturns) {
      const retAmt = Number(ret.totalReturnAmount);
      const isB2B = Boolean(
        ret.originalSale?.customerGstinSnapshot &&
          ret.originalSale.customerGstinSnapshot.trim().length > 0
      );
      const gstClass = isB2B ? 'B2B' : 'B2C';

      totalCompletedReturns += 1;
      totalReturnAmount = round2(totalReturnAmount + retAmt);

      if (bySaleType[ret.saleTypeSnapshot]) {
        const seg = bySaleType[ret.saleTypeSnapshot];
        seg.returnsCount += 1;
        seg.returnAmount = round2(seg.returnAmount + retAmt);
      }

      const gSeg = byGstClassification[gstClass];
      gSeg.returnsCount += 1;
      gSeg.returnAmount = round2(gSeg.returnAmount + retAmt);
    }

    // Process cancelled sales
    let totalCancelledBills = 0;
    let totalCancelledAmount = 0;

    for (const cs of cancelledSales) {
      const cAmt = Number(cs.finalTotalAmount);
      const isB2B = Boolean(cs.customerGstinSnapshot && cs.customerGstinSnapshot.trim().length > 0);
      const gstClass = isB2B ? 'B2B' : 'B2C';

      totalCancelledBills += 1;
      totalCancelledAmount = round2(totalCancelledAmount + cAmt);

      if (bySaleType[cs.saleType]) {
        const seg = bySaleType[cs.saleType];
        seg.cancelledBillsCount += 1;
        seg.cancelledAmount = round2(seg.cancelledAmount + cAmt);
      }

      const gSeg = byGstClassification[gstClass];
      gSeg.cancelledBillsCount += 1;
      gSeg.cancelledAmount = round2(gSeg.cancelledAmount + cAmt);
    }

    // Calculate net amounts for all segments
    for (const st of Object.values(bySaleType)) {
      st.netAmount = round2(st.finalTotalAmount - st.returnAmount);
    }
    for (const cls of Object.values(byGstClassification)) {
      cls.netAmount = round2(cls.finalTotalAmount - cls.returnAmount);
    }

    grossSubtotal = round2(grossSubtotal);
    grossDiscount = round2(grossDiscount);
    const taxableAmount = round2(grossSubtotal - grossDiscount);
    grossTaxAmount = round2(grossTaxAmount);
    grossFinalAmount = round2(grossFinalAmount);
    const netFinalAmount = round2(grossFinalAmount - totalReturnAmount);
    totalCancelledAmount = round2(totalCancelledAmount);

    const summary = {
      period: periodDescription,
      completedBills: totalCompletedBills,
      grossSubtotalAmount: grossSubtotal,
      discountAmount: grossDiscount,
      taxableAmount,
      taxAmount: grossTaxAmount,
      finalTotalAmount: grossFinalAmount,
      completedReturns: totalCompletedReturns,
      returnAmount: totalReturnAmount,
      netFinalAmount,
      cancelledBills: totalCancelledBills,
      cancelledFinalAmount: totalCancelledAmount,
      isScoped,
      isMasterAdmin,
      visibleSaleTypes: effectiveSaleTypes,
      formulaNotes:
        'Taxable Amount = grossSubtotalAmount - discountAmount; Net Final Amount = finalTotalAmount - returnAmount; Aggregate taxAmount reported without CGST/SGST/IGST synthesis.',
    };

    if (format === 'csv') {
      return statutoryGstSummaryToCsv(summary, bySaleType, byGstClassification);
    }

    return {
      summary,
      bySaleType,
      byGstClassification,
    };
  }

  /**
   * Dedicated Operational Cash Sales / Cash Bills Report (ADMIN / MASTER ADMIN ONLY)
   */
  static async getCashSalesReport(query: CashReportQuery, user?: AuthenticatedUser) {
    if (!user || (user.role !== 'ADMIN' && !user.isMasterAdmin)) {
      throw new ForbiddenError('Access forbidden: Only administrators can view Cash reports');
    }

    const { period, startDate, endDate, saleType, customerId, page = 1, limit = 50, format = 'json' } = query;
    const { start, end, periodDescription } = resolveDateRange(period, startDate, endDate);

    const { effectiveSaleType, effectiveSaleTypes, isScoped, isMasterAdmin } = resolveReportSaleTypeScope(
      user,
      saleType
    );

    const whereSale: any = {
      saleStatus: SaleStatus.COMPLETED,
      payments: {
        some: {
          paymentMode: PaymentMode.CASH,
        },
      },
      ...(effectiveSaleType
        ? { saleType: effectiveSaleType }
        : { saleType: { in: effectiveSaleTypes } }),
    };

    if (start || end) {
      whereSale.createdAt = {};
      if (start) whereSale.createdAt.gte = start;
      if (end) whereSale.createdAt.lte = end;
    }

    if (customerId) {
      whereSale.customerId = customerId;
    }

    // If CSV export requested, stream all matching records
    if (format === 'csv') {
      const allCashSales = await prisma.sale.findMany({
        where: whereSale,
        include: {
          items: true,
          payments: true,
          customer: { select: { id: true, name: true, mobile: true } },
          user: { select: { id: true, fullName: true, username: true } },
        },
        orderBy: { createdAt: 'desc' },
      });

      return cashSalesToCsv(allCashSales);
    }

    const skip = (page - 1) * limit;

    const [totalCount, sales] = await Promise.all([
      prisma.sale.count({ where: whereSale }),
      prisma.sale.findMany({
        where: whereSale,
        skip,
        take: limit,
        include: {
          items: true,
          payments: true,
          customer: { select: { id: true, name: true, mobile: true } },
          user: { select: { id: true, fullName: true, username: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    // Calculate aggregated metrics for the filtered period
    const allCashSalesPeriod = await prisma.sale.findMany({
      where: whereSale,
      select: {
        subtotalAmount: true,
        discountAmount: true,
        taxAmount: true,
        finalTotalAmount: true,
        paidAmount: true,
        changeReturned: true,
        totalItemsCount: true,
      },
    });

    const cashBillCount = allCashSalesPeriod.length;
    const cashGrossSubtotal = round2(
      allCashSalesPeriod.reduce((acc, s) => acc + Number(s.subtotalAmount), 0)
    );
    const cashTotalDiscount = round2(
      allCashSalesPeriod.reduce((acc, s) => acc + Number(s.discountAmount), 0)
    );
    const cashTotalTax = round2(
      allCashSalesPeriod.reduce((acc, s) => acc + Number(s.taxAmount), 0)
    );
    const cashNetFinalTotal = round2(
      allCashSalesPeriod.reduce((acc, s) => acc + Number(s.finalTotalAmount), 0)
    );

    const summary = {
      period: periodDescription,
      cashBillCount,
      cashGrossSubtotal,
      cashTotalDiscount,
      cashTotalTax,
      cashNetFinalTotal,
      isScoped,
      isMasterAdmin,
      visibleSaleTypes: effectiveSaleTypes,
    };

    const transformedItems = sales.map((sale) => {
      const totalQuantity = round2(
        sale.items.reduce((acc, it) => acc + Number(it.quantity), 0)
      );

      return {
        id: sale.id,
        billNumber: sale.billNumber,
        createdAt: sale.createdAt,
        saleType: sale.saleType,
        customerName: sale.customerNameSnapshot,
        customerMobile: sale.customerMobileSnapshot,
        totalItemsCount: sale.totalItemsCount,
        totalQuantity,
        subtotalAmount: round2(Number(sale.subtotalAmount)),
        discountAmount: round2(Number(sale.discountAmount)),
        taxAmount: round2(Number(sale.taxAmount)),
        finalTotalAmount: round2(Number(sale.finalTotalAmount)),
        paidAmount: round2(Number(sale.paidAmount)),
        changeReturned: round2(Number(sale.changeReturned)),
        paymentMode: sale.payments.map((p) => p.paymentMode).join(', ') || 'CASH',
        saleStatus: sale.saleStatus,
        billerName: sale.user?.fullName || sale.user?.username,
        items: sale.items.map((i) => ({
          id: i.id,
          productName: i.productNameSnapshot,
          variant: i.weightOrPackSnapshot,
          unit: i.unitSymbolSnapshot,
          quantity: Number(i.quantity),
          unitRate: Number(i.unitRate),
          subtotal: Number(i.subtotal),
          discount: Number(i.discount),
          total: Number(i.total),
        })),
      };
    });

    return {
      summary,
      items: transformedItems,
      pagination: {
        page,
        limit,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limit) || 1,
      },
    };
  }

  /**
   * 11. Invoice-wise Outstanding Receivables & Aging Report
   */
  static async getOutstandingInvoicesReport(query: OutstandingInvoicesQuery, user?: AuthenticatedUser) {
    const { customerId, agingBucket = 'ALL', saleType, startDate, endDate, page = 1, limit = 50 } = query;
    const skip = (page - 1) * limit;

    const { effectiveSaleType, effectiveSaleTypes } = resolveReportSaleTypeScope(user, saleType);

    const where: any = {
      saleStatus: SaleStatus.COMPLETED,
      paymentStatus: { in: [PaymentStatus.UNPAID, PaymentStatus.PARTIAL] },
    };

    if (effectiveSaleType) {
      where.saleType = effectiveSaleType;
    } else {
      where.saleType = { in: effectiveSaleTypes };
    }

    if (customerId) where.customerId = customerId;

    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) where.createdAt.lte = new Date(endDate + 'T23:59:59.999Z');
    }

    const [allUnpaidSales, totalCount, cancelledWithPayments] = await Promise.all([
      prisma.sale.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: { select: { id: true, name: true, mobile: true, city: true } },
          user: { select: { id: true, fullName: true, username: true } },
          payments: { select: { id: true, amount: true, paymentMode: true, createdAt: true, receiptNumber: true } },
        },
      }),
      prisma.sale.count({ where }),
      prisma.sale.findMany({
        where: {
          saleStatus: SaleStatus.CANCELLED,
          paidAmount: { gt: 0 },
          ...(effectiveSaleType
            ? { saleType: effectiveSaleType }
            : { saleType: { in: effectiveSaleTypes } }),
        },
        select: {
          id: true,
          billNumber: true,
          paidAmount: true,
        },
      }),
    ]);

    const totalRefundLiability = round2(
      cancelledWithPayments.reduce((acc, s) => acc + Number(s.paidAmount), 0)
    );

    const now = Date.now();
    let totalReceivables = 0;
    const agingSummary = {
      current: 0,
      overdue30: 0,
      overdue60: 0,
      overdue90Plus: 0,
    };

    const customerIdsSet = new Set<string>();

    const enrichedItems = allUnpaidSales.map((sale) => {
      const netTotal = Number(sale.finalTotalAmount);
      const paid = Number(sale.paidAmount);
      const remaining = round2(netTotal - paid);
      totalReceivables = round2(totalReceivables + remaining);

      if (sale.customerId) customerIdsSet.add(sale.customerId);

      const referenceDate = sale.dueDate ? new Date(sale.dueDate) : new Date(sale.createdAt);
      const days = Math.max(0, Math.floor((now - referenceDate.getTime()) / (1000 * 60 * 60 * 24)));
      let bucket: 'CURRENT' | 'OVERDUE_30' | 'OVERDUE_60' | 'OVERDUE_90_PLUS' = 'CURRENT';
      if (days > 90) {
        bucket = 'OVERDUE_90_PLUS';
        agingSummary.overdue90Plus = round2(agingSummary.overdue90Plus + remaining);
      } else if (days > 60) {
        bucket = 'OVERDUE_60';
        agingSummary.overdue60 = round2(agingSummary.overdue60 + remaining);
      } else if (days > 30) {
        bucket = 'OVERDUE_30';
        agingSummary.overdue30 = round2(agingSummary.overdue30 + remaining);
      } else {
        bucket = 'CURRENT';
        agingSummary.current = round2(agingSummary.current + remaining);
      }

      return {
        id: sale.id,
        billNumber: sale.billNumber,
        createdAt: sale.createdAt,
        dueDate: sale.dueDate,
        saleType: sale.saleType,
        customerName: sale.customer?.name || sale.customerNameSnapshot || 'Customer',
        customerMobile: sale.customer?.mobile || sale.customerMobileSnapshot || '—',
        customerId: sale.customerId,
        finalTotalAmount: netTotal,
        paidAmount: paid,
        remainingAmount: remaining,
        paymentStatus: sale.paymentStatus,
        agingDays: days,
        agingBucket: bucket,
        billerName: sale.user?.fullName || sale.user?.username || 'Staff',
      };
    });

    const filteredItems = agingBucket === 'ALL'
      ? enrichedItems
      : enrichedItems.filter((i) => i.agingBucket === agingBucket);

    const paginatedItems = filteredItems.slice(skip, skip + limit);

    return {
      summary: {
        totalReceivables,
        totalInvoices: totalCount,
        totalCustomers: customerIdsSet.size,
        agingBreakdown: agingSummary,
        totalRefundLiability,
        unresolvedRefundInvoicesCount: cancelledWithPayments.length,
      },
      items: paginatedItems,
      pagination: {
        page,
        limit,
        total: filteredItems.length,
        totalPages: Math.ceil(filteredItems.length / limit) || 1,
      },
    };
  }

  /**
   * 12. Date-range Payment Collections Report
   */
  static async getCollectionsReport(query: CollectionsReportQuery, user?: AuthenticatedUser) {
    const { startDate, endDate, paymentMode, customerId, page = 1, limit = 50 } = query;
    const skip = (page - 1) * limit;

    const where: any = {};

    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) where.createdAt.lte = new Date(endDate + 'T23:59:59.999Z');
    }

    if (paymentMode) where.paymentMode = paymentMode;

    if (customerId) {
      where.sale = { customerId };
    }

    const [payments, totalCount] = await Promise.all([
      prisma.payment.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          sale: {
            select: {
              id: true,
              billNumber: true,
              finalTotalAmount: true,
              paidAmount: true,
              paymentStatus: true,
              customerNameSnapshot: true,
              customerMobileSnapshot: true,
              customer: { select: { id: true, name: true, mobile: true } },
            },
          },
          user: { select: { id: true, fullName: true, username: true } },
        },
      }),
      prisma.payment.count({ where }),
    ]);

    let totalCollectedAmount = 0;
    const modeBreakdown: Record<string, number> = {
      CASH: 0,
      UPI: 0,
      CARD: 0,
      OTHER: 0,
    };

    const allPaymentsInPeriod = await prisma.payment.findMany({
      where,
      select: { amount: true, paymentMode: true },
    });

    for (const p of allPaymentsInPeriod) {
      const amt = Number(p.amount);
      totalCollectedAmount = round2(totalCollectedAmount + amt);
      modeBreakdown[p.paymentMode] = round2((modeBreakdown[p.paymentMode] || 0) + amt);
    }

    const items = payments.map((p) => ({
      id: p.id,
      receiptNumber: p.receiptNumber || 'UPFRONT_BILL',
      saleId: p.saleId,
      billNumber: p.sale.billNumber,
      customerName: p.sale.customer?.name || p.sale.customerNameSnapshot || 'Customer',
      customerMobile: p.sale.customer?.mobile || p.sale.customerMobileSnapshot || '—',
      paymentMode: p.paymentMode,
      amount: round2(Number(p.amount)),
      transactionReference: p.transactionReference || '—',
      notes: p.notes || '—',
      createdAt: p.createdAt,
      collectedBy: p.user?.fullName || p.user?.username || 'System',
    }));

    return {
      summary: {
        totalCollectedAmount,
        totalCollectionsCount: totalCount,
        modeBreakdown,
      },
      items,
      pagination: {
        page,
        limit,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limit) || 1,
      },
    };
  }
}
