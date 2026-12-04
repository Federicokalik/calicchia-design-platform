import { Hono } from 'hono';
import { z } from 'zod';
import { sql } from '../db';

/**
 * Note della scheda cliente. Fase 5: stanno in `notes` (collegate al
 * cliente: linked_type 'customer'), insieme alle note del Second Brain, così
 * sono una lista sola e ricercabile; customer_notes non esiste più. Le
 * risposte mantengono la forma di prima (content, type) per i client.
 */
export const customerNotes = new Hono();

const UUID = z.string().uuid();

function present(row: Record<string, unknown>) {
  const tags = Array.isArray(row.tags) ? (row.tags as string[]) : [];
  return {
    id: row.id,
    customer_id: row.linked_id,
    content: (row.raw_markdown as string | null) ?? (row.title as string),
    type: tags[0] ?? 'note',
    title: row.title,
    source: row.source,
    is_pinned: row.is_pinned,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// GET /api/customer-notes?customer_id=xxx
customerNotes.get('/', async (c) => {
  const customerId = c.req.query('customer_id');
  if (!customerId || !UUID.safeParse(customerId).success) return c.json({ error: 'customer_id richiesto' }, 400);

  const notes = await sql`
    SELECT * FROM notes
    WHERE linked_type = 'customer' AND linked_id = ${customerId} AND deleted_at IS NULL
    ORDER BY is_pinned DESC, created_at DESC
  `;

  return c.json({ notes: notes.map(present) });
});

const createSchema = z.object({
  customer_id: UUID,
  content: z.string().trim().min(1).max(20000),
  type: z.string().trim().max(40).optional(),
}).strict();

// POST /api/customer-notes
customerNotes.post('/', async (c) => {
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'customer_id e content richiesti' }, 400);
  const { customer_id, content, type } = parsed.data;
  const [customer] = await sql`SELECT id FROM customers WHERE id = ${customer_id}`;
  if (!customer) return c.json({ error: 'Cliente non trovato' }, 404);
  const title = content.split('\n')[0].replace(/^#+\s*/, '').trim().slice(0, 80) || 'Nota';

  const [row] = await sql`
    INSERT INTO notes (title, raw_markdown, source, tags, linked_type, linked_id)
    VALUES (${title}, ${content}, 'customer_note', ${[type || 'note']}, 'customer', ${customer_id})
    RETURNING *
  `;

  return c.json({ note: present(row) }, 201);
});

// DELETE /api/customer-notes/:id — nel cestino delle note (ripristinabile).
customerNotes.delete('/:id', async (c) => {
  const { id } = c.req.param();
  if (!UUID.safeParse(id).success) return c.json({ error: 'Id non valido' }, 400);
  await sql`UPDATE notes SET deleted_at = now() WHERE id = ${id} AND linked_type = 'customer'`;
  return c.json({ success: true });
});
