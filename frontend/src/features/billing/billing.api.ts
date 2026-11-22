import { apiClient } from '../../services/api/api-client';
import { CustomerType } from '../../types/common.types';
import { SaleType } from '../../types/auth.types';

export type { SaleType };
export type PaymentMode = 'CASH' | 'UPI' | 'CARD' | 'OTHER';
export type SaleStatus = 'COMPLETED' | 'CANCELLED';
export type PaymentStatus = 'PAID' | 'PARTIAL' | 'UNPAID' | 'COMPLETED' | 'REFUNDED';

export interface CreateSaleItemPayload {
  productId: string;
  packConfigId?: string | null;
  quantity: number;
  looseWeightInGrams?: number | null;
}

export interface SalePaymentPayload {
  paymentMode: PaymentMode;
  amount: number;
  transactionReference?: string | null;
  notes?: string | null;
}

export interface CreateSalePayload {
  customerId?: string | null;
  customerType?: CustomerType | null;
  saleType: SaleType;
  items: CreateSaleItemPayload[];
  discountAmount?: number;
  payments: SalePaymentPayload[];
  paidAmount: number;
  dueDate?: string | null;
  idempotencyKey?: string | null;
}

export interface ResolveCartPayload {
  customerId?: string | null;
  customerType?: CustomerType;
  saleType: SaleType;
  items: Array<{
    productId: string;
    packConfigId?: string | null;
    quantity: number;
    looseWeightInGrams?: number | null;
  }>;
}

export interface ResolvedCartItem {
  productId: string;
  packConfigId?: string | null;
  quantity: number;
  looseWeightInGrams?: number | null;
  baseWeightDeducted?: number;
  unitRate: number;
  totalAmount: number;
  weightOrPackSnapshot?: string;
  weightOrPackName?: string;
  productName?: string;
}

export interface ResolvedCartResponse {
  customerId?: string | null;
  customerType: CustomerType;
  saleType: SaleType;
  subtotalAmount: number;
  finalTotalAmount: number;
  items: ResolvedCartItem[];
}

export interface SaleLineItem {
  id: string;
  saleId: string;
  productId: string;
  packConfigId?: string | null;
  productNameSnapshot: string;
  weightOrPackSnapshot: string;
  unitRate: number;
  quantity: number;
  total: number;
  createdAt: string;
}

export interface SalePaymentRecord {
  id: string;
  saleId: string;
  receiptNumber?: string | null;
  paymentMode: PaymentMode;
  amount: number;
  transactionReference?: string | null;
  notes?: string | null;
  createdAt: string;
}

export interface SaleRecord {
  id: string;
  billNumber: string;
  customerId?: string | null;
  customerTypeSnapshot: CustomerType;
  saleType?: SaleType;
  saleTypeSnapshot?: SaleType;
  customerNameSnapshot?: string | null;
  customerMobileSnapshot?: string | null;
  subtotalAmount: number;
  discountAmount: number;
  finalTotalAmount: number;
  paidAmount: number;
  changeReturned: number;
  paymentStatus: PaymentStatus;
  dueDate?: string | null;
  saleStatus: SaleStatus;
  cancelledAt?: string | null;
  cancellationReason?: string | null;
  createdAt: string;
  user: {
    id: string;
    username: string;
    fullName: string;
  };
  items: SaleLineItem[];
  payments: SalePaymentRecord[];
}

export interface SalesQueryFilter {
  billNumber?: string;
  customerId?: string;
  customerType?: CustomerType;
  saleType?: SaleType;
  paymentMode?: PaymentMode;
  saleStatus?: SaleStatus;
  date?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}

export interface SalesListResponse {
  items: SaleRecord[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface ThermalPrintPayload {
  company: {
    name: string;
    tagline?: string | null;
    address?: string | null;
    phone?: string | null;
    gstin?: string | null;
    fssaiLicense?: string | null;
    footerNotes?: string | null;
  };
  invoice: {
    billNumber: string;
    saleType?: SaleType;
    date: string;
    billerName: string;
    customerName?: string | null;
    customerMobile?: string | null;
    customerAddress?: string | null;
    customerCity?: string | null;
    customerGstin?: string | null;
  };
  items: Array<{
    name: string;
    variant: string;
    unit?: string;
    qty: number;
    rate: number;
    unitRate?: number;
    subtotal?: number;
    discount?: number;
    amount: number;
  }>;
  totals: {
    subtotal: number;
    discount: number;
    tax?: number;
    total: number;
    paid: number;
    change: number;
    outstanding?: number;
    paymentStatus?: string;
    dueDate?: string | null;
  };
  payments: Array<{
    mode: PaymentMode;
    amount: number;
    ref?: string | null;
  }>;
}

export const BillingApi = {
  // 1. Authoritative Cart Price Resolution via Step 4 Pricing Engine
  resolveCart: async (payload: ResolveCartPayload): Promise<ResolvedCartResponse> => {
    const response = await apiClient.post<ResolvedCartResponse>('/pricing/resolve-cart', payload);
    return response.data;
  },

  // 2. Complete a Sale / POS Checkout
  createSale: async (payload: CreateSalePayload): Promise<SaleRecord> => {
    const response = await apiClient.post<SaleRecord>('/sales', payload);
    return response.data;
  },

  // 3. List Past Sales with Search and Pagination
  listSales: async (query?: SalesQueryFilter): Promise<SalesListResponse> => {
    const params = new URLSearchParams();
    if (query?.billNumber) params.set('billNumber', query.billNumber);
    if (query?.customerId) params.set('customerId', query.customerId);
    if (query?.customerType) params.set('customerType', query.customerType);
    if (query?.saleType) params.set('saleType', query.saleType);
    if (query?.paymentMode) params.set('paymentMode', query.paymentMode);
    if (query?.saleStatus) params.set('saleStatus', query.saleStatus);
    if (query?.date) params.set('date', query.date);
    if (query?.startDate) params.set('startDate', query.startDate);
    if (query?.endDate) params.set('endDate', query.endDate);
    if (query?.page) params.set('page', query.page.toString());
    if (query?.limit) params.set('limit', query.limit.toString());

    const qs = params.toString();
    const endpoint = qs ? `/sales?${qs}` : '/sales';
    const response = await apiClient.get<SalesListResponse>(endpoint);
    return response.data;
  },

  // 4. Get Sale by ID
  getSaleById: async (id: string): Promise<SaleRecord> => {
    const response = await apiClient.get<SaleRecord>(`/sales/${id}`);
    return response.data;
  },

  // 5. Get Sale by Sequential Bill Number
  getSaleByBillNumber: async (billNumber: string): Promise<SaleRecord> => {
    const response = await apiClient.get<SaleRecord>(`/sales/bill/${billNumber}`);
    return response.data;
  },

  // 6. Fetch 3-inch Thermal Print Payload
  getPrintPayload: async (saleId: string): Promise<ThermalPrintPayload> => {
    const response = await apiClient.get<ThermalPrintPayload>(`/sales/${saleId}/print`);
    return response.data;
  },

  // 7. Cancel Sale (Admin only)
  cancelSale: async (saleId: string, reason: string): Promise<SaleRecord> => {
    const response = await apiClient.post<SaleRecord>(`/sales/${saleId}/cancel`, { reason });
    return response.data;
  },

  // 8. Check Sale by Idempotency Key (Safe Recovery & Discovery)
  checkIdempotency: async (
    key: string
  ): Promise<{ status?: string; inFlight?: boolean; exists: boolean; sale: SaleRecord | null }> => {
    const response = await apiClient.get<{
      status?: string;
      inFlight?: boolean;
      exists: boolean;
      sale: SaleRecord | null;
    }>(`/sales/idempotency/${encodeURIComponent(key)}`);
    return response.data;
  },

  // 9. Discard Idempotency Key Reservation (Server-Side Race-Safe Discard)
  discardIdempotency: async (
    key: string,
    payloadHash?: string
  ): Promise<{ success: boolean; code: string; message: string; sale?: SaleRecord }> => {
    const response = await apiClient.post<{
      success: boolean;
      code: string;
      message: string;
      sale?: SaleRecord;
    }>(`/sales/idempotency/${encodeURIComponent(key)}/discard`, { payloadHash });
    return response.data;
  },

  // 10. Collect Payment on Outstanding Sale (Zero Stock Change)
  collectPayment: async (
    saleId: string,
    payload: {
      amount: number;
      paymentMode: PaymentMode;
      transactionReference?: string | null;
      notes?: string | null;
      idempotencyKey?: string | null;
    }
  ): Promise<{
    success: boolean;
    isIdempotentReplay: boolean;
    payment: any;
    sale: any;
    receiptNumber: string;
  }> => {
    const response = await apiClient.post<any>(`/sales/${saleId}/collect`, payload);
    return response.data;
  },

  // 11. Customer Outstanding Receivables Summary
  getCustomerOutstanding: async (query?: {
    search?: string;
    page?: number;
    limit?: number;
  }): Promise<{
    customers: Array<{
      customerId: string;
      customerName: string;
      customerMobile: string | null;
      customerType: string;
      city: string | null;
      invoicesCount: number;
      totalBilled: number;
      totalPaid: number;
      totalOutstanding: number;
      oldestInvoiceDate: string | null;
      oldestDueDate: string | null;
      agingDays: number;
    }>;
    totalCount: number;
    totalReceivable: number;
    page: number;
    limit: number;
  }> => {
    const params = new URLSearchParams();
    if (query?.search) params.append('search', query.search);
    if (query?.page) params.append('page', String(query.page));
    if (query?.limit) params.append('limit', String(query.limit));
    const qs = params.toString();
    const endpoint = qs ? `/customers/outstanding?${qs}` : '/customers/outstanding';
    const response = await apiClient.get<any>(endpoint);
    return response.data;
  },

  // 12. Customer Outstanding Invoices
  getCustomerOutstandingInvoices: async (
    customerId: string
  ): Promise<
    Array<{
      id: string;
      billNumber: string;
      saleType: string;
      createdAt: string;
      dueDate: string | null;
      finalTotalAmount: number;
      paidAmount: number;
      remainingBalance: number;
      paymentStatus: string;
      agingDays: number;
      payments: any[];
    }>
  > => {
    const response = await apiClient.get<any>(`/customers/${customerId}/outstanding-invoices`);
    return response.data;
  },

  // 13. Invoice Payment History
  getInvoicePayments: async (
    saleId: string
  ): Promise<{
    saleId: string;
    billNumber: string;
    customerName: string;
    customerMobile: string | null;
    finalTotalAmount: number;
    paidAmount: number;
    remainingBalance: number;
    paymentStatus: string;
    saleStatus: string;
    payments: Array<{
      id: string;
      receiptNumber: string;
      paymentMode: string;
      amount: number;
      transactionReference: string | null;
      notes: string | null;
      createdAt: string;
      collectedBy: string;
    }>;
  }> => {
    const response = await apiClient.get<any>(`/sales/${saleId}/payments`);
    return response.data;
  },
};
