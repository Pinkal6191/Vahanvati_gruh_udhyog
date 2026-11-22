import React, { useState, useEffect } from 'react';
import { Printer, Calendar, User, XCircle, Receipt, Loader2, Package } from 'lucide-react';
import { Drawer } from '../../../components/ui/Drawer/Drawer';
import { Button } from '../../../components/ui/Button/Button';
import { Badge } from '../../../components/ui/Badge/Badge';
import { BillingApi, SaleRecord } from '../billing.api';
import { formatCurrency, formatDateTime } from '../../../utils/formatters';

export interface BillDetailsDrawerProps {
  isOpen: boolean;
  sale: SaleRecord | null;
  onClose: () => void;
  onReprint: (sale: SaleRecord) => void;
}

export const BillDetailsDrawer: React.FC<BillDetailsDrawerProps> = ({
  isOpen,
  sale,
  onClose,
  onReprint,
}) => {
  const [activeSale, setActiveSale] = useState<SaleRecord | null>(sale);
  const [isLoadingDetails, setIsLoadingDetails] = useState<boolean>(false);

  useEffect(() => {
    setActiveSale(sale);
    if (isOpen && sale?.id && (!sale.items || sale.items.length === 0)) {
      setIsLoadingDetails(true);
      BillingApi.getSaleById(sale.id)
        .then((full) => {
          if (full) setActiveSale(full);
        })
        .catch((err) => {
          console.error('Failed to load full sale details:', err);
        })
        .finally(() => {
          setIsLoadingDetails(false);
        });
    }
  }, [isOpen, sale]);

  if (!sale) return null;

  const current = activeSale || sale;
  const isCancelled = current.saleStatus === 'CANCELLED';
  const items = current.items || [];

  return (
    <Drawer
      isOpen={isOpen}
      onClose={onClose}
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <Receipt size={18} style={{ color: 'var(--color-primary-700)', flexShrink: 0 }} />
          <span style={{ fontSize: '15px', fontWeight: 600, color: 'var(--color-text-primary)' }}>
            Bill Details:{' '}
            <strong style={{ fontFamily: 'monospace', color: 'var(--color-primary-800)' }}>
              {current.billNumber}
            </strong>
          </span>
        </div>
      }
      size="lg"
      position="right"
      footer={
        <div className="pos-drawer-footer">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="primary"
            leftIcon={<Printer size={16} />}
            onClick={() => onReprint(current)}
          >
            Reprint Receipt
          </Button>
        </div>
      }
    >
      <div className="pos-bill-details-content">
        {/* Status Header */}
        <div className="pos-bill-status-banner">
          <div className="pos-status-left">
            <Badge variant={isCancelled ? 'danger' : 'success'} size="md">
              {current.saleStatus}
            </Badge>
            <Badge
              variant={
                current.paymentStatus === 'PAID'
                  ? 'success'
                  : current.paymentStatus === 'PARTIAL'
                  ? 'warning'
                  : 'danger'
              }
              size="md"
            >
              {current.paymentStatus === 'PAID'
                ? 'PAID'
                : current.paymentStatus === 'PARTIAL'
                ? 'PARTIALLY PAID'
                : 'UNPAID (PAY LATER)'}
            </Badge>
            <span className="pos-bill-date">
              <Calendar size={14} />
              {formatDateTime(current.createdAt)}
            </span>
          </div>
          <div className="pos-biller-meta">
            <User size={14} />
            <span>Billed by: {current.user?.fullName || current.user?.username || 'Staff'}</span>
          </div>
        </div>

        {/* Cancellation Notice & Refund Liability */}
        {isCancelled && (
          <div className="pos-cancellation-alert">
            <XCircle size={18} className="text-danger" />
            <div style={{ width: '100%' }}>
              <strong>Bill Cancelled on {formatDateTime(current.cancelledAt || '')}</strong>
              <p>Reason: {current.cancellationReason || 'No reason provided'}</p>
              {Number(current.paidAmount) > 0 && (
                <div style={{
                  marginTop: '8px',
                  padding: '8px 12px',
                  backgroundColor: '#fff',
                  borderRadius: '6px',
                  border: '1px solid #f87171',
                  color: '#991b1b',
                  fontSize: '12px'
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600, fontSize: '13px' }}>
                    <span>Refund Liability (Refund Due):</span>
                    <span>{formatCurrency(current.paidAmount)}</span>
                  </div>
                  <div style={{ marginTop: '4px', fontSize: '11px', color: '#7f1d1d' }}>
                    Status: <strong>UNRESOLVED LIABILITY</strong> — Customer paid {formatCurrency(current.paidAmount)} prior to cancellation. Refund disbursement not yet settled.
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Customer Information */}
        <div className="pos-drawer-section">
          <h4 className="pos-section-title">Customer Information</h4>
          <div className="pos-drawer-grid">
            <div>
              <span className="pos-meta-label">Customer Name</span>
              <p className="pos-meta-value">{current.customerNameSnapshot || 'Walk-in Customer'}</p>
            </div>
            <div>
              <span className="pos-meta-label">Mobile Number</span>
              <p className="pos-meta-value">{current.customerMobileSnapshot || '—'}</p>
            </div>
            <div>
              <span className="pos-meta-label">Customer Demographic</span>
              <p className="pos-meta-value">
                <Badge
                  variant={current.customerTypeSnapshot === 'NRI' ? 'warning' : 'brand'}
                  size="sm"
                >
                  {current.customerTypeSnapshot}
                </Badge>
              </p>
            </div>
            <div>
              <span className="pos-meta-label">Sale Type</span>
              <p className="pos-meta-value">
                <Badge
                  variant={
                    (current.saleTypeSnapshot || current.saleType) === 'WHOLESALE'
                      ? 'warning'
                      : (current.saleTypeSnapshot || current.saleType) === 'NRI'
                      ? 'neutral'
                      : 'brand'
                  }
                  size="sm"
                >
                  {current.saleTypeSnapshot || current.saleType || (current.customerTypeSnapshot === 'NRI' ? 'NRI' : 'RETAIL')}
                </Badge>
              </p>
            </div>
          </div>
        </div>

        {/* Line Items Table */}
        <div className="pos-drawer-section">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h4 className="pos-section-title">Purchased Items ({items.length})</h4>
            {isLoadingDetails && (
              <span style={{ fontSize: '11px', color: 'var(--color-gray-500)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <Loader2 size={12} className="animate-spin" />
                Loading line items...
              </span>
            )}
          </div>

          {items.length > 0 ? (
            <table className="pos-drawer-items-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Pack / Weight</th>
                  <th className="text-center">Qty</th>
                  <th className="text-right">Rate (Historical)</th>
                  <th className="text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <strong className="pos-drawer-item-name">{item.productNameSnapshot}</strong>
                    </td>
                    <td className="pos-drawer-item-pack">{item.weightOrPackSnapshot || 'Standard'}</td>
                    <td className="text-center">{item.quantity}</td>
                    <td className="text-right">₹{Number(item.unitRate).toFixed(2)}</td>
                    <td className="text-right">₹{Number(item.total).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : !isLoadingDetails ? (
            <div style={{
              padding: '16px',
              textAlign: 'center',
              backgroundColor: 'var(--color-gray-50)',
              borderRadius: 'var(--radius-md)',
              border: '1px dashed var(--color-gray-200)',
              color: 'var(--color-gray-500)',
              fontSize: '12px'
            }}>
              No line items recorded for this bill.
            </div>
          ) : null}
        </div>

        {/* Financial Breakdown */}
        <div className="pos-drawer-section">
          <h4 className="pos-section-title">Financial Summary</h4>
          <div className="pos-financials-card">
            <div className="pos-fin-row">
              <span>Subtotal:</span>
              <span>{formatCurrency(current.subtotalAmount)}</span>
            </div>
            {Number(current.discountAmount) > 0 && (
              <div className="pos-fin-row">
                <span>Discount:</span>
                <span>-{formatCurrency(current.discountAmount)}</span>
              </div>
            )}
            <div className="pos-fin-row grand-total">
              <strong>Grand Total:</strong>
              <strong className="pos-grand-text">{formatCurrency(current.finalTotalAmount)}</strong>
            </div>
            <div className="pos-fin-row">
              <span>Paid Amount:</span>
              <span style={{ fontWeight: 600 }}>{formatCurrency(current.paidAmount)}</span>
            </div>
            {isCancelled ? (
              <>
                <div className="pos-fin-row" style={{ color: '#059669', fontWeight: 600 }}>
                  <span>Outstanding Collectible:</span>
                  <span>₹0.00 (Cancelled)</span>
                </div>
                {Number(current.paidAmount) > 0 && (
                  <div className="pos-fin-row" style={{ color: '#dc2626', fontWeight: 700, backgroundColor: '#fef2f2', padding: '4px 8px', borderRadius: '4px' }}>
                    <span>Remaining Refund Due:</span>
                    <span>{formatCurrency(current.paidAmount)}</span>
                  </div>
                )}
              </>
            ) : (
              Number(current.finalTotalAmount) - Number(current.paidAmount) > 0 && (
                <div className="pos-fin-row" style={{ color: '#dc2626', fontWeight: 600 }}>
                  <span>Balance Due:</span>
                  <span>{formatCurrency(Number(current.finalTotalAmount) - Number(current.paidAmount))}</span>
                </div>
              )
            )}
            {current.dueDate && (
              <div className="pos-fin-row" style={{ color: '#b45309', fontSize: '12px' }}>
                <span>Payment Due Date:</span>
                <span>{current.dueDate}</span>
              </div>
            )}
            {Number(current.changeReturned) > 0 && (
              <div className="pos-fin-row">
                <span>Change Returned:</span>
                <span className="text-success">{formatCurrency(current.changeReturned)}</span>
              </div>
            )}
          </div>
        </div>

        {/* Payments History Table */}
        <div className="pos-drawer-section">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
            <h4 className="pos-section-title" style={{ margin: 0 }}>Payment History</h4>
            {current.payments && current.payments.length > 0 && (
              <span style={{ fontSize: '12px', fontWeight: 600, color: '#16a34a' }}>
                {current.payments.length} collection{current.payments.length > 1 ? 's' : ''} ({formatCurrency(current.paidAmount)})
              </span>
            )}
          </div>

          {current.payments && current.payments.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {current.payments.map((pm, idx) => (
                <div
                  key={pm.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '10px 12px',
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: '6px',
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span style={{ fontWeight: 600, fontSize: '13px', color: '#1e293b' }}>
                        {pm.receiptNumber || `Payment #${idx + 1}`}
                      </span>
                      <Badge variant="neutral" size="sm">{pm.paymentMode}</Badge>
                    </div>
                    <div style={{ fontSize: '11px', color: '#64748b', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      {pm.createdAt && <span>{formatDateTime(pm.createdAt)}</span>}
                      {pm.transactionReference && <span>Ref: <strong>{pm.transactionReference}</strong></span>}
                      {pm.notes && <span>• {pm.notes}</span>}
                    </div>
                  </div>
                  <strong style={{ color: '#16a34a', fontSize: '14px', fontVariantNumeric: 'tabular-nums' }}>
                    +{formatCurrency(pm.amount)}
                  </strong>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ padding: '12px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', fontSize: '13px', color: '#991b1b' }}>
              No payments collected yet (100% Credit / Pay Later). Outstanding Balance: {formatCurrency(Number(current.finalTotalAmount) - Number(current.paidAmount))}
            </div>
          )}
        </div>
      </div>
    </Drawer>
  );
};
