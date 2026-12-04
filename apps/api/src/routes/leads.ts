import { Hono } from 'hono';
import { sql, jsonb } from '../db';
import { findOrCreateCustomerForLead } from '../lib/customers/resolve-for-lead';
import { withoutCustomerInternals } from '../lib/customers/embed';

export const leads = new Hono();

// GET /api/leads — list all leads
leads.get('/', async (c) => {
  const status = c.req.query('status');

  let rows;
  if (status) {
    rows = await sql`
      SELECT * FROM leads
      WHERE status = ${status}
      ORDER BY created_at DESC
    `;
  } else {
    rows = await sql`
      SELECT * FROM leads
      ORDER BY
        CASE status
          WHEN 'new' THEN 0
          WHEN 'contacted' THEN 1
          WHEN 'proposal' THEN 2
          WHEN 'negotiation' THEN 3
          WHEN 'won' THEN 4
          WHEN 'lost' THEN 5
        END,
        created_at DESC
    `;
  }

  return c.json({ leads: rows });
});

// GET /api/leads/:id — get single lead
leads.get('/:id', async (c) => {
  const { id } = c.req.param();
  const rows = await sql`SELECT * FROM leads WHERE id = ${id}`;
  if (!rows.length) return c.json({ error: 'Lead non trovato' }, 404);
  return c.json({ lead: rows[0] });
});

// POST /api/leads — create lead
leads.post('/', async (c) => {
  const body = await c.req.json();
  const { name, email, phone, company, source, status, estimated_value, notes, tags } = body;

  if (!name) return c.json({ error: 'Nome richiesto' }, 400);

  const rows = await sql`
    INSERT INTO leads (name, email, phone, company, source, status, estimated_value, notes, tags)
    VALUES (
      ${name},
      ${email || null},
      ${phone || null},
      ${company || null},
      ${source || 'manual'},
      ${status || 'new'},
      ${estimated_value || null},
      ${notes || null},
      ${tags || []}
    )
    RETURNING *
  `;

  return c.json({ lead: rows[0] }, 201);
});

// PUT /api/leads/:id — update lead
leads.put('/:id', async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json();
  const { name, email, phone, company, source, status, estimated_value, notes, tags, lost_reason } = body;

  const rows = await sql`
    UPDATE leads SET
      name = COALESCE(${name || null}, name),
      email = ${email !== undefined ? email : sql`email`},
      phone = ${phone !== undefined ? phone : sql`phone`},
      company = ${company !== undefined ? company : sql`company`},
      source = COALESCE(${source || null}, source),
      status = COALESCE(${status || null}, status),
      estimated_value = ${estimated_value !== undefined ? estimated_value : sql`estimated_value`},
      notes = ${notes !== undefined ? notes : sql`notes`},
      tags = COALESCE(${tags || null}, tags),
      lost_reason = ${lost_reason !== undefined ? lost_reason : sql`lost_reason`},
      updated_at = now()
    WHERE id = ${id}
    RETURNING *
  `;

  if (!rows.length) return c.json({ error: 'Lead non trovato' }, 404);
  return c.json({ lead: rows[0] });
});

// PATCH /api/leads/:id/status — quick status change (drag & drop)
leads.patch('/:id/status', async (c) => {
  const { id } = c.req.param();
  const { status } = await c.req.json();

  const validStatuses = ['new', 'contacted', 'proposal', 'negotiation', 'won', 'lost'];
  if (!validStatuses.includes(status)) {
    return c.json({ error: 'Stato non valido' }, 400);
  }

  const rows = await sql`
    UPDATE leads SET status = ${status}, updated_at = now()
    WHERE id = ${id}
    RETURNING *
  `;

  if (!rows.length) return c.json({ error: 'Lead non trovato' }, 404);
  return c.json({ lead: rows[0] });
});

// DELETE /api/leads/:id — delete lead
leads.delete('/:id', async (c) => {
  const { id } = c.req.param();
  const rows = await sql`DELETE FROM leads WHERE id = ${id} RETURNING id`;
  if (!rows.length) return c.json({ error: 'Lead non trovato' }, 404);
  return c.json({ success: true });
});

// POST /api/leads/:id/convert — convert lead to customer + project
leads.post('/:id/convert', async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json().catch(() => ({}));
  const { project_name, project_type } = body as { project_name?: string; project_type?: string };

  // Cliente, progetto e chiusura del lead insieme: un errore a metà non deve
  // lasciare un cliente orfano con il lead ancora aperto. Idempotente: una
  // seconda conversione riusa cliente e progetto già creati.
  const result = await sql.begin(async (txSql: any) => {
    const [lead] = await txSql`SELECT * FROM leads WHERE id = ${id} FOR UPDATE`;
    if (!lead) return null;

    const { customer, created } = await findOrCreateCustomerForLead(txSql, lead);

    let project = null;
    if (lead.converted_project_id) {
      [project] = await txSql`SELECT * FROM client_projects WHERE id = ${lead.converted_project_id}`;
    }
    if (!project && project_name) {
      [project] = await txSql`
        INSERT INTO client_projects (customer_id, name, project_type, status, priority)
        VALUES (${customer.id}, ${project_name}, ${project_type || 'website'}, 'draft', 5)
        RETURNING *
      `;
    }

    await txSql`
      UPDATE leads SET
        status = 'won',
        converted_customer_id = ${customer.id},
        converted_project_id = ${project?.id || null},
        updated_at = now()
      WHERE id = ${id}
    `;

    return { customer, project, customer_created: created };
  });

  if (!result) return c.json({ error: 'Lead non trovato' }, 404);
  return c.json({
    customer: withoutCustomerInternals(result.customer),
    project: result.project,
    customer_created: result.customer_created,
  });
});

leads.post('/:id/convert-to-quote', async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const items = Array.isArray(body.items) ? body.items : [];
  const validUntil = typeof body.valid_until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.valid_until) ? body.valid_until : null;

  // Lead bloccato: un doppio clic non crea due preventivi. Se la trattativa
  // ha già una bozza aperta si riapre quella.
  const result = await sql.begin(async (txSql: any) => {
    const [lead] = await txSql`SELECT * FROM leads WHERE id = ${id} FOR UPDATE`;
    if (!lead) return { __error: 'Lead non trovato', __status: 404 };

    const { customer } = await findOrCreateCustomerForLead(txSql, lead);

    const [existing] = await txSql`
      SELECT * FROM quotes WHERE lead_id = ${lead.id} AND status = 'draft'
      ORDER BY created_at DESC LIMIT 1
    `;
    const [quote] = existing ? [existing] : await txSql`
      INSERT INTO quotes (customer_id, lead_id, title, items, valid_until, status)
      VALUES (
        ${customer.id},
        ${lead.id},
        ${typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'Preventivo per ' + lead.name},
        ${jsonb(items)},
        ${validUntil},
        'draft'
      )
      RETURNING *
    `;

    // 'proposal' è lo stato della pipeline per "preventivo in corso" (mai
    // all'indietro: una trattativa già vinta o persa resta com'è).
    await txSql`
      UPDATE leads
      SET status = CASE WHEN status IN ('new', 'contacted') THEN 'proposal' ELSE status END,
          converted_customer_id = ${customer.id},
          updated_at = now()
      WHERE id = ${lead.id}
    `;

    return { customer, quote, existing: Boolean(existing) };
  });

  if (result.__error) return c.json({ error: result.__error }, 404);
  return c.json(
    { ...result, customer: result.customer ? withoutCustomerInternals(result.customer) : null },
    result.existing ? 200 : 201,
  );
});
