import { Request, Response, NextFunction } from 'express';
import { SalesService } from './sales.service.js';
import { generateWholesaleInvoicePdf } from './invoice.pdf.js';

export class SalesController {
  static async createSale(req: Request, res: Response, next: NextFunction) {
    try {
      const sale = await SalesService.createSale(
        (req as any).user!.id,
        (req as any).user!.role,
        req.body,
        req.ip
      );
      res.status(201).json({ success: true, data: sale });
    } catch (err) {
      next(err);
    }
  }

  static async cancelSale(req: Request, res: Response, next: NextFunction) {
    try {
      const cancelled = await SalesService.cancelSale(
        req.params.id,
        (req as any).user!.id,
        (req as any).user!.role,
        req.body,
        req.ip
      );
      res.status(200).json({ success: true, data: cancelled });
    } catch (err) {
      next(err);
    }
  }

  static async getSaleById(req: Request, res: Response, next: NextFunction) {
    try {
      const sale = await SalesService.getSaleById(req.params.id, (req as any).user);
      res.status(200).json({ success: true, data: sale });
    } catch (err) {
      next(err);
    }
  }

  static async getSaleByBillNumber(req: Request, res: Response, next: NextFunction) {
    try {
      const billNumber = req.params.billNumber;
      const sale = await SalesService.getSaleByBillNumber(billNumber, (req as any).user);
      res.status(200).json({ success: true, data: sale });
    } catch (err) {
      next(err);
    }
  }

  static async listSales(req: Request, res: Response, next: NextFunction) {
    try {
      const sales = await SalesService.listSales(req.query as any, (req as any).user);
      res.status(200).json({ success: true, data: sales });
    } catch (err) {
      next(err);
    }
  }

  static async getPrintPayload(req: Request, res: Response, next: NextFunction) {
    try {
      const payload = await SalesService.getPrintPayload(req.params.id, (req as any).user);
      res.status(200).json({ success: true, data: payload });
    } catch (err) {
      next(err);
    }
  }

  static async getSalePdf(req: Request, res: Response, next: NextFunction) {
    try {
      const payload = await SalesService.getPrintPayload(req.params.id, (req as any).user);
      const pdfBuffer = await generateWholesaleInvoicePdf(payload);
      const filename = `invoice-${payload.invoice.billNumber}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.status(200).send(pdfBuffer);
    } catch (err) {
      next(err);
    }
  }

  static async checkIdempotency(req: Request, res: Response, next: NextFunction) {
    try {
      const key = req.params.key;
      const result = await SalesService.getSaleByIdempotencyKey(key);
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async discardIdempotency(req: Request, res: Response, next: NextFunction) {
    try {
      const key = req.params.key;
      const result = await SalesService.discardIdempotencyKey(key, req.body?.payloadHash);
      if (!result.success && result.code === 'ALREADY_COMMITTED') {
        res.status(409).json({ success: false, data: result });
      } else {
        res.status(200).json({ success: true, data: result });
      }
    } catch (err) {
      next(err);
    }
  }

  static async collectPayment(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await SalesService.collectPayment(
        (req as any).user!.id,
        (req as any).user!.role,
        req.params.id,
        req.body
      );
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async getInvoicePayments(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await SalesService.getInvoicePayments(req.params.id);
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async getCustomerOutstanding(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await SalesService.getCustomerOutstanding(req.query as any);
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async getCustomerOutstandingInvoices(req: Request, res: Response, next: NextFunction) {
    try {
      const customerId = req.params.id || req.params.customerId;
      const result = await SalesService.getCustomerOutstandingInvoices(customerId);
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
}

