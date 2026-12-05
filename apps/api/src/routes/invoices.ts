import { Hono } from 'hono';
import { sql } from '../db';
import { customerEmbedJson } from '../lib/customers/embed';

/**
 * Fatture di prima (tabella invoices): storico in sola lettura dalla fase 8.
 *
 * Le fatture vere sono le elettroniche (/api/einvoices, fase 4): si emettono
 * da lì, dagli incassi o dalle proforma. Creazione, modifica, cambio di stato,
 * eliminazione e l'XML FatturaPA generato a mano da queste righe (senza
 * numerazione né trasmissione) rispondono 410.
 */
export const invoices = new Hono();

invoices.get('/', async (c) => {
  const status = c.req.query('status');
  const customerId = c.req.query('customer_id');
  const search = c.req.query('search');

  const statusFilter = status && status !== 'all' ? sql`AND i.status = ${status}` : sql``;
  const customerFilter = customerId ? sql`AND i.customer_id = ${customerId}` : sql``;
  const searchFilter = search
    ? sql`AND (i.invoice_number ILIKE ${'%' + search + '%'} OR i.notes ILIKE ${'%' + search + '%'})`
    : sql``;

  const rows = await sql`
    SELECT i.*,
      jsonb_build_object('id', c.id, 'company_name', c.company_name, 'contact_name', c.contact_name, 'email', c.email) AS customers
    FROM invoices i
    LEFT JOIN customers c ON c.id = i.customer_id
    WHERE 1=1 ${statusFilter} ${customerFilter} ${searchFilter}
    ORDER BY i.issue_date DESC
  `;

  const now = new Date();
  const stats = {
    total: rows.length,
    draft: rows.filter((i) => i.status === 'draft').length,
    open: rows.filter((i) => i.status === 'open').length,
    sent: rows.filter((i) => i.status === 'open' && i.sent_at).length,
    paid: rows.filter((i) => i.status === 'paid').length,
    overdue: rows.filter((i) => i.status === 'open' && i.due_date && new Date(i.due_date as string) < now).length,
    // numeric arriva da postgres-js come stringa: senza Number() il reduce concatena
    total_amount: rows.reduce((acc, i) => acc + (Number(i.total) || Number(i.amount_due) || 0), 0),
    paid_amount: rows.reduce((acc, i) => acc + (i.status === 'paid' ? (Number(i.total) || Number(i.amount_due) || 0) : 0), 0),
  };

  return c.json({ invoices: rows, stats });
});

invoices.get('/:id', async (c) => {
  const id = c.req.param('id');

  const rows = await sql`
    SELECT i.*, ${customerEmbedJson()} AS customers
    FROM invoices i
    LEFT JOIN customers c ON c.id = i.customer_id
    WHERE i.id = ${id}
  `;

  if (!rows.length) return c.json({ error: 'Fattura non trovata' }, 404);
  return c.json({ invoice: rows[0] });
});

const GONE = {
  error: 'Le fatture di prima sono uno storico in sola lettura: le fatture si emettono da Fatture elettroniche',
};

invoices.post('/', (c) => c.json(GONE, 410));
invoices.put('/:id', (c) => c.json(GONE, 410));
invoices.put('/:id/status', (c) => c.json(GONE, 410));
invoices.post('/:id/status', (c) => c.json(GONE, 410));
invoices.delete('/:id', (c) => c.json(GONE, 410));
invoices.get('/:id/sdi-xml', (c) => c.json(GONE, 410));
