import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { sql } from '../db';
import {
  PERSON_ROLES,
  PeopleError,
  addCustomerPerson,
  listCustomerPeople,
  personOverview,
  removeCustomerPerson,
  searchPeople,
  updateCustomerPerson,
  updatePerson,
} from '../lib/people/service';
import { revokeIdentity, rotateIdentityCode } from '../lib/people/portal';

/**
 * Persone (fase 5): rubrica unica e persone del cliente con i ruoli.
 *
 *   /api/people                      ricerca, scheda della persona
 *   /api/customers/:id/people        persone del cliente, ruoli, accesso al portale
 *   /api/customers/:id/overview      scheda 360°: persone, trattative, conversazioni,
 *                                    posta, preventivi, proforma, fatture, note
 */
export const people = new Hono();
export const customerPeople = new Hono();

const UUID = z.string().uuid();
const ROLE = z.enum(PERSON_ROLES);

function fail(c: Context, err: unknown) {
  if (err instanceof PeopleError) return c.json({ error: err.message }, err.status);
  const e = err as { code?: string };
  if (e?.code === '22P02') return c.json({ error: 'Id non valido' }, 400);
  if (e?.code === '23505') return c.json({ error: 'Email già di un\'altra persona' }, 409);
  throw err;
}

async function body<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'Dati non validi', details: parsed.error.issues }, 400);
  return parsed.data;
}

function portalBaseUrl(): string {
  return (process.env.PORTAL_URL || process.env.SITE_URL || 'https://calicchia.design').replace(/\/$/, '');
}

// ─── Rubrica ───────────────────────────────

people.get('/', async (c) => {
  const q = c.req.query('q') ?? '';
  const limit = parseInt(c.req.query('limit') ?? '20') || 20;
  return c.json({ people: await searchPeople(q, limit) });
});

people.get('/:id', async (c) => {
  try {
    return c.json(await personOverview(c.req.param('id')));
  } catch (err) {
    return fail(c, err);
  }
});

const personPatch = z.object({
  full_name: z.string().trim().min(1).max(200).optional(),
  email: z.string().trim().max(320).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
}).strict();

people.patch('/:id', async (c) => {
  const input = await body(c, personPatch);
  if (input instanceof Response) return input;
  try {
    return c.json({ person: await updatePerson(c.req.param('id'), input) });
  } catch (err) {
    return fail(c, err);
  }
});

// ─── Persone del cliente ───────────────────────────────

customerPeople.get('/:id/people', async (c) => {
  if (!UUID.safeParse(c.req.param('id')).success) return c.json({ error: 'Id non valido' }, 400);
  return c.json({ people: await listCustomerPeople(c.req.param('id')) });
});

const addSchema = z.object({
  person_id: UUID.optional(),
  full_name: z.string().trim().max(200).optional(),
  email: z.string().trim().max(320).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  roles: z.array(ROLE).max(4).optional(),
  is_primary: z.boolean().optional(),
}).strict();

customerPeople.post('/:id/people', async (c) => {
  const input = await body(c, addSchema);
  if (input instanceof Response) return input;
  try {
    return c.json({ person: await addCustomerPerson(c.req.param('id'), input) }, 201);
  } catch (err) {
    return fail(c, err);
  }
});

const updateSchema = z.object({
  roles: z.array(ROLE).max(4).optional(),
  is_primary: z.boolean().optional(),
  full_name: z.string().trim().min(1).max(200).optional(),
  email: z.string().trim().max(320).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
}).strict();

customerPeople.patch('/:id/people/:personId', async (c) => {
  const input = await body(c, updateSchema);
  if (input instanceof Response) return input;
  try {
    return c.json({ person: await updateCustomerPerson(c.req.param('id'), c.req.param('personId'), input) });
  } catch (err) {
    return fail(c, err);
  }
});

customerPeople.delete('/:id/people/:personId', async (c) => {
  try {
    await removeCustomerPerson(c.req.param('id'), c.req.param('personId'));
    return c.json({ removed: true });
  } catch (err) {
    return fail(c, err);
  }
});

/** Nuovo codice del portale per la persona (mostrato una volta sola). */
customerPeople.post('/:id/people/:personId/portal-code', async (c) => {
  try {
    const { code } = await rotateIdentityCode(c.req.param('id'), c.req.param('personId'));
    return c.json({ portal_access_code: code, link: `${portalBaseUrl()}/clienti/p/${encodeURIComponent(code)}` });
  } catch (err) {
    return fail(c, err);
  }
});

customerPeople.delete('/:id/people/:personId/portal-access', async (c) => {
  try {
    if (!(await revokeIdentity(c.req.param('id'), c.req.param('personId')))) {
      return c.json({ error: 'La persona non ha un accesso al portale' }, 404);
    }
    return c.json({ revoked: true });
  } catch (err) {
    return fail(c, err);
  }
});

// ─── Scheda 360° ───────────────────────────────

customerPeople.get('/:id/overview', async (c) => {
  const id = c.req.param('id');
  if (!UUID.safeParse(id).success) return c.json({ error: 'Id non valido' }, 400);
  const [exists] = await sql`SELECT id FROM customers WHERE id = ${id}`;
  if (!exists) return c.json({ error: 'Cliente non trovato' }, 404);
  const personIds = sql`(SELECT person_id FROM customer_people WHERE customer_id = ${id})`;
  const [peopleRows, leads, conversations, emails, quotes, proformas, einvoices, notes] = await Promise.all([
    listCustomerPeople(id),
    sql`
      SELECT l.id, l.name, l.status, l.source, l.estimated_value, l.person_id, l.created_at, l.updated_at,
             (l.customer_id = ${id} OR l.converted_customer_id = ${id}) AS of_customer
      FROM leads l
      WHERE (l.customer_id = ${id} OR l.converted_customer_id = ${id} OR l.person_id IN ${personIds}) AND l.anonymized_at IS NULL
      ORDER BY l.created_at DESC LIMIT 50
    `,
    sql`
      SELECT id, phone, contact_name, person_id, last_message_at, last_message_preview, unread_count, status
      FROM whatsapp_conversations
      WHERE customer_id = ${id} OR person_id IN ${personIds}
      ORDER BY last_message_at DESC NULLS LAST LIMIT 20
    `,
    sql`
      SELECT m.id, m.subject, m.from_addr, m.from_name, m.received_at, m.snippet, count(*) OVER() AS total
      FROM email_links el JOIN email_messages m ON m.id = el.message_id
      WHERE el.entity_type = 'cliente' AND el.entity_id = ${id}
      ORDER BY m.received_at DESC NULLS LAST LIMIT 20
    `,
    sql`
      SELECT id, title, status, total, currency, sent_at, signed_at, valid_until, project_id, created_at
      FROM quotes_v2 WHERE customer_id = ${id} ORDER BY created_at DESC LIMIT 20
    `,
    sql`
      SELECT id, number, status, total_cents, issue_date::text AS issue_date, due_date::text AS due_date, paid_at
      FROM proformas WHERE customer_id = ${id} ORDER BY created_at DESC LIMIT 20
    `,
    sql`
      SELECT id, document_type, status, number, issue_date::text AS issue_date, total_cents, sdi_state
      FROM e_invoices WHERE customer_id = ${id} ORDER BY COALESCE(issue_date, created_at::date) DESC, created_at DESC LIMIT 20
    `,
    sql`
      SELECT id, title, raw_markdown, source, tags, is_pinned, created_at, updated_at
      FROM notes WHERE linked_type = 'customer' AND linked_id = ${id} AND deleted_at IS NULL
      ORDER BY is_pinned DESC, created_at DESC LIMIT 50
    `,
  ]);
  return c.json({
    people: peopleRows,
    leads,
    conversations,
    emails: emails.map(({ total: _t, ...m }) => m),
    emails_total: emails.length ? Number(emails[0].total) : 0,
    quotes: quotes.map((q) => ({ ...q, total: q.total === null ? null : Number(q.total) })),
    proformas: proformas.map((p) => ({ ...p, total_cents: Number(p.total_cents) })),
    einvoices: einvoices.map((e) => ({ ...e, total_cents: Number(e.total_cents) })),
    notes,
  });
});
