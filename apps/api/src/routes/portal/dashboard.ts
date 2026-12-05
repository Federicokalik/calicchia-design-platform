import { Hono } from 'hono';
import { sql } from '../../db';
import { applyTranslations, getRequestLocale } from '../../lib/portal-i18n';
import { portalClientAuth, type PortalEnv } from './auth';
import { visibleProjects } from './project-access';

export const dashboardRoutes = new Hono<PortalEnv>();

dashboardRoutes.get('/', portalClientAuth, async (c) => {
  const customerId = c.get('customer_id') as string;
  const locale = getRequestLocale(c);
  const visible = visibleProjects(c);

  // Stats: active projects, pending amount, open invoices
  const [stats] = await sql`
    SELECT
      (SELECT COUNT(*) FROM client_projects cp
       WHERE ${visible} AND cp.status IN ('active', 'review')) AS active_projects,
      -- Da pagare: residuo dei crediti aperti del cliente nel registro (fase 3):
      -- rate (anche parziali, prima escluse) e proforma emesse.
      (SELECT COALESCE(SUM(b.outstanding_cents), 0) / 100.0
       FROM receivables r JOIN receivable_balances b ON b.receivable_id = r.id
       WHERE r.customer_id = ${customerId} AND b.status IN ('open', 'partial', 'overdue')
      ) AS total_pending,
      -- Fatture da pagare: elettroniche non coperte dagli incassi abbinati
      -- (fase 8) più le vecchie ancora aperte.
      ((SELECT COUNT(*) FROM e_invoices ei
        WHERE ei.customer_id = ${customerId} AND ei.document_type = 'TD01'
          AND ei.status IN ('issued', 'sent', 'delivered', 'not_delivered', 'imported')
          AND ei.total_cents > COALESCE((
            SELECT SUM(eip.amount_cents) FROM e_invoice_payments eip
            JOIN payments p ON p.id = eip.payment_id AND p.voided_at IS NULL
            WHERE eip.invoice_id = ei.id), 0))
       + (SELECT COUNT(*) FROM invoices
          WHERE customer_id = ${customerId} AND status = 'open' AND deleted_at IS NULL)) AS open_invoices
  ` as Array<Record<string, unknown>>;

  // Pending actions: timeline events requiring client action
  const pendingActions = (await sql`
    SELECT te.id, te.type, te.title, te.description, te.action_type,
           te.action_target_id, te.project_id, te.created_at,
           cp.name AS project_name
    FROM timeline_events te
    LEFT JOIN client_projects cp ON cp.id = te.project_id
    WHERE te.customer_id = ${customerId}
      AND te.action_required = true
      AND te.is_read = false
      AND (te.project_id IS NULL OR (${visible}))
    ORDER BY te.created_at DESC
    LIMIT 10
  `) as Array<Record<string, unknown>>;
  await applyTranslations(
    pendingActions,
    'timeline_events_translations',
    'id',
    ['title', 'description'],
    locale
  );

  // Attività recente: eventi della timeline + messaggi della conversazione
  // (canale client), che dalla fase 7 non si copiano più nella timeline.
  const events = (await sql`
    SELECT te.id, te.type, te.title, te.description, te.actor_type,
           te.action_required, te.action_type, te.is_read, te.created_at,
           te.project_id, cp.name AS project_name
    FROM timeline_events te
    LEFT JOIN client_projects cp ON cp.id = te.project_id
    WHERE te.customer_id = ${customerId}
      AND (te.project_id IS NULL OR (${visible}))
    ORDER BY te.created_at DESC
    LIMIT 10
  `) as Array<Record<string, unknown>>;
  await applyTranslations(
    events,
    'timeline_events_translations',
    'id',
    ['title', 'description'],
    locale
  );
  const messages = (await sql`
    SELECT pc.id, 'message' AS type, pc.sender_name, pc.content, pc.customer_id,
           (pc.customer_id IS NOT NULL OR pc.is_read) AS is_read, pc.created_at,
           pc.project_id, cp.name AS project_name
    FROM project_comments pc
    JOIN client_projects cp ON cp.id = pc.project_id
    WHERE ${visible} AND pc.channel = 'client' AND pc.task_id IS NULL
    ORDER BY pc.created_at DESC
    LIMIT 10
  `) as Array<Record<string, unknown>>;
  const messageActivity = messages.map((m) => ({
    id: m.id,
    type: 'message',
    title: String(m.sender_name ?? ''),
    description: String(m.content ?? '').slice(0, 200),
    actor_type: m.customer_id ? 'client' : 'admin',
    action_required: false,
    action_type: null,
    is_read: Boolean(m.is_read),
    created_at: m.created_at,
    project_id: m.project_id,
    project_name: m.project_name,
  }));
  const recentActivity = [...events, ...messageActivity]
    .sort((a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime())
    .slice(0, 10);

  return c.json({
    stats: {
      active_projects: Number(stats?.active_projects || 0),
      total_pending: Number(stats?.total_pending || 0),
      open_invoices: Number(stats?.open_invoices || 0),
    },
    pending_actions: pendingActions,
    recent_activity: recentActivity,
  });
});
