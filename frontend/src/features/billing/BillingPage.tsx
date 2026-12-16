import React, { useState, useEffect, useRef } from 'react';
import { useBillingCart } from './hooks/useBillingCart';
import { BillingHeader } from './components/BillingHeader';
import { ProductCatalogPane, ProductCatalogPaneRef } from './components/ProductCatalogPane';
import { CartSummaryPane } from './components/CartSummaryPane';
import { CustomerSelectModal } from './components/CustomerSelectModal';
import { BillSuccessModal } from './components/BillSuccessModal';
import { BillConfirmationModal } from './components/BillConfirmationModal';
import { PrintReceiptModal } from './components/PrintReceiptModal';
import { BillDetailsDrawer } from './components/BillDetailsDrawer';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog/ConfirmationDialog';
import { Button } from '../../components/ui/Button/Button';
import { useToast } from '../../hooks/useToast';
import { SaleRecord, BillingApi, CreateSalePayload } from './billing.api';
import { storageService } from '../../services/storage/storage.service';
import { formatCurrency } from '../../utils/formatters';
import './billing.css';

export const PENDING_SUBMISSION_STORAGE_KEY = 'vgu_pending_bill_submission';

export interface PendingBillSubmission {
  idempotencyKey: string;
  payload: CreateSalePayload;
  summary: {
    itemsCount: number;
    grandTotal: number;
    subtotal: number;
    customerName: string;
    createdAt: number;
  };
}

export const BillingPage: React.FC = () => {
  const { addToast } = useToast();
  const catalogRef = useRef<ProductCatalogPaneRef>(null);

  const cart = useBillingCart();

  // Modals & Drawers state
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState<boolean>(false);
  const [isShortcutsModalOpen, setIsShortcutsModalOpen] = useState<boolean>(false);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState<boolean>(false);
  const [isSuccessModalOpen, setIsSuccessModalOpen] = useState<boolean>(false);
  const [completedSale, setCompletedSale] = useState<SaleRecord | null>(null);

  const [isPrintModalOpen, setIsPrintModalOpen] = useState<boolean>(false);
  const [printSaleId, setPrintSaleId] = useState<string | null>(null);

  const [isDetailsDrawerOpen, setIsDetailsDrawerOpen] = useState<boolean>(false);
  const [detailsSale, setDetailsSale] = useState<SaleRecord | null>(null);

  const [isClearCartConfirmOpen, setIsClearCartConfirmOpen] = useState<boolean>(false);

  // Mobile cart drawer toggle
  const [isMobileCartOpen, setIsMobileCartOpen] = useState<boolean>(false);

  // Synchronous submission lock to prevent duplicate clicks/taps/keypresses
  const isSubmittingRef = useRef<boolean>(false);
  const activeIdempotencyKeyRef = useRef<string | null>(null);

  // Pending submission state (recovers across browser refresh / crash)
  const [pendingSubmission, setPendingSubmission] = useState<PendingBillSubmission | null>(() => {
    return storageService.getItem<PendingBillSubmission>(PENDING_SUBMISSION_STORAGE_KEY);
  });
  const [isRecoveringPending, setIsRecoveringPending] = useState<boolean>(false);
  const [verifiedServerNotFound, setVerifiedServerNotFound] = useState<boolean>(false);
  const [isDiscardPendingConfirmOpen, setIsDiscardPendingConfirmOpen] = useState<boolean>(false);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl/Cmd + K -> Focus Product Search
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        catalogRef.current?.focusSearch();
        return;
      }

      // Ctrl/Cmd + Enter -> Open Confirmation Dialog (or Confirm if already open)
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (isConfirmModalOpen) {
          handleConfirmAndGenerateBill();
        } else if (cart.items.length > 0 && !cart.isSubmitting && !isSubmittingRef.current) {
          handleOpenConfirmModal();
        }
        return;
      }

      // F2 -> New Bill
      if (e.key === 'F2') {
        e.preventDefault();
        handleNewBill();
        return;
      }

      // Esc -> Close Modals or Drawer
      if (e.key === 'Escape') {
        if (isSuccessModalOpen) {
          handleNewBill();
        } else if (isConfirmModalOpen) {
          handleCloseConfirmModal();
        } else if (isCustomerModalOpen) {
          setIsCustomerModalOpen(false);
        } else if (isShortcutsModalOpen) {
          setIsShortcutsModalOpen(false);
        } else if (isPrintModalOpen) {
          setIsPrintModalOpen(false);
        } else if (isDetailsDrawerOpen) {
          setIsDetailsDrawerOpen(false);
        } else if (isMobileCartOpen) {
          setIsMobileCartOpen(false);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    cart.items.length,
    cart.isSubmitting,
    isConfirmModalOpen,
    isSuccessModalOpen,
    isCustomerModalOpen,
    isShortcutsModalOpen,
    isPrintModalOpen,
    isDetailsDrawerOpen,
    isMobileCartOpen,
  ]);

  // Open Bill Confirmation Modal
  const handleOpenConfirmModal = () => {
    // 1. Guard against double triggering
    if (isSubmittingRef.current || cart.isSubmitting) {
      return;
    }

    // 2. Guard against submitting a new bill when an unresolved previous bill exists
    if (pendingSubmission) {
      addToast({
        title: 'Unresolved Bill Pending',
        message: 'Please verify or discard the pending bill submission banner above before creating a new bill.',
        variant: 'warning',
      });
      return;
    }

    // 3. Validate Cart is not empty
    if (cart.items.length === 0) {
      addToast({
        title: 'Cart is Empty',
        message: 'Cart is empty. Please select products before completing the bill.',
        variant: 'warning',
      });
      return;
    }

    // 4. Validate Registered Customer for Credit / Partial Sales
    const WALK_IN_CUSTOMER_ID = '00000000-0000-0000-0000-000000000099';
    const isCreditSale = cart.paymentOption === 'CREDIT';
    const isPartialSale = cart.paymentOption === 'PARTIAL';
    const isCreditOrPartial = isCreditSale || isPartialSale;

    if (isCreditOrPartial) {
      if (!cart.customer || !cart.customer.id || cart.customer.id === WALK_IN_CUSTOMER_ID) {
        addToast({
          title: 'Registered Customer Required',
          message: 'Credit sales (Pay Later) and partial payments require a registered customer. Walk-in customer cannot have an outstanding balance.',
          variant: 'warning',
        });
        return;
      }
    }

    if (cart.paymentOption === 'FULL' && cart.paidAmount > 0 && cart.paidAmount < cart.grandTotal) {
      addToast({
        title: 'Insufficient Tender Amount',
        message: `Paid amount (${formatCurrency(cart.paidAmount)}) cannot be less than bill total (${formatCurrency(cart.grandTotal)}) for Full Paid. Enter the full amount or select Partial Pay.`,
        variant: 'warning',
      });
      return;
    }

    // 5. Upfront payment validation based on actual upfront amount
    if (cart.paymentOption === 'PARTIAL') {
      if (cart.paidAmount <= 0 || isNaN(cart.paidAmount)) {
        addToast({
          title: 'Upfront Amount Required',
          message: 'Please enter a valid upfront payment amount greater than ₹0 for partial pay.',
          variant: 'warning',
        });
        return;
      }
      if (cart.paidAmount >= cart.grandTotal) {
        addToast({
          title: 'Use Full Paid',
          message: `Upfront payment of ${formatCurrency(cart.paidAmount)} equals or exceeds bill total ${formatCurrency(cart.grandTotal)}. Please select Full Paid option.`,
          variant: 'warning',
        });
        return;
      }
    }

    const actualUpfrontAmount = cart.paymentOption === 'CREDIT' ? 0 : (cart.paymentOption === 'PARTIAL' ? cart.paidAmount : (cart.paidAmount > 0 ? cart.paidAmount : cart.grandTotal));

    if (actualUpfrontAmount > 0 && !cart.paymentMode) {
      addToast({
        title: 'Payment Mode Required',
        message: 'Please select a payment mode (Cash, UPI, Card) for the upfront payment.',
        variant: 'warning',
      });
      return;
    }

    // 6. Missing price validation
    const unpricedItems = cart.items.filter((it) => it.unitRate <= 0 || it.hasPriceError);
    if (unpricedItems.length > 0) {
      const names = unpricedItems.map((i) => i.productName).join(', ');
      addToast({
        title: 'Unpriced Items',
        message: `Items without active price: ${names}. Please configure prices or remove items.`,
        variant: 'warning',
      });
      return;
    }

    // Initialize or preserve idempotency key
    if (!activeIdempotencyKeyRef.current) {
      activeIdempotencyKeyRef.current = crypto.randomUUID();
    }

    setIsConfirmModalOpen(true);
  };

  // Close Confirmation Modal (Cancel / Edit)
  const handleCloseConfirmModal = () => {
    if (isSubmittingRef.current || cart.isSubmitting) return;
    setIsConfirmModalOpen(false);
    activeIdempotencyKeyRef.current = null;
  };

  // Confirm and Generate Bill (Actual API creation)
  const handleConfirmAndGenerateBill = async () => {
    if (isSubmittingRef.current || cart.isSubmitting) {
      return;
    }

    const key = activeIdempotencyKeyRef.current || crypto.randomUUID();
    activeIdempotencyKeyRef.current = key;

    let effectiveTender = 0;
    let paymentEntries: Array<{ paymentMode: any; amount: number; transactionReference?: string | null }> = [];

    if (cart.paymentOption === 'CREDIT') {
      effectiveTender = 0;
      paymentEntries = [];
    } else if (cart.paymentOption === 'PARTIAL') {
      effectiveTender = cart.paidAmount;
      paymentEntries = [
        {
          paymentMode: cart.paymentMode!,
          amount: cart.paidAmount,
          transactionReference: cart.transactionRef.trim() || null,
        },
      ];
    } else {
      effectiveTender = cart.paidAmount > 0 ? cart.paidAmount : cart.grandTotal;
      paymentEntries = [
        {
          paymentMode: cart.paymentMode!,
          amount: cart.grandTotal,
          transactionReference: cart.transactionRef.trim() || null,
        },
      ];
    }

    const submissionPayload: CreateSalePayload = {
      customerId: cart.customer?.id || null,
      customerType: cart.customerType,
      saleType: cart.saleType,
      items: cart.items.map((i) => ({
        productId: i.productId,
        packConfigId: i.packConfigId || null,
        quantity: i.quantity,
        looseWeightInGrams: i.looseWeightInGrams || null,
      })),
      discountAmount: cart.discountAmount,
      payments: paymentEntries,
      paidAmount: effectiveTender,
      dueDate: (cart.paymentOption === 'CREDIT' || cart.paymentOption === 'PARTIAL') ? cart.dueDate : null,
      idempotencyKey: key,
    };

    const submissionRecord: PendingBillSubmission = {
      idempotencyKey: key,
      payload: submissionPayload,
      summary: {
        itemsCount: cart.items.length,
        grandTotal: cart.grandTotal,
        subtotal: cart.subtotal,
        customerName: cart.customer?.name || 'Walk-in Customer',
        createdAt: Date.now(),
      },
    };

    // Persist pending submission to survive page refresh or network crash
    storageService.setItem(PENDING_SUBMISSION_STORAGE_KEY, submissionRecord);
    setPendingSubmission(submissionRecord);

    isSubmittingRef.current = true;
    try {
      const sale = await cart.submitSale(key);
      storageService.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
      setPendingSubmission(null);
      activeIdempotencyKeyRef.current = null;
      setIsConfirmModalOpen(false);
      setCompletedSale(sale);
      setIsSuccessModalOpen(true);
      setIsMobileCartOpen(false);
      addToast({
        title: 'Bill Created Successfully',
        message: `Bill #${sale.billNumber} created for ${formatCurrency(sale.finalTotalAmount)}.`,
        variant: 'success',
      });
    } catch (err: any) {
      // If server returned 400 Bad Request (validation failure e.g. walk-in credit disallowed),
      // the transaction was rejected before reservation/creation. Discard the dead draft immediately
      // so the cashier terminal is not locked!
      if (err?.status === 400 || err?.statusCode === 400) {
        storageService.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
        setPendingSubmission(null);
        activeIdempotencyKeyRef.current = null;
      }
      addToast({
        title: 'Billing Error',
        message: err.message || 'Could not complete sale transaction.',
        variant: 'error',
      });
    } finally {
      isSubmittingRef.current = false;
    }
  };

  // Safe Server-Verified Resolution Workflow
  // 1. Verify status with server: query database for this idempotency key
  const handleVerifyPendingSubmission = async () => {
    if (!pendingSubmission) return;
    setIsRecoveringPending(true);
    try {
      const check = await BillingApi.checkIdempotency(pendingSubmission.idempotencyKey);
      if (check.inFlight) {
        // Case In-Flight: Request is currently processing on the server
        addToast({
          title: 'Bill In-Flight on Server',
          message: 'The server is currently processing this bill. Please wait a moment and verify again.',
          variant: 'warning',
        });
        return;
      }

      if (check.exists && check.sale) {
        // Case A: Invoice was already created and recorded on the server!
        storageService.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
        setPendingSubmission(null);
        setVerifiedServerNotFound(false);
        activeIdempotencyKeyRef.current = null;
        cart.clearCart();
        setCompletedSale(check.sale);
        setIsSuccessModalOpen(true);
        addToast({
          title: 'Invoice Found on Server',
          message: `Bill #${check.sale.billNumber} was already created on the server for ${formatCurrency(check.sale.finalTotalAmount)}. Loaded safely without double billing.`,
          variant: 'success',
        });
      } else {
        // Case B: Server verified that NO invoice was recorded for this key
        setVerifiedServerNotFound(true);
        addToast({
          title: 'Server Verified: No Invoice Found',
          message: 'The server confirmed no invoice was created for this key. You can now complete the bill or safely discard the unsent draft.',
          variant: 'info',
        });
      }
    } catch (err: any) {
      // Case C: Server unreachable / network offline
      addToast({
        title: 'Server Verification Failed',
        message: err.message || 'Could not verify status with server. The pending submission remains locked to protect inventory. Please check your network and retry verification.',
        variant: 'error',
      });
    } finally {
      setIsRecoveringPending(false);
    }
  };

  // 2. Complete verified unsent bill submission
  const handleCompleteVerifiedSubmission = async () => {
    if (!pendingSubmission) return;
    setIsRecoveringPending(true);
    try {
      const sale = await BillingApi.createSale(pendingSubmission.payload);
      storageService.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
      setPendingSubmission(null);
      setVerifiedServerNotFound(false);
      activeIdempotencyKeyRef.current = null;
      cart.clearCart();
      setCompletedSale(sale);
      setIsSuccessModalOpen(true);
      addToast({
        title: 'Bill Created Successfully',
        message: `Bill #${sale.billNumber} created for ${formatCurrency(sale.finalTotalAmount)}.`,
        variant: 'success',
      });
    } catch (err: any) {
      if (err?.status === 400 || err?.statusCode === 400) {
        storageService.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
        setPendingSubmission(null);
        setVerifiedServerNotFound(false);
        activeIdempotencyKeyRef.current = null;
      }
      addToast({
        title: 'Submission Failed',
        message: err.message || 'Could not complete sale transaction.',
        variant: 'error',
      });
    } finally {
      setIsRecoveringPending(false);
    }
  };

  // 3. Server-side race-safe discard: locks the reservation and blocks delayed in-flight commits
  const handleDiscardVerifiedDraft = async () => {
    if (!pendingSubmission) return;
    if (!verifiedServerNotFound) {
      addToast({
        title: 'Verification Required',
        message: 'Cannot discard: You must verify with the server first to ensure no invoice was created.',
        variant: 'warning',
      });
      return;
    }

    setIsRecoveringPending(true);
    try {
      const discardRes = await BillingApi.discardIdempotency(pendingSubmission.idempotencyKey);
      if (!discardRes.success && discardRes.code === 'ALREADY_COMMITTED' && discardRes.sale) {
        // Discovered late commit during race!
        addToast({
          title: 'Invoice Discovered on Server',
          message: `Bill #${discardRes.sale.billNumber} was committed on the server. Loaded safely without duplicate billing.`,
          variant: 'info',
        });
        storageService.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
        setPendingSubmission(null);
        setVerifiedServerNotFound(false);
        activeIdempotencyKeyRef.current = null;
        setIsDiscardPendingConfirmOpen(false);
        cart.clearCart();
        setCompletedSale(discardRes.sale);
        setIsSuccessModalOpen(true);
        return;
      }

      // Successfully discarded and pre-reserved against delayed commits
      storageService.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
      setPendingSubmission(null);
      setVerifiedServerNotFound(false);
      activeIdempotencyKeyRef.current = null;
      setIsDiscardPendingConfirmOpen(false);
      addToast({
        title: 'Unsent Draft Discarded',
        message: 'Server reservation locked and discarded. Billing terminal is now unlocked.',
        variant: 'info',
      });
    } catch (err: any) {
      addToast({
        title: 'Server Discard Failed',
        message: err.message || 'Could not communicate discard with server. Pending submission remains locked.',
        variant: 'error',
      });
    } finally {
      setIsRecoveringPending(false);
    }
  };

  // Start New Bill
  const handleNewBill = () => {
    activeIdempotencyKeyRef.current = null;
    cart.clearCart();
    setIsConfirmModalOpen(false);
    setIsSuccessModalOpen(false);
    setCompletedSale(null);
    catalogRef.current?.clearSearch();
    catalogRef.current?.focusSearch();
  };

  // Trigger Print Receipt
  const handleOpenPrint = (sale: SaleRecord) => {
    setPrintSaleId(sale.id);
    setIsPrintModalOpen(true);
  };

  // View Bill Details
  const handleOpenDetails = (sale: SaleRecord) => {
    setDetailsSale(sale);
    setIsDetailsDrawerOpen(true);
  };

  return (
    <div className="pos-terminal-layout">
      {/* 1. TOP HEADER */}
      <BillingHeader
        itemCount={cart.itemCount}
        customer={cart.customer}
        customerType={cart.customerType}
        saleType={cart.saleType}
        onSaleTypeChange={cart.setSaleType}
        onOpenShortcuts={() => setIsShortcutsModalOpen(true)}
        onOpenCustomerModal={() => setIsCustomerModalOpen(true)}
      />

      {/* RECOVERY BANNER: Displayed if a previous bill submission was interrupted by refresh/network */}
      {pendingSubmission && (
        <div
          style={{
            background: verifiedServerNotFound ? '#eff6ff' : '#fffbeb',
            border: verifiedServerNotFound ? '1px solid #bfdbfe' : '1px solid #fde68a',
            borderRadius: '8px',
            padding: '12px 16px',
            margin: '12px 16px 0 16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '20px' }}>{verifiedServerNotFound ? 'ℹ️' : '⚠️'}</span>
            <div>
              <div
                style={{
                  fontWeight: 600,
                  color: verifiedServerNotFound ? '#1e40af' : '#92400e',
                }}
              >
                {verifiedServerNotFound
                  ? `Server Confirmed: No Invoice Created (${formatCurrency(pendingSubmission.summary.grandTotal)})`
                  : `Unresolved Bill Submission Detected (${formatCurrency(pendingSubmission.summary.grandTotal)})`}
              </div>
              <div
                style={{
                  fontSize: '13px',
                  color: verifiedServerNotFound ? '#1e3a8a' : '#b45309',
                }}
              >
                {verifiedServerNotFound
                  ? `Server verified no bill exists for this key (${pendingSubmission.summary.itemsCount} items). You may complete the bill now or discard the unsent draft.`
                  : `A bill with ${pendingSubmission.summary.itemsCount} items for ${pendingSubmission.summary.customerName} was in progress when the page was interrupted. Server verification is required before continuing.`}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
            {!verifiedServerNotFound ? (
              <Button
                variant="primary"
                size="sm"
                onClick={handleVerifyPendingSubmission}
                isLoading={isRecoveringPending}
              >
                Verify Status with Server
              </Button>
            ) : (
              <>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleCompleteVerifiedSubmission}
                  isLoading={isRecoveringPending}
                >
                  Complete Submission Now
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setIsDiscardPendingConfirmOpen(true)}
                  disabled={isRecoveringPending}
                >
                  Discard Unsent Draft
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {/* 2. TWO-PANE WORKSPACE */}
      <div className="pos-workspace-container">
        {/* LEFT: PRODUCT CATALOG */}
        <ProductCatalogPane
          ref={catalogRef}
          customerType={cart.customerType}
          saleType={cart.saleType}
          onAddToCart={(product, options) => {
            if (pendingSubmission) {
              addToast({
                title: 'Terminal Locked',
                message: 'Please verify the unresolved bill submission banner above before adding new products.',
                variant: 'warning',
              });
              return;
            }
            cart.addToCart(product, options);
          }}
        />

        {/* RIGHT: CART SUMMARY */}
        <div className={`pos-cart-pane ${isMobileCartOpen ? 'mobile-open' : ''}`}>
          {isMobileCartOpen && (
            <div className="pos-mobile-cart-header">
              <h3>Current Bill ({cart.itemCount} items)</h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setIsMobileCartOpen(false)}
              >
                Close ✕
              </button>
            </div>
          )}

          <CartSummaryPane
            items={cart.items}
            customer={cart.customer}
            customerType={cart.customerType}
            saleType={cart.saleType}
            subtotal={cart.subtotal}
            discountAmount={cart.discountAmount}
            grandTotal={cart.grandTotal}
            paidAmount={cart.paidAmount}
            changeAmount={cart.changeAmount}
            outstandingAmount={cart.outstandingAmount}
            paymentMode={cart.paymentMode}
            paymentOption={cart.paymentOption}
            dueDate={cart.dueDate}
            transactionRef={cart.transactionRef}
            isSubmitting={cart.isSubmitting}
            isResolvingPrices={cart.isResolvingPrices}
            onOpenCustomerModal={() => setIsCustomerModalOpen(true)}
            onClearCustomer={() => cart.setCustomer(null)}
            onUpdateQuantity={cart.updateItemQuantity}
            onSetQuantity={cart.setItemQuantity}
            onRemoveItem={cart.removeItem}
            onClearCart={() => {
              if (pendingSubmission) {
                addToast({
                  title: 'Terminal Locked',
                  message: 'Cannot clear cart while an unresolved bill submission is pending.',
                  variant: 'warning',
                });
                return;
              }
              setIsClearCartConfirmOpen(true);
            }}
            onSetDiscountAmount={cart.setDiscountAmount}
            onSetPaidAmount={cart.setPaidAmount}
            onSetPaymentMode={cart.setPaymentMode}
            onSetPaymentOption={cart.setPaymentOption}
            onSetDueDate={cart.setDueDate}
            onSetTransactionRef={cart.setTransactionRef}
            onSubmitSale={handleOpenConfirmModal}
          />
        </div>
      </div>

      {/* 3. MOBILE STICKY BOTTOM CART SUMMARY */}
      {cart.items.length > 0 && !isMobileCartOpen && (
        <div className="pos-mobile-cart-bar">
          <div className="pos-mobile-cart-info">
            <span className="pos-mobile-cart-badge">
              {cart.itemCount} {cart.itemCount === 1 ? 'item' : 'items'} in bill
            </span>
            <span className="pos-mobile-cart-total">{formatCurrency(cart.grandTotal)}</span>
          </div>

          <button
            type="button"
            className="pos-mobile-view-cart-btn"
            onClick={() => setIsMobileCartOpen(true)}
          >
            Review & Pay →
          </button>
        </div>
      )}

      {/* 4. MODALS & DRAWERS */}
      <CustomerSelectModal
        isOpen={isCustomerModalOpen}
        onClose={() => setIsCustomerModalOpen(false)}
        onSelectCustomer={cart.setCustomer}
        currentCustomer={cart.customer}
      />

      <KeyboardShortcutsModal
        isOpen={isShortcutsModalOpen}
        onClose={() => setIsShortcutsModalOpen(false)}
      />

      <BillConfirmationModal
        isOpen={isConfirmModalOpen}
        onClose={handleCloseConfirmModal}
        onConfirm={handleConfirmAndGenerateBill}
        isSubmitting={cart.isSubmitting}
        cartItems={cart.items}
        customer={cart.customer}
        customerType={cart.customerType}
        saleType={cart.saleType}
        subtotal={cart.subtotal}
        discountAmount={cart.discountAmount}
        grandTotal={cart.grandTotal}
        paidAmount={cart.paidAmount}
        changeAmount={cart.changeAmount}
        paymentMode={cart.paymentMode}
        paymentOption={cart.paymentOption}
        dueDate={cart.dueDate}
        outstandingAmount={cart.outstandingAmount}
        transactionRef={cart.transactionRef}
      />

      <BillSuccessModal
        isOpen={isSuccessModalOpen}
        sale={completedSale}
        onPrint={handleOpenPrint}
        onNewBill={handleNewBill}
        onViewDetails={handleOpenDetails}
      />

      <PrintReceiptModal
        isOpen={isPrintModalOpen}
        saleId={printSaleId}
        onClose={() => setIsPrintModalOpen(false)}
      />

      <BillDetailsDrawer
        isOpen={isDetailsDrawerOpen}
        sale={detailsSale}
        onClose={() => setIsDetailsDrawerOpen(false)}
        onReprint={handleOpenPrint}
      />

      <ConfirmationDialog
        isOpen={isClearCartConfirmOpen}
        onClose={() => setIsClearCartConfirmOpen(false)}
        onConfirm={() => {
          cart.clearCart();
          setIsClearCartConfirmOpen(false);
          addToast({ message: 'Cart cleared', variant: 'info' });
        }}
        title="Clear Current Cart?"
        message="Are you sure you want to remove all items from this bill?"
        confirmText="Clear Cart"
        variant="danger"
      />

      <ConfirmationDialog
        isOpen={isDiscardPendingConfirmOpen}
        onClose={() => setIsDiscardPendingConfirmOpen(false)}
        onConfirm={handleDiscardVerifiedDraft}
        title="Discard Verified Unsent Draft?"
        message="The server has verified that no invoice exists in the database for this submission. Are you sure you want to discard this unsent draft and unlock the terminal?"
        confirmText="Discard Draft"
        variant="danger"
      />
    </div>
  );
};
