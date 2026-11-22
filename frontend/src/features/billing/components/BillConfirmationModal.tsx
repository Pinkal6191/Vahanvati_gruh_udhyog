import React from 'react';
import {
  FileText,
  User,
  ShoppingBag,
  CreditCard,
  Banknote,
  QrCode,
  Layers,
  Loader2,
  Check,
  X,
  Phone,
  Tag,
} from 'lucide-react';
import { Modal } from '../../../components/ui/Modal/Modal';
import { Button } from '../../../components/ui/Button/Button';
import { Badge } from '../../../components/ui/Badge/Badge';
import { CartItem } from '../hooks/useBillingCart';
import { Customer } from '../../customers/customers.api';
import { CustomerType } from '../../../types/common.types';
import { PaymentMode, SaleType } from '../billing.api';
import { formatCurrency } from '../../../utils/formatters';

export interface BillConfirmationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  isSubmitting: boolean;
  cartItems: CartItem[];
  customer: Customer | null;
  customerType: CustomerType;
  saleType: SaleType;
  subtotal: number;
  discountAmount: number;
  grandTotal: number;
  paidAmount: number;
  changeAmount: number;
  paymentMode: PaymentMode | null;
  paymentOption?: 'FULL' | 'PARTIAL' | 'CREDIT';
  dueDate?: string | null;
  outstandingAmount?: number;
  transactionRef?: string;
}

export const BillConfirmationModal: React.FC<BillConfirmationModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  isSubmitting,
  cartItems,
  customer,
  customerType,
  saleType,
  subtotal,
  discountAmount,
  grandTotal,
  paidAmount,
  changeAmount,
  paymentMode,
  paymentOption = 'FULL',
  dueDate,
  outstandingAmount = 0,
  transactionRef,
}) => {
  const getPaymentIcon = () => {
    switch (paymentMode) {
      case 'CASH':
        return <Banknote size={18} className="text-success" />;
      case 'UPI':
        return <QrCode size={18} className="text-primary" />;
      case 'CARD':
        return <CreditCard size={18} className="text-info" />;
      default:
        return <Layers size={18} className="text-secondary" />;
    }
  };

  const tender = paidAmount > 0 ? paidAmount : grandTotal;

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (!isSubmitting) onClose();
      }}
      title="Confirm Bill Generation"
      size="lg"
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
          <Button
            variant="outline"
            onClick={onClose}
            disabled={isSubmitting}
            leftIcon={<X size={16} />}
          >
            Cancel / Edit
          </Button>

          <Button
            variant="primary"
            onClick={onConfirm}
            isLoading={isSubmitting}
            disabled={isSubmitting || cartItems.length === 0}
            leftIcon={<Check size={16} />}
            autoFocus
          >
            Confirm & Create Bill ({formatCurrency(grandTotal)})
          </Button>
        </div>
      }
    >
      <div className="pos-confirm-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
        {/* 1. Customer & Sale Meta Banner */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '12px 16px',
            backgroundColor: 'var(--color-gray-50, #f9fafb)',
            borderRadius: '8px',
            border: '1px solid var(--color-gray-200, #e5e7eb)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '50%',
                backgroundColor: 'var(--color-primary-50, #eff6ff)',
                color: 'var(--color-primary-600, #2563eb)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <User size={20} />
            </div>
            <div>
              <div style={{ fontWeight: 600, fontSize: '15px', color: 'var(--color-gray-900, #111827)' }}>
                {customer?.name || 'Walk-in Customer'}
              </div>
              <div style={{ fontSize: '12px', color: 'var(--color-gray-500, #6b7280)', display: 'flex', gap: '8px' }}>
                {customer?.mobile && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                    <Phone size={12} /> {customer.mobile}
                  </span>
                )}
                {customer?.gstin && <span>GSTIN: {customer.gstin}</span>}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '6px' }}>
            <Badge variant={saleType === 'WHOLESALE' ? 'warning' : saleType === 'NRI' ? 'info' : 'brand'}>
              {saleType} BILL
            </Badge>
            <Badge variant="neutral">{customerType}</Badge>
          </div>
        </div>

        {/* 2. Items Preview Table */}
        <div style={{ maxHeight: '240px', overflowY: 'auto', border: '1px solid var(--color-gray-200, #e5e7eb)', borderRadius: '8px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
            <thead style={{ backgroundColor: 'var(--color-gray-100, #f3f4f6)', borderBottom: '1px solid var(--color-gray-200, #e5e7eb)' }}>
              <tr>
                <th style={{ padding: '8px 12px', width: '35px' }}>#</th>
                <th style={{ padding: '8px 12px' }}>Product</th>
                <th style={{ padding: '8px 12px', textAlign: 'right' }}>Rate</th>
                <th style={{ padding: '8px 12px', textAlign: 'center' }}>Qty / Wt</th>
                <th style={{ padding: '8px 12px', textAlign: 'right' }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {cartItems.map((item, idx) => (
                <tr
                  key={item.id}
                  style={{
                    borderBottom: idx < cartItems.length - 1 ? '1px solid var(--color-gray-100, #f3f4f6)' : 'none',
                  }}
                >
                  <td style={{ padding: '8px 12px', color: 'var(--color-gray-400, #9ca3af)' }}>{idx + 1}</td>
                  <td style={{ padding: '8px 12px' }}>
                    <div style={{ fontWeight: 500, color: 'var(--color-gray-900, #111827)' }}>{item.productName}</div>
                    <div style={{ fontSize: '11px', color: 'var(--color-gray-500, #6b7280)' }}>
                      {item.packName || (item.looseWeightInGrams ? `${item.looseWeightInGrams} gm` : item.unitName)}
                    </div>
                  </td>
                  <td style={{ padding: '8px 12px', textAlign: 'right', color: 'var(--color-gray-600, #4b5563)' }}>
                    {formatCurrency(item.unitRate)}
                  </td>
                  <td style={{ padding: '8px 12px', textAlign: 'center', fontWeight: 600 }}>
                    {item.quantity}
                  </td>
                  <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 600, color: 'var(--color-gray-900, #111827)' }}>
                    {formatCurrency(item.totalAmount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* 3. Financial & Payment Summary Cards */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
          {/* Left: Financial Breakdown */}
          <div
            style={{
              padding: '12px 16px',
              backgroundColor: 'var(--color-gray-50, #f9fafb)',
              borderRadius: '8px',
              border: '1px solid var(--color-gray-200, #e5e7eb)',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              fontSize: '13px',
            }}
          >
            <div style={{ fontWeight: 600, color: 'var(--color-gray-700, #374151)', marginBottom: '4px' }}>
              Financial Breakdown
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-gray-600, #4b5563)' }}>
              <span>Subtotal ({cartItems.length} items):</span>
              <span>{formatCurrency(subtotal)}</span>
            </div>
            {discountAmount > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-danger-600, #dc2626)' }}>
                <span>Discount:</span>
                <span>-{formatCurrency(discountAmount)}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-gray-500, #6b7280)', fontSize: '11px' }}>
              <span>Taxes (GST):</span>
              <span>Included</span>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                paddingTop: '6px',
                borderTop: '1px solid var(--color-gray-200, #e5e7eb)',
                fontWeight: 700,
                fontSize: '16px',
                color: 'var(--color-primary-700, #1d4ed8)',
              }}
            >
              <span>Grand Total:</span>
              <span>{formatCurrency(grandTotal)}</span>
            </div>
          </div>

          {/* Right: Payment Tender Details */}
          <div
            style={{
              padding: '12px 16px',
              backgroundColor: 'var(--color-gray-50, #f9fafb)',
              borderRadius: '8px',
              border: '1px solid var(--color-gray-200, #e5e7eb)',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              fontSize: '13px',
            }}
          >
            <div style={{ fontWeight: 600, color: 'var(--color-gray-700, #374151)', marginBottom: '4px' }}>
              Payment Details
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ color: 'var(--color-gray-600, #4b5563)' }}>Payment Term:</span>
              <Badge variant={paymentOption === 'CREDIT' ? 'danger' : paymentOption === 'PARTIAL' ? 'warning' : 'success'}>
                {paymentOption === 'CREDIT' ? '100% Credit (Pay Later)' : paymentOption === 'PARTIAL' ? 'Partial Payment' : 'Full Payment'}
              </Badge>
            </div>
            {paymentOption !== 'CREDIT' && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: 'var(--color-gray-600, #4b5563)' }}>Payment Mode:</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 600 }}>
                  {getPaymentIcon()} {paymentMode || 'NOT SELECTED'}
                </span>
              </div>
            )}
            {transactionRef && (
              <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-gray-500, #6b7280)', fontSize: '12px' }}>
                <span>Transaction Ref:</span>
                <span>{transactionRef}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-gray-600, #4b5563)' }}>
              <span>Upfront Received:</span>
              <span style={{ fontWeight: 600 }}>
                {paymentOption === 'CREDIT' ? '₹0.00' : formatCurrency(paymentOption === 'PARTIAL' ? paidAmount : tender)}
              </span>
            </div>
            {outstandingAmount > 0 ? (
              <>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    paddingTop: '6px',
                    borderTop: '1px solid var(--color-gray-200, #e5e7eb)',
                    fontWeight: 700,
                    color: '#dc2626',
                    fontSize: '14px',
                  }}
                >
                  <span>Outstanding Credit:</span>
                  <span>{formatCurrency(outstandingAmount)}</span>
                </div>
                {dueDate && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: '#6b7280', fontSize: '12px' }}>
                    <span>Payment Due Date:</span>
                    <span>{dueDate}</span>
                  </div>
                )}
              </>
            ) : (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  paddingTop: '6px',
                  borderTop: '1px solid var(--color-gray-200, #e5e7eb)',
                  fontWeight: 700,
                  color: changeAmount > 0 ? 'var(--color-success-700, #15803d)' : 'var(--color-gray-700, #374151)',
                }}
              >
                <span>{changeAmount > 0 ? 'Change to Return:' : 'Balance Due:'}</span>
                <span>{changeAmount > 0 ? formatCurrency(changeAmount) : '₹0.00'}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};
