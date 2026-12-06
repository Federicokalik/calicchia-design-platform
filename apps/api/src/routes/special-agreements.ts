/**
 * Peperoni (special_agreements, migrazione 192): i lavori che non fatturi tu,
 * ognuno con il suo accordo (gratuito, permuta, fatturato da terzi, compenso
 * rinviato, Pepperoni). È un promemoria: gli incassi restano nel registro e,
 * quando arrivano, si fatturano.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { sql } from '../db';
import { currentUserId } from '../lib/auth/current-user';

export const SPECIAL_AGREEMENT_KINDS = ['free', 'barter', 'third_party', 'deferred', 'pepperoni'] as const;

const UUID = z.string().uuid();
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));

const baseSchema = {
  title: z.string().trim().min(1).max(200),
  kind: z.enum(SPECIAL_AGREEMENT_KINDS),
  status: z.enum(['open', 'closed']).optional(),
  customer_id: UUID.nullable().optional(),
  project_id: UUID.nullable().optional(),
  work_date: DATE.nullable().optional(),
  value_cents: z.number().int().min(0).max(100_000_000).nullable().optional(),
  counterpart: text(2000),
  reminder_on: DATE.nullable().optional(),
  notes: text(10_000),
};

const createSchema = z.object(baseSchema).strict();
const updateSchema = z.object(baseSchema).partial().strict();

const SELECT = sql`
  SELECT a.id, a.title, a.kind, a.status, a.customer_id, a.project_id,
         a.work_date::text AS work_date, a.value_cents, a.counterpart,
         a.reminder_on::text AS reminder_on, a.notes, a.created_at, a.updated_at,
         COALESCE(NULLIF(c.company_name, ''), c.contact_name) AS customer_name,
         p.name AS project_name
  FROM special_agreements a
  LEFT JOIN customers c ON c.id = a.customer_id
  LEFT JOIN client_projects p ON p.id = a.project_id
`;

async function parse<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T> | Response> {
  const raw = await c.req.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'Dati non validi', details: parsed.error.flatten() }, 400);
  return parsed.data;
}

/** Cliente e progetto devono esistere, e il progetto essere del cliente. */
async function checkLinks(customerId: string | null | undefined, projectId: string | null | undefined): Promise<string | null> {
  if (customerId) {
    const [c] = await sql`SELECT 1 FROM customers WHERE id = ${customerId}`;
    if (!c) return 'Cliente non trovato';
  }
  if (projectId) {
    const [p] = await sql`SELECT customer_id FROM client_projects WHERE id = ${projectId} AND deleted_at IS NULL`;
    if (!p) return 'Progetto non trovato';
    if (customerId && p.customer_id && p.customer_id !== customerId) return 'Il progetto è di un altro cliente';
  }
  return null;
}

export const specialAgreements = new Hono();

specialAgreements.get('/', async (c) => {
  const kind = c.req.query('kind');
  const status = c.req.query('status');
  const customerId = c.req.query('customer_id');
  const q = c.req.query('q')?.trim();
  if (kind && !(SPECIAL_AGREEMENT_KINDS as readonly string[]).includes(kind)) return c.json({ error: 'Tipo non valido' }, 400);
  if (status && status !== 'open' && status !== 'closed') return c.json({ error: 'Stato non valido' }, 400);
  if (customerId && !UUID.safeParse(customerId).success) return c.json({ error: 'Cliente non valido' }, 400);
  const rows = await sql`
    ${SELECT}
    WHERE 1 = 1
      ${kind ? sql`AND a.kind = ${kind}` : sql``}
      ${status ? sql`AND a.status = ${status}` : sql``}
      ${customerId ? sql`AND a.customer_id = ${customerId}` : sql``}
      ${q ? sql`AND (a.title ILIKE ${'%' + q + '%'} OR a.counterpart ILIKE ${'%' + q + '%'} OR a.notes ILIKE ${'%' + q + '%'})` : sql``}
    ORDER BY (a.status = 'open') DESC, a.reminder_on ASC NULLS LAST, COALESCE(a.work_date, a.created_at::date) DESC
    LIMIT 500
  `;
  const [totals] = await sql`
    SELECT count(*) FILTER (WHERE status = 'open')::int AS open,
           count(*) FILTER (WHERE status = 'open' AND reminder_on <= (now() AT TIME ZONE 'Europe/Rome')::date)::int AS due,
           COALESCE(sum(value_cents) FILTER (WHERE status = 'open'), 0)::bigint AS open_value_cents
    FROM special_agreements
  `;
  return c.json({ agreements: rows, totals: { ...totals, open_value_cents: Number(totals.open_value_cents) } });
});

specialAgreements.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'Accordo non trovato' }, 404);
  const [row] = await sql`${SELECT} WHERE a.id = ${id}`;
  if (!row) return c.json({ error: 'Accordo non trovato' }, 404);
  return c.json({ agreement: row });
});

specialAgreements.post('/', async (c) => {
  const input = await parse(c, createSchema);
  if (input instanceof Response) return input;
  const problem = await checkLinks(input.customer_id, input.project_id);
  if (problem) return c.json({ error: problem }, 422);
  const [row] = await sql`
    INSERT INTO special_agreements ${sql({
      title: input.title,
      kind: input.kind,
      status: input.status ?? 'open',
      customer_id: input.customer_id ?? null,
      project_id: input.project_id ?? null,
      work_date: input.work_date ?? null,
      value_cents: input.value_cents ?? null,
      counterpart: input.counterpart ?? null,
      reminder_on: input.reminder_on ?? null,
      notes: input.notes ?? null,
      created_by: currentUserId(c) ?? null,
    })}
    RETURNING id
  `;
  const [agreement] = await sql`${SELECT} WHERE a.id = ${row.id}`;
  return c.json({ agreement }, 201);
});

specialAgreements.patch('/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'Accordo non trovato' }, 404);
  const input = await parse(c, updateSchema);
  if (input instanceof Response) return input;
  if (!Object.keys(input).length) return c.json({ error: 'Nessun campo da aggiornare' }, 400);
  const [current] = await sql`SELECT customer_id, project_id FROM special_agreements WHERE id = ${id}`;
  if (!current) return c.json({ error: 'Accordo non trovato' }, 404);
  const customerId = input.customer_id !== undefined ? input.customer_id : current.customer_id;
  const projectId = input.project_id !== undefined ? input.project_id : current.project_id;
  if (input.customer_id !== undefined || input.project_id !== undefined) {
    const problem = await checkLinks(customerId, projectId);
    if (problem) return c.json({ error: problem }, 422);
  }
  const patch: Record<string, unknown> = { ...input, updated_at: new Date() };
  await sql`UPDATE special_agreements SET ${sql(patch)} WHERE id = ${id}`;
  const [agreement] = await sql`${SELECT} WHERE a.id = ${id}`;
  return c.json({ agreement });
});

specialAgreements.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'Accordo non trovato' }, 404);
  const rows = await sql`DELETE FROM special_agreements WHERE id = ${id} RETURNING id`;
  if (!rows.length) return c.json({ error: 'Accordo non trovato' }, 404);
  return c.json({ deleted: true });
});
