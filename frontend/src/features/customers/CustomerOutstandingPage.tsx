import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Receipt,
  Search,
  RefreshCw,
  Phone,
  AlertCircle,
  CheckCircle,
  Clock,
  ArrowRight,
  CreditCard,
  Banknote,
  QrCode,
  Layers,
  X,
  FileText,
  User,
  Calendar,
  AlertTriangle,
  History,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader/PageHeader';
import { Breadcrumb } from '../../components/common/Breadcrumb/Breadcrumb';
import { Button } from '../../components/ui/Button/Button';
import { Badge } from '../../components/ui/Badge/Badge';
import { Modal } from '../../components/ui/Modal/Modal';
import { Input } from '../../components/forms/Input/Input';
import { Select } from '../../components/forms/Select/Select';
import { SearchInput } from '../../components/forms/SearchInput/SearchInput';
import { useToast } from '../../hooks/useToast';
import { formatCurrency, formatIndianMobile, formatDateTime } from '../../utils/formatters';
import { BillingApi, PaymentMode } from '../billing/billing.api';
import '../products/master-data.css';
import './CustomerOutstandingPage.css';

interface OutstandingCustomer {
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
}

interface OutstandingInvoice {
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
}

export const CustomerOutstandingPage: React.FC = () => {
  const { addToast } = useToast();

  const [customers, setCustomers] = useState<OutstandingCustomer[]>([]);
  const [totalReceivable, setTotalReceivable] = useState<number>(0);
  const [totalCustomersCount, setTotalCustomersCount] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [search, setSearch] = useState<string>('');

  // Selected customer for viewing invoices
  const [selectedCustomer, setSelectedCustomer] = useState<OutstandingCustomer | null>(null);
  const [invoices, setInvoices] = useState<OutstandingInvoice[]>([]);
  const [isLoadingInvoices, setIsLoadingInvoices] = useState<boolean>(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
  const [expandedInvoiceIds, setExpandedInvoiceIds] = useState<Set<string>>(new Set());

  const toggleExpandPaymentHistory = (invoiceId: string) => {
    setExpandedInvoiceIds((prev) => {
      const next = new Set(prev);
      if (next.has(invoiceId)) {
        next.delete(invoiceId);
      } else {
        next.add(invoiceId);
      }
      return next;
    });
  };

  // Invoices summary totals for modal
  const invoicesTotals = useMemo(() => {
    return invoices.reduce(
      (acc, inv) => {
        acc.totalBilled += Number(inv.finalTotalAmount || 0);
        acc.totalPaid += Number(inv.paidAmount || 0);
        acc.totalDue += Number(inv.remainingBalance || 0);
        return acc;
      },
      { totalBilled: 0, totalPaid: 0, totalDue: 0 }
    );
  }, [invoices]);

  // Customer initials for avatar
  const customerInitials = useMemo(() => {
    if (!selectedCustomer?.customerName) return 'CU';
    const parts = selectedCustomer.customerName.trim().split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return parts[0].slice(0, 2).toUpperCase();
  }, [selectedCustomer]);

  // Collection Modal
  const [isCollectModalOpen, setIsCollectModalOpen] = useState<boolean>(false);
  const [selectedInvoice, setSelectedInvoice] = useState<OutstandingInvoice | null>(null);
  const [collectAmount, setCollectAmount] = useState<string>('');
  const [collectPaymentMode, setCollectPaymentMode] = useState<PaymentMode>('CASH');
  const [collectTransactionRef, setCollectTransactionRef] = useState<string>('');
  const [collectNotes, setCollectNotes] = useState<string>('');
  const [isSubmittingCollection, setIsSubmittingCollection] = useState<boolean>(false);
  const [collectionResult, setCollectionResult] = useState<any | null>(null);

  const fetchOutstanding = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await BillingApi.getCustomerOutstanding({ search: search.trim() || undefined });
      setCustomers(res.customers || []);
      setTotalReceivable(res.totalReceivable || 0);
      setTotalCustomersCount(res.totalCount || 0);
    } catch (err: any) {
      addToast({
        title: 'Error',
        message: err.message || 'Failed to load outstanding receivables.',
        variant: 'error',
      });
    } finally {
      setIsLoading(false);
    }
  }, [search, addToast]);

  useEffect(() => {
    fetchOutstanding();
  }, [fetchOutstanding]);

  const handleOpenCustomerInvoices = async (cust: OutstandingCustomer) => {
    setSelectedCustomer(cust);
    setIsDrawerOpen(true);
    setIsLoadingInvoices(true);
    try {
      const invs = await BillingApi.getCustomerOutstandingInvoices(cust.customerId);
      setInvoices(invs);
    } catch (err: any) {
      addToast({
        title: 'Error',
        message: err.message || 'Failed to load customer outstanding invoices.',
        variant: 'error',
      });
    } finally {
      setIsLoadingInvoices(false);
    }
  };

  const handleOpenCollectModal = (inv: OutstandingInvoice) => {
    setSelectedInvoice(inv);
    setCollectAmount(inv.remainingBalance.toFixed(2));
    setCollectPaymentMode('CASH');
    setCollectTransactionRef('');
    setCollectNotes('');
    setCollectionResult(null);
    setIsCollectModalOpen(true);
  };

  const handleSubmitCollection = async () => {
    if (!selectedInvoice) return;
    const numAmt = parseFloat(collectAmount);
    if (isNaN(numAmt) || numAmt <= 0) {
      addToast({ title: 'Invalid Amount', message: 'Please enter a valid collection amount.', variant: 'error' });
      return;
    }
    if (numAmt > selectedInvoice.remainingBalance + 0.01) {
      addToast({
        title: 'Amount Exceeded',
        message: `Amount cannot exceed remaining balance of ${formatCurrency(selectedInvoice.remainingBalance)}.`,
        variant: 'error',
      });
      return;
    }

    setIsSubmittingCollection(true);
    try {
      const res = await BillingApi.collectPayment(selectedInvoice.id, {
        amount: numAmt,
        paymentMode: collectPaymentMode,
        transactionReference: collectTransactionRef.trim() || null,
        notes: collectNotes.trim() || null,
        idempotencyKey: `COLLECT-${selectedInvoice.id}-${Date.now()}`,
      });

      setCollectionResult(res);
      addToast({
        title: 'Payment Recorded',
        message: `Receipt ${res.receiptNumber} generated successfully.`,
        variant: 'success',
      });

      // Refresh invoices and customer totals
      if (selectedCustomer) {
        const updatedInvs = await BillingApi.getCustomerOutstandingInvoices(selectedCustomer.customerId);
        setInvoices(updatedInvs);
      }
      fetchOutstanding();
    } catch (err: any) {
      addToast({
        title: 'Collection Failed',
        message: err.message || 'Failed to record collection.',
        variant: 'error',
      });
    } finally {
      setIsSubmittingCollection(false);
    }
  };

  return (
    <div className="master-data-page">
      <Breadcrumb
        items={[
          { label: 'Business', path: '/billing' },
          { label: 'Customer Outstanding', path: '/customers/outstanding' },
        ]}
      />

      <PageHeader
        title="Customer Outstanding Receivables"
        subtitle={`Track outstanding credit sales, aging balances, and collect payments with sequential receipts (${totalCustomersCount} customers with active balance)`}
        actions={
          <Button variant="secondary" onClick={fetchOutstanding} leftIcon={<RefreshCw size={16} />}>
            Refresh
          </Button>
        }
      />

      {/* KPI Cards */}
      <div className="outstanding-kpi-grid">
        <div className="outstanding-kpi-card">
          <div className="outstanding-kpi-label">Total Receivables (Outstanding)</div>
          <div className="outstanding-kpi-value danger">
            {formatCurrency(totalReceivable)}
          </div>
          <div className="outstanding-kpi-subtext">Across all unpaid & partial credit invoices</div>
        </div>

        <div className="outstanding-kpi-card">
          <div className="outstanding-kpi-label">Customers with Active Balance</div>
          <div className="outstanding-kpi-value dark">
            {totalCustomersCount}
          </div>
          <div className="outstanding-kpi-subtext">Registered customers with outstanding credit dues</div>
        </div>

        <div className="outstanding-kpi-card">
          <div className="outstanding-kpi-label">Collection Receipt Sequence</div>
          <div className="outstanding-kpi-value success" style={{ fontSize: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <CheckCircle size={20} /> REC-YYYYMMDD-XXXX
          </div>
          <div className="outstanding-kpi-subtext">Atomic receipts • Zero inventory modification</div>
        </div>
      </div>

      {/* Filter / Search Bar */}
      <div className="filter-card" style={{ marginBottom: '16px', display: 'flex', gap: '12px', alignItems: 'center' }}>
        <div style={{ flex: 1 }}>
          <SearchInput
            placeholder="Search by customer name, mobile number or city..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {/* Customers Table */}
      <div className="outstanding-table-wrapper">
        <div className="outstanding-table-scroll">
          <table className="ledger-table">
            <thead>
              <tr>
                <th style={{ minWidth: '160px' }}>Customer Name</th>
                <th style={{ minWidth: '135px' }}>Contact Details</th>
                <th style={{ width: '85px', textAlign: 'center' }}>Type</th>
                <th style={{ width: '75px', textAlign: 'center' }}>Invoices</th>
                <th style={{ width: '105px', textAlign: 'right' }}>Total Billed</th>
                <th style={{ width: '100px', textAlign: 'right' }}>Total Paid</th>
                <th style={{ width: '115px', textAlign: 'right' }}>Outstanding</th>
                <th style={{ width: '70px', textAlign: 'center' }}>Aging</th>
                <th className="action-col" style={{ width: '115px', textAlign: 'center' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={9} style={{ textAlign: 'center', padding: '36px', color: '#64748b' }}>
                    Loading outstanding customer receivables...
                  </td>
                </tr>
              ) : customers.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ textAlign: 'center', padding: '36px', color: '#64748b' }}>
                    No outstanding receivables found matching the search criteria.
                  </td>
                </tr>
              ) : (
                customers.map((c) => (
                  <tr key={c.customerId}>
                    <td style={{ fontWeight: 600, color: '#0f172a' }}>
                      <div>{c.customerName}</div>
                      {c.city && <span style={{ color: '#64748b', fontSize: '11px', fontWeight: 400 }}>{c.city}</span>}
                    </td>
                    <td>
                      {c.customerMobile ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', color: '#334155', fontSize: '12px' }}>
                          <Phone size={12} className="text-secondary" /> {formatIndianMobile(c.customerMobile)}
                        </span>
                      ) : (
                        <span style={{ color: '#94a3b8' }}>—</span>
                      )}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <Badge variant={c.customerType === 'NRI' ? 'neutral' : 'brand'} size="sm">{c.customerType}</Badge>
                    </td>
                    <td style={{ textAlign: 'center', fontWeight: 600 }}>{c.invoicesCount}</td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: '#475569' }}>
                      {formatCurrency(c.totalBilled)}
                    </td>
                    <td style={{ textAlign: 'right', color: '#16a34a', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrency(c.totalPaid)}
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 700, color: '#dc2626', fontSize: '14px', fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrency(c.totalOutstanding)}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <span className={`aging-badge ${c.agingDays > 60 ? 'danger' : c.agingDays > 30 ? 'warning' : 'current'}`}>
                        {c.agingDays}d
                      </span>
                    </td>
                    <td className="action-col" style={{ textAlign: 'center' }}>
                      <button
                        type="button"
                        className="btn-collect-action"
                        onClick={() => handleOpenCustomerInvoices(c)}
                        title="View customer invoices and record collections"
                      >
                        <Receipt size={13} />
                        <span>Invoices</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Customer Invoices Drawer / Modal */}
      {isDrawerOpen && selectedCustomer && (
        <Modal
          isOpen={isDrawerOpen}
          onClose={() => setIsDrawerOpen(false)}
          title={
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div style={{ width: '34px', height: '34px', borderRadius: '8px', background: '#eff6ff', color: '#2563eb', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Receipt size={18} />
              </div>
              <div>
                <h3 className="modal-title" style={{ fontSize: '16px', fontWeight: 700, margin: 0, color: '#0f172a' }}>
                  Outstanding Invoices — {selectedCustomer.customerName}
                </h3>
                <span style={{ fontSize: '12px', color: '#64748b' }}>
                  Customer Ledger & Bill Collection Management
                </span>
              </div>
            </div>
          }
          size="2xl"
          footer={
            <Button variant="secondary" onClick={() => setIsDrawerOpen(false)}>
              Close
            </Button>
          }
        >
          {/* Executive Customer Ledger Banner */}
          <div className="customer-summary-banner">
            <div className="customer-info-col">
              <div className="customer-avatar-box">
                {customerInitials}
              </div>
              <div className="customer-meta-text">
                <div className="customer-meta-name">
                  <span>{selectedCustomer.customerName}</span>
                  <Badge variant={selectedCustomer.customerType === 'NRI' ? 'neutral' : 'brand'} size="sm">
                    {selectedCustomer.customerType}
                  </Badge>
                  {selectedCustomer.city && (
                    <span style={{ fontSize: '12px', color: '#64748b', fontWeight: 500 }}>
                      • {selectedCustomer.city}
                    </span>
                  )}
                </div>
                <div className="customer-meta-details">
                  {selectedCustomer.customerMobile ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                      <Phone size={13} className="text-secondary" /> {formatIndianMobile(selectedCustomer.customerMobile)}
                    </span>
                  ) : (
                    <span>No Mobile Registered</span>
                  )}
                </div>
              </div>
            </div>

            <div className="customer-financial-pills">
              <div className="financial-pill">
                <span className="financial-pill-label">Pending Invoices</span>
                <span className="financial-pill-value">{invoices.length} Bills</span>
              </div>
              <div className="financial-pill">
                <span className="financial-pill-label">Total Billed</span>
                <span className="financial-pill-value">{formatCurrency(invoicesTotals.totalBilled)}</span>
              </div>
              <div className="financial-pill">
                <span className="financial-pill-label">Total Received</span>
                <span className="financial-pill-value" style={{ color: '#16a34a' }}>
                  {formatCurrency(invoicesTotals.totalPaid)}
                </span>
              </div>
              <div className="financial-pill highlight-due">
                <span className="financial-pill-label">Balance Due</span>
                <span className="financial-pill-value">
                  {formatCurrency(invoicesTotals.totalDue)}
                </span>
              </div>
            </div>
          </div>

          {/* Invoices Scrollable Ledger Table */}
          <div className="outstanding-modal-scroll">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th style={{ minWidth: '155px' }}>Bill Number</th>
                  <th style={{ minWidth: '95px' }}>Bill Date</th>
                  <th style={{ minWidth: '95px' }}>Due Date</th>
                  <th style={{ minWidth: '85px', textAlign: 'center' }}>Sale Type</th>
                  <th style={{ minWidth: '110px', textAlign: 'right' }}>Bill Total</th>
                  <th style={{ minWidth: '110px', textAlign: 'right' }}>Paid</th>
                  <th style={{ minWidth: '120px', textAlign: 'right' }}>Balance Due</th>
                  <th style={{ minWidth: '70px', textAlign: 'center' }}>Aging</th>
                  <th style={{ minWidth: '95px', textAlign: 'center' }}>Status</th>
                  <th style={{ minWidth: '105px', textAlign: 'center' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {isLoadingInvoices ? (
                  <tr>
                    <td colSpan={10} style={{ textAlign: 'center', padding: '36px', color: '#64748b' }}>
                      Loading invoices...
                    </td>
                  </tr>
                ) : invoices.length === 0 ? (
                  <tr>
                    <td colSpan={10} style={{ textAlign: 'center', padding: '36px', color: '#16a34a', fontWeight: 600 }}>
                      <CheckCircle size={28} style={{ margin: '0 auto 8px', color: '#16a34a' }} />
                      <div>All invoices for this customer have been fully settled!</div>
                    </td>
                  </tr>
                ) : (
                  invoices.map((inv) => (
                    <React.Fragment key={inv.id}>
                      <tr>
                        <td>
                          <span className="bill-badge">
                            <FileText size={14} style={{ color: '#64748b' }} />
                            {inv.billNumber}
                          </span>
                        </td>
                        <td style={{ color: '#475569' }}>
                          {new Date(inv.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                        </td>
                        <td style={{ color: inv.dueDate && new Date(inv.dueDate) < new Date() ? '#dc2626' : '#475569', fontWeight: inv.dueDate && new Date(inv.dueDate) < new Date() ? 600 : 400 }}>
                          {inv.dueDate ? new Date(inv.dueDate).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—'}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <Badge variant="neutral" size="sm">{inv.saleType}</Badge>
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 500, fontVariantNumeric: 'tabular-nums', color: '#334155' }}>
                          {formatCurrency(inv.finalTotalAmount)}
                        </td>
                        <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          <div style={{ color: '#16a34a', fontWeight: 600 }}>{formatCurrency(inv.paidAmount)}</div>
                          {inv.payments && inv.payments.length > 0 && (
                            <button
                              type="button"
                              className={`btn-history-pill ${expandedInvoiceIds.has(inv.id) ? 'active' : ''}`}
                              onClick={() => toggleExpandPaymentHistory(inv.id)}
                              title="Click to view partial payment collection history"
                            >
                              <History size={11} />
                              <span>{inv.payments.length} paid</span>
                              {expandedInvoiceIds.has(inv.id) ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                            </button>
                          )}
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 700, color: '#dc2626', fontSize: '14px', fontVariantNumeric: 'tabular-nums' }}>
                          {formatCurrency(inv.remainingBalance)}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <span className={`aging-badge ${inv.agingDays > 60 ? 'danger' : inv.agingDays > 30 ? 'warning' : 'current'}`}>
                            {inv.agingDays}d
                          </span>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <Badge variant={inv.paymentStatus === 'PARTIAL' ? 'warning' : 'danger'} size="sm">
                            {inv.paymentStatus}
                          </Badge>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            className="btn-collect-action"
                            onClick={() => handleOpenCollectModal(inv)}
                          >
                            <CreditCard size={13} />
                            <span>Collect</span>
                          </button>
                        </td>
                      </tr>

                      {/* Expandable Payment History Subrow */}
                      {expandedInvoiceIds.has(inv.id) && inv.payments && inv.payments.length > 0 && (
                        <tr className="payment-history-subrow">
                          <td colSpan={10} style={{ padding: '0', background: '#f8fafc' }}>
                            <div className="payment-history-panel">
                              <div className="payment-history-header">
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <Receipt size={15} style={{ color: '#2563eb' }} />
                                  <strong style={{ color: '#0f172a' }}>Payment Collections History for Bill #{inv.billNumber}</strong>
                                  <span style={{ fontSize: '12px', color: '#64748b' }}>
                                    ({inv.payments.length} installment{inv.payments.length > 1 ? 's' : ''} recorded)
                                  </span>
                                </div>
                                <div style={{ fontSize: '12px' }}>
                                  <span style={{ color: '#64748b' }}>Total Paid: </span>
                                  <strong style={{ color: '#16a34a' }}>{formatCurrency(inv.paidAmount)}</strong>
                                  <span style={{ margin: '0 8px', color: '#cbd5e1' }}>•</span>
                                  <span style={{ color: '#64748b' }}>Balance Left: </span>
                                  <strong style={{ color: '#dc2626' }}>{formatCurrency(inv.remainingBalance)}</strong>
                                </div>
                              </div>

                              <table className="payment-history-subtable">
                                <thead>
                                  <tr>
                                    <th style={{ width: '40px' }}>#</th>
                                    <th style={{ width: '180px' }}>Receipt Number</th>
                                    <th style={{ width: '160px' }}>Date & Time</th>
                                    <th style={{ width: '90px', textAlign: 'center' }}>Mode</th>
                                    <th>Reference / Notes</th>
                                    <th style={{ width: '140px', textAlign: 'right' }}>Amount Paid</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {inv.payments.map((pm: any, pIdx: number) => (
                                    <tr key={pm.id || pIdx}>
                                      <td style={{ color: '#94a3b8', fontSize: '11px' }}>{pIdx + 1}</td>
                                      <td>
                                        <span className="receipt-pill">
                                          {pm.receiptNumber || 'INITIAL-BILL'}
                                        </span>
                                      </td>
                                      <td style={{ color: '#475569' }}>
                                        {formatDateTime(pm.createdAt)}
                                      </td>
                                      <td style={{ textAlign: 'center' }}>
                                        <Badge variant="neutral" size="sm">
                                          {pm.paymentMode}
                                        </Badge>
                                      </td>
                                      <td style={{ color: '#64748b', fontSize: '12px' }}>
                                        {pm.transactionReference && (
                                          <span>Ref: <strong>{pm.transactionReference}</strong> </span>
                                        )}
                                        {pm.notes && <span>• {pm.notes}</span>}
                                        {!pm.transactionReference && !pm.notes && '—'}
                                      </td>
                                      <td style={{ textAlign: 'right', fontWeight: 700, color: '#16a34a', fontVariantNumeric: 'tabular-nums' }}>
                                        +{formatCurrency(pm.amount)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))
                )}
              </tbody>
              {invoices.length > 0 && (
                <tfoot>
                  <tr>
                    <td colSpan={4}>
                      Total ({invoices.length} Bills)
                    </td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrency(invoicesTotals.totalBilled)}
                    </td>
                    <td style={{ textAlign: 'right', color: '#16a34a', fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrency(invoicesTotals.totalPaid)}
                    </td>
                    <td style={{ textAlign: 'right', color: '#dc2626', fontSize: '14px', fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrency(invoicesTotals.totalDue)}
                    </td>
                    <td colSpan={3}></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </Modal>
      )}

      {/* Collect Payment Modal */}
      {isCollectModalOpen && selectedInvoice && (
        <Modal
          isOpen={isCollectModalOpen}
          onClose={() => {
            if (!isSubmittingCollection) setIsCollectModalOpen(false);
          }}
          title={`Collect Payment — ${selectedInvoice.billNumber}`}
          size="md"
          footer={
            collectionResult ? (
              <Button variant="primary" onClick={() => setIsCollectModalOpen(false)}>
                Done
              </Button>
            ) : (
              <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
                <Button variant="secondary" onClick={() => setIsCollectModalOpen(false)} disabled={isSubmittingCollection}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  onClick={handleSubmitCollection}
                  isLoading={isSubmittingCollection}
                  leftIcon={<CheckCircle size={16} />}
                >
                  Confirm & Record Collection
                </Button>
              </div>
            )
          }
        >
          {collectionResult ? (
            <div style={{ textAlign: 'center', padding: '16px 0' }}>
              <CheckCircle size={48} color="#16a34a" style={{ margin: '0 auto 12px' }} />
              <h3 style={{ fontSize: '18px', fontWeight: 700, color: '#111827', margin: '0 0 6px' }}>
                Collection Successfully Recorded!
              </h3>
              <p style={{ color: '#4b5563', fontSize: '14px', margin: '0 0 16px' }}>
                Payment receipt has been issued and linked to invoice {selectedInvoice.billNumber}.
              </p>

              <div style={{ backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '12px 16px', textAlign: 'left', maxWidth: '360px', margin: '0 auto' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                  <span style={{ color: '#4b5563', fontSize: '13px' }}>Receipt Number:</span>
                  <strong style={{ color: '#15803d' }}>{collectionResult.receiptNumber}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                  <span style={{ color: '#4b5563', fontSize: '13px' }}>Amount Collected:</span>
                  <strong>{formatCurrency(Number(collectionResult.payment?.amount || collectAmount))}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                  <span style={{ color: '#4b5563', fontSize: '13px' }}>Payment Mode:</span>
                  <span>{collectionResult.payment?.paymentMode}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid #bbf7d0', paddingTop: '6px' }}>
                  <span style={{ color: '#4b5563', fontSize: '13px' }}>New Remaining Balance:</span>
                  <strong style={{ color: collectionResult.sale?.remainingBalance > 0 ? '#dc2626' : '#15803d' }}>
                    {formatCurrency(collectionResult.sale?.remainingBalance ?? 0)}
                  </strong>
                </div>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ backgroundColor: '#f9fafb', padding: '12px 16px', borderRadius: '8px', border: '1px solid #e5e7eb' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                  <span style={{ color: '#6b7280', fontSize: '13px' }}>Invoice Total:</span>
                  <span>{formatCurrency(selectedInvoice.finalTotalAmount)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                  <span style={{ color: '#6b7280', fontSize: '13px' }}>Previously Paid:</span>
                  <span style={{ color: '#16a34a' }}>{formatCurrency(selectedInvoice.paidAmount)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid #e5e7eb', paddingTop: '6px' }}>
                  <span style={{ fontWeight: 600, color: '#111827' }}>Current Remaining Balance:</span>
                  <strong style={{ color: '#dc2626', fontSize: '15px' }}>{formatCurrency(selectedInvoice.remainingBalance)}</strong>
                </div>

                {selectedInvoice.payments && selectedInvoice.payments.length > 0 && (
                  <div style={{ marginTop: '10px', paddingTop: '8px', borderTop: '1px dashed #cbd5e1' }}>
                    <div style={{ fontSize: '11px', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <History size={12} />
                      <span>Previous Payments History ({selectedInvoice.payments.length})</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '120px', overflowY: 'auto' }}>
                      {selectedInvoice.payments.map((pm: any, pIdx: number) => (
                        <div key={pm.id || pIdx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#fff', border: '1px solid #e2e8f0', padding: '5px 8px', borderRadius: '4px', fontSize: '11px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span style={{ fontWeight: 600, color: '#1e293b' }}>{pm.receiptNumber || `Payment #${pIdx + 1}`}</span>
                            <Badge variant="neutral" size="sm">{pm.paymentMode}</Badge>
                            <span style={{ color: '#94a3b8' }}>• {new Date(pm.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit' })}</span>
                          </div>
                          <strong style={{ color: '#16a34a', fontVariantNumeric: 'tabular-nums' }}>+{formatCurrency(pm.amount)}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>
                  Collection Amount (₹) *
                </label>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <Input
                    type="number"
                    step="0.01"
                    min="0.01"
                    max={selectedInvoice.remainingBalance}
                    value={collectAmount}
                    onChange={(e) => setCollectAmount(e.target.value)}
                    placeholder="Enter amount"
                  />
                  <Button
                    variant="secondary"
                    onClick={() => setCollectAmount(selectedInvoice.remainingBalance.toFixed(2))}
                  >
                    Full Balance
                  </Button>
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>
                  Payment Mode *
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
                  <button
                    type="button"
                    onClick={() => setCollectPaymentMode('CASH')}
                    className={`collection-mode-btn ${collectPaymentMode === 'CASH' ? 'active' : ''}`}
                  >
                    <Banknote size={18} />
                    <span>Cash</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCollectPaymentMode('UPI')}
                    className={`collection-mode-btn ${collectPaymentMode === 'UPI' ? 'active' : ''}`}
                  >
                    <QrCode size={18} />
                    <span>UPI / QR</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCollectPaymentMode('CARD')}
                    className={`collection-mode-btn ${collectPaymentMode === 'CARD' ? 'active' : ''}`}
                  >
                    <CreditCard size={18} />
                    <span>Card / POS</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCollectPaymentMode('OTHER')}
                    className={`collection-mode-btn ${collectPaymentMode === 'OTHER' ? 'active' : ''}`}
                  >
                    <Layers size={18} />
                    <span>Other</span>
                  </button>
                </div>
              </div>

              {collectPaymentMode !== 'CASH' && (
                <Input
                  label="Transaction Reference / UTR (Optional)"
                  placeholder="e.g. UPI Ref / Bank Auth Code"
                  value={collectTransactionRef}
                  onChange={(e) => setCollectTransactionRef(e.target.value)}
                />
              )}

              <Input
                label="Notes (Optional)"
                placeholder="e.g. Received via cheque or counter settlement"
                value={collectNotes}
                onChange={(e) => setCollectNotes(e.target.value)}
              />
            </div>
          )}
        </Modal>
      )}
    </div>
  );
};
