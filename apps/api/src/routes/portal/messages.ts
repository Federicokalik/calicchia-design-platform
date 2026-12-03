import { Hono } from 'hono';
import { sql, jsonb } from '../../db';
import { fail } from '../../lib/responses';
import { portalAuth, type PortalEnv } from './auth';
import { logger } from '../../lib/logger';

const log = logger.child({ scope: 'portal-messages' });

export const messagesRoutes = new Hono<PortalEnv>();

// ── Get messages for a project ───────────────────────────
messagesRoutes.get('/projects/:id/messages', portalAuth, async (c) => {
  const role = c.get('actor_role');
  const actorId = c.get('actor_id');
  const projectId = c.req.param('id');
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') || '50')));
  const before = c.req.query('before'); // cursor-based pagination
  const accessFilter = role === 'collaborator'
    ? sql`id = ${projectId} AND collaborator_id = ${actorId}`
    : sql`id = ${projectId} AND customer_id = ${c.get('customer_id') as string} AND visible_to_client = true`;

  const [project] = await sql`
    SELECT id FROM client_projects
    WHERE ${accessFilter}
    LIMIT 1
  ` as Array<{ id: string }>;

  if (!project) return c.json({ error: 'Progetto non trovato' }, 404);

  const beforeFilter = before
    ? sql`AND pc.created_at < ${before}`
    : sql``;

  // Audit B-013: customer_id NULL meant both 'admin' and 'collaborator' got
  // labelled 'admin' on the client side. Now we discriminate via EXISTS on
  // collaborators by name so the badge reads correctly. Slight perf cost
  // (per-row subquery) is acceptable for a per-project thread.
  const messages = await sql`
    SELECT pc.id, pc.content, pc.sender_name, pc.is_internal,
           pc.created_at, pc.updated_at,
           CASE
             WHEN pc.customer_id IS NOT NULL THEN 'client'
             WHEN EXISTS (
               SELECT 1 FROM collaborators
               WHERE name = pc.sender_name OR company = pc.sender_name
             ) THEN 'collaborator'
             ELSE 'admin'
           END AS sender_type,
           pc.attachments
    FROM project_comments pc
    WHERE pc.project_id = ${projectId}
      AND pc.is_internal = false
      -- I commenti ai task sono note di lavoro, non messaggi al cliente.
      AND pc.task_id IS NULL
      ${beforeFilter}
    ORDER BY pc.created_at DESC
    LIMIT ${limit}
  ` as Array<Record<string, unknown>>;

  // Mark only the just-returned non-client messages as read. Audit B-018:
  // the previous query marked every admin/collab row regardless of paging
  // window — paginating to old messages would also clear unread badges on
  // newer ones the client hasn't seen. Scope by id; sender_type was added
  // to the SELECT above so we can filter without re-querying customer_id.
  const justReturnedIds = messages
    .filter((m) => m.sender_type !== 'client')
    .map((m) => String(m.id))
    .filter((id) => /^[a-f0-9-]{36}$/i.test(id));
  if (justReturnedIds.length > 0) {
    await sql`
      UPDATE project_comments SET is_read = true
      WHERE project_id = ${projectId}
        AND is_internal = false
        AND task_id IS NULL
        AND is_read = false
        AND id = ANY(${justReturnedIds}::uuid[])
    `;
  }

  return c.json({ messages: messages.reverse() }); // chronological order
});

// ── Send a message as client ─────────────────────────────
messagesRoutes.post('/projects/:id/messages', portalAuth, async (c) => {
  const role = c.get('actor_role');
  const actorId = c.get('actor_id');
  const customerId = c.get('customer_id');
  const projectId = c.req.param('id');
  const { content, attachment_url, attachment_name } = await c.req.json();

  if (!content?.trim()) fail('Il messaggio non puo\' essere vuoto', 400);
  if (content.length > 5000) fail('Messaggio troppo lungo (max 5000 caratteri)', 400);
  if (attachment_url && !/^https?:\/\//.test(attachment_url)) fail('URL allegato non valido', 400);

  const accessFilter = role === 'collaborator'
    ? sql`cp.id = ${projectId} AND cp.collaborator_id = ${actorId}`
    : sql`cp.id = ${projectId} AND cp.customer_id = ${customerId as string} AND cp.visible_to_client = true`;

  const [project] = await sql`
    SELECT cp.id, cp.name, cp.customer_id FROM client_projects cp
    WHERE ${accessFilter}
    LIMIT 1
  ` as Array<{ id: string; name: string; customer_id: string }>;

  if (!project) fail('Progetto non trovato', 404);

  const [sender] = role === 'collaborator'
    ? await sql`
        SELECT name AS contact_name, company AS company_name FROM collaborators WHERE id = ${actorId} LIMIT 1
      ` as Array<{ contact_name: string | null; company_name: string | null }>
    : await sql`
        SELECT contact_name, company_name FROM customers WHERE id = ${customerId as string} LIMIT 1
      ` as Array<{ contact_name: string | null; company_name: string | null }>;

  const senderName = sender?.contact_name || (role === 'collaborator' ? 'Collaboratore' : 'Cliente');

  const attachments = attachment_url
    ? jsonb([{ url: attachment_url, name: attachment_name || 'Allegato' }])
    : null;

  const [message] = await sql`
    INSERT INTO project_comments (project_id, customer_id, content, sender_name, is_internal, attachments)
    VALUES (${projectId}, ${role === 'client' ? customerId! : null}, ${content.trim()}, ${senderName}, false, ${attachments})
    RETURNING id, content, sender_name, created_at
  ` as Array<Record<string, unknown>>;

  await sql`
    INSERT INTO timeline_events (project_id, customer_id, type, title, description, actor_type)
    VALUES (${projectId}, ${project.customer_id}, 'message', ${'Messaggio da ' + senderName}, ${content.trim().substring(0, 200)}, ${role === 'collaborator' ? 'collaborator' : 'client'})
  `;

  // Send Telegram notification (audit B-026: was swallowed silently; if the
  // bot token gets revoked we want a server log instead of dark failure).
  try {
    const { notifyTelegram } = await import('../../lib/telegram');
    await notifyTelegram(
      'Nuovo messaggio dal cliente',
      `Da: ${sender?.company_name || senderName}\nProgetto: ${project.name}\n"${content.trim().substring(0, 300)}"`
    );
  } catch (err) {
    log.warn({ err, projectId }, 'telegram notify failed');
  }

  return c.json({ message: { ...message, sender_type: role === 'collaborator' ? 'collaborator' : 'client' } }, 201);
});
