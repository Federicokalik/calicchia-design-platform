/**
 * Fatture del cliente come le vede il portale (fase 8): le elettroniche
 * emesse (e_invoices, con il PDF di cortesia) e, come storico in sola lettura,
 * la vecchia tabella invoices. Stessa forma per il portale e per l'anteprima
 * del portale nell'admin.
 */

import { sql } from '../../db';

/** Stati di una fattura elettronica che il cliente vede. */
export const VISIBLE_EINVOICE_STATUSES = ['issued', 'sent', 'delivered', 'not_delivered', 'imported'] as const;

export type PortalInvoiceRow = Record<string, unknown> & { issue_date: string | null };

export function einvoiceToPortal(r: Record<string, any>): PortalInvoiceRow {
  const total = Number(r.total_cents) / 100;
  const paid = Math.min(Number(r.paid_cents ?? 0), Number(r.total_cents)) / 100;
  const isCredit = r.document_type === 'TD04';
  const status = isCredit ? 'credit_note' : paid >= total && total > 0 ? 'paid' : 'open';
  const lines = Array.isArray(r.line_items) ? r.line_items : [];
  return {
    id: r.id,
    source: 'einvoice',
    document_type: r.document_type,
    invoice_number: r.number,
    status,
    payment_status: isCredit ? null : status === 'paid' ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
    subtotal: Number(r.subtotal_cents) / 100,
    tax_amount: 0,
    tax_rate: 0,
    stamp_duty: Number(r.stamp_duty_cents ?? 0) / 100,
    total,
    amount_paid: isCredit ? 0 : paid,
    amount_due: isCredit ? 0 : Math.max(0, total - paid),
    currency: 'EUR',
    issue_date: r.issue_date,
    due_date: (r.payment_details?.due_date as string) ?? null,
    paid_at: status === 'paid' ? r.last_paid_on ?? null : null,
    line_items: lines.map((l: Record<string, any>) => ({
      description: l.description,
      quantity: Number(l.quantity ?? 1),
      unit_price: Number(l.unit_price_cents ?? 0) / 100,
      total: Number(l.amount_cents ?? Math.round(Number(l.quantity ?? 1) * Number(l.unit_price_cents ?? 0))) / 100,
    })),
    notes: r.notes ?? null,
    pdf_url: `/api/portal/invoices/${r.id}/pdf`,
    stripe_hosted_invoice_url: null,
    stripe_invoice_pdf: null,
  };
}

export async function customerEInvoices(customerId: string, id?: string): Promise<PortalInvoiceRow[]> {
  const rows = await sql`
    SELECT ei.id, ei.document_type, ei.number, ei.issue_date::text AS issue_date, ei.subtotal_cents,
           ei.stamp_duty_cents, ei.total_cents, ei.line_items, ei.notes, ei.payment_details,
           COALESCE(pay.paid_cents, 0) AS paid_cents, pay.last_paid_on
    FROM e_invoices ei
    LEFT JOIN LATERAL (
      SELECT SUM(eip.amount_cents)::bigint AS paid_cents, max(p.received_on)::text AS last_paid_on
      FROM e_invoice_payments eip JOIN payments p ON p.id = eip.payment_id AND p.voided_at IS NULL
      WHERE eip.invoice_id = ei.id
    ) pay ON true
    WHERE ei.customer_id = ${customerId}
      AND ei.status IN ${sql(VISIBLE_EINVOICE_STATUSES as unknown as string[])}
      ${id ? sql`AND ei.id = ${id}` : sql``}
    ORDER BY ei.issue_date DESC, ei.number DESC
  ` as Array<Record<string, any>>;
  return rows.map(einvoiceToPortal);
}

export async function customerLegacyInvoices(customerId: string, id?: string): Promise<PortalInvoiceRow[]> {
  const rows = await sql`
    SELECT id, invoice_number, status, subtotal, tax_rate, tax_amount, total,
           amount_paid, amount_due, currency,
           issue_date::text AS issue_date, due_date::text AS due_date, paid_at, payment_status, line_items, notes,
           stripe_hosted_invoice_url, stripe_invoice_pdf
    FROM invoices
    -- Le bozze (anche quelle generate da una proforma) e le fatture eliminate
    -- non sono documenti per il cliente.
    WHERE customer_id = ${customerId} AND status <> 'draft' AND deleted_at IS NULL
      ${id ? sql`AND id = ${id}` : sql``}
    ORDER BY issue_date DESC
  ` as Array<Record<string, any>>;
  return rows.map((r) => ({
    ...r,
    issue_date: (r.issue_date as string | null) ?? null,
    source: 'legacy',
    document_type: 'TD01',
    subtotal: Number(r.subtotal ?? 0),
    tax_amount: Number(r.tax_amount ?? 0),
    total: Number(r.total ?? 0),
    amount_paid: r.amount_paid == null ? null : Number(r.amount_paid),
    amount_due: r.amount_due == null ? null : Number(r.amount_due),
    pdf_url: r.stripe_invoice_pdf ?? null,
  }));
}

