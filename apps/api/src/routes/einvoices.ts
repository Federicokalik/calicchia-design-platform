import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { sql } from '../db';
import { currentUserId } from '../lib/auth/current-user';
import { signFileUrl } from '../lib/private-files';
import {
  EInvoiceError,
  createCreditNote,
  createDraft,
  deleteDraft,
  draftForPayment,
  draftFromPayments,
  generatePdf,
  getInvoice,
  invoiceFile,
  issueInvoice,
  mapInvoice,
  updateDraft,
  type EInvoiceRow,
  type LineInput,
} from '../lib/einvoice/service';
import {
  EXPENSE_CATEGORIES,
  applyUpdates,
  confirmReceived,
  handleWebhook,
  ignoreReceived,
  markManualState,
  sendCourtesyCopy,
  sendInvoice,
  stateLabel,
  syncReceived,
  syncSent,
} from '../lib/einvoice/sdi';
import { applyImport, previewImport, type UploadedFile } from '../lib/einvoice/import-desksite';
import { numberTemplate, seriesOf } from '../lib/einvoice/numbering';
import { applyPaperImport, previewPaperImport, type PaperRow } from '../lib/einvoice/import-paper';
import { linkCustomerGroups, linkInvoiceCustomer, unlinkedCustomerGroups } from '../lib/einvoice/link-customers';
import { getProvider, ProviderError } from '../lib/einvoice/providers';
import { SDI_STATES } from '../lib/einvoice/providers/types';
import { LedgerError } from '../lib/money/ledger';
import { MailDeliveryError } from '../lib/mail/outbound';

/**
 * Fatture elettroniche (fase 4): bozze, emissione (numero senza buchi),
 * invio allo SDI tramite il provider, esiti, note di credito, fatture
 * passive e import dello storico. Importi in centesimi (le righe accettano
 * anche `unit_price` in euro), date YYYY-MM-DD.
 */
export const einvoices = new Hono();

/** Webhook del provider (pubblico, firmato): montato su /api/einvoice-webhook. */
export const einvoiceWebhook = new Hono();

const UUID = z.string().uuid();
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data attesa YYYY-MM-DD');

function fail(c: Context, err: unknown) {
  if (err instanceof EInvoiceError) {
    return c.json({ error: err.message, ...(err.details ? { details: err.details } : {}) }, err.status);
  }
  if (err instanceof LedgerError) return c.json({ error: err.message }, err.status);
  if (err instanceof ProviderError) {
    return c.json({ error: err.message, errors: err.errors }, err.status >= 500 || err.status === 401 || err.status === 403 ? 502 : 422);
  }
  if (err instanceof MailDeliveryError) return c.json({ error: `Email non inviata: ${err.message}` }, 502);
  const e = err as { code?: string; message?: string };
  if (e?.code === '23503') return c.json({ error: 'Riferimento non trovato (cliente, progetto, incasso o fattura)' }, 422);
  if (e?.code === '23514' || e?.code === 'P0001') return c.json({ error: e.message ?? 'Vincolo non rispettato' }, 409);
  if (e?.code === '23505') return c.json({ error: 'Numero già usato' }, 409);
  if (e?.code === '22P02') return c.json({ error: 'Id non valido' }, 400);
  throw err;
}

async function body<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'Dati non validi', details: parsed.error.issues }, 400);
  return parsed.data;
}

const lineSchema = z
  .object({
    description: z.string().trim().min(1).max(1000),
    quantity: z.number().positive().max(100000).optional(),
    unit_price_cents: z.number().int().min(0).max(100_000_000).optional(),
    unit_price: z.number().min(0).max(1_000_000).optional(),
  })
  .strict()
  .refine((l) => l.unit_price_cents !== undefined || l.unit_price !== undefined, 'Serve unit_price_cents o unit_price');

const toLines = (lines: Array<z.infer<typeof lineSchema>>): LineInput[] =>
  lines.map((l) => ({
    description: l.description,
    quantity: l.quantity,
    unit_price_cents: l.unit_price_cents ?? Math.round((l.unit_price ?? 0) * 100),
  }));

const PAYMENT_METHOD = z.string().regex(/^MP\d{2}$/, 'Codice SDI MPxx');

function fileName(path: string | null): string | null {
  return path ? path.replace(/^einvoices\//, '') : null;
}

/** Fattura per le risposte: importi anche in euro, link firmati a XML e PDF. */
export function presentInvoice(row: EInvoiceRow & { customer_name?: string | null }) {
  const xml = fileName(row.xml_path);
  const pdf = fileName(row.pdf_path);
  return {
    ...row,
    total: row.total_cents / 100,
    sdi_state_label: stateLabel(row.sdi_state),
    xml_url: xml ? signFileUrl('einvoices', xml) : null,
    pdf_url: pdf ? signFileUrl('einvoices', pdf) : null,
  };
}

// ─── Elenco e dettaglio ───────────────────────────────

einvoices.get('/', async (c) => {
  const q = c.req.query();
  const status = q.status && /^[a-z_,]+$/.test(q.status) ? q.status.split(',') : null;
  const year = q.year && /^\d{4}$/.test(q.year) ? Number(q.year) : null;
  const customer = q.customer_id && UUID.safeParse(q.customer_id).success ? q.customer_id : null;
  const type = q.document_type === 'TD01' || q.document_type === 'TD04' ? q.document_type : null;
  const search = q.q?.trim() ? `%${q.q.trim().toLowerCase()}%` : null;
  const limit = Math.min(Math.max(parseInt(q.limit ?? '100') || 100, 1), 500);
  const offset = Math.max(parseInt(q.offset ?? '0') || 0, 0);
  const rows = await sql`
    SELECT e.*, COALESCE(NULLIF(cu.company_name, ''), cu.contact_name, e.customer_snapshot->>'name') AS customer_name,
           count(*) OVER() AS total_count
    FROM e_invoices e LEFT JOIN customers cu ON cu.id = e.customer_id
    WHERE true
      ${status ? sql`AND e.status = ANY(${status}::text[])` : sql``}
      ${year ? sql`AND (e.year = ${year} OR (e.year IS NULL AND extract(year FROM e.created_at) = ${year}))` : sql``}
      ${customer ? sql`AND e.customer_id = ${customer}` : sql``}
      ${type ? sql`AND e.document_type = ${type}` : sql``}
      ${search ? sql`AND (lower(COALESCE(e.number, '')) LIKE ${search} OR lower(COALESCE(cu.company_name, cu.contact_name, e.customer_snapshot->>'name', '')) LIKE ${search})` : sql``}
    ORDER BY (e.status = 'draft') DESC, e.issue_date DESC NULLS LAST, e.seq DESC NULLS LAST, e.created_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
  return c.json({
    invoices: rows.map((r) => presentInvoice({ ...mapInvoice(r), customer_name: (r.customer_name as string) ?? null })),
    total: rows.length ? Number(rows[0].total_count) : 0,
  });
});

einvoices.get('/summary', async (c) => {
  const year = /^\d{4}$/.test(c.req.query('year') ?? '') ? Number(c.req.query('year')) : new Date().getFullYear();
  const [counts] = await sql`
    SELECT
      count(*) FILTER (WHERE status = 'draft') AS drafts,
      count(*) FILTER (WHERE status = 'issued') AS to_send,
      count(*) FILTER (WHERE status = 'sent') AS in_transit,
      count(*) FILTER (WHERE status = 'rejected') AS rejected,
      count(*) FILTER (WHERE status = 'not_delivered' AND courtesy_sent_at IS NULL) AS courtesy_missing
    FROM e_invoices
  `;
  const [totals] = await sql`
    SELECT
      COALESCE(sum(total_cents) FILTER (WHERE document_type = 'TD01'), 0) AS invoiced_cents,
      COALESCE(sum(total_cents) FILTER (WHERE document_type = 'TD04'), 0) AS credited_cents,
      count(*) FILTER (WHERE document_type = 'TD01') AS invoices,
      count(*) FILTER (WHERE document_type = 'TD04') AS credit_notes
    FROM e_invoices WHERE year = ${year} AND status <> 'draft'
  `;
  const [seq] = await sql`SELECT last_number FROM document_sequences WHERE kind = 'invoice' AND series = ${seriesOf(await numberTemplate())} AND year = ${year}`;
  const [uninvoiced] = await sql`
    SELECT count(*) AS n, COALESCE(sum(rest), 0) AS cents FROM (
      SELECT p.amount_cents - p.refunded_cents - COALESCE((
        SELECT sum(ep.amount_cents) FROM e_invoice_payments ep JOIN e_invoices e ON e.id = ep.invoice_id
        WHERE ep.payment_id = p.id AND e.document_type = 'TD01'), 0) AS rest
      FROM payments p WHERE p.voided_at IS NULL AND p.source <> 'import'
    ) t WHERE rest > 0
  `;
  const [received] = await sql`SELECT count(*) AS n FROM received_invoices WHERE status = 'to_review'`;
  const provider = getProvider();
  return c.json({
    year,
    counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Number(v)])),
    invoiced_cents: Number(totals.invoiced_cents),
    credited_cents: Number(totals.credited_cents),
    invoices: Number(totals.invoices),
    credit_notes: Number(totals.credit_notes),
    next_seq: Number(seq?.last_number ?? 0) + 1,
    uninvoiced_payments: Number(uninvoiced.n),
    uninvoiced_cents: Number(uninvoiced.cents),
    received_to_review: Number(received.n),
    provider: { name: provider.name, transmits: provider.transmits, sandbox: (provider as { sandbox?: boolean }).sandbox ?? false },
  });
});

/** Incassi non (del tutto) documentati da una fattura: per la fattura unica o i clienti senza bozza automatica. */
einvoices.get('/uninvoiced-payments', async (c) => {
  const customer = c.req.query('customer_id');
  const rows = await sql`
    SELECT * FROM (
      SELECT p.id, p.customer_id, p.project_id, p.amount_cents, p.refunded_cents, p.received_on::text AS received_on,
             p.method, p.source, p.description,
             COALESCE(NULLIF(cu.company_name, ''), cu.contact_name) AS customer_name, cu.invoice_timing,
             p.amount_cents - p.refunded_cents - COALESCE((
               SELECT sum(ep.amount_cents) FROM e_invoice_payments ep JOIN e_invoices e ON e.id = ep.invoice_id
               WHERE ep.payment_id = p.id AND e.document_type = 'TD01'), 0) AS uninvoiced_cents,
             EXISTS (SELECT 1 FROM e_invoice_payments ep JOIN e_invoices e ON e.id = ep.invoice_id
                     WHERE ep.payment_id = p.id AND e.status = 'draft') AS has_draft
      FROM payments p LEFT JOIN customers cu ON cu.id = p.customer_id
      WHERE p.voided_at IS NULL AND p.source <> 'import'
        ${customer && UUID.safeParse(customer).success ? sql`AND p.customer_id = ${customer}` : sql``}
    ) t WHERE uninvoiced_cents > 0
    ORDER BY received_on DESC LIMIT 500
  `;
  return c.json({ payments: rows.map((r) => ({ ...r, amount_cents: Number(r.amount_cents), refunded_cents: Number(r.refunded_cents), uninvoiced_cents: Number(r.uninvoiced_cents) })) });
});

// ─── Fatture passive ───────────────────────────────
// (prima di /:id, che altrimenti le catturerebbe)

// Fatture già emesse o importate senza cliente in anagrafica (migrazione 193).
einvoices.get('/unlinked-customers', async (c) => {
  try {
    return c.json({ groups: await unlinkedCustomerGroups() });
  } catch (err) {
    return fail(c, err);
  }
});

const linkSchema = z.object({
  items: z.array(z.object({
    key: z.string().min(1).max(300),
    customer_id: UUID.nullable().optional(),
    create: z.boolean().optional(),
  }).strict()).min(1).max(500),
}).strict();

einvoices.post('/link-customers', async (c) => {
  const input = await body(c, linkSchema);
  if (input instanceof Response) return input;
  try {
    return c.json(await linkCustomerGroups(input.items));
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.get('/received', async (c) => {
  const status = ['to_review', 'confirmed', 'ignored'].includes(c.req.query('status') ?? '') ? c.req.query('status') : null;
  const rows = await sql`
    SELECT id, provider, sdi_identifier, document_type, supplier_vat, supplier_name, number, issue_date::text AS issue_date,
           total_cents, currency, status, expense_id, received_at, xml_filename, xml_path, summary, created_at
    FROM received_invoices
    ${status ? sql`WHERE status = ${status}` : sql``}
    ORDER BY COALESCE(issue_date, received_at::date) DESC, created_at DESC LIMIT 500
  `;
  return c.json({
    received: rows.map((r) => {
      const name = fileName(r.xml_path as string | null);
      return { ...r, total_cents: r.total_cents === null ? null : Number(r.total_cents), xml_url: name ? signFileUrl('einvoices', name) : null };
    }),
  });
});

const confirmSchema = z.object({
  category: z.enum(EXPENSE_CATEGORIES),
  description: z.string().trim().max(1000).optional(),
  deductible_percent: z.number().int().min(0).max(100).optional(),
  project_id: UUID.nullable().optional(),
}).strict();

einvoices.post('/received/:id/confirm', async (c) => {
  if (!UUID.safeParse(c.req.param('id')).success) return c.json({ error: 'Id non valido' }, 400);
  const input = await body(c, confirmSchema);
  if (input instanceof Response) return input;
  try {
    return c.json({ received: await confirmReceived(c.req.param('id'), input) });
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.post('/received/:id/ignore', async (c) => {
  if (!UUID.safeParse(c.req.param('id')).success) return c.json({ error: 'Id non valido' }, 400);
  try {
    return c.json({ received: await ignoreReceived(c.req.param('id')) });
  } catch (err) {
    return fail(c, err);
  }
});

// ─── Sincronizzazione e import ───────────────────────────────

einvoices.post('/sync', async (c) => {
  const provider = getProvider();
  if (!provider.transmits) return c.json({ error: 'Nessun provider SDI configurato' }, 409);
  try {
    const sent = await syncSent(provider);
    const received = await syncReceived(provider);
    return c.json({ sent, received });
  } catch (err) {
    return fail(c, err);
  }
});

async function uploadedFiles(c: Context): Promise<UploadedFile[] | Response> {
  if (!(c.req.header('content-type') ?? '').includes('multipart/form-data')) {
    return c.json({ error: 'Carica i file come multipart/form-data (campo "files")' }, 400);
  }
  const form = await c.req.parseBody({ all: true });
  const raw = form.files ?? form['files[]'] ?? form.file;
  const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((f): f is File => typeof f === 'object' && f !== null && 'arrayBuffer' in f);
  if (!list.length) return c.json({ error: 'Nessun file caricato' }, 400);
  return Promise.all(list.map(async (f) => ({ name: f.name || 'fattura.xml', data: Buffer.from(await f.arrayBuffer()) })));
}

einvoices.post('/import/preview', async (c) => {
  const files = await uploadedFiles(c);
  if (files instanceof Response) return files;
  try {
    return c.json(await previewImport(files));
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.post('/import/apply', async (c) => {
  const files = await uploadedFiles(c);
  if (files instanceof Response) return files;
  const applyTemplate = c.req.query('apply_template') === 'true';
  const createCustomers = c.req.query('create_customers') === 'true';
  try {
    return c.json(await applyImport(files, { applyTemplate, createCustomers, createdBy: currentUserId(c) }));
  } catch (err) {
    return fail(c, err);
  }
});

// ─── Import fatture cartacee (PDF) ───────────────────────────────

const paperRowSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  number: z.string().trim().min(1).max(40),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  total_cents: z.number().int().positive().max(100_000_000),
  stamp_duty_cents: z.number().int().min(0).max(10_000).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  customer_id: UUID.nullable().optional(),
  new_customer: z.object({
    name: z.string().trim().min(1).max(200),
    kind: z.enum(['company', 'individual']).optional(),
    vat_number: z.string().trim().max(30).nullable().optional(),
    fiscal_code: z.string().trim().max(16).nullable().optional(),
  }).strict().nullable().optional(),
}).strict();

einvoices.post('/import/paper/preview', async (c) => {
  const files = await uploadedFiles(c);
  if (files instanceof Response) return files;
  try {
    return c.json(await previewPaperImport(files));
  } catch (err) {
    return fail(c, err);
  }
});

// multipart: files (PDF o zip) + rows (JSON con le righe confermate).
einvoices.post('/import/paper/apply', async (c) => {
  if (!(c.req.header('content-type') ?? '').includes('multipart/form-data')) {
    return c.json({ error: 'Carica i file come multipart/form-data (campi "files" e "rows")' }, 400);
  }
  const form = await c.req.parseBody({ all: true });
  const rawRows = Array.isArray(form.rows) ? form.rows[0] : form.rows;
  let rows: PaperRow[];
  try {
    const parsed = z.array(paperRowSchema).min(1).max(1000).safeParse(JSON.parse(typeof rawRows === 'string' ? rawRows : ''));
    if (!parsed.success) return c.json({ error: 'Righe non valide', details: parsed.error.flatten() }, 400);
    rows = parsed.data as PaperRow[];
  } catch {
    return c.json({ error: 'Campo "rows" mancante o non JSON' }, 400);
  }
  const raw = form.files ?? form['files[]'];
  const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((f): f is File => typeof f === 'object' && f !== null && 'arrayBuffer' in f);
  if (!list.length) return c.json({ error: 'Nessun file caricato' }, 400);
  const files = await Promise.all(list.map(async (f) => ({ name: f.name || 'fattura.pdf', data: Buffer.from(await f.arrayBuffer()) })));
  try {
    return c.json(await applyPaperImport(files, rows, { createdBy: currentUserId(c) }));
  } catch (err) {
    return fail(c, err);
  }
});

// ─── Bozze ───────────────────────────────

const createSchema = z.object({
  customer_id: UUID,
  project_id: UUID.nullable().optional(),
  lines: z.array(lineSchema).min(1).max(200),
  payment_ids: z.array(UUID).max(50).optional(),
  payment_method: PAYMENT_METHOD.optional(),
  causale: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
}).strict();

einvoices.post('/', async (c) => {
  const input = await body(c, createSchema);
  if (input instanceof Response) return input;
  try {
    let payments: Array<{ paymentId: string; amountCents: number }> = [];
    if (input.payment_ids?.length) {
      const rows = await sql`
        SELECT p.id, p.customer_id, p.amount_cents - p.refunded_cents - COALESCE((
          SELECT sum(ep.amount_cents) FROM e_invoice_payments ep JOIN e_invoices e ON e.id = ep.invoice_id
          WHERE ep.payment_id = p.id AND e.document_type = 'TD01'), 0) AS rest
        FROM payments p WHERE p.id = ANY(${input.payment_ids}::uuid[]) AND p.voided_at IS NULL
      `;
      if (rows.length !== new Set(input.payment_ids).size) return c.json({ error: 'Incasso non trovato o annullato' }, 404);
      if (rows.some((r) => r.customer_id !== input.customer_id)) return c.json({ error: 'Gli incassi devono essere del cliente della fattura' }, 422);
      payments = rows.filter((r) => Number(r.rest) > 0).map((r) => ({ paymentId: String(r.id), amountCents: Number(r.rest) }));
    }
    const row = await createDraft({
      customerId: input.customer_id,
      projectId: input.project_id ?? null,
      lines: toLines(input.lines),
      payments,
      paymentMethod: input.payment_method,
      causale: input.causale ?? null,
      notes: input.notes ?? null,
      createdBy: currentUserId(c),
    });
    return c.json({ invoice: presentInvoice(row) }, 201);
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.post('/from-payments', async (c) => {
  const input = await body(c, z.object({ payment_ids: z.array(UUID).min(1).max(50), lines: z.array(lineSchema).max(200).optional() }).strict());
  if (input instanceof Response) return input;
  try {
    const row = await draftFromPayments(input.payment_ids, { createdBy: currentUserId(c), lines: input.lines ? toLines(input.lines) : undefined });
    return c.json({ invoice: presentInvoice(row) }, 201);
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.post('/from-payment/:paymentId', async (c) => {
  if (!UUID.safeParse(c.req.param('paymentId')).success) return c.json({ error: 'Id non valido' }, 400);
  try {
    const row = await draftForPayment(c.req.param('paymentId'), { createdBy: currentUserId(c), force: true });
    if (!row) return c.json({ error: 'Incasso già fatturato, annullato o senza cliente' }, 409);
    return c.json({ invoice: presentInvoice(row) }, 201);
  } catch (err) {
    return fail(c, err);
  }
});

// ─── Singola fattura ───────────────────────────────

einvoices.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'Id non valido' }, 400);
  const row = await getInvoice(id);
  if (!row) return c.json({ error: 'Fattura non trovata' }, 404);
  const payments = await sql`
    SELECT ep.amount_cents, p.id, p.received_on::text AS received_on, p.method, p.description, p.amount_cents AS payment_cents
    FROM e_invoice_payments ep JOIN payments p ON p.id = ep.payment_id WHERE ep.invoice_id = ${id} ORDER BY p.received_on
  `;
  const creditNotes = await sql`
    SELECT id, number, status, issue_date::text AS issue_date, total_cents FROM e_invoices WHERE related_invoice_id = ${id} ORDER BY created_at
  `;
  const related = row.related_invoice_id ? await getInvoice(row.related_invoice_id) : null;
  const [customer] = row.customer_id
    ? await sql`SELECT id, COALESCE(NULLIF(company_name, ''), contact_name) AS name, invoice_timing FROM customers WHERE id = ${row.customer_id}`
    : [];
  return c.json({
    invoice: presentInvoice({ ...row, customer_name: (customer?.name as string) ?? null }),
    customer: customer ?? null,
    payments: payments.map((p) => ({ ...p, amount_cents: Number(p.amount_cents), payment_cents: Number(p.payment_cents) })),
    credit_notes: creditNotes.map((n) => ({ ...n, total_cents: Number(n.total_cents) })),
    related_invoice: related ? { id: related.id, number: related.number, issue_date: related.issue_date, total_cents: related.total_cents } : null,
  });
});

const patchSchema = z.object({
  customer_id: UUID.optional(),
  project_id: UUID.nullable().optional(),
  lines: z.array(lineSchema).min(1).max(200).optional(),
  payment_method: PAYMENT_METHOD.nullable().optional(),
  causale: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
}).strict();

einvoices.patch('/:id', async (c) => {
  if (!UUID.safeParse(c.req.param('id')).success) return c.json({ error: 'Id non valido' }, 400);
  const input = await body(c, patchSchema);
  if (input instanceof Response) return input;
  try {
    const row = await updateDraft(c.req.param('id'), { ...input, lines: input.lines ? toLines(input.lines) : undefined });
    return c.json({ invoice: presentInvoice(row) });
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.delete('/:id', async (c) => {
  if (!UUID.safeParse(c.req.param('id')).success) return c.json({ error: 'Id non valido' }, 400);
  try {
    await deleteDraft(c.req.param('id'));
    return c.json({ deleted: true });
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.post('/:id/link-customer', async (c) => {
  const input = await body(c, z.object({ customer_id: UUID }).strict());
  if (input instanceof Response) return input;
  try {
    await linkInvoiceCustomer(c.req.param('id'), input.customer_id);
    return c.json({ invoice: await getInvoice(c.req.param('id')) });
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.post('/:id/issue', async (c) => {
  const input = await body(c, z.object({ issue_date: DATE.optional(), send: z.boolean().optional() }).strict());
  if (input instanceof Response) return input;
  try {
    let row = await issueInvoice(c.req.param('id'), { issueDate: input.issue_date });
    if (input.send && getProvider().transmits) {
      const outcome = await sendInvoice(row.id);
      row = outcome.invoice;
      if (outcome.errors) return c.json({ invoice: presentInvoice(row), send_errors: outcome.errors, error: 'Il provider ha rifiutato la fattura: correggila e rinviala' }, 422);
    }
    return c.json({ invoice: presentInvoice(row) });
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.post('/:id/send', async (c) => {
  try {
    const outcome = await sendInvoice(c.req.param('id'));
    if (outcome.errors) return c.json({ invoice: presentInvoice(outcome.invoice), send_errors: outcome.errors, error: 'Il provider ha rifiutato la fattura: correggila e rinviala' }, 422);
    return c.json({ invoice: presentInvoice(outcome.invoice) });
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.post('/:id/sync', async (c) => {
  try {
    const row = await getInvoice(c.req.param('id'));
    if (!row) return c.json({ error: 'Fattura non trovata' }, 404);
    const provider = getProvider();
    if (!provider.transmits || row.provider !== provider.name || !row.provider_ref) {
      return c.json({ error: 'Fattura non trasmessa dal provider configurato' }, 409);
    }
    const { invoice } = await applyUpdates(row.id, await provider.updates(row.provider_ref));
    return c.json({ invoice: presentInvoice(invoice) });
  } catch (err) {
    return fail(c, err);
  }
});

const manualSchema = z.object({
  state: z.enum(SDI_STATES as unknown as [string, ...string[]]),
  sdi_identifier: z.string().trim().max(50).nullable().optional(),
  message: z.string().trim().max(1000).nullable().optional(),
  at: z.string().datetime({ offset: true }).optional(),
}).strict();

einvoices.post('/:id/manual-state', async (c) => {
  const input = await body(c, manualSchema);
  if (input instanceof Response) return input;
  try {
    const row = await markManualState(c.req.param('id'), { ...input, state: input.state as (typeof SDI_STATES)[number] });
    return c.json({ invoice: presentInvoice(row) });
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.post('/:id/credit-note', async (c) => {
  const input = await body(c, z.object({ lines: z.array(lineSchema).max(200).optional(), reason: z.string().trim().max(200).optional() }).strict());
  if (input instanceof Response) return input;
  try {
    const row = await createCreditNote(c.req.param('id'), {
      lines: input.lines ? toLines(input.lines) : undefined,
      reason: input.reason,
      createdBy: currentUserId(c),
    });
    return c.json({ invoice: presentInvoice(row) }, 201);
  } catch (err) {
    return fail(c, err);
  }
});

const mailSchema = z.object({
  to: z.array(z.object({ name: z.string().max(200).default(''), address: z.string().email() })).max(10).optional(),
  account_id: UUID.optional(),
}).strict();

einvoices.post('/:id/courtesy-email', async (c) => {
  const input = await body(c, mailSchema);
  if (input instanceof Response) return input;
  try {
    const res = await sendCourtesyCopy(c.req.param('id'), input);
    return c.json({ invoice: presentInvoice(res.invoice), to: res.to });
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.post('/:id/pdf', async (c) => {
  try {
    return c.json({ invoice: presentInvoice(await generatePdf(c.req.param('id'))) });
  } catch (err) {
    return fail(c, err);
  }
});

einvoices.get('/:id/file/:kind', async (c) => {
  const kind = c.req.param('kind');
  if (kind !== 'xml' && kind !== 'pdf') return c.json({ error: 'Formato non valido' }, 400);
  try {
    const f = await invoiceFile(c.req.param('id'), kind);
    return new Response(new Uint8Array(f.buffer), {
      headers: {
        'Content-Type': f.contentType,
        'Content-Disposition': `attachment; filename="${f.filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    return fail(c, err);
  }
});

// ─── Webhook ───────────────────────────────

einvoiceWebhook.post('/invoicetronic', async (c) => {
  const raw = await c.req.text();
  const provider = getProvider();
  if (provider.name !== 'invoicetronic') return c.json({ error: 'Provider non attivo' }, 404);
  const res = await handleWebhook(raw, c.req.raw.headers, provider);
  if (!res.ok) return c.json({ error: 'Firma non valida' }, 401);
  return c.json({ received: true, synced: res.synced });
});
