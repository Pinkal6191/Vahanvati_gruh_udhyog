import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import crypto from 'crypto';
import {
  NotFoundError,
  BadRequestError,
  InsufficientStockError,
  ForbiddenError,
  UnauthorizedError,
} from '../../common/errors/app-error.js';
import { PricingService } from '../pricing/pricing.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CreateSaleInput, CreateSaleItemInput, SalesQueryInput, CancelSaleInput, CollectPaymentInput } from './sales.validation.js';
import { StockService } from '../inventory/stock.service.js';
import {
  MovementType,
  ReferenceType,
  PaymentStatus,
  SaleStatus,
  SaleType,
  CustomerType,
  PaymentMode,
  Prisma,
} from '@prisma/client';
import { resolveReportSaleTypeScope, assertCanViewSale } from '../reports/reports.auth.js';
import { AuthenticatedUser } from '../../middlewares/auth.middleware.js';

export class SalesService {
  /**
   * Helper: Merges duplicate items for the same product and variant/weight in the incoming request
   */
  private static mergeDuplicateItems(items: CreateSaleItemInput[]): CreateSaleItemInput[] {
    const mergedMap = new Map<string, CreateSaleItemInput>();

    for (const item of items) {
      const weightKey = item.looseWeightInGrams ? `_w${item.looseWeightInGrams}` : '';
      const key = `${item.productId}_${item.packConfigId ?? 'loose'}${weightKey}`;
      if (mergedMap.has(key)) {
        const existing = mergedMap.get(key)!;
        existing.quantity += item.quantity;
      } else {
        mergedMap.set(key, { ...item });
      }
    }

    return Array.from(mergedMap.values());
  }

  /**
   * Helper: Computes a deterministic SHA-256 hash of the normalized bill creation payload.
   */
  private static computePayloadHash(
    input: CreateSaleInput,
    resolvedSaleType: SaleType,
    mergedItems: CreateSaleItemInput[]
  ): string {
    const normalizedItems = [...mergedItems]
      .sort((a, b) => {
        const pCmp = a.productId.localeCompare(b.productId);
        if (pCmp !== 0) return pCmp;
        const packA = a.packConfigId || '';
        const packB = b.packConfigId || '';
        const packCmp = packA.localeCompare(packB);
        if (packCmp !== 0) return packCmp;
        const weightA = a.looseWeightInGrams || 0;
        const weightB = b.looseWeightInGrams || 0;
        return weightA - weightB;
      })
      .map((i) => ({
        productId: i.productId,
        packConfigId: i.packConfigId || null,
        quantity: Number(i.quantity),
        looseWeightInGrams: i.looseWeightInGrams ? Number(i.looseWeightInGrams) : null,
      }));

    const normalizedPayments = [...(input.payments || [])]
      .sort((a, b) => {
        const modeCmp = (a.paymentMode || '').localeCompare(b.paymentMode || '');
        if (modeCmp !== 0) return modeCmp;
        if (a.amount !== b.amount) return a.amount - b.amount;
        const refA = a.transactionReference || '';
        const refB = b.transactionReference || '';
        return refA.localeCompare(refB);
      })
      .map((p) => ({
        paymentMode: p.paymentMode,
        amount: Number(p.amount),
        transactionReference: p.transactionReference || null,
      }));

    const normalized = {
      customerId: input.customerId || null,
      saleType: resolvedSaleType,
      discountAmount: Number(input.discountAmount || 0),
      paidAmount: Number(input.paidAmount),
      dueDate: input.dueDate || null,
      items: normalizedItems,
      payments: normalizedPayments,
    };

    return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  }

  /**
   * ATOMIC POS CHECKOUT TRANSACTION
   * 1. Merges duplicate items
   * 2. Enforces Server-Side RBAC for requested SaleType (Master Admin vs Outlet permissions)
   * 3. Resolves authoritative server pricing via Step 4/Phase 2B Pricing Engine
   * 4. Locks CompanySettings row for concurrent serialized bill numbering
   * 5. Locks Stock rows with row-level locks (FOR UPDATE) to prevent race conditions & double-selling
   * 6. Creates Sale header + line items with immutable price snapshot and saleType snapshots
   * 7. Records multi-mode payments
   * 8. Appends to immutable stock movement ledger and updates cached balance
   * 9. Records comprehensive audit log
   */
  static async createSale(
    userId: string,
    userRoleOrInput: string | CreateSaleInput,
    inputOrIp?: CreateSaleInput | string | null,
    ipAddress?: string | null
  ) {
    let userRole = 'OUTLET';
    let input: CreateSaleInput;
    let ip: string | null = null;

    if (typeof userRoleOrInput === 'string') {
      userRole = userRoleOrInput;
      input = inputOrIp as CreateSaleInput;
      ip = ipAddress || null;
    } else {
      input = userRoleOrInput;
      ip = (inputOrIp as string) || null;
    }

    // 0. Verify User and Enforce Server-Side RBAC for SaleType
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        isMasterAdmin: true,
        allowedBillingSaleTypes: true,
        isActive: true,
      },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedError('User account is inactive or not found');
    }

    // Resolve authoritative SaleType (with legacy fallback for existing callers)
    const resolvedSaleType: SaleType =
      input.saleType ??
      (input.customerType === CustomerType.NRI ? SaleType.NRI : SaleType.RETAIL);

    // Enforce server-side authorization: User must have permission for this sale type
    if (!user.allowedBillingSaleTypes.includes(resolvedSaleType)) {
      throw new ForbiddenError(
        `Access denied: You are not authorized for ${resolvedSaleType} billing`
      );
    }

    // 1. Merge duplicate line items
    const mergedItems = this.mergeDuplicateItems(input.items);

    // 1.1 Compute deterministic SHA-256 payload hash and verify idempotency
    const payloadHash = this.computePayloadHash(input, resolvedSaleType, mergedItems);

    if (input.idempotencyKey) {
      const reservation = await prisma.idempotencyReservation.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: {
          sale: {
            include: {
              items: true,
              payments: true,
              customer: true,
              user: {
                select: { id: true, username: true, fullName: true, role: true },
              },
            },
          },
        },
      });

      if (reservation) {
        if (reservation.status === 'DISCARDED') {
          throw new BadRequestError(
            'Idempotency Key Conflict: This bill submission was previously discarded and cannot be committed.'
          );
        }
        if (reservation.status === 'COMPLETED' && reservation.sale) {
          if (reservation.payloadHash === payloadHash) {
            return reservation.sale;
          }
          throw new BadRequestError(
            'Idempotency Key Reuse Conflict: This key was already used with a different bill request payload.'
          );
        }
      }

      const existingSale = await prisma.sale.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: {
          items: true,
          payments: true,
          customer: true,
          user: {
            select: { id: true, username: true, fullName: true, role: true },
          },
        },
      });

      if (existingSale) {
        if (existingSale.payloadHash === payloadHash) {
          return existingSale;
        }
        throw new BadRequestError(
          'Idempotency Key Reuse Conflict: This key was already used with a different bill request payload.'
        );
      }
    }

    // 2. Authoritative Price Resolution via Phase 2B Pricing Engine
    const resolvedCart = await PricingService.resolveCart({
      customerId: input.customerId || undefined,
      customerType: input.customerType || undefined,
      saleType: resolvedSaleType,
      items: mergedItems,
    });

    const discountAmount = Math.round(Number(input.discountAmount || 0) * 100) / 100;
    const finalTotalAmount = Math.max(0, Math.round(resolvedCart.finalTotalAmount - discountAmount));

    // 3. Payment Mode & Outstanding Validation
    const WALK_IN_CUSTOMER_ID = '00000000-0000-0000-0000-000000000099';
    const isCreditOrPartial = input.paidAmount < finalTotalAmount;

    if (isCreditOrPartial) {
      if (!env.ENABLE_CREDIT_SALES) {
        throw new BadRequestError(
          'Credit sales and partial payments are currently disabled in maintenance rollback mode. Only fully paid sales are permitted.'
        );
      }
      if (!resolvedCart.customerId || resolvedCart.customerId === WALK_IN_CUSTOMER_ID) {
        throw new BadRequestError(
          'Credit sales and partial payments require a registered customer. Walk-in customer cannot have an outstanding balance.'
        );
      }
    }

    let paymentStatus: PaymentStatus;
    if (input.paidAmount >= finalTotalAmount) {
      paymentStatus = PaymentStatus.PAID;
    } else if (input.paidAmount > 0) {
      paymentStatus = PaymentStatus.PARTIAL;
    } else {
      paymentStatus = PaymentStatus.UNPAID;
    }

    if (input.paidAmount > 0) {
      if (
        !input.payments ||
        !Array.isArray(input.payments) ||
        input.payments.length === 0 ||
        input.payments.some((p) => !p.paymentMode || !Object.values(PaymentMode).includes(p.paymentMode))
      ) {
        throw new BadRequestError('Payment mode is required and must be CASH, UPI, CARD, or OTHER');
      }

      const totalPaymentsReceived = Math.round(input.payments.reduce((acc, p) => acc + p.amount, 0) * 100) / 100;
      const expectedPayment = Math.min(input.paidAmount, finalTotalAmount);
      if (
        Math.abs(totalPaymentsReceived - input.paidAmount) > 0.01 &&
        Math.abs(totalPaymentsReceived - expectedPayment) > 0.01
      ) {
        throw new BadRequestError(
          `Total payment entries (₹${totalPaymentsReceived}) must match the paid amount (₹${input.paidAmount})`
        );
      }
    }

    const changeReturned = Math.max(0, Math.round((input.paidAmount - finalTotalAmount) * 100) / 100);

    // 4. Determine sequential prefix: CASH payments use dedicated 'CASH' sequence; all others use normal prefix
    const isCashSale =
      input.payments &&
      input.payments.length > 0 &&
      input.payments.every((p) => p.paymentMode === PaymentMode.CASH) &&
      input.paidAmount >= finalTotalAmount;

    try {
      return await prisma.$transaction(async (tx) => {
        // 4.0 Check & Lock Idempotency Reservation row to prevent race with concurrent discard
        if (input.idempotencyKey) {
          const resRows = await tx.$queryRaw<
            Array<{ idempotency_key: string; status: string; payload_hash: string }>
          >`SELECT idempotency_key, status::text, payload_hash FROM idempotency_reservations WHERE idempotency_key = ${input.idempotencyKey} FOR UPDATE`;

          if (resRows && resRows.length > 0) {
            const res = resRows[0];
            if (res.status === 'DISCARDED') {
              throw new BadRequestError(
                'Idempotency Key Conflict: This bill submission was discarded and cannot be committed.'
              );
            }
            if (res.status === 'COMPLETED') {
              return tx.sale.findUnique({
                where: { idempotencyKey: input.idempotencyKey },
                include: {
                  items: true,
                  payments: true,
                  customer: true,
                  user: { select: { id: true, username: true, fullName: true, role: true } },
                },
              });
            }
          } else {
            await tx.idempotencyReservation.create({
              data: {
                idempotencyKey: input.idempotencyKey,
                payloadHash,
                status: 'PROCESSING',
              },
            });
          }
        }

        // 4.1 Acquire exclusive lock on CompanySettings to serialize sequential bill number assignment
        const settingsRows = await tx.$queryRaw<
          Array<{ id: string; invoice_prefix: string; allow_negative_stock: boolean }>
        >`SELECT id, invoice_prefix, allow_negative_stock FROM company_settings LIMIT 1 FOR UPDATE`;

        const settings = settingsRows && settingsRows.length > 0 ? settingsRows[0] : null;
        const normalPrefix = settings?.invoice_prefix ?? 'VGU';
        const activePrefix = isCashSale ? 'CASH' : normalPrefix;
        const allowNegative = settings?.allow_negative_stock ?? false;

        // 4.2 Generate Sequential Bill Number (e.g. CASH-YYYYMMDD-0001 or VGU-YYYYMMDD-0001)
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        const datePart = `${yyyy}${mm}${dd}`;

        const latestSaleToday = await tx.sale.findFirst({
          where: {
            billNumber: { startsWith: `${activePrefix}-${datePart}-` },
          },
          orderBy: { billNumber: 'desc' },
          select: { billNumber: true },
        });

        let nextSeq = 1;
        if (latestSaleToday && latestSaleToday.billNumber) {
          const parts = latestSaleToday.billNumber.split('-');
          const lastPart = parts[parts.length - 1];
          const parsed = parseInt(lastPart, 10);
          if (!isNaN(parsed)) {
            nextSeq = parsed + 1;
          }
        }

        const sequenceNumber = String(nextSeq).padStart(4, '0');
        const billNumber = `${activePrefix}-${datePart}-${sequenceNumber}`;

        // 4.3 Create Sale Header with canonical SaleType and snapshots
        const sale = await tx.sale.create({
          data: {
            billNumber,
            saleType: resolvedCart.saleType,
            idempotencyKey: input.idempotencyKey || null,
            payloadHash: input.idempotencyKey ? payloadHash : null,
            customerId: resolvedCart.customerId,
            customerNameSnapshot: resolvedCart.customerName,
            customerMobileSnapshot: resolvedCart.customerMobile,
            customerTypeSnapshot: resolvedCart.customerType,
            customerGstinSnapshot: resolvedCart.customerGstin || null,
            totalItemsCount: resolvedCart.items.length,
            subtotalAmount: new Prisma.Decimal(resolvedCart.subtotalAmount),
            discountAmount: new Prisma.Decimal(discountAmount),
            taxAmount: new Prisma.Decimal(0.0), // Pre-calculated inclusive GST
            finalTotalAmount: new Prisma.Decimal(finalTotalAmount),
            paidAmount: new Prisma.Decimal(input.paidAmount),
            changeReturned: new Prisma.Decimal(changeReturned),
            paymentStatus,
            dueDate: input.dueDate ? new Date(input.dueDate) : null,
            saleStatus: SaleStatus.COMPLETED,
            createdBy: userId,
          },
        });

        // 4.3.1 Atomically update idempotency reservation to COMPLETED
        if (input.idempotencyKey) {
          await tx.idempotencyReservation.upsert({
            where: { idempotencyKey: input.idempotencyKey },
            update: { status: 'COMPLETED', saleId: sale.id },
            create: {
              idempotencyKey: input.idempotencyKey,
              payloadHash,
              status: 'COMPLETED',
              saleId: sale.id,
            },
          });
        }

        // 4.4 Create Sale Line Items with immutable saleTypeSnapshot
        for (const item of resolvedCart.items) {
          await tx.saleItem.create({
            data: {
              saleId: sale.id,
              productId: item.productId,
              packConfigId: item.packConfigId,
              productNameSnapshot: item.productName,
              unitSymbolSnapshot: item.unitSymbol,
              weightOrPackSnapshot: item.weightOrPackName,
              saleTypeSnapshot: sale.saleType,
              quantity: new Prisma.Decimal(item.quantity),
              baseWeightDeducted: new Prisma.Decimal(item.baseWeightDeducted),
              unitRate: new Prisma.Decimal(item.unitRate),
              subtotal: new Prisma.Decimal(item.totalAmount),
              discount: new Prisma.Decimal(0.0),
              total: new Prisma.Decimal(item.totalAmount),
            },
          });
        }

        // 4.5 Deduct Stock via Centralized StockService (with row locks & sufficiency checks)
        await StockService.batchDecreaseStock(
          resolvedCart.items.map((item) => ({
            productId: item.productId,
            quantityDelta: item.baseWeightDeducted,
            productName: item.productName,
          })),
          {
            movementType: MovementType.SALE_OUT,
            referenceType: ReferenceType.SALE,
            referenceId: sale.id,
            billNumber,
            userId,
            allowNegativeStock: allowNegative,
          },
          tx
        );

        // 4.6 Record Upfront Payments (if paidAmount > 0)
        if (input.paidAmount > 0 && input.payments && input.payments.length > 0) {
          for (const payment of input.payments) {
            await tx.payment.create({
              data: {
                saleId: sale.id,
                paymentMode: payment.paymentMode,
                amount: new Prisma.Decimal(payment.amount),
                transactionReference: payment.transactionReference,
                notes: payment.notes,
                createdBy: userId,
              },
            });
          }
        }

        // 4.7 Audit Trail
        await AuditService.log({
          userId,
          userRole,
          action: 'CREATE_SALE',
          entityType: 'SALE',
          entityId: sale.id,
          newValues: {
            billNumber,
            finalTotalAmount,
            itemsCount: resolvedCart.items.length,
            customerId: resolvedCart.customerId,
            payments: input.payments,
          },
          ipAddress: ip,
        });

        // 4.8 Return complete sale with relations
        return tx.sale.findUnique({
          where: { id: sale.id },
          include: {
            items: true,
            payments: true,
            customer: true,
            user: {
              select: { id: true, username: true, fullName: true, role: true },
            },
          },
        });
      });
    } catch (error: any) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        input.idempotencyKey
      ) {
        const winningSale = await prisma.sale.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
          include: {
            items: true,
            payments: true,
            customer: true,
            user: {
              select: { id: true, username: true, fullName: true, role: true },
            },
          },
        });

        if (winningSale) {
          if (winningSale.payloadHash === payloadHash) {
            return winningSale;
          }
          throw new BadRequestError(
            'Idempotency Key Reuse Conflict: A concurrent request used this key with a different bill payload.'
          );
        }
      }
      throw error;
    }
  }

  /**
   * Cancel an existing completed sale:
   * Reverses stock movements and marks sale as CANCELLED.
   */
  static async cancelSale(
    saleId: string,
    userId: string,
    userRole: string,
    input: CancelSaleInput,
    ipAddress?: string | null
  ) {
    return prisma.$transaction(async (tx) => {
      // 0. Acquire exclusive row lock FOR UPDATE to serialize with concurrent collections
      const lockedSaleRows = await tx.$queryRaw<
        Array<{ id: string; sale_status: string }>
      >`SELECT id, sale_status::text FROM sales WHERE id = ${saleId}::uuid FOR UPDATE`;

      if (!lockedSaleRows || lockedSaleRows.length === 0) {
        throw new NotFoundError('Sale not found');
      }

      if (lockedSaleRows[0].sale_status === 'CANCELLED') {
        throw new BadRequestError('Sale is already cancelled');
      }

      const sale = await tx.sale.findUnique({
        where: { id: saleId },
        include: { items: true, payments: true },
      });

      if (!sale) {
        throw new NotFoundError('Sale not found');
      }

      // 1. Reverse stock movements for each line item via centralized StockService
      for (const item of sale.items) {
        await StockService.increaseStock(
          {
            productId: item.productId,
            quantityDelta: Number(item.baseWeightDeducted),
            movementType: MovementType.ADJUSTMENT_IN,
            referenceType: ReferenceType.SALE,
            referenceId: sale.id,
            notes: `Cancelled Bill #${sale.billNumber}: ${input.reason}`,
            userId,
          },
          tx
        );
      }

      // 2. Mark Sale as CANCELLED
      const cancelledSale = await tx.sale.update({
        where: { id: saleId },
        data: {
          saleStatus: SaleStatus.CANCELLED,
          cancellationReason: input.reason,
        },
        include: {
          items: true,
          payments: true,
          customer: true,
        },
      });

      // 3. Audit Log
      await AuditService.log({
        userId,
        userRole,
        action: 'CANCEL_SALE',
        entityType: 'SALE',
        entityId: sale.id,
        oldValues: { saleStatus: sale.saleStatus },
        newValues: { saleStatus: SaleStatus.CANCELLED, cancellationReason: input.reason },
        ipAddress,
      });

      return cancelledSale;
    });
  }

  static async getSaleById(id: string, user?: AuthenticatedUser) {
    const sale = await prisma.sale.findUnique({
      where: { id },
      include: {
        items: true,
        payments: true,
        customer: true,
        user: { select: { id: true, username: true, fullName: true, role: true } },
      },
    });

    if (!sale) throw new NotFoundError('Sale not found');
    assertCanViewSale(user, sale.saleType);
    return sale;
  }

  static async getSaleByBillNumber(billNumber: string, user?: AuthenticatedUser) {
    const sale = await prisma.sale.findUnique({
      where: { billNumber },
      include: {
        items: {
          include: {
            product: true,
          },
        },
        payments: true,
        customer: true,
        user: { select: { id: true, username: true, fullName: true, role: true } },
      },
    });

    if (!sale) throw new NotFoundError(`Bill #${billNumber} not found`);
    assertCanViewSale(user, sale.saleType);
    return sale;
  }

  static async listSales(query: SalesQueryInput, user?: AuthenticatedUser) {
    const {
      billNumber,
      customerId,
      customerType,
      saleType,
      paymentMode,
      saleStatus,
      date,
      startDate,
      endDate,
      createdBy,
      page,
      limit,
    } = query;
    const skip = (page - 1) * limit;

    const { effectiveSaleType, effectiveSaleTypes } = resolveReportSaleTypeScope(user, saleType);

    const where: Prisma.SaleWhereInput = {};
    if (billNumber) where.billNumber = { contains: billNumber, mode: 'insensitive' };
    if (customerId) where.customerId = customerId;
    if (customerType) where.customerTypeSnapshot = customerType;
    if (effectiveSaleType) {
      where.saleType = effectiveSaleType;
    } else {
      where.saleType = { in: effectiveSaleTypes };
    }
    if (saleStatus) where.saleStatus = saleStatus;
    if (createdBy) where.createdBy = createdBy;

    if (paymentMode) {
      where.payments = {
        some: { paymentMode },
      };
    }

    if (date) {
      const d = new Date(date);
      where.createdAt = {
        gte: new Date(d.getFullYear(), d.getMonth(), d.getDate()),
        lte: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999),
      };
    } else if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) where.createdAt.lte = new Date(endDate);
    }

    const [items, total] = await Promise.all([
      prisma.sale.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          items: true,
          payments: true,
          customer: { select: { id: true, name: true, mobile: true } },
          user: { select: { id: true, fullName: true, role: true } },
        },
      }),
      prisma.sale.count({ where }),
    ]);

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Generates formatted receipt data ready for direct 3-inch thermal printing.
   * Note: Customer tier (INDIAN/NRI) is intentionally omitted from the printed bill.
   */
  static async getPrintPayload(saleId: string, user?: AuthenticatedUser) {
    const sale = await this.getSaleById(saleId, user);
    const settings = await prisma.companySettings.findFirst();

    return {
      company: {
        name: settings?.companyName ?? 'Vahanvati Gruh Udhyog',
        tagline: settings?.tagline,
        address: settings?.address,
        phone: settings?.phone,
        gstin: settings?.gstin,
        fssaiLicense: settings?.fssaiLicense,
        footerNotes: settings?.invoiceFooterNotes,
      },
      invoice: {
        billNumber: sale.billNumber,
        saleType: sale.saleType,
        date: sale.createdAt,
        billerName: sale.user.fullName,
        customerName: sale.customerNameSnapshot,
        customerMobile: sale.customerMobileSnapshot,
        customerAddress: sale.customer?.address ?? null,
        customerCity: sale.customer?.city ?? null,
        customerGstin: sale.customerGstinSnapshot ?? sale.customer?.gstin ?? null,
      },
      items: sale.items.map((i) => {
        const qty = Number(i.quantity);
        const amt = Number(i.total);
        const lineRate = qty > 0 ? Math.round((amt / qty) * 100) / 100 : Number(i.unitRate);
        return {
          name: i.productNameSnapshot,
          variant: i.weightOrPackSnapshot,
          unit: i.unitSymbolSnapshot,
          qty,
          rate: lineRate,
          unitRate: Number(i.unitRate),
          subtotal: Number(i.subtotal),
          discount: Number(i.discount),
          amount: amt,
        };
      }),
      totals: {
        subtotal: Number(sale.subtotalAmount),
        discount: Number(sale.discountAmount),
        tax: Number(sale.taxAmount),
        total: Number(sale.finalTotalAmount),
        paid: Number(sale.paidAmount),
        change: Number(sale.changeReturned),
        paymentStatus: sale.paymentStatus,
        outstanding: Math.max(0, Math.round((Number(sale.finalTotalAmount) - Number(sale.paidAmount)) * 100) / 100),
        dueDate: sale.dueDate,
      },
      payments: sale.payments.map((p) => ({
        mode: p.paymentMode,
        amount: Number(p.amount),
        ref: p.transactionReference,
      })),
    };
  }

  /**
   * Find a sale and its in-flight reservation status by idempotency key
   */
  static async getSaleByIdempotencyKey(idempotencyKey: string) {
    if (!idempotencyKey) return null;

    const reservation = await prisma.idempotencyReservation.findUnique({
      where: { idempotencyKey },
      include: {
        sale: {
          include: {
            items: true,
            payments: true,
            customer: true,
            user: { select: { id: true, username: true, fullName: true, role: true } },
          },
        },
      },
    });

    if (reservation) {
      return {
        status: reservation.status,
        inFlight: reservation.status === 'PROCESSING',
        exists: reservation.status === 'COMPLETED' && !!reservation.sale,
        sale: reservation.sale || null,
      };
    }

    // Direct check on sales table (fallback for legacy or direct sales)
    const directSale = await prisma.sale.findUnique({
      where: { idempotencyKey },
      include: {
        items: true,
        payments: true,
        customer: true,
        user: { select: { id: true, username: true, fullName: true, role: true } },
      },
    });

    return {
      status: directSale ? 'COMPLETED' : 'NOT_FOUND',
      inFlight: false,
      exists: !!directSale,
      sale: directSale || null,
    };
  }

  /**
   * Server-side race-safe discard: locks the reservation and permanently blocks delayed in-flight commits
   */
  static async discardIdempotencyKey(idempotencyKey: string, payloadHash?: string) {
    if (!idempotencyKey) {
      throw new BadRequestError('Idempotency key is required to discard');
    }

    return prisma.$transaction(async (tx) => {
      const resRows = await tx.$queryRaw<
        Array<{ idempotency_key: string; status: string; sale_id: string | null }>
      >`SELECT idempotency_key, status::text, sale_id FROM idempotency_reservations WHERE idempotency_key = ${idempotencyKey} FOR UPDATE`;

      if (resRows && resRows.length > 0) {
        const res = resRows[0];
        if (res.status === 'COMPLETED' && res.sale_id) {
          const sale = await tx.sale.findUnique({
            where: { id: res.sale_id },
            include: {
              items: true,
              payments: true,
              customer: true,
              user: { select: { id: true, username: true, fullName: true, role: true } },
            },
          });
          return {
            success: false,
            code: 'ALREADY_COMMITTED',
            message: 'Cannot discard: Bill was already committed on the server.',
            sale,
          };
        }

        await tx.idempotencyReservation.update({
          where: { idempotencyKey },
          data: { status: 'DISCARDED' },
        });
        return { success: true, code: 'DISCARDED', message: 'Bill reservation discarded successfully.' };
      }

      // Check sales table directly
      const directSale = await tx.sale.findUnique({
        where: { idempotencyKey },
        include: {
          items: true,
          payments: true,
          customer: true,
          user: { select: { id: true, username: true, fullName: true, role: true } },
        },
      });

      if (directSale) {
        return {
          success: false,
          code: 'ALREADY_COMMITTED',
          message: 'Cannot discard: Bill was already committed on the server.',
          sale: directSale,
        };
      }

      // Pre-reserve as DISCARDED so any delayed in-flight request is rejected
      await tx.idempotencyReservation.create({
        data: {
          idempotencyKey,
          payloadHash: payloadHash || 'DISCARDED_PRE_COMMIT',
          status: 'DISCARDED',
        },
      });

      return { success: true, code: 'DISCARDED', message: 'Bill reservation discarded successfully.' };
    });
  }

  /**
   * ATOMIC PAYMENT COLLECTION FOR CREDIT SALES
   * 1. Locks Sale row FOR UPDATE
   * 2. Rejects cancelled or already fully settled sales
   * 3. Prevents overpayments
   * 4. Idempotency protection on payments.idempotency_key
   * 5. Sequential collection receipt generation (REC-YYYYMMDD-XXXX)
   * 6. Financial ledger entry only — ZERO stock modification
   * 7. Updates paidAmount and paymentStatus atomically
   */
  static async collectPayment(
    userId: string,
    userRole: string,
    saleId: string,
    input: CollectPaymentInput
  ) {
    if (!['ADMIN', 'OUTLET'].includes(userRole)) {
      throw new ForbiddenError('You do not have permission to collect payments.');
    }

    const maxRetries = 3;
    let attempt = 0;

    while (attempt < maxRetries) {
      attempt++;
      try {
        return await prisma.$transaction(async (tx) => {
          // 1. Lock Sale row FOR UPDATE
          const saleRows = await tx.$queryRaw<
            Array<{
              id: string;
              bill_number: string;
              customer_id: string;
              final_total_amount: Prisma.Decimal;
              paid_amount: Prisma.Decimal;
              payment_status: string;
              sale_status: string;
            }>
          >`SELECT id, bill_number, customer_id, final_total_amount, paid_amount, payment_status::text, sale_status::text FROM sales WHERE id = ${saleId}::uuid FOR UPDATE`;

          if (!saleRows || saleRows.length === 0) {
            throw new NotFoundError('Invoice not found');
          }

          const sale = saleRows[0];

          if (sale.sale_status === 'CANCELLED') {
            throw new BadRequestError('Cannot collect payment on a cancelled invoice.');
          }

          const finalTotal = Number(sale.final_total_amount);
          const currentPaid = Number(sale.paid_amount);
          const remainingBalance = Math.round((finalTotal - currentPaid) * 100) / 100;

          // 2. Check Idempotency Key if provided (before checking balance, in case this is a replay of a settling payment)
          if (input.idempotencyKey) {
            const existingPayment = await tx.payment.findUnique({
              where: { idempotencyKey: input.idempotencyKey },
              include: {
                sale: {
                  select: {
                    id: true,
                    billNumber: true,
                    finalTotalAmount: true,
                    paidAmount: true,
                    paymentStatus: true,
                    saleStatus: true,
                    customer: { select: { id: true, name: true, mobile: true } },
                  },
                },
              },
            });

            if (existingPayment) {
              // Verify payload match
              const sameSale = existingPayment.saleId === sale.id;
              const sameAmount = Math.abs(Number(existingPayment.amount) - input.amount) <= 0.001;
              const sameMode = existingPayment.paymentMode === input.paymentMode;
              const sameRef = (existingPayment.transactionReference || null) === (input.transactionReference || null);

              if (!sameSale || !sameAmount || !sameMode || !sameRef) {
                throw new BadRequestError(
                  'Idempotency Key Conflict: This idempotency key has already been used for a payment with different parameters (amount, payment mode, transaction reference, or invoice).'
                );
              }

              return {
                success: true,
                isIdempotentReplay: true,
                payment: existingPayment,
                sale: existingPayment.sale,
                receiptNumber: existingPayment.receiptNumber,
              };
            }
          }

          if (remainingBalance <= 0) {
            throw new BadRequestError('This invoice is already fully settled (outstanding balance is ₹0).');
          }

          if (input.amount > remainingBalance + 0.001) {
            throw new BadRequestError(
              `Payment amount (₹${input.amount}) exceeds remaining outstanding balance (₹${remainingBalance}).`
            );
          }

          // 3. Generate Sequential Receipt Number (REC-YYYYMMDD-XXXX)
          // Uses dedicated atomic receipt_counters table (non-blocking, immune to settings lock inversion)
          const now = new Date();
          const yyyy = now.getFullYear();
          const mm = String(now.getMonth() + 1).padStart(2, '0');
          const dd = String(now.getDate()).padStart(2, '0');
          const datePart = `${yyyy}${mm}${dd}`;
          const receiptPrefix = `REC-${datePart}-`;

          const counterResult = await tx.$queryRaw<Array<{ last_sequence: number }>>`
            INSERT INTO receipt_counters (counter_date, last_sequence, updated_at)
            VALUES (
              ${datePart},
              COALESCE(
                (SELECT MAX(NULLIF(regexp_replace(receipt_number, '^REC-' || ${datePart} || '-', ''), ''))::int FROM payments WHERE receipt_number LIKE 'REC-' || ${datePart} || '-%'),
                0
              ) + 1,
              NOW()
            )
            ON CONFLICT (counter_date)
            DO UPDATE SET last_sequence = receipt_counters.last_sequence + 1, updated_at = NOW()
            RETURNING last_sequence;
          `;

          const nextSeq = counterResult[0]?.last_sequence || 1;
          const receiptNumber = `${receiptPrefix}${String(nextSeq).padStart(4, '0')}`;

          // 5. Create Payment Row (Financial transaction only)
          const payment = await tx.payment.create({
            data: {
              receiptNumber,
              saleId: sale.id,
              paymentMode: input.paymentMode,
              amount: new Prisma.Decimal(input.amount),
              transactionReference: input.transactionReference || null,
              notes: input.notes || null,
              idempotencyKey: input.idempotencyKey || null,
              createdBy: userId,
            },
          });

          // 6. Update Sale Header paidAmount and paymentStatus
          const newPaidAmount = Math.round((currentPaid + input.amount) * 100) / 100;
          const newPaymentStatus =
            newPaidAmount >= finalTotal ? PaymentStatus.PAID : PaymentStatus.PARTIAL;

          const updatedSale = await tx.sale.update({
            where: { id: sale.id },
            data: {
              paidAmount: new Prisma.Decimal(newPaidAmount),
              paymentStatus: newPaymentStatus,
            },
            include: {
              customer: { select: { id: true, name: true, mobile: true, customerType: true } },
              payments: { orderBy: { createdAt: 'desc' } },
            },
          });

          // 7. Audit Trail
          await AuditService.log({
            userId,
            userRole,
            action: 'COLLECT_PAYMENT',
            entityType: 'PAYMENT',
            entityId: payment.id,
            oldValues: {
              paidAmount: currentPaid,
              paymentStatus: sale.payment_status,
            },
            newValues: {
              saleId: sale.id,
              billNumber: sale.bill_number,
              receiptNumber,
              amount: input.amount,
              paymentMode: input.paymentMode,
              newPaid: newPaidAmount,
              finalTotal,
              newPaymentStatus,
            },
          });

          return {
            success: true,
            isIdempotentReplay: false,
            payment,
            sale: updatedSale,
            receiptNumber,
          };
        });
      } catch (err: any) {
        if (err?.code === 'P2002' && attempt < maxRetries) {
          // Unique constraint collision on receiptNumber or idempotencyKey under high concurrency; retry
          await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * CUSTOMER OUTSTANDING AGGREGATION
   */
  static async getCustomerOutstanding(query?: { search?: string; page?: number; limit?: number }) {
    const page = query?.page || 1;
    const limit = query?.limit || 50;
    const skip = (page - 1) * limit;

    const searchFilter = query?.search
      ? Prisma.sql`AND (c.name ILIKE ${'%' + query.search + '%'} OR c.mobile ILIKE ${'%' + query.search + '%'})`
      : Prisma.empty;

    const rawRows = await prisma.$queryRaw<
      Array<{
        customer_id: string;
        customer_name: string;
        customer_mobile: string | null;
        customer_type: string;
        city: string | null;
        invoices_count: bigint;
        total_billed: Prisma.Decimal;
        total_paid: Prisma.Decimal;
        total_outstanding: Prisma.Decimal;
        oldest_invoice_date: Date | null;
        oldest_due_date: Date | null;
      }>
    >`
      SELECT 
        c.id AS customer_id,
        c.name AS customer_name,
        c.mobile AS customer_mobile,
        c.customer_type::text AS customer_type,
        c.city,
        COUNT(s.id) AS invoices_count,
        COALESCE(SUM(s.final_total_amount), 0) AS total_billed,
        COALESCE(SUM(s.paid_amount), 0) AS total_paid,
        COALESCE(SUM(s.final_total_amount - s.paid_amount), 0) AS total_outstanding,
        MIN(s.created_at) AS oldest_invoice_date,
        MIN(s.due_date) AS oldest_due_date
      FROM customers c
      JOIN sales s ON s.customer_id = c.id
      WHERE s.sale_status = 'COMPLETED'
        AND s.payment_status IN ('PARTIAL', 'UNPAID')
        ${searchFilter}
      GROUP BY c.id, c.name, c.mobile, c.customer_type, c.city
      HAVING SUM(s.final_total_amount - s.paid_amount) > 0
      ORDER BY total_outstanding DESC
      OFFSET ${skip}
      LIMIT ${limit}
    `;

    const customers = rawRows.map((r) => {
      const now = new Date().getTime();
      const oldestDate = r.oldest_due_date || r.oldest_invoice_date;
      const agingDays = oldestDate
        ? Math.max(0, Math.floor((now - new Date(oldestDate).getTime()) / (1000 * 60 * 60 * 24)))
        : 0;

      return {
        customerId: r.customer_id,
        customerName: r.customer_name,
        customerMobile: r.customer_mobile,
        customerType: r.customer_type,
        city: r.city,
        invoicesCount: Number(r.invoices_count),
        totalBilled: Number(r.total_billed),
        totalPaid: Number(r.total_paid),
        totalOutstanding: Number(r.total_outstanding),
        oldestInvoiceDate: r.oldest_invoice_date,
        oldestDueDate: r.oldest_due_date,
        agingDays,
      };
    });

    const summaryRow = await prisma.$queryRaw<
      Array<{
        total_customers: bigint;
        total_receivable: Prisma.Decimal;
      }>
    >`
      SELECT 
        COUNT(DISTINCT c.id) AS total_customers,
        COALESCE(SUM(s.final_total_amount - s.paid_amount), 0) AS total_receivable
      FROM customers c
      JOIN sales s ON s.customer_id = c.id
      WHERE s.sale_status = 'COMPLETED'
        AND s.payment_status IN ('PARTIAL', 'UNPAID')
    `;

    return {
      customers,
      totalCount: Number(summaryRow[0]?.total_customers || 0),
      totalReceivable: Number(summaryRow[0]?.total_receivable || 0),
      page,
      limit,
    };
  }

  /**
   * CUSTOMER OUTSTANDING INVOICES WITH AGING
   */
  static async getCustomerOutstandingInvoices(customerId: string) {
    const invoices = await prisma.sale.findMany({
      where: {
        customerId,
        saleStatus: SaleStatus.COMPLETED,
        paymentStatus: { in: [PaymentStatus.PARTIAL, PaymentStatus.UNPAID] },
      },
      orderBy: { createdAt: 'asc' },
      include: {
        payments: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            receiptNumber: true,
            amount: true,
            paymentMode: true,
            transactionReference: true,
            notes: true,
            createdAt: true,
          },
        },
      },
    });

    const now = new Date().getTime();

    return invoices.map((inv) => {
      const finalTotal = Number(inv.finalTotalAmount);
      const paid = Number(inv.paidAmount);
      const remainingBalance = Math.round((finalTotal - paid) * 100) / 100;
      const refDate = inv.dueDate ? new Date(inv.dueDate) : new Date(inv.createdAt);
      const agingDays = Math.max(0, Math.floor((now - refDate.getTime()) / (1000 * 60 * 60 * 24)));

      return {
        id: inv.id,
        billNumber: inv.billNumber,
        saleType: inv.saleType,
        createdAt: inv.createdAt,
        dueDate: inv.dueDate,
        finalTotalAmount: finalTotal,
        paidAmount: paid,
        remainingBalance,
        paymentStatus: inv.paymentStatus,
        agingDays,
        payments: inv.payments.map((p) => ({
          ...p,
          amount: Number(p.amount),
        })),
      };
    });
  }

  /**
   * INVOICE PAYMENT HISTORY
   */
  static async getInvoicePayments(saleId: string) {
    const sale = await prisma.sale.findUnique({
      where: { id: saleId },
      select: {
        id: true,
        billNumber: true,
        finalTotalAmount: true,
        paidAmount: true,
        paymentStatus: true,
        saleStatus: true,
        customerNameSnapshot: true,
        customerMobileSnapshot: true,
        payments: {
          orderBy: { createdAt: 'asc' },
          include: {
            user: { select: { id: true, username: true, fullName: true } },
          },
        },
      },
    });

    if (!sale) {
      throw new NotFoundError('Invoice not found');
    }

    const finalTotal = Number(sale.finalTotalAmount);
    const paid = Number(sale.paidAmount);

    return {
      saleId: sale.id,
      billNumber: sale.billNumber,
      customerName: sale.customerNameSnapshot,
      customerMobile: sale.customerMobileSnapshot,
      finalTotalAmount: finalTotal,
      paidAmount: paid,
      remainingBalance: Math.round((finalTotal - paid) * 100) / 100,
      paymentStatus: sale.paymentStatus,
      saleStatus: sale.saleStatus,
      payments: sale.payments.map((p) => ({
        id: p.id,
        receiptNumber: p.receiptNumber,
        paymentMode: p.paymentMode,
        amount: Number(p.amount),
        transactionReference: p.transactionReference,
        notes: p.notes,
        createdAt: p.createdAt,
        collectedBy: p.user?.fullName || p.user?.username || 'System',
      })),
    };
  }
}
