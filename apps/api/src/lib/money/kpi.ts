/**
 * Indicatori dei soldi, tutti dal registro (fase 3). Una sola definizione:
 *
 *  - incassato = Σ (importo − rimborsi) degli incassi non annullati, per data
 *    di incasso (received_on, giorno di Roma). È la base delle tasse per cassa.
 *  - crediti aperti / scaduti = residuo dei crediti non pagati (vista
 *    receivable_balances), scaduto se la scadenza è passata.
 *  - MRR = abbonamenti attivi normalizzati sull'intervallo (un annuale da
 *    149 € vale 12,42 € al mese, non 149).
 *
 * I test verificano che la somma di ogni ripartizione (mese, cliente, metodo,
 * progetto) sia uguale al totale del registro.
 */

import { sql } from '../../db';
import { romeDate } from './ledger';

export interface Period {
  /** Primo giorno incluso, YYYY-MM-DD. */
  from: string;
  /** Ultimo giorno incluso, YYYY-MM-DD. */
  to: string;
}

const NET = sql`(p.amount_cents - p.refunded_cents)`;

export function yearPeriod(year: number): Period {
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

export function currentRomeYear(): number {
  return Number(romeDate().slice(0, 4));
}

/** Mese corrente (Roma) come periodo. */
export function monthPeriod(date = romeDate()): Period {
  const [y, m] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}` };
}

export interface CollectedSummary {
  period: Period;
  total_cents: number;
  count: number;
  by_month: Array<{ month: string; total_cents: number; count: number }>;
  by_method: Array<{ method: string; total_cents: number; count: number }>;
  by_customer: Array<{ customer_id: string | null; customer_name: string | null; total_cents: number; count: number }>;
  by_project: Array<{ project_id: string | null; project_name: string | null; total_cents: number; count: number }>;
  unmatched_cents: number;
  unmatched_count: number;
}

/** Incassato nel periodo, con le ripartizioni. Ogni ripartizione somma al totale. */
export async function collectedSummary(period: Period, filters: { customerId?: string; projectId?: string } = {}): Promise<CollectedSummary> {
  const where = sql`
    p.voided_at IS NULL
    AND p.received_on BETWEEN ${period.from}::date AND ${period.to}::date
    ${filters.customerId ? sql`AND p.customer_id = ${filters.customerId}` : sql``}
    ${filters.projectId ? sql`AND p.project_id = ${filters.projectId}` : sql``}
  `;
  const [totals] = await sql`
    SELECT COALESCE(SUM(${NET}), 0)::bigint AS total, COUNT(*)::int AS n,
           COALESCE(SUM(${NET}) FILTER (WHERE p.customer_id IS NULL), 0)::bigint AS unmatched,
           COUNT(*) FILTER (WHERE p.customer_id IS NULL)::int AS unmatched_n
    FROM payments p WHERE ${where}
  `;
  const byMonth = await sql`
    SELECT to_char(date_trunc('month', p.received_on), 'YYYY-MM') AS month, SUM(${NET})::bigint AS total, COUNT(*)::int AS n
    FROM payments p WHERE ${where}
    GROUP BY 1 ORDER BY 1
  `;
  const byMethod = await sql`
    SELECT p.method, SUM(${NET})::bigint AS total, COUNT(*)::int AS n
    FROM payments p WHERE ${where}
    GROUP BY 1 ORDER BY 2 DESC
  `;
  const byCustomer = await sql`
    SELECT p.customer_id, COALESCE(c.company_name, c.contact_name) AS name, SUM(${NET})::bigint AS total, COUNT(*)::int AS n
    FROM payments p LEFT JOIN customers c ON c.id = p.customer_id
    WHERE ${where}
    GROUP BY 1, 2 ORDER BY 3 DESC
  `;
  const byProject = await sql`
    SELECT p.project_id, cp.name, SUM(${NET})::bigint AS total, COUNT(*)::int AS n
    FROM payments p LEFT JOIN client_projects cp ON cp.id = p.project_id
    WHERE ${where}
    GROUP BY 1, 2 ORDER BY 3 DESC
  `;
  return {
    period,
    total_cents: Number(totals.total),
    count: Number(totals.n),
    by_month: byMonth.map((r) => ({ month: String(r.month), total_cents: Number(r.total), count: Number(r.n) })),
    by_method: byMethod.map((r) => ({ method: String(r.method), total_cents: Number(r.total), count: Number(r.n) })),
    by_customer: byCustomer.map((r) => ({ customer_id: (r.customer_id as string) ?? null, customer_name: (r.name as string) ?? null, total_cents: Number(r.total), count: Number(r.n) })),
    by_project: byProject.map((r) => ({ project_id: (r.project_id as string) ?? null, project_name: (r.name as string) ?? null, total_cents: Number(r.total), count: Number(r.n) })),
    unmatched_cents: Number(totals.unmatched),
    unmatched_count: Number(totals.unmatched_n),
  };
}

/** Incassato netto nel periodo (solo il totale). */
export async function collectedCents(period: Period, filters: { customerId?: string; projectId?: string } = {}): Promise<number> {
  const [row] = await sql`
    SELECT COALESCE(SUM(${NET}), 0)::bigint AS total FROM payments p
    WHERE p.voided_at IS NULL
      AND p.received_on BETWEEN ${period.from}::date AND ${period.to}::date
      ${filters.customerId ? sql`AND p.customer_id = ${filters.customerId}` : sql``}
      ${filters.projectId ? sql`AND p.project_id = ${filters.projectId}` : sql``}
  `;
  return Number(row.total);
}

export interface ReceivablesSummary {
  open_cents: number;
  open_count: number;
  overdue_cents: number;
  overdue_count: number;
  due_next_30_days_cents: number;
}

/** Crediti da incassare (residuo), scaduti e in scadenza nei prossimi 30 giorni. */
export async function receivablesSummary(filters: { customerId?: string; projectId?: string } = {}): Promise<ReceivablesSummary> {
  const [row] = await sql`
    SELECT
      COALESCE(SUM(b.outstanding_cents) FILTER (WHERE b.status IN ('open', 'partial', 'overdue')), 0)::bigint AS open_cents,
      COUNT(*) FILTER (WHERE b.status IN ('open', 'partial', 'overdue'))::int AS open_count,
      COALESCE(SUM(b.outstanding_cents) FILTER (WHERE b.status = 'overdue'), 0)::bigint AS overdue_cents,
      COUNT(*) FILTER (WHERE b.status = 'overdue')::int AS overdue_count,
      COALESCE(SUM(b.outstanding_cents) FILTER (
        WHERE b.status IN ('open', 'partial')
          AND r.due_on BETWEEN (now() AT TIME ZONE 'Europe/Rome')::date AND (now() AT TIME ZONE 'Europe/Rome')::date + 30
      ), 0)::bigint AS due_next_30
    FROM receivables r JOIN receivable_balances b ON b.receivable_id = r.id
    WHERE true
      ${filters.customerId ? sql`AND r.customer_id = ${filters.customerId}` : sql``}
      ${filters.projectId ? sql`AND r.project_id = ${filters.projectId}` : sql``}
  `;
  return {
    open_cents: Number(row.open_cents),
    open_count: Number(row.open_count),
    overdue_cents: Number(row.overdue_cents),
    overdue_count: Number(row.overdue_count),
    due_next_30_days_cents: Number(row.due_next_30),
  };
}

/** Mesi di un intervallo di fatturazione (Stripe/PayPal: day, week, month, quarter, year). */
export function intervalMonths(interval: string | null | undefined): number {
  switch ((interval ?? 'month').toLowerCase()) {
    case 'day': return 1 / 30;
    case 'week': return 12 / 52;
    case 'month': return 1;
    case 'quarter': return 3;
    case 'semester': case 'half_year': return 6;
    case 'year': return 12;
    default: return 1;
  }
}

/** Ricavo ricorrente mensile: abbonamenti attivi, ognuno diviso per i mesi del suo intervallo. */
export async function mrrCents(): Promise<{ mrr_cents: number; active_subscriptions: number }> {
  const rows = await sql`
    SELECT amount, billing_interval FROM subscriptions WHERE status IN ('active', 'trialing', 'past_due')
  ` as Array<{ amount: string | number; billing_interval: string | null }>;
  const total = rows.reduce((sum, r) => sum + Math.round(Number(r.amount) * 100) / intervalMonths(r.billing_interval), 0);
  return { mrr_cents: Math.round(total), active_subscriptions: rows.length };
}

/** Incassato totale (di sempre) per cliente: sostituisce customers.total_revenue. */
export async function revenueByCustomer(customerIds: string[]): Promise<Map<string, number>> {
  if (!customerIds.length) return new Map();
  const rows = await sql`
    SELECT p.customer_id, SUM(${NET})::bigint AS total FROM payments p
    WHERE p.voided_at IS NULL AND p.customer_id = ANY(${customerIds}::uuid[])
    GROUP BY 1
  `;
  return new Map(rows.map((r) => [String(r.customer_id), Number(r.total)]));
}
