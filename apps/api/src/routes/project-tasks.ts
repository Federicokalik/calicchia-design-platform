import { Hono } from 'hono';
import { sql } from '../db';
import { pickAllowedFields } from '../lib/http/allowed-fields';

export const projectTasks = new Hono();

/** Data `YYYY-MM-DD` esistente nel calendario (2026-02-30 no): un valore non valido non filtra. */
function validDay(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

projectTasks.get('/', async (c) => {
  const status = c.req.query('status');
  const projectId = c.req.query('project_id');
  const customerId = c.req.query('customer_id');
  const assignedTo = c.req.query('assigned_to');
  const search = c.req.query('search');
  const limit = Math.min(parseInt(c.req.query('limit') || '100'), 200);
  const offset = parseInt(c.req.query('offset') || '0');

  const statusFilter = status && status !== 'all' ? sql`AND t.status = ${status}` : sql``;
  const projectFilter = projectId ? sql`AND t.project_id = ${projectId}` : sql``;
  const customerFilter = customerId ? sql`AND p.customer_id = ${customerId}` : sql``;
  const assignedFilter = assignedTo ? sql`AND t.assigned_to = ${assignedTo}` : sql``;
  const searchFilter = search ? sql`AND t.title ILIKE ${'%' + search + '%'}` : sql``;
  // Usato dal widget "Agenda oggi": senza questo filtro arrivavano task qualsiasi.
  const dueDate = c.req.query('due_date');
  const dueFilter = dueDate && /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? sql`AND t.due_date = ${dueDate}::date` : sql``;
  // Finestra (estremi inclusi) per la vista calendario e il widget agenda: tutti i task con scadenza nell'intervallo, senza troncamenti.
  const dueFrom = c.req.query('due_from');
  const dueTo = c.req.query('due_to');
  const dueFromFilter = validDay(dueFrom) ? sql`AND t.due_date >= ${dueFrom}::date` : sql``;
  const dueToFilter = validDay(dueTo) ? sql`AND t.due_date <= ${dueTo}::date` : sql``;

  // Con una finestra di scadenza l'ordine è cronologico e stabile (t.id chiude i pareggi): le pagine del widget agenda
  // non saltano né duplicano righe e i primi N sono davvero i più vicini.
  const orderBy = validDay(dueFrom) || validDay(dueTo)
    ? sql`ORDER BY t.due_date ASC, t.sort_order ASC, t.id ASC`
    : sql`ORDER BY t.sort_order ASC, t.created_at ASC`;

  const tasks = await sql`
    SELECT t.*, COUNT(*) OVER() AS _total_count,
      p.name AS project_name,
      COALESCE(c.contact_name, c.company_name) AS customer_name,
      pr.email AS assignee_email,
      ph.name AS phase_name
    FROM project_tasks t
    JOIN client_projects p ON p.id = t.project_id AND p.deleted_at IS NULL
    LEFT JOIN customers c ON c.id = p.customer_id
    LEFT JOIN profiles pr ON pr.id = t.assigned_to
    LEFT JOIN project_phases ph ON ph.id = t.phase_id
    WHERE 1=1 ${statusFilter} ${projectFilter} ${customerFilter} ${assignedFilter} ${searchFilter} ${dueFilter} ${dueFromFilter} ${dueToFilter}
    ${orderBy}
    LIMIT ${limit} OFFSET ${offset}
  `;

  const count = tasks[0]?._total_count ? parseInt(tasks[0]._total_count as string) : 0;
  const cleaned = tasks.map((t) => ({ ...t, _total_count: undefined }));

  return c.json({ tasks: cleaned, count });
});

projectTasks.get('/by-project/:projectId', async (c) => {
  const projectId = c.req.param('projectId');
  const phaseId = c.req.query('phase_id');

  // phase_id=none: i task senza fase.
  const phaseFilter = phaseId === 'none'
    ? sql`AND t.phase_id IS NULL`
    : phaseId ? sql`AND t.phase_id = ${phaseId}` : sql``;

  const tasks = await sql`
    SELECT t.*,
      pr.email AS assignee_email,
      ph.name AS phase_name
    FROM project_tasks t
    JOIN client_projects p ON p.id = t.project_id AND p.deleted_at IS NULL
    LEFT JOIN profiles pr ON pr.id = t.assigned_to
    LEFT JOIN project_phases ph ON ph.id = t.phase_id
    WHERE t.project_id = ${projectId} ${phaseFilter}
    ORDER BY ph.position ASC NULLS LAST, t.sort_order ASC, t.created_at ASC
  `;

  const grouped: Record<string, Record<string, unknown>[]> = { todo: [], in_progress: [], review: [], done: [], blocked: [] };
  for (const task of tasks) {
    const s = task.status as string;
    if (grouped[s]) grouped[s].push(task);
  }

  return c.json({ tasks, grouped });
});

/** Colonne di project_tasks scrivibili dall'admin (source e timestamp restano al server). */
const TASK_WRITABLE_FIELDS = [
  'title', 'description', 'status', 'priority', 'due_date', 'estimated_hours', 'actual_hours',
  'phase_id', 'parent_task_id', 'assigned_to', 'checklist', 'tags', 'visible_to_client',
  'sort_order', 'completed_at', 'request_category',
] as const;

/**
 * La fase (se data) deve essere dello stesso progetto del task, e il progetto
 * non nel cestino. Restituisce un messaggio d'errore o null.
 */
async function checkTaskTarget(projectId: string, phaseId: unknown): Promise<string | null> {
  const [project] = await sql`SELECT id FROM client_projects WHERE id = ${projectId} AND deleted_at IS NULL`;
  if (!project) return 'Progetto non trovato';
  if (phaseId === undefined || phaseId === null) return null;
  if (typeof phaseId !== 'string' || !/^[0-9a-f-]{36}$/i.test(phaseId)) return 'Fase non valida';
  const [phase] = await sql`SELECT 1 FROM project_phases WHERE id = ${phaseId} AND project_id = ${projectId}`;
  return phase ? null : 'La fase non è di questo progetto';
}

projectTasks.post('/', async (c) => {
  const body = pickAllowedFields(await c.req.json(), [...TASK_WRITABLE_FIELDS, 'project_id'], { entity: 'il task' });

  if (!body.title || !body.project_id) {
    return c.json({ error: 'Titolo e progetto richiesti' }, 400);
  }
  const targetError = await checkTaskTarget(String(body.project_id), body.phase_id);
  if (targetError) return c.json({ error: targetError }, targetError === 'Progetto non trovato' ? 404 : 400);

  const [maxRow] = await sql`
    SELECT COALESCE(MAX(sort_order), -1) AS max_order
    FROM project_tasks
    WHERE project_id = ${String(body.project_id)} AND status = ${String(body.status || 'todo')}
  `;
  // COALESCE(..., -1) copre già la lista vuota; con `|| -1` un max di 0 dava sempre 0.
  const sortOrder = Number(maxRow.max_order) + 1;

  const [task] = await sql`INSERT INTO project_tasks ${sql({ ...body, sort_order: sortOrder })} RETURNING *`;
  return c.json({ task }, 201);
});

/** Task di un progetto fuori dal cestino (le scritture su quelli nel cestino sono 404). */
const liveTask = (id: string) => sql`
  id = ${id} AND project_id IN (SELECT cp.id FROM client_projects cp WHERE cp.deleted_at IS NULL)
`;

projectTasks.put('/:id', async (c) => {
  const id = c.req.param('id');
  const body = pickAllowedFields(await c.req.json(), TASK_WRITABLE_FIELDS, { entity: 'il task' });
  if (!Object.keys(body).length) return c.json({ error: 'Nessun campo da aggiornare' }, 400);
  if (body.phase_id !== undefined) {
    const [current] = await sql`SELECT project_id FROM project_tasks WHERE id = ${id}`;
    if (!current) return c.json({ error: 'Task non trovato' }, 404);
    const targetError = await checkTaskTarget(String(current.project_id), body.phase_id);
    if (targetError) return c.json({ error: targetError }, 400);
  }
  const [task] = await sql`
    UPDATE project_tasks SET ${sql({ ...body, updated_at: new Date().toISOString() })}
    WHERE ${liveTask(id)} RETURNING *
  `;
  if (!task) return c.json({ error: 'Task non trovato' }, 404);
  return c.json({ task });
});

projectTasks.patch('/reorder', async (c) => {
  const { tasks } = await c.req.json() as { tasks: { id: string; sort_order: number; status?: string }[] };

  if (!tasks?.length) return c.json({ error: 'Tasks richiesti' }, 400);

  const errors: string[] = [];
  for (const t of tasks) {
    const update: Record<string, unknown> = { sort_order: t.sort_order };
    if (t.status) update.status = t.status;
    try {
      await sql`UPDATE project_tasks SET ${sql(update)} WHERE ${liveTask(t.id)}`;
    } catch {
      errors.push(t.id);
    }
  }

  if (errors.length) return c.json({ success: false, errors }, 500);
  return c.json({ success: true });
});

projectTasks.patch('/:id/status', async (c) => {
  const id = c.req.param('id');
  const { status, sort_order } = await c.req.json();

  if (!status) return c.json({ error: 'Status richiesto' }, 400);

  const update: Record<string, unknown> = { status, updated_at: new Date().toISOString() };
  if (sort_order !== undefined) update.sort_order = sort_order;

  const [task] = await sql`UPDATE project_tasks SET ${sql(update)} WHERE ${liveTask(id)} RETURNING *`;
  if (!task) return c.json({ error: 'Task non trovato' }, 404);
  return c.json({ task });
});

projectTasks.delete('/:id', async (c) => {
  const [deleted] = await sql`DELETE FROM project_tasks WHERE ${liveTask(c.req.param('id'))} RETURNING id`;
  if (!deleted) return c.json({ error: 'Task non trovato' }, 404);
  return c.json({ success: true });
});
