/**
 * Pulizia delle fatture elettroniche nei test. Una fattura emessa non si
 * cancella (trigger e_invoices_immutable): qui il trigger si spegne solo
 * dentro la transazione della pulizia (DDL transazionale: un errore lo
 * riaccende col rollback). Le note di credito vanno prima delle fatture che
 * stornano (FK RESTRICT).
 */

import { sql } from '../../src/db';

export async function purgeEInvoices(filter: { customerIds?: string[]; paymentIds?: string[]; invoiceIds?: string[] }): Promise<number> {
  const customers = filter.customerIds ?? [];
  const payments = filter.paymentIds ?? [];
  const invoices = filter.invoiceIds ?? [];
  if (!customers.length && !payments.length && !invoices.length) return 0;
  let deleted = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await sql.begin(async (tx: any) => {
    const ids = (await tx`
      SELECT id FROM e_invoices
      WHERE customer_id = ANY(${customers}::uuid[])
         OR id = ANY(${invoices}::uuid[])
         OR id IN (SELECT invoice_id FROM e_invoice_payments WHERE payment_id = ANY(${payments}::uuid[]))
    `).map((r: { id: string }) => r.id);
    if (!ids.length) return;
    const all = (await tx`
      SELECT id FROM e_invoices WHERE id = ANY(${ids}::uuid[]) OR related_invoice_id = ANY(${ids}::uuid[])
    `).map((r: { id: string }) => r.id);
    await tx`ALTER TABLE e_invoices DISABLE TRIGGER e_invoices_immutable`;
    await tx`UPDATE proformas SET converted_einvoice_id = NULL WHERE converted_einvoice_id = ANY(${all}::uuid[])`;
    await tx`DELETE FROM e_invoices WHERE id = ANY(${all}::uuid[]) AND document_type = 'TD04'`;
    deleted = (await tx`DELETE FROM e_invoices WHERE id = ANY(${all}::uuid[]) RETURNING id`).length;
    await tx`ALTER TABLE e_invoices ENABLE TRIGGER e_invoices_immutable`;
  });
  return deleted;
}
