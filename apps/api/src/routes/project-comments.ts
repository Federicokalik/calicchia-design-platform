import { Hono } from 'hono';
import { sql } from '../db';
import { pickAllowedFields } from '../lib/http/allowed-fields';

/**
 * Commenti del progetto lato admin.
 *
 * Canali (migrazione 184): 'client' è la conversazione con il cliente (il
 * portale legge solo questa), 'internal' le note interne. Qui si scrive solo
 * sul canale interno e sui task (sempre interni): i messaggi al cliente passano
 * da POST /api/portal-admin/projects/:id/messages, che avvisa anche il cliente.
 * In lettura si possono chiedere entrambi i canali (?channel=client|internal).
 */
export const projectComments = new Hono();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

projectComments.get('/', async (c) => {
  const projectId = c.req.query('project_id');
  const taskId = c.req.query('task_id');
  const channel = c.req.query('channel');

  if (taskId && !UUID_RE.test(taskId)) return c.json({ error: 'task_id non valido' }, 400);
  if (projectId && !UUID_RE.test(projectId)) return c.json({ error: 'project_id non valido' }, 400);
  if (!taskId && !projectId) return c.json({ error: 'project_id o task_id richiesto' }, 400);
  if (channel && channel !== 'client' && channel !== 'internal') return c.json({ error: 'channel: client o internal' }, 400);

  const scope = taskId
    ? sql`pc.task_id = ${taskId}`
    : sql`pc.project_id = ${projectId!} AND pc.task_id IS NULL`;
  const channelFilter = channel ? sql`AND pc.channel = ${channel}` : sql``;

  const rows = await sql`
    SELECT pc.*, p.email AS user_email
    FROM project_comments pc
    JOIN client_projects cp ON cp.id = pc.project_id AND cp.deleted_at IS NULL
    LEFT JOIN profiles p ON p.id = pc.user_id
    WHERE ${scope} ${channelFilter}
    ORDER BY pc.created_at ASC
  `;

  return c.json({ comments: rows });
});

projectComments.post('/', async (c) => {
  const body = pickAllowedFields(
    await c.req.json(),
    ['project_id', 'task_id', 'user_id', 'content', 'channel'],
    { entity: 'il commento' },
  );

  if (!body.project_id || !body.user_id || typeof body.content !== 'string' || !body.content.trim()) {
    return c.json({ error: 'project_id, user_id e content richiesti' }, 400);
  }
  if (body.channel !== undefined && body.channel !== 'internal') {
    return c.json({ error: 'I messaggi al cliente si inviano da /api/portal-admin/projects/:id/messages' }, 400);
  }

  const [project] = await sql`
    SELECT id FROM client_projects WHERE id = ${String(body.project_id)} AND deleted_at IS NULL
  `;
  if (!project) return c.json({ error: 'Progetto non trovato' }, 404);
  if (body.task_id) {
    const [task] = await sql`
      SELECT 1 FROM project_tasks WHERE id = ${String(body.task_id)} AND project_id = ${String(body.project_id)}
    `;
    if (!task) return c.json({ error: 'Il task non è di questo progetto' }, 400);
  }

  // customer_id resta NULL: è il portale a scrivere i messaggi del cliente.
  const [comment] = await sql`
    INSERT INTO project_comments (project_id, task_id, user_id, content, channel, customer_id)
    VALUES (${String(body.project_id)}, ${(body.task_id as string) ?? null}, ${String(body.user_id)},
            ${body.content.trim()}, 'internal', NULL)
    RETURNING *, (SELECT email FROM profiles WHERE id = ${String(body.user_id)}) AS user_email
  `;

  return c.json({ comment }, 201);
});

// Modifica e cancellazione: solo note interne e commenti ai task, di un
// progetto fuori dal cestino. Un messaggio del canale client è già arrivato
// al cliente (anche per email): non si riscrive da qui.
const editable = (id: string) => sql`
  id = ${id}
  AND (channel = 'internal' OR task_id IS NOT NULL)
  AND project_id IN (SELECT cp.id FROM client_projects cp WHERE cp.deleted_at IS NULL)
`;

projectComments.put('/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'Commento non trovato' }, 404);
  const { content } = await c.req.json();
  if (typeof content !== 'string' || !content.trim()) return c.json({ error: 'content richiesto' }, 400);
  const [comment] = await sql`
    UPDATE project_comments SET content = ${content.trim()}, updated_at = NOW()
    WHERE ${editable(id)} RETURNING *
  `;
  if (!comment) return c.json({ error: 'Commento non trovato o non modificabile' }, 404);
  return c.json({ comment });
});

projectComments.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'Commento non trovato' }, 404);
  const [deleted] = await sql`DELETE FROM project_comments WHERE ${editable(id)} RETURNING id`;
  if (!deleted) return c.json({ error: 'Commento non trovato o non eliminabile' }, 404);
  return c.json({ success: true });
});
