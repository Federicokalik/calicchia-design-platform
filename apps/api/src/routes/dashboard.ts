import { Hono } from 'hono';
import { sql } from '../db';
import { getAdminLocale, type AdminLocale } from '../lib/admin-locale';
import { getCapacityWeeks } from '../lib/calendar/capacity';

export const dashboard = new Hono();

function timeAgo(dateStr: string, locale: AdminLocale): string {
  const now = Date.now();
  const then = new Date(dateStr).getTime();
  const diffMs = now - then;
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return locale === 'en' ? 'now' : 'adesso';
  if (minutes < 60) return locale === 'en' ? `${minutes} min ago` : `${minutes} min fa`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return locale === 'en' ? `${hours}h ago` : `${hours}h fa`;
  const days = Math.floor(hours / 24);
  if (days < 7) return locale === 'en' ? `${days}d ago` : `${days}g fa`;
  return new Date(dateStr).toLocaleDateString(locale === 'en' ? 'en-US' : 'it-IT', { day: 'numeric', month: 'short' });
}

const tableLabels: Record<AdminLocale, Record<string, string>> = {
  it: {
    customers: 'Cliente',
    invoices: 'Fattura',
    quotes: 'Preventivo',
    client_projects: 'Progetto',
    domains: 'Dominio',
    subscriptions: 'Abbonamento',
    profiles: 'Profilo',
    customer_users: 'Utente portale',
    invoice_settings: 'Impostazioni fatture',
  },
  en: {
    customers: 'Client',
    invoices: 'Invoice',
    quotes: 'Quote',
    client_projects: 'Project',
    domains: 'Domain',
    subscriptions: 'Subscription',
    profiles: 'Profile',
    customer_users: 'Portal user',
    invoice_settings: 'Invoice settings',
  },
};

const actionVerbs: Record<AdminLocale, Record<string, string>> = {
  it: {
    INSERT: 'ha creato',
    UPDATE: 'ha modificato',
    DELETE: 'ha eliminato',
  },
  en: {
    INSERT: 'created',
    UPDATE: 'updated',
    DELETE: 'deleted',
  },
};

dashboard.get('/counts', async (c) => {
  const [
    customersRow, invoicesRow, quotesRow,
    projectsRow, domainsRow, subscriptionsRow,
    postsRow, contactsRow, collaboratorsRow,
  ] = await Promise.all([
    sql`SELECT COUNT(*) AS count FROM customers WHERE status = 'active'`,
    sql`SELECT COUNT(*) AS count FROM invoices WHERE status NOT IN ('paid', 'void')`,
    sql`SELECT COUNT(*) AS count FROM quotes WHERE status IN ('draft', 'sent', 'viewed')`,
    sql`SELECT COUNT(*) AS count FROM client_projects WHERE status IN ('active', 'review') AND deleted_at IS NULL`,
    sql`SELECT COUNT(*) AS count FROM domains WHERE status = 'active'`,
    sql`SELECT COUNT(*) AS count FROM subscriptions WHERE status = 'active'`,
    sql`SELECT COUNT(*) AS count FROM blog_posts`,
    sql`SELECT COUNT(*) AS count FROM contacts WHERE is_read = false`,
    sql`SELECT COUNT(*) AS count FROM collaborators WHERE status = 'active'`,
  ]);

  return c.json({
    customers: parseInt(customersRow[0].count as string),
    invoices: parseInt(invoicesRow[0].count as string),
    quotes: parseInt(quotesRow[0].count as string),
    projects: parseInt(projectsRow[0].count as string),
    domains: parseInt(domainsRow[0].count as string),
    subscriptions: parseInt(subscriptionsRow[0].count as string),
    posts: parseInt(postsRow[0].count as string),
    unread_contacts: parseInt(contactsRow[0].count as string),
    collaborators: parseInt(collaboratorsRow[0].count as string),
  });
});

/**
 * Ricavi del mese dal registro degli incassi (fase 3): incassato per data di
 * incasso, crediti aperti e scaduti, MRR normalizzato sull'intervallo (un
 * annuale da 149 € vale 12,42 € al mese). Prima: tracker + link, MRR non
 * normalizzato, e una vista sempre vuota come "mensile".
 */
dashboard.get('/revenue', async (c) => {
  const { collectedSummary, monthPeriod, mrrCents, receivablesSummary } = await import('../lib/money/kpi');
  const { romeDate } = await import('../lib/money/ledger');
  const today = romeDate();
  const month = monthPeriod(today);
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const [monthCollected, yearCollected, receivables, mrr, timeEntriesData, tasksCompletedData] = await Promise.all([
    collectedSummary(month),
    collectedSummary({ from: yearStart, to: today }),
    receivablesSummary(),
    mrrCents(),
    sql`SELECT duration_minutes FROM time_entries WHERE start_time >= ${month.from}::date AND start_time < (${month.to}::date + 1)`,
    sql`SELECT COUNT(*) AS count FROM project_tasks WHERE status = 'done' AND updated_at >= ${month.from}::date AND updated_at < (${month.to}::date + 1)`,
  ]);
  const hoursWorked = Math.round(timeEntriesData.reduce((acc, t) => acc + ((t.duration_minutes as number) || 0), 0) / 60);
  const eur = (cents: number) => cents / 100;
  return c.json({
    monthly: yearCollected.by_month.map((m) => ({ month: m.month, collected: eur(m.total_cents), count: m.count })),
    mrr: eur(mrr.mrr_cents),
    hoursWorked,
    tasksCompleted: parseInt(tasksCompletedData[0].count as string) || 0,
    collected: {
      total: eur(monthCollected.total_cents),
      by_method: monthCollected.by_method.map((m) => ({ method: m.method, total: eur(m.total_cents) })),
    },
    receivables: {
      open: eur(receivables.open_cents),
      overdue: eur(receivables.overdue_cents),
      due_next_30_days: eur(receivables.due_next_30_days_cents),
    },
  });
});

dashboard.get('/activity', async (c) => {
  const locale = getAdminLocale(c);
  const limit = Math.min(parseInt(c.req.query('limit') || '15'), 50);

  const logs = await sql`
    SELECT id, user_email, action, table_name, record_id, created_at
    FROM audit_logs
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;

  const activity = logs.map((log) => ({
    id: log.id,
    user: log.user_email || (locale === 'en' ? 'System' : 'Sistema'),
    action: actionVerbs[locale][log.action as string] || log.action,
    action_raw: log.action,
    entity: tableLabels[locale][log.table_name as string] || log.table_name,
    table_name: log.table_name,
    record_id: log.record_id,
    time_ago: timeAgo(log.created_at as string, locale),
    created_at: log.created_at,
  }));

  return c.json({ activity });
});

dashboard.get('/expiring-domains', async (c) => {
  const domains = await sql`
    SELECT * FROM expiring_domains
    WHERE urgency_level IN ('expired', 'critical', 'warning', 'upcoming')
    LIMIT 20
  `;
  return c.json({ domains });
});

dashboard.get('/collaborators-summary', async (c) => {
  const [activeData, linkedData] = await Promise.all([
    sql`SELECT COUNT(*) AS count FROM collaborators WHERE status = 'active'`,
    sql`SELECT COUNT(*) AS count FROM client_projects WHERE collaborator_id IS NOT NULL AND deleted_at IS NULL`,
  ]);

  return c.json({
    active: parseInt(activeData[0].count as string) || 0,
    linked_projects: parseInt(linkedData[0].count as string) || 0,
  });
});

dashboard.get('/capacity-week', async (c) => {
  const nowIso = new Date().toISOString();
  const capacity = (await getCapacityWeeks(nowIso, nowIso))[0];
  const billableRows = await sql<Array<{ billable_minutes: number | string }>>`
    SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (
      LEAST(end_time, ${capacity.weekEndIso}::timestamptz) - GREATEST(start_time, ${capacity.weekStartIso}::timestamptz)
    )) / 60), 0)::int AS billable_minutes
    FROM time_entries
    WHERE is_billable = true
      AND end_time IS NOT NULL
      AND start_time < ${capacity.weekEndIso}::timestamptz
      AND end_time > ${capacity.weekStartIso}::timestamptz
  `;

  const hoursAvailable = capacity.hoursAvailable;
  const totalMinutes = capacity.minutesUsed;
  const hoursPlanned = Math.round((totalMinutes / 60) * 100) / 100;
  const ratio = hoursAvailable > 0 ? hoursPlanned / hoursAvailable : 0;

  let status: 'light' | 'optimal' | 'overbooked';
  if (ratio < 0.8) status = 'light';
  else if (ratio <= 1.0) status = 'optimal';
  else status = 'overbooked';

  const breakdown = [
    {
      source: 'time_entries',
      hours: Math.round((capacity.timeEntryMinutes / 60) * 100) / 100,
      count: capacity.timeEntryCount,
    },
    {
      source: 'calendar:booking',
      hours: Math.round((capacity.bookingMinutes / 60) * 100) / 100,
      count: capacity.bookingCount,
    },
    ...Object.entries(capacity.calendarBySource).map(([source, row]) => ({
      source: `calendar:${source}`,
      hours: Math.round((row.minutes / 60) * 100) / 100,
      count: row.count,
    })),
  ];

  return c.json({
    week_start: capacity.weekStartIso.slice(0, 10),
    week_end: new Date(new Date(capacity.weekEndIso).getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    hours_planned: hoursPlanned,
    hours_available: hoursAvailable,
    ratio: Math.round(ratio * 100) / 100,
    status,
    billable_hours: Math.round((Number(billableRows[0]?.billable_minutes ?? 0) / 60) * 100) / 100,
    running_timers: capacity.runningTimers,
    breakdown,
  });
});

dashboard.get('/task-stats', async (c) => {
  const rows = await sql`
    SELECT status, COUNT(*)::int AS count
    FROM project_tasks
    GROUP BY status
  ` as Array<{ status: string; count: number }>;

  const result: Record<string, number> = {
    todo: 0, in_progress: 0, review: 0, done: 0, blocked: 0,
  };
  for (const row of rows) {
    if (row.status in result) result[row.status] = row.count;
  }
  return c.json(result);
});

dashboard.get('/entity-timeseries', async (c) => {
  const entity = c.req.query('entity') || 'customers';
  const period = c.req.query('period') || '90d';

  const tableMap: Record<string, string> = {
    customers: 'customers',
    invoices: 'invoices',
    quotes: 'quotes',
  };

  const table = tableMap[entity];
  if (!table) return c.json({ error: getAdminLocale(c) === 'en' ? 'invalid entity' : 'entity non valido' }, 400);

  const periodMap: Record<string, string> = {
    '30d': '30 days',
    '90d': '90 days',
    '1y': '1 year',
  };
  const interval = periodMap[period] || '90 days';

  const rows = await sql`
    SELECT TO_CHAR(DATE_TRUNC('month', created_at), 'YYYY-MM') AS month, COUNT(*)::int AS count
    FROM ${sql(table)}
    WHERE created_at >= NOW() - CAST(${interval} AS INTERVAL)
    GROUP BY month
    ORDER BY month
  ` as Array<{ month: string; count: number }>;

  return c.json({ timeseries: rows });
});

dashboard.get('/quotes-summary', async (c) => {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

  const [pendingQuotes, acceptedData] = await Promise.all([
    sql`
      SELECT q.status, q.total, q.customer_id, q.title, NULL::text AS quote_number, q.created_at,
        COALESCE(c.company_name, c.contact_name) AS customer_name
      FROM quotes q
      LEFT JOIN customers c ON c.id = q.customer_id
      WHERE q.status IN ('draft', 'sent', 'viewed')
    `,
    sql`SELECT COUNT(*) AS count FROM quotes WHERE status = 'signed' AND signed_at >= ${monthStart}`,
  ]);

  const pendingTotal = pendingQuotes.reduce((acc, q) => acc + (Number(q.total) || 0), 0);

  return c.json({
    pending_count: pendingQuotes.length,
    pending_total: pendingTotal,
    accepted_this_month: parseInt(acceptedData[0].count as string) || 0,
    recent_pending: pendingQuotes.slice(0, 3).map((q) => ({
      title: q.title,
      quote_number: q.quote_number,
      total: q.total,
      customer_name: (q.customer_name as string) || '-',
      created_at: q.created_at,
    })),
  });
});
