import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { sql } from '../db';
import { currentUserId } from '../lib/auth/current-user';
import {
  LedgerError,
  PAYMENT_METHODS,
  RECEIVABLE_KINDS,
  allocatePayment,
  cancelReceivable,
  createReceivable,
  getPayment,
  getReceivable,
  mapPayment,
  mapReceivable,
  recordPayment,
  refundPayment,
  removeAllocation,
  romeDate,
  suggestReceivables,
  updatePayment,
  updateReceivable,
  voidPayment,
} from '../lib/money/ledger';
import { collectedSummary, currentRomeYear, mrrCents, receivablesSummary, revenueByCustomer, yearPeriod } from '../lib/money/kpi';
import { applyImport, previewImport } from '../lib/money/import';

/**
 * Registro dei soldi (fase 3): incassi, crediti, abbinamenti, indicatori e
 * import dello storico. Importi sempre in centesimi, date YYYY-MM-DD (Roma).
 */
export const money = new Hono();

const UUID = z.string().uuid();
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data attesa YYYY-MM-DD');

function fail(c: Context, err: unknown) {
  if (err instanceof LedgerError) return c.json({ error: err.message }, err.status);
  const e = err as { code?: string; message?: string };
  if (e?.code === '23503') return c.json({ error: 'Riferimento non trovato (cliente, progetto o credito)' }, 422);
  if (e?.code === '23514') return c.json({ error: e.message ?? 'Vincolo non rispettato' }, 409);
  throw err;
}

async function body<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Dati non validi', details: parsed.error.issues }, 400);
  return parsed.data;
}

// ─── Incassi ───────────────────────────────

money.get('/payments', async (c) => {
  const q = c.req.query();
  const from = q.from && DATE.safeParse(q.from).success ? q.from : null;
  const to = q.to && DATE.safeParse(q.to).success ? q.to : null;
  const limit = Math.min(Math.max(parseInt(q.limit ?? '100') || 100, 1), 500);
  const offset = Math.max(parseInt(q.offset ?? '0') || 0, 0);
  const view = q.view ?? 'all'; // all | unmatched | unallocated | voided
  const rows = await sql`
    SELECT p.*,
           COALESCE(al.allocated, 0)::bigint AS allocated_cents,
           COALESCE(c.company_name, c.contact_name) AS customer_name,
           cp.name AS project_name,
           COUNT(*) OVER() AS _total
    FROM payments p
    LEFT JOIN (SELECT payment_id, SUM(amount_cents) AS allocated FROM payment_allocations GROUP BY 1) al ON al.payment_id = p.id
    LEFT JOIN customers c ON c.id = p.customer_id
    LEFT JOIN client_projects cp ON cp.id = p.project_id
    WHERE true
      ${from ? sql`AND p.received_on >= ${from}::date` : sql``}
      ${to ? sql`AND p.received_on <= ${to}::date` : sql``}
      ${q.customer_id && UUID.safeParse(q.customer_id).success ? sql`AND p.customer_id = ${q.customer_id}` : sql``}
      ${q.project_id && UUID.safeParse(q.project_id).success ? sql`AND p.project_id = ${q.project_id}` : sql``}
      ${q.method && (PAYMENT_METHODS as readonly string[]).includes(q.method) ? sql`AND p.method = ${q.method}` : sql``}
      ${view === 'unmatched' ? sql`AND p.customer_id IS NULL AND p.voided_at IS NULL` : sql``}
      ${view === 'unallocated' ? sql`AND p.voided_at IS NULL AND COALESCE(al.allocated, 0) < p.amount_cents - p.refunded_cents` : sql``}
      ${view === 'voided' ? sql`AND p.voided_at IS NOT NULL` : view === 'all' ? sql`` : sql``}
      ${q.q ? sql`AND (p.description ILIKE ${'%' + q.q + '%'} OR p.payer_name ILIKE ${'%' + q.q + '%'} OR c.company_name ILIKE ${'%' + q.q + '%'} OR c.contact_name ILIKE ${'%' + q.q + '%'})` : sql``}
    ORDER BY p.received_on DESC, p.created_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
  const total = rows[0]?._total ? Number(rows[0]._total) : 0;
  return c.json({
    payments: rows.map(({ _total: _t, ...r }) => ({
      ...mapPayment(r),
      customer_name: (r.customer_name as string) ?? null,
      project_name: (r.project_name as string) ?? null,
    })),
    count: total,
    has_more: offset + limit < total,
  });
});

const allocationsSchema = z.array(z.object({ receivable_id: UUID, amount_cents: z.number().int().positive().optional() })).max(20).optional();

const createPaymentSchema = z.object({
  amount_cents: z.number().int().positive(),
  received_on: DATE,
  method: z.enum(PAYMENT_METHODS),
  customer_id: UUID.nullable().optional(),
  project_id: UUID.nullable().optional(),
  description: z.string().max(300).optional(),
  notes: z.string().max(2000).nullable().optional(),
  payer_name: z.string().max(200).nullable().optional(),
  allocations: allocationsSchema,
}).strict();

money.post('/payments', async (c) => {
  const data = await body(c, createPaymentSchema);
  if (data instanceof Response) return data;
  try {
    const res = await recordPayment({
      amountCents: data.amount_cents,
      receivedOn: data.received_on,
      method: data.method,
      source: 'manual',
      customerId: data.customer_id ?? null,
      projectId: data.project_id ?? null,
      description: data.description ?? '',
      notes: data.notes ?? null,
      payerName: data.payer_name ?? null,
      createdBy: currentUserId(c),
      allocations: (data.allocations ?? []).map((a) => ({ receivableId: a.receivable_id, amountCents: a.amount_cents })),
    });
    return c.json({ payment: res.payment, allocated: res.allocated }, 201);
  } catch (err) {
    return fail(c, err);
  }
});

money.get('/payments/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'id non valido' }, 400);
  const payment = await getPayment(id);
  if (!payment) return c.json({ error: 'Incasso non trovato' }, 404);
  const [names] = await sql`
    SELECT (SELECT COALESCE(company_name, contact_name) FROM customers WHERE id = ${payment.customer_id}) AS customer_name,
           (SELECT name FROM client_projects WHERE id = ${payment.project_id}) AS project_name
  `;
  const allocations = await sql`
    SELECT a.receivable_id, a.amount_cents, a.created_at, r.description, r.amount_cents AS receivable_amount_cents, r.due_on
    FROM payment_allocations a JOIN receivables r ON r.id = a.receivable_id
    WHERE a.payment_id = ${id} ORDER BY a.created_at
  `;
  return c.json({
    payment: { ...payment, customer_name: names?.customer_name ?? null, project_name: names?.project_name ?? null },
    allocations: allocations.map((a) => ({
      ...a,
      amount_cents: Number(a.amount_cents),
      receivable_amount_cents: Number(a.receivable_amount_cents),
      due_on: a.due_on ? romeDate(a.due_on as Date) : null,
    })),
  });
});

const updatePaymentSchema = z.object({
  customer_id: UUID.nullable().optional(),
  project_id: UUID.nullable().optional(),
  description: z.string().max(300).optional(),
  notes: z.string().max(2000).nullable().optional(),
  received_on: DATE.optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  amount_cents: z.number().int().positive().optional(),
}).strict();

money.patch('/payments/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'id non valido' }, 400);
  const data = await body(c, updatePaymentSchema);
  if (data instanceof Response) return data;
  try {
    return c.json({ payment: await updatePayment(id, data) });
  } catch (err) {
    return fail(c, err);
  }
});

money.post('/payments/:id/void', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'id non valido' }, 400);
  const data = await body(c, z.object({ reason: z.string().min(3).max(300) }).strict());
  if (data instanceof Response) return data;
  try {
    return c.json({ payment: await voidPayment(id, data.reason) });
  } catch (err) {
    return fail(c, err);
  }
});

money.post('/payments/:id/refund', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'id non valido' }, 400);
  const data = await body(c, z.object({ amount_cents: z.number().int().positive(), reason: z.string().max(300).optional() }).strict());
  if (data instanceof Response) return data;
  const payment = await getPayment(id);
  if (!payment) return c.json({ error: 'Incasso non trovato' }, 404);
  if (payment.source === 'payment_link' || payment.source === 'stripe' || payment.source === 'paypal') {
    return c.json({ error: 'Rimborso di un pagamento online: si fa dal link di pagamento, che lo esegue anche sul provider' }, 409);
  }
  try {
    const updated = await refundPayment({ paymentId: id }, data.amount_cents, { reason: data.reason ?? null });
    return c.json({ payment: updated });
  } catch (err) {
    return fail(c, err);
  }
});

money.post('/payments/:id/allocations', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'id non valido' }, 400);
  const data = await body(c, z.object({ receivable_id: UUID, amount_cents: z.number().int().positive().optional() }).strict());
  if (data instanceof Response) return data;
  try {
    const allocation = await allocatePayment(id, data.receivable_id, data.amount_cents);
    return c.json({ allocation, payment: await getPayment(id) }, 201);
  } catch (err) {
    return fail(c, err);
  }
});

money.delete('/payments/:id/allocations/:receivableId', async (c) => {
  const id = c.req.param('id');
  const rid = c.req.param('receivableId');
  if (!UUID.safeParse(id).success || !UUID.safeParse(rid).success) return c.json({ error: 'id non valido' }, 400);
  if (!(await removeAllocation(id, rid))) return c.json({ error: 'Abbinamento non trovato' }, 404);
  return c.json({ success: true, payment: await getPayment(id) });
});

// ─── Crediti ───────────────────────────────

money.get('/receivables', async (c) => {
  const q = c.req.query();
  const status = q.status ?? 'outstanding'; // outstanding | overdue | paid | cancelled | all
  const statusFilter = status === 'outstanding' ? sql`AND b.status IN ('open', 'partial', 'overdue')`
    : status === 'overdue' ? sql`AND b.status = 'overdue'`
    : status === 'paid' ? sql`AND b.status = 'paid'`
    : status === 'cancelled' ? sql`AND b.status = 'cancelled'`
    : sql``;
  const rows = await sql`
    SELECT r.*, b.allocated_cents, b.outstanding_cents, b.status,
           COALESCE(c.company_name, c.contact_name) AS customer_name,
           cp.name AS project_name,
           pf.number AS proforma_number
    FROM receivables r
    JOIN receivable_balances b ON b.receivable_id = r.id
    LEFT JOIN customers c ON c.id = r.customer_id
    LEFT JOIN client_projects cp ON cp.id = r.project_id
    LEFT JOIN proformas pf ON pf.id = r.proforma_id
    WHERE true ${statusFilter}
      ${q.customer_id && UUID.safeParse(q.customer_id).success ? sql`AND r.customer_id = ${q.customer_id}` : sql``}
      ${q.project_id && UUID.safeParse(q.project_id).success ? sql`AND r.project_id = ${q.project_id}` : sql``}
    ORDER BY (b.status = 'overdue') DESC, r.due_on NULLS LAST, r.created_at DESC
    LIMIT 500
  `;
  return c.json({
    receivables: rows.map((r) => ({
      ...mapReceivable(r),
      customer_name: (r.customer_name as string) ?? null,
      project_name: (r.project_name as string) ?? null,
      proforma_number: (r.proforma_number as string) ?? null,
    })),
  });
});

money.get('/receivables/suggest', async (c) => {
  const q = c.req.query();
  const customerId = q.customer_id && UUID.safeParse(q.customer_id).success ? q.customer_id : null;
  const projectId = q.project_id && UUID.safeParse(q.project_id).success ? q.project_id : null;
  const amount = q.amount_cents ? Number(q.amount_cents) : null;
  return c.json({ receivables: await suggestReceivables({ customerId, projectId, amountCents: Number.isFinite(amount) ? amount : null }) });
});

const createReceivableSchema = z.object({
  customer_id: UUID,
  project_id: UUID.nullable().optional(),
  quote_id: UUID.nullable().optional(),
  description: z.string().min(1).max(300),
  amount_cents: z.number().int().positive(),
  due_on: DATE.nullable().optional(),
  kind: z.enum(RECEIVABLE_KINDS).optional(),
}).strict();

money.post('/receivables', async (c) => {
  const data = await body(c, createReceivableSchema);
  if (data instanceof Response) return data;
  try {
    const receivable = await createReceivable({
      customerId: data.customer_id,
      projectId: data.project_id ?? null,
      quoteId: data.quote_id ?? null,
      description: data.description,
      amountCents: data.amount_cents,
      dueOn: data.due_on ?? null,
      kind: data.kind,
      createdBy: currentUserId(c),
    });
    return c.json({ receivable }, 201);
  } catch (err) {
    return fail(c, err);
  }
});

money.get('/receivables/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'id non valido' }, 400);
  const receivable = await getReceivable(id);
  if (!receivable) return c.json({ error: 'Credito non trovato' }, 404);
  const [names] = await sql`
    SELECT (SELECT COALESCE(company_name, contact_name) FROM customers WHERE id = ${receivable.customer_id}) AS customer_name,
           (SELECT name FROM client_projects WHERE id = ${receivable.project_id}) AS project_name,
           (SELECT number FROM proformas WHERE id = ${receivable.proforma_id}) AS proforma_number
  `;
  const allocations = await sql`
    SELECT a.payment_id, a.amount_cents, a.created_at, p.received_on, p.method, p.description
    FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
    WHERE a.receivable_id = ${id} ORDER BY p.received_on
  `;
  return c.json({
    receivable: {
      ...receivable,
      customer_name: names?.customer_name ?? null,
      project_name: names?.project_name ?? null,
      proforma_number: names?.proforma_number ?? null,
    },
    allocations: allocations.map((a) => ({ ...a, amount_cents: Number(a.amount_cents), received_on: romeDate(a.received_on as Date) })),
  });
});

money.patch('/receivables/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'id non valido' }, 400);
  const data = await body(c, z.object({
    description: z.string().min(1).max(300).optional(),
    amount_cents: z.number().int().positive().optional(),
    due_on: DATE.nullable().optional(),
    project_id: UUID.nullable().optional(),
  }).strict());
  if (data instanceof Response) return data;
  try {
    return c.json({ receivable: await updateReceivable(id, data) });
  } catch (err) {
    return fail(c, err);
  }
});

money.post('/receivables/:id/cancel', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'id non valido' }, 400);
  const data = await body(c, z.object({ reason: z.string().min(3).max(300) }).strict());
  if (data instanceof Response) return data;
  try {
    return c.json({ receivable: await cancelReceivable(id, data.reason) });
  } catch (err) {
    return fail(c, err);
  }
});

// ─── Indicatori ───────────────────────────────

money.get('/kpi', async (c) => {
  const q = c.req.query();
  const year = currentRomeYear();
  const from = q.from && DATE.safeParse(q.from).success ? q.from : `${year}-01-01`;
  const to = q.to && DATE.safeParse(q.to).success ? q.to : `${year}-12-31`;
  const filters = {
    customerId: q.customer_id && UUID.safeParse(q.customer_id).success ? q.customer_id : undefined,
    projectId: q.project_id && UUID.safeParse(q.project_id).success ? q.project_id : undefined,
  };
  const today = romeDate();
  const monthStart = `${today.slice(0, 7)}-01`;
  const [collected, thisMonth, receivables, mrr] = await Promise.all([
    collectedSummary({ from, to }, filters),
    collectedSummary({ from: monthStart, to: today }, filters),
    receivablesSummary(filters),
    mrrCents(),
  ]);
  return c.json({
    collected,
    this_month_cents: thisMonth.total_cents,
    receivables,
    mrr_cents: mrr.mrr_cents,
    active_subscriptions: mrr.active_subscriptions,
  });
});

/** Riepilogo per la scheda cliente: incassato (sempre e anno), crediti, ultimi incassi. */
money.get('/customers/:id/summary', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'id non valido' }, 400);
  const year = currentRomeYear();
  const [allTime, thisYear, receivables] = await Promise.all([
    revenueByCustomer([id]),
    collectedSummary(yearPeriod(year), { customerId: id }),
    receivablesSummary({ customerId: id }),
  ]);
  return c.json({
    customer_id: id,
    revenue_cents: allTime.get(id) ?? 0,
    year,
    year_revenue_cents: thisYear.total_cents,
    receivables,
  });
});

// ─── Import dello storico (anteprima e conferma) ───────────────────────────

money.get('/import/preview', async (c) => c.json(await previewImport()));

money.post('/import/apply', async (c) => {
  const data = await body(c, z.object({ keys: z.array(z.string().min(3).max(120)).min(1).max(500) }).strict());
  if (data instanceof Response) return data;
  return c.json(await applyImport(data.keys, currentUserId(c)));
});
