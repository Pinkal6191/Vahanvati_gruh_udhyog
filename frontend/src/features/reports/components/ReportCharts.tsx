import React, { useState } from 'react';
import { formatCurrency } from '../../../utils/formatters';
import { ReportEmptyState } from './ReportEmptyState';
import { BarChart3, CreditCard } from 'lucide-react';
import './ReportCharts.css';

// 1. Time Series Bar Chart (Pure SVG/HTML)
export interface TimeSeriesBarItem {
  label: string; // e.g. "2026-09-01" or "Mon"
  value: number; // primary metric e.g. salesAmount
  secondaryValue?: number; // e.g. billsCount
  tooltip?: string;
}

export interface TimeSeriesBarChartProps {
  data: TimeSeriesBarItem[];
  title?: string;
  height?: number;
  formatVal?: (v: number) => string;
  emptyMessage?: string;
  emptyTitle?: string;
}

export const TimeSeriesBarChart: React.FC<TimeSeriesBarChartProps> = ({
  data,
  title,
  height = 200,
  formatVal = formatCurrency,
  emptyMessage = 'Revenue and transaction trends will appear once completed bills are recorded.',
  emptyTitle = 'No trend data yet',
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!data || data.length === 0) {
    return (
      <div className="report-chart-empty-wrapper">
        <ReportEmptyState
          icon={<BarChart3 size={20} />}
          title={emptyTitle}
          description={emptyMessage}
          minHeight={height}
        />
      </div>
    );
  }

  const maxValue = Math.max(...data.map((d) => d.value), 1);
  const barWidthPercent = Math.min(100 / (data.length * 1.5), 10);

  return (
    <div className="report-bar-chart-inner">
      {title && <h4 className="report-chart-title">{title}</h4>}

      <div className="report-bar-chart-body" style={{ height }}>
        {/* Y-axis guide lines */}
        <div className="report-chart-grid">
          <div className="report-chart-grid-line">
            <span>{formatVal(maxValue)}</span>
          </div>
          <div className="report-chart-grid-line">
            <span>{formatVal(maxValue / 2)}</span>
          </div>
          <div className="report-chart-grid-line">
            <span>0</span>
          </div>
        </div>

        {/* Bars Container */}
        <div className="report-bars-row">
          {data.map((item, idx) => {
            const barHeightPercent = Math.max((item.value / maxValue) * 100, 2);
            const isHovered = hoveredIdx === idx;

            return (
              <div
                key={idx}
                className="report-bar-column"
                style={{ width: `${barWidthPercent}%` }}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                {/* Tooltip */}
                {isHovered && (
                  <div className="report-bar-tooltip">
                    <strong>{item.label}</strong>
                    <div>{formatVal(item.value)}</div>
                    {item.secondaryValue !== undefined && (
                      <div className="report-bar-subtext">
                        {item.secondaryValue} bills
                      </div>
                    )}
                  </div>
                )}

                {/* The Bar */}
                <div className="report-bar-track">
                  <div
                    className={`report-bar-fill ${isHovered ? 'report-bar-hovered' : ''}`}
                    style={{ height: `${barHeightPercent}%` }}
                  />
                </div>

                {/* X-axis Label */}
                <span className="report-bar-label" title={item.label}>
                  {item.label.length > 10 ? item.label.slice(-5) : item.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

// 2. Multi-Segment Payment Breakdown Distribution Bar
export interface PaymentBreakdownBarProps {
  breakdown: Record<string, number>;
  grossBreakdown?: Record<string, number>;
  refundBreakdown?: {
    CASH?: number;
    UPI?: number;
    STORE_CREDIT?: number;
    totalCashUpiRefunds?: number;
    totalRefunds?: number;
  };
  title?: string;
  formatVal?: (v: number) => string;
}

const PAYMENT_COLORS: Record<string, { bg: string; text: string; label: string }> = {
  CASH: { bg: '#16803C', text: '#ffffff', label: 'Cash' },
  UPI: { bg: '#3F438F', text: '#ffffff', label: 'UPI' },
  CARD: { bg: '#C47A00', text: '#ffffff', label: 'Card' },
  OTHER: { bg: '#6B7280', text: '#ffffff', label: 'Other' },
  CREDIT_OUTSTANDING: { bg: '#dc2626', text: '#ffffff', label: 'Pay Later (Due)' },
  STORE_CREDIT: { bg: '#8A3038', text: '#ffffff', label: 'Store Credit' },
  CREDIT_NOTE: { bg: '#8A3038', text: '#ffffff', label: 'Credit Note' },
};

export const PaymentBreakdownBar: React.FC<PaymentBreakdownBarProps> = ({
  breakdown,
  grossBreakdown,
  refundBreakdown,
  title = 'Payment Mode Distribution',
  formatVal = formatCurrency,
}) => {
  const entries = Object.entries(breakdown || {}).filter(([mode, amount]) => {
    const grossAmt = grossBreakdown?.[mode] || 0;
    const refundAmt = mode === 'CASH' ? (refundBreakdown?.CASH || 0) : mode === 'UPI' ? (refundBreakdown?.UPI || 0) : 0;
    return amount !== 0 || grossAmt !== 0 || refundAmt > 0;
  });
  const positiveEntries = entries.filter(([_, amount]) => amount > 0);
  const positiveTotal = positiveEntries.reduce((acc, [_, amt]) => acc + amt, 0);
  const totalCashUpiRefunds = Number(refundBreakdown?.totalCashUpiRefunds || 0);
  const storeCreditRefunds = Number(refundBreakdown?.STORE_CREDIT || 0);

  if (entries.length === 0) {
    return (
      <div className="report-payment-card">
        {title && <h4 className="report-chart-title">{title}</h4>}
        <ReportEmptyState
          icon={<CreditCard size={20} />}
          title="No payment records yet"
          description="Tender breakdown will be charted after completed transactions are recorded."
          minHeight={150}
        />
      </div>
    );
  }

  return (
    <div className="report-payment-card">
      {title && <h4 className="report-chart-title">{title}</h4>}
      {totalCashUpiRefunds > 0 && (
        <div style={{ fontSize: '12px', color: '#64748b', marginTop: '-4px', marginBottom: '10px' }}>
          Net receipts after deducting <strong>{formatVal(totalCashUpiRefunds)}</strong> Cash/UPI return refunds
          {storeCreditRefunds > 0 ? ` (Store Credit ${formatVal(storeCreditRefunds)} excluded)` : ''}
        </div>
      )}

      {/* Segmented Bar (positive net slices only) */}
      {positiveTotal > 0 && (
        <div className="report-segmented-bar" role="progressbar" aria-valuenow={100}>
          {positiveEntries.map(([mode, amt]) => {
            const percent = ((amt / positiveTotal) * 100).toFixed(1);
            const config = PAYMENT_COLORS[mode] || {
              bg: '#6B7280',
              text: '#ffffff',
              label: mode,
            };

            return (
              <div
                key={mode}
                className="report-segment-slice"
                style={{
                  width: `${percent}%`,
                  backgroundColor: config.bg,
                }}
                title={`${config.label}: ${formatVal(amt)} (${percent}%)`}
              />
            );
          })}
        </div>
      )}

      {/* Legend & Amounts */}
      <div className="report-payment-legend">
        {entries.map(([mode, amt]) => {
          const percent = amt > 0 && positiveTotal > 0 ? ((amt / positiveTotal) * 100).toFixed(1) : '0.0';
          const refundAmt =
            mode === 'CASH'
              ? Number(refundBreakdown?.CASH || 0)
              : mode === 'UPI'
              ? Number(refundBreakdown?.UPI || 0)
              : 0;
          const grossAmt = grossBreakdown?.[mode] ?? amt + refundAmt;
          const config = PAYMENT_COLORS[mode] || {
            bg: '#6B7280',
            text: '#ffffff',
            label: mode,
          };

          return (
            <div key={mode} className="report-legend-item">
              <span className="report-legend-dot" style={{ backgroundColor: config.bg }} />
              <span className="report-legend-label">{config.label}</span>
              <span
                className="report-legend-val"
                style={amt < 0 ? { color: '#dc2626' } : undefined}
              >
                {formatVal(amt)}
              </span>
              {amt > 0 && positiveTotal > 0 && (
                <span className="report-legend-pct">({percent}%)</span>
              )}
              {refundAmt > 0 && (
                <span className="report-legend-pct" title={`Gross ${formatVal(grossAmt)} minus Refund ${formatVal(refundAmt)}`}>
                  [Gross {formatVal(grossAmt)} − Refund {formatVal(refundAmt)}]
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
