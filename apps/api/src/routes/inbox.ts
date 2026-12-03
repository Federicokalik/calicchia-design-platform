import { Hono } from 'hono';
import { sql } from '../db';

export const inbox = new Hono();

// GET /api/inbox — aggregate everything that needs attention
inbox.get('/', async (c) => {
  // Fire all queries in parallel
  const [tasksOverdue, tasksToday, quotesPending, invoicesOverdue, leadsNew] = await Promise.all([
    // Tasks: due_date < today and not done
    sql`
      SELECT COUNT(*) OVER() AS _total, pt.id, pt.title, pt.due_date, pt.status, pt.project_id,
             cp.name AS project_name
      FROM project_tasks pt
      LEFT JOIN client_projects cp ON cp.id = pt.project_id
      WHERE pt.due_date IS NOT NULL
        AND pt.due_date::date < CURRENT_DATE
        AND pt.status <> 'done'
        AND (cp.id IS NULL OR (cp.deleted_at IS NULL AND cp.status NOT IN ('completed', 'cancelled')))
      ORDER BY pt.due_date ASC
      LIMIT 20
    `,
    // Tasks: due_date = today and not done
    sql`
      SELECT COUNT(*) OVER() AS _total, pt.id, pt.title, pt.due_date, pt.status, pt.project_id,
             cp.name AS project_name
      FROM project_tasks pt
      LEFT JOIN client_projects cp ON cp.id = pt.project_id
      WHERE pt.due_date IS NOT NULL
        AND pt.due_date::date = CURRENT_DATE
        AND pt.status NOT IN ('done', 'blocked')
        AND (cp.id IS NULL OR (cp.deleted_at IS NULL AND cp.status NOT IN ('completed', 'cancelled')))
      ORDER BY pt.created_at ASC
      LIMIT 20
    `,
    // Quotes: inviati e non ancora firmati. I preventivi vivono in quotes_v2
    // (la tabella legacy `quotes` non riceve più righe).
    sql`
      SELECT COUNT(*) OVER() AS _total, q.id, NULL::text AS quote_number, q.title, q.total, q.sent_at,
             c.company_name, c.contact_name
      FROM quotes_v2 q
      LEFT JOIN customers c ON c.id = q.customer_id
      WHERE q.status IN ('sent', 'viewed')
      ORDER BY q.sent_at DESC NULLS LAST
      LIMIT 20
    `,
    // Invoices: open and overdue
    sql`
      SELECT COUNT(*) OVER() AS _total, i.id, i.invoice_number, i.total, i.amount_due, i.due_date, i.status,
             c.company_name, c.contact_name
      FROM invoices i
      LEFT JOIN customers c ON c.id = i.customer_id
      WHERE i.status = 'open'
        AND i.due_date IS NOT NULL
        AND i.due_date::date < CURRENT_DATE
      ORDER BY i.due_date ASC
      LIMIT 20
    `,
    // Leads: new, not yet contacted
    sql`
      SELECT COUNT(*) OVER() AS _total, id, name, email, company, notes, created_at, status, source, estimated_value
      FROM leads
      WHERE status = 'new'
      ORDER BY created_at DESC
      LIMIT 20
    `,
  ]);

  // Gli elenchi sono limitati a 20 righe, i conteggi no: prima "20 task
  // scaduti" quando erano 25 (il numero era la lunghezza dell'elenco).
  const total = (rows: readonly Record<string, unknown>[]) => (rows.length ? Number(rows[0]._total) : 0);
  const strip = <T extends Record<string, unknown>>(rows: readonly T[]) => rows.map(({ _total: _t, ...rest }) => rest);
  const counts = {
    tasks_overdue: total(tasksOverdue),
    tasks_today: total(tasksToday),
    quotes_pending: total(quotesPending),
    invoices_overdue: total(invoicesOverdue),
    leads_new: total(leadsNew),
    total: 0,
  };
  counts.total = counts.tasks_overdue + counts.tasks_today + counts.quotes_pending + counts.invoices_overdue + counts.leads_new;

  return c.json({
    counts,
    tasks_overdue: strip(tasksOverdue),
    tasks_today: strip(tasksToday),
    quotes_pending: strip(quotesPending),
    invoices_overdue: strip(invoicesOverdue),
    leads_new: strip(leadsNew),
  });
});
