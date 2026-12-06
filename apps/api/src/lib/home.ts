/**
 * Home dell'admin (fase 8): un solo calcolo per la pagina Home e per il menu
 * "Da fare" della topbar. Prima c'erano Dashboard, Oggi (/api/my-work) e
 * Inbox (/api/inbox), ognuna con i suoi conteggi:
 *  - "oggi" era CURRENT_DATE del database, che gira in UTC: tra mezzanotte e
 *    l'una (le due d'estate) i task di ieri risultavano di oggi;
 *  - my-work contava la lunghezza di elenchi limitati a 30;
 *  - l'inbox leggeva le fatture scadute dalla tabella legacy `invoices`.
 *
 * Qui "oggi" è il giorno di Roma calcolato in Node (romeDate) e passato alle
 * query; ogni conteggio è COUNT(*) OVER() sull'insieme intero, gli elenchi
 * restano limitati a HOME_LIST_LIMIT righe.
 *
 * "Da guardare" (§9.3 del piano):
 *  - crediti scaduti: dal registro (receivables + receivable_balances), con
 *    residuo e scadenza passata nel giorno di Roma;
 *  - messaggi e file del cliente: le notifiche portal.message e portal.upload
 *    non lette dell'admin (sono lo stato "letto" dell'admin: si azzerano
 *    dalla campanella, dalla pagina Notifiche o aprendo la voce dalla Home);
 *  - richieste dal sito non lette, consegne scadute non ancora inviate,
 *    progetti oltre la data di fine, preventivi aperti dal cliente che
 *    scadono entro QUOTE_EXPIRY_DAYS giorni.
 */

import { sql } from '../db';
import { romeDate } from './money/ledger';

export const HOME_LIST_LIMIT = 20;
/** Preventivi visti che scadono entro questi giorni (oggi incluso). */
export const QUOTE_EXPIRY_DAYS = 7;
/** Trattative ferme da almeno questi giorni: da ricontattare. */
export const RECONTACT_AFTER_DAYS = 7;
/** Orizzonte delle scadenze (domini, consegne, fine progetti). */
export const DEADLINE_HORIZON_DAYS = 60;
/** Domini scaduti da non più di questi giorni restano tra le scadenze. */
const DOMAIN_EXPIRED_GRACE_DAYS = 30;
const MAX_DEADLINES = 12;

/** Stati delle trattative aperte (non vinte né perse). */
export const OPEN_LEAD_STATUSES = ['new', 'contacted', 'proposal', 'negotiation'] as const;
type OpenLeadStatus = (typeof OPEN_LEAD_STATUSES)[number];

export interface HomeTask {
  id: string;
  title: string;
  status: string;
  priority: number | null;
  due_date: string;
  project_id: string | null;
  project_name: string | null;
  days_overdue?: number;
}

export interface HomeLead {
  id: string;
  name: string;
  email: string | null;
  company: string | null;
  status: string;
  estimated_value: number | null;
  updated_at: string;
  days_since_contact: number;
}

export interface AttentionGroup<T> {
  count: number;
  items: T[];
}

export interface HomeAttention {
  receivables_overdue: AttentionGroup<{
    id: string;
    description: string;
    customer_id: string | null;
    customer_name: string | null;
    project_id: string | null;
    due_on: string;
    outstanding_cents: number;
    days_overdue: number;
  }> & { total_cents: number };
  client_messages: AttentionGroup<{
    project_id: string;
    project_name: string;
    customer_name: string | null;
    count: number;
    last_at: string;
    notification_ids: string[];
  }>;
  client_uploads: AttentionGroup<{
    notification_id: string;
    upload_id: string;
    original_name: string;
    customer_id: string;
    customer_name: string | null;
    project_id: string | null;
    project_name: string | null;
    uploaded_at: string;
  }>;
  site_requests: AttentionGroup<{
    id: string;
    name: string;
    email: string;
    company: string | null;
    subject: string | null;
    lead_id: string | null;
    created_at: string;
  }>;
  deliverables_overdue: AttentionGroup<{
    id: string;
    title: string;
    status: string;
    due_date: string;
    days_overdue: number;
    project_id: string;
    project_name: string;
    customer_name: string | null;
  }>;
  projects_past_end: AttentionGroup<{
    id: string;
    name: string;
    status: string;
    target_end_date: string;
    days_overdue: number;
    customer_name: string | null;
  }>;
  quotes_expiring: AttentionGroup<{
    id: string;
    title: string;
    total: number;
    valid_until: string;
    days_left: number;
    viewed_at: string | null;
    customer_name: string | null;
  }>;
}

export interface HomeDeadline {
  kind: 'domain' | 'deliverable' | 'project';
  id: string;
  label: string;
  detail: string | null;
  date: string;
  days_left: number;
  href: string;
}

export interface HomePayload {
  /** Giorno di Roma su cui sono calcolati i conteggi (YYYY-MM-DD). */
  today: string;
  /** Nome per il saluto (dal profilo dell'admin), null se manca. */
  greeting_name: string | null;
  counts: {
    tasks_today: number;
    tasks_overdue: number;
    tasks_week: number;
    leads_recontact: number;
    /** Somma dei conteggi di "Da guardare". */
    attention: number;
    /** Badge del menu "Da fare": task di oggi e in ritardo, trattative da ricontattare, "Da guardare". */
    todo: number;
  };
  tasks: { today: HomeTask[]; overdue: HomeTask[]; week: HomeTask[] };
  leads_recontact: HomeLead[];
  attention: HomeAttention;
  pipeline: {
    open_count: number;
    open_value: number;
    by_status: Record<OpenLeadStatus, { count: number; value: number }>;
  };
  projects: { active_count: number };
  deadlines: { domains_expiring_30: number; items: HomeDeadline[] };
}

type Row = Record<string, unknown>;

/** Totale della finestra COUNT(*) OVER() della prima riga (0 se vuoto). */
function total(rows: readonly Row[], key = '_total'): number {
  return rows.length ? Number(rows[0][key]) : 0;
}

function strip<T>(rows: readonly Row[], keys: string[] = ['_total']): T[] {
  return rows.map((row) => {
    const copy: Row = { ...row };
    for (const k of keys) delete copy[k];
    return copy as T;
  });
}

function dateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

/** Primo nome per il saluto ("Federico Calicchia" → "Federico"). */
function firstName(fullName: unknown): string | null {
  const name = typeof fullName === 'string' ? fullName.trim() : '';
  return name ? name.split(/\s+/)[0] : null;
}

/** Task di progetti vivi (o senza progetto): fuori i progetti conclusi, annullati o nel cestino. */
const LIVE_TASK = sql`(cp.id IS NULL OR (cp.deleted_at IS NULL AND cp.status NOT IN ('completed', 'cancelled')))`;

async function tasks(today: string) {
  const [todayRows, overdueRows, weekRows] = await Promise.all([
    sql`
      SELECT COUNT(*) OVER() AS _total, pt.id, pt.title, pt.status, pt.priority,
             to_char(pt.due_date, 'YYYY-MM-DD') AS due_date, pt.project_id, cp.name AS project_name
      FROM project_tasks pt
      LEFT JOIN client_projects cp ON cp.id = pt.project_id
      WHERE pt.due_date = ${today}::date
        AND pt.status NOT IN ('done', 'blocked')
        AND ${LIVE_TASK}
      ORDER BY pt.priority ASC NULLS LAST, pt.created_at ASC
      LIMIT ${HOME_LIST_LIMIT}
    `,
    // Un task bloccato e scaduto è il primo da guardare: resta tra i ritardi.
    sql`
      SELECT COUNT(*) OVER() AS _total, pt.id, pt.title, pt.status, pt.priority,
             to_char(pt.due_date, 'YYYY-MM-DD') AS due_date, pt.project_id, cp.name AS project_name,
             (${today}::date - pt.due_date) AS days_overdue
      FROM project_tasks pt
      LEFT JOIN client_projects cp ON cp.id = pt.project_id
      WHERE pt.due_date < ${today}::date
        AND pt.status <> 'done'
        AND ${LIVE_TASK}
      ORDER BY pt.due_date ASC, pt.priority ASC NULLS LAST
      LIMIT ${HOME_LIST_LIMIT}
    `,
    sql`
      SELECT COUNT(*) OVER() AS _total, pt.id, pt.title, pt.status, pt.priority,
             to_char(pt.due_date, 'YYYY-MM-DD') AS due_date, pt.project_id, cp.name AS project_name
      FROM project_tasks pt
      LEFT JOIN client_projects cp ON cp.id = pt.project_id
      WHERE pt.due_date > ${today}::date
        AND pt.due_date <= ${today}::date + 7
        AND pt.status NOT IN ('done', 'blocked')
        AND ${LIVE_TASK}
      ORDER BY pt.due_date ASC, pt.priority ASC NULLS LAST
      LIMIT ${HOME_LIST_LIMIT}
    `,
  ]);
  const num = (rows: readonly Row[]) => strip<HomeTask>(rows).map((t) => ({
    ...t,
    ...(t.days_overdue !== undefined ? { days_overdue: Number(t.days_overdue) } : {}),
  }));
  return {
    counts: { today: total(todayRows), overdue: total(overdueRows), week: total(weekRows) },
    today: num(todayRows),
    overdue: num(overdueRows),
    week: num(weekRows),
  };
}

async function leadsToRecontact(today: string) {
  const rows = await sql`
    SELECT COUNT(*) OVER() AS _total, l.id, l.name, l.email, l.company, l.status,
           l.estimated_value, l.updated_at,
           (${today}::date - (l.updated_at AT TIME ZONE 'Europe/Rome')::date) AS days_since_contact
    FROM leads l
    WHERE l.status IN ('contacted', 'proposal', 'negotiation')
      AND l.anonymized_at IS NULL
      AND (l.updated_at AT TIME ZONE 'Europe/Rome')::date <= ${today}::date - ${RECONTACT_AFTER_DAYS}::int
    ORDER BY l.updated_at ASC
    LIMIT ${HOME_LIST_LIMIT}
  `;
  return {
    count: total(rows),
    items: strip<HomeLead>(rows).map((l) => ({
      ...l,
      estimated_value: l.estimated_value === null ? null : Number(l.estimated_value),
      days_since_contact: Number(l.days_since_contact),
    })),
  };
}

async function attention(today: string, userId: string | null): Promise<HomeAttention> {
  const [receivables, messages, uploads, requests, deliverables, projects, quotes] = await Promise.all([
    sql`
      SELECT COUNT(*) OVER() AS _total, SUM(b.outstanding_cents) OVER() AS _sum,
             r.id, r.description, r.customer_id, COALESCE(c.company_name, c.contact_name) AS customer_name,
             r.project_id, to_char(r.due_on, 'YYYY-MM-DD') AS due_on, b.outstanding_cents,
             (${today}::date - r.due_on) AS days_overdue
      FROM receivables r
      JOIN receivable_balances b ON b.receivable_id = r.id
      LEFT JOIN customers c ON c.id = r.customer_id
      WHERE r.cancelled_at IS NULL
        AND b.outstanding_cents > 0
        AND r.due_on < ${today}::date
      ORDER BY r.due_on ASC, r.created_at ASC
      LIMIT ${HOME_LIST_LIMIT}
    `,
    userId
      ? sql`
        SELECT SUM(COUNT(*)) OVER() AS _total, n.entity_id AS project_id, cp.name AS project_name,
               COALESCE(cu.company_name, cu.contact_name) AS customer_name,
               COUNT(*)::int AS count, MAX(n.created_at) AS last_at,
               array_agg(n.id ORDER BY n.created_at) AS notification_ids
        FROM notifications n
        JOIN client_projects cp ON cp.id = n.entity_id AND cp.deleted_at IS NULL
        LEFT JOIN customers cu ON cu.id = cp.customer_id
        WHERE n.user_id = ${userId}
          AND COALESCE(n.event_key, n.type) = 'portal.message'
          AND n.read_at IS NULL
          AND n.archived_at IS NULL
        GROUP BY n.entity_id, cp.name, cu.company_name, cu.contact_name
        ORDER BY MAX(n.created_at) DESC
        LIMIT ${HOME_LIST_LIMIT}
      `
      : Promise.resolve([] as Row[]),
    userId
      ? sql`
        SELECT COUNT(*) OVER() AS _total, n.id AS notification_id, u.id AS upload_id, u.original_name,
               u.customer_id, COALESCE(c.company_name, c.contact_name) AS customer_name,
               u.project_id, cp.name AS project_name, u.uploaded_at
        FROM notifications n
        JOIN client_uploads u ON u.id = n.entity_id
        LEFT JOIN client_projects cp ON cp.id = u.project_id
        LEFT JOIN customers c ON c.id = u.customer_id
        WHERE n.user_id = ${userId}
          AND COALESCE(n.event_key, n.type) = 'portal.upload'
          AND n.read_at IS NULL
          AND n.archived_at IS NULL
          AND u.status NOT IN ('deleted', 'rejected')
        ORDER BY n.created_at DESC
        LIMIT ${HOME_LIST_LIMIT}
      `
      : Promise.resolve([] as Row[]),
    sql`
      SELECT COUNT(*) OVER() AS _total, id, name, email, company, subject, lead_id, created_at
      FROM contacts
      WHERE is_read IS NOT TRUE
        AND is_archived IS NOT TRUE
        AND deleted_at IS NULL
      ORDER BY created_at DESC
      LIMIT ${HOME_LIST_LIMIT}
    `,
    // Consegna scaduta = non ancora inviata al cliente entro la data prevista
    // (in revisione dal cliente, approvata o consegnata non conta).
    sql`
      SELECT COUNT(*) OVER() AS _total, d.id, d.title, d.status, to_char(d.due_date, 'YYYY-MM-DD') AS due_date,
             (${today}::date - d.due_date) AS days_overdue, d.project_id, cp.name AS project_name,
             COALESCE(c.company_name, c.contact_name) AS customer_name
      FROM project_deliverables d
      JOIN client_projects cp ON cp.id = d.project_id
      LEFT JOIN customers c ON c.id = cp.customer_id
      WHERE d.due_date < ${today}::date
        AND d.status IN ('pending', 'in_progress', 'revision_requested')
        AND cp.deleted_at IS NULL
        AND cp.status NOT IN ('completed', 'cancelled')
      ORDER BY d.due_date ASC
      LIMIT ${HOME_LIST_LIMIT}
    `,
    // Stessa definizione di is_overdue nella vista dei progetti (184).
    sql`
      SELECT COUNT(*) OVER() AS _total, cp.id, cp.name, cp.status,
             to_char(cp.target_end_date, 'YYYY-MM-DD') AS target_end_date,
             (${today}::date - cp.target_end_date) AS days_overdue,
             COALESCE(c.company_name, c.contact_name) AS customer_name
      FROM client_projects cp
      LEFT JOIN customers c ON c.id = cp.customer_id
      WHERE cp.target_end_date < ${today}::date
        AND cp.status NOT IN ('completed', 'cancelled')
        AND cp.deleted_at IS NULL
      ORDER BY cp.target_end_date ASC
      LIMIT ${HOME_LIST_LIMIT}
    `,
    sql`
      SELECT COUNT(*) OVER() AS _total, q.id, q.title, q.total, to_char(q.valid_until, 'YYYY-MM-DD') AS valid_until,
             (q.valid_until - ${today}::date) AS days_left, q.viewed_at,
             COALESCE(c.company_name, c.contact_name) AS customer_name
      FROM quotes q
      LEFT JOIN customers c ON c.id = q.customer_id
      WHERE q.status = 'viewed'
        AND q.cancelled_at IS NULL
        AND q.valid_until BETWEEN ${today}::date AND ${today}::date + ${QUOTE_EXPIRY_DAYS}::int
      ORDER BY q.valid_until ASC
      LIMIT ${HOME_LIST_LIMIT}
    `,
  ]);

  return {
    receivables_overdue: {
      count: total(receivables),
      total_cents: receivables.length ? Number(receivables[0]._sum) : 0,
      items: strip<HomeAttention['receivables_overdue']['items'][number]>(receivables, ['_total', '_sum']).map((r) => ({
        ...r,
        outstanding_cents: Number(r.outstanding_cents),
        days_overdue: Number(r.days_overdue),
      })),
    },
    client_messages: {
      count: total(messages),
      items: strip<HomeAttention['client_messages']['items'][number]>(messages).map((m) => ({
        ...m,
        count: Number(m.count),
        notification_ids: (m.notification_ids ?? []).map(String),
      })),
    },
    client_uploads: {
      count: total(uploads),
      items: strip<HomeAttention['client_uploads']['items'][number]>(uploads),
    },
    site_requests: {
      count: total(requests),
      items: strip<HomeAttention['site_requests']['items'][number]>(requests),
    },
    deliverables_overdue: {
      count: total(deliverables),
      items: strip<HomeAttention['deliverables_overdue']['items'][number]>(deliverables).map((d) => ({
        ...d,
        days_overdue: Number(d.days_overdue),
      })),
    },
    projects_past_end: {
      count: total(projects),
      items: strip<HomeAttention['projects_past_end']['items'][number]>(projects).map((p) => ({
        ...p,
        days_overdue: Number(p.days_overdue),
      })),
    },
    quotes_expiring: {
      count: total(quotes),
      items: strip<HomeAttention['quotes_expiring']['items'][number]>(quotes).map((q) => ({
        ...q,
        total: Number(q.total),
        days_left: Number(q.days_left),
      })),
    },
  };
}

async function pipeline(): Promise<HomePayload['pipeline']> {
  const rows = await sql`
    SELECT status, COUNT(*)::int AS count, COALESCE(SUM(estimated_value), 0) AS value
    FROM leads
    WHERE anonymized_at IS NULL AND status IN ${sql(OPEN_LEAD_STATUSES as unknown as string[])}
    GROUP BY status
  `;
  const byStatus = Object.fromEntries(OPEN_LEAD_STATUSES.map((s) => [s, { count: 0, value: 0 }])) as HomePayload['pipeline']['by_status'];
  for (const r of rows) {
    byStatus[r.status as OpenLeadStatus] = { count: Number(r.count), value: Number(r.value) };
  }
  const values = Object.values(byStatus);
  return {
    open_count: values.reduce((s, v) => s + v.count, 0),
    open_value: values.reduce((s, v) => s + v.value, 0),
    by_status: byStatus,
  };
}

async function deadlines(today: string): Promise<HomePayload['deadlines']> {
  const [domains, deliverables, projects] = await Promise.all([
    sql`
      SELECT d.id, COALESCE(d.full_domain, d.domain_name) AS label,
             COALESCE(c.company_name, c.contact_name) AS detail,
             to_char(d.expiration_date, 'YYYY-MM-DD') AS date, (d.expiration_date - ${today}::date) AS days_left
      FROM domains d
      LEFT JOIN customers c ON c.id = d.customer_id
      WHERE d.status NOT IN ('suspended', 'pending_transfer')
        AND d.expiration_date BETWEEN ${today}::date - ${DOMAIN_EXPIRED_GRACE_DAYS}::int
                                  AND ${today}::date + ${DEADLINE_HORIZON_DAYS}::int
      ORDER BY d.expiration_date ASC
      LIMIT ${MAX_DEADLINES}
    `,
    sql`
      SELECT d.id, d.title AS label, cp.name AS detail, d.project_id,
             to_char(d.due_date, 'YYYY-MM-DD') AS date, (d.due_date - ${today}::date) AS days_left
      FROM project_deliverables d
      JOIN client_projects cp ON cp.id = d.project_id
      WHERE d.due_date BETWEEN ${today}::date AND ${today}::date + ${DEADLINE_HORIZON_DAYS}::int
        AND d.status IN ('pending', 'in_progress', 'revision_requested')
        AND cp.deleted_at IS NULL
        AND cp.status NOT IN ('completed', 'cancelled')
      ORDER BY d.due_date ASC
      LIMIT ${MAX_DEADLINES}
    `,
    sql`
      SELECT cp.id, cp.name AS label, COALESCE(c.company_name, c.contact_name) AS detail,
             to_char(cp.target_end_date, 'YYYY-MM-DD') AS date, (cp.target_end_date - ${today}::date) AS days_left
      FROM client_projects cp
      LEFT JOIN customers c ON c.id = cp.customer_id
      WHERE cp.target_end_date BETWEEN ${today}::date AND ${today}::date + ${DEADLINE_HORIZON_DAYS}::int
        AND cp.status IN ('active', 'review')
        AND cp.deleted_at IS NULL
      ORDER BY cp.target_end_date ASC
      LIMIT ${MAX_DEADLINES}
    `,
  ]);
  // Il conteggio a 30 giorni viene da una query a parte: l'elenco è limitato.
  const [within30] = await sql`
    SELECT COUNT(*)::int AS n FROM domains
    WHERE status NOT IN ('suspended', 'pending_transfer')
      AND expiration_date BETWEEN ${today}::date AND ${today}::date + 30
  `;
  const items: HomeDeadline[] = [
    ...domains.map((d) => ({
      kind: 'domain' as const,
      id: String(d.id),
      label: String(d.label),
      detail: (d.detail as string | null) ?? null,
      date: dateOnly(d.date),
      days_left: Number(d.days_left),
      href: '/domini',
    })),
    ...deliverables.map((d) => ({
      kind: 'deliverable' as const,
      id: String(d.id),
      label: String(d.label),
      detail: (d.detail as string | null) ?? null,
      date: dateOnly(d.date),
      days_left: Number(d.days_left),
      href: `/progetti/${d.project_id}?tab=file`,
    })),
    ...projects.map((p) => ({
      kind: 'project' as const,
      id: String(p.id),
      label: String(p.label),
      detail: (p.detail as string | null) ?? null,
      date: dateOnly(p.date),
      days_left: Number(p.days_left),
      href: `/progetti/${p.id}`,
    })),
  ]
    .sort((a, b) => a.days_left - b.days_left || a.label.localeCompare(b.label, 'it'))
    .slice(0, MAX_DEADLINES);
  return { domains_expiring_30: Number(within30.n), items };
}

/** Tutti i numeri della Home, calcolati sul giorno di Roma di `now`. */
export async function buildHome(userId: string | null, now: Date = new Date()): Promise<HomePayload> {
  const today = romeDate(now);
  const [taskData, recontact, attentionData, pipelineData, activeProjects, deadlineData, profile] = await Promise.all([
    tasks(today),
    leadsToRecontact(today),
    attention(today, userId),
    pipeline(),
    sql`SELECT COUNT(*)::int AS n FROM client_projects WHERE status IN ('active', 'review') AND deleted_at IS NULL`,
    deadlines(today),
    userId
      ? sql`
        SELECT COALESCE(NULLIF(btrim(p.full_name), ''), NULLIF(btrim(u.full_name), '')) AS full_name
        FROM users u LEFT JOIN profiles p ON p.id = u.id
        WHERE u.id = ${userId}
      `
      : Promise.resolve([] as Row[]),
  ]);

  const attentionCount = Object.values(attentionData).reduce((sum, group) => sum + group.count, 0);
  const counts = {
    tasks_today: taskData.counts.today,
    tasks_overdue: taskData.counts.overdue,
    tasks_week: taskData.counts.week,
    leads_recontact: recontact.count,
    attention: attentionCount,
    todo: 0,
  };
  counts.todo = counts.tasks_today + counts.tasks_overdue + counts.leads_recontact + counts.attention;

  return {
    today,
    greeting_name: firstName(profile[0]?.full_name),
    counts,
    tasks: { today: taskData.today, overdue: taskData.overdue, week: taskData.week },
    leads_recontact: recontact.items,
    attention: attentionData,
    pipeline: pipelineData,
    projects: { active_count: Number(activeProjects[0]?.n ?? 0) },
    deadlines: deadlineData,
  };
}

/**
 * Segna come lette le notifiche dei messaggi e dei file del cliente aperti
 * dalla Home. Solo le notifiche dell'admin e solo di quei due eventi.
 */
export async function markAttentionNotificationsRead(userId: string, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const rows = await sql`
    UPDATE notifications SET read_at = now()
    WHERE user_id = ${userId}
      AND id = ANY(${ids}::uuid[])
      AND COALESCE(event_key, type) IN ('portal.message', 'portal.upload')
      AND read_at IS NULL
    RETURNING id
  `;
  return rows.length;
}
