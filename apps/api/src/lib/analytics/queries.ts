/**
 * queries.ts — SQL templates for analytics dashboards.
 *
 * Everything is SQL-driven (no JS aggregation). Dimensions are validated by
 * callers via dimensions.ts; the column name passed in here is trusted (i.e.
 * comes from the hardcoded allowlist) but we still inject it via
 * postgres-js's `sql(identifier)` quoting for defense in depth.
 *
 * Periods are passed as Postgres interval literals ('1 hour', '7 days', '30 days', ...).
 */

import { sql } from '../../db';

export type Period = '1 hour' | '24 hours' | '7 days' | '30 days' | '90 days' | '1 year';

export function periodFromQuery(q: string | undefined | null): Period {
  switch (q) {
    case '1h': return '1 hour';
    case '24h': return '24 hours';
    case '7d': return '7 days';
    case '90d': return '90 days';
    case '12m':
    case '1y': return '1 year';
    case '30d':
    default: return '30 days';
  }
}

// ─── Overview (single-period KPIs) ───────────────────────────────────────────

export type OverviewKpis = {
  pageviews: number;
  visitors: number;
  sessions: number;
  bounce_rate: number;
  avg_duration_ms: number;
  page_loads: number;
};

/**
 * KPI della panoramica. Visitatori, sessioni, bounce e durata si calcolano
 * sulla stessa popolazione delle pageview: le visite (visit_id) con almeno una
 * pageview, cioè browser con consenso analytics.
 *
 * Prima visitatori e sessioni contavano gli id di qualunque evento, compresi
 * i web vital inviati senza consenso: 430 visitatori e 476 sessioni contro 53
 * pageview, bounce al 98% (le visite senza pageview contavano come rimbalzi)
 * e durata sempre 0 (somma di duration_ms, che nessun client invia).
 *
 * - visitors: session_id distinti (identità mensile) con almeno una pageview.
 * - sessions: visit_id distinti (identità oraria) con almeno una pageview.
 * - bounce_rate: % di sessioni con una sola pageview.
 * - avg_duration_ms: media per sessione dell'intervallo tra il primo e
 *   l'ultimo evento della visita (pageview, eventi, web vital con consenso),
 *   o la somma di duration_ms se un client la invia ed è maggiore.
 * - page_loads: caricamenti di pagina anonimi, uno per TTFB (web vital
 *   inviato a ogni caricamento completo anche senza consenso). Misura il
 *   traffico che le pageview non vedono, senza identità.
 *
 * `offset` sposta la finestra indietro (periodo precedente per il confronto).
 */
export async function fetchOverview(period: Period, websiteId: string, offset?: Period): Promise<OverviewKpis> {
  const windowEnd = offset ? sql`NOW() - CAST(${offset} AS INTERVAL)` : sql`NOW()`;

  const [row] = await sql`
    WITH base AS (
      SELECT
        session_id,
        visit_id,
        event_type,
        event_name,
        duration_ms,
        created_at
      FROM analytics
      WHERE website_id = ${websiteId}
        AND created_at >= ${windowEnd} - CAST(${period} AS INTERVAL)
        AND created_at < ${windowEnd}
    ),
    visits AS (
      SELECT
        visit_id,
        COUNT(*) FILTER (WHERE event_type = 'pageview') AS pv_in_visit,
        GREATEST(
          COALESCE(SUM(duration_ms), 0),
          EXTRACT(EPOCH FROM (MAX(created_at) - MIN(created_at))) * 1000
        ) AS dur_ms
      FROM base
      WHERE visit_id IS NOT NULL
      GROUP BY visit_id
      HAVING COUNT(*) FILTER (WHERE event_type = 'pageview') > 0
    )
    SELECT
      (SELECT COUNT(*) FROM base WHERE event_type = 'pageview')::int AS pageviews,
      (SELECT COUNT(DISTINCT session_id) FROM base
        WHERE event_type = 'pageview' AND session_id IS NOT NULL)::int AS visitors,
      (SELECT COUNT(*) FROM visits)::int AS sessions,
      COALESCE(
        ROUND(100.0 * COUNT(*) FILTER (WHERE pv_in_visit = 1) / NULLIF(COUNT(*), 0), 1),
        0
      )::float AS bounce_rate,
      COALESCE(ROUND(AVG(dur_ms)), 0)::int AS avg_duration_ms,
      (SELECT COUNT(*) FROM base
        WHERE event_type = 'web_vital' AND event_name = 'TTFB')::int AS page_loads
    FROM visits
  ` as OverviewKpis[];

  return row || {
    pageviews: 0,
    visitors: 0,
    sessions: 0,
    bounce_rate: 0,
    avg_duration_ms: 0,
    page_loads: 0,
  };
}

// ─── Timeseries ───────────────────────────────────────────────────────────────

export type Granularity = 'hour' | 'day';
export type Metric = 'pageviews' | 'visitors' | 'sessions';

export async function fetchTimeseries(
  period: Period,
  granularity: Granularity,
  metric: Metric,
  websiteId: string,
  offsetInterval?: Period,
) {
  // Periodo precedente: righe in [NOW()-period-offset, NOW()-offset) spostate
  // IN AVANTI di offset, così i bucket coincidono con quelli correnti. Prima
  // l'offset era sottratto e la finestra cadeva nel futuro: serie sempre vuota.
  const shift = offsetInterval ? sql`+ CAST(${offsetInterval} AS INTERVAL)` : sql``;
  const windowEnd = offsetInterval ? sql`NOW() - CAST(${offsetInterval} AS INTERVAL)` : sql`NOW()`;

  // Build the metric expression. Visitatori e sessioni sulle pageview, come la
  // panoramica (fetchOverview): i web vital senza consenso non sono visite.
  const metricExpr =
    metric === 'pageviews'
      ? sql`COUNT(*) FILTER (WHERE event_type = 'pageview')::int`
      : metric === 'visitors'
        ? sql`COUNT(DISTINCT session_id) FILTER (WHERE event_type = 'pageview')::int`
        : sql`COUNT(DISTINCT visit_id) FILTER (WHERE event_type = 'pageview')::int`;

  return await sql`
    SELECT
      date_trunc(${granularity}, created_at ${shift}) AS bucket,
      ${metricExpr} AS value
    FROM analytics
    WHERE website_id = ${websiteId}
      AND created_at >= ${windowEnd} - CAST(${period} AS INTERVAL)
      AND created_at < ${windowEnd}
    GROUP BY bucket
    ORDER BY bucket
  ` as Array<{ bucket: string; value: number }>;
}

// ─── Breakdown by dimension ─────────────────────────────────────────────────

export async function fetchBreakdown(
  column: string,
  period: Period,
  websiteId: string,
  limit = 20,
  eventType: 'pageview' | 'all' = 'pageview',
) {
  const eventFilter = eventType === 'pageview'
    ? sql`AND event_type = 'pageview'`
    : sql``;

  return await sql`
    SELECT
      ${sql(column)} AS key,
      COUNT(*)::int AS pageviews,
      COUNT(DISTINCT session_id)::int AS visitors,
      COUNT(DISTINCT visit_id)::int AS sessions
    FROM analytics
    WHERE website_id = ${websiteId}
      AND created_at >= NOW() - CAST(${period} AS INTERVAL)
      ${eventFilter}
    GROUP BY ${sql(column)}
    ORDER BY pageviews DESC NULLS LAST
    LIMIT ${limit}
  ` as Array<{
    key: string | null;
    pageviews: number;
    visitors: number;
    sessions: number;
  }>;
}

// ─── Realtime ────────────────────────────────────────────────────────────────

export async function fetchRealtime(websiteId: string) {
  const [visitors] = await sql`
    SELECT COUNT(DISTINCT visit_id)::int AS visitors
    FROM analytics
    WHERE website_id = ${websiteId}
      AND created_at >= NOW() - INTERVAL '5 minutes'
      AND visit_id IS NOT NULL
  ` as Array<{ visitors: number }>;

  const topPages = await sql`
    SELECT
      page_path AS key,
      COUNT(DISTINCT visit_id)::int AS visitors,
      COUNT(*)::int AS pageviews
    FROM analytics
    WHERE website_id = ${websiteId}
      AND created_at >= NOW() - INTERVAL '5 minutes'
      AND event_type = 'pageview'
      AND page_path IS NOT NULL
    GROUP BY page_path
    ORDER BY visitors DESC
    LIMIT 10
  ` as Array<{ key: string; visitors: number; pageviews: number }>;

  const recentEvents = await sql`
    SELECT
      event_type AS type,
      event_name,
      page_path AS page,
      country,
      created_at
    FROM analytics
    WHERE website_id = ${websiteId}
      AND created_at >= NOW() - INTERVAL '5 minutes'
    ORDER BY created_at DESC
    LIMIT 20
  ` as Array<{
    type: string;
    event_name: string | null;
    page: string | null;
    country: string | null;
    created_at: string;
  }>;

  return {
    visitorsNow: visitors?.visitors ?? 0,
    topPages,
    recentEvents,
  };
}

// ─── Custom events ───────────────────────────────────────────────────────────

export async function fetchEvents(
  period: Period,
  websiteId: string,
  name?: string,
) {
  const nameFilter = name ? sql`AND event_name = ${name}` : sql``;

  return await sql`
    SELECT
      event_name AS name,
      COUNT(*)::int AS count,
      COUNT(DISTINCT session_id)::int AS unique_visitors,
      MAX(created_at) AS last_seen
    FROM analytics
    WHERE website_id = ${websiteId}
      AND created_at >= NOW() - CAST(${period} AS INTERVAL)
      AND event_type = 'event'
      AND event_name IS NOT NULL
      ${nameFilter}
    GROUP BY event_name
    ORDER BY count DESC
    LIMIT 100
  ` as Array<{
    name: string;
    count: number;
    unique_visitors: number;
    last_seen: string;
  }>;
}

// ─── Web Vitals (p75) ────────────────────────────────────────────────────────

export async function fetchWebVitals(
  period: Period,
  websiteId: string,
  page?: string,
) {
  const pageFilter = page ? sql`AND page_path = ${page}` : sql``;

  return await sql`
    SELECT
      event_name AS metric,
      COUNT(*)::int AS count,
      percentile_cont(0.75) WITHIN GROUP (ORDER BY event_value) AS p75,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY event_value) AS p95
    FROM analytics
    WHERE website_id = ${websiteId}
      AND created_at >= NOW() - CAST(${period} AS INTERVAL)
      AND event_type = 'web_vital'
      AND event_value IS NOT NULL
      ${pageFilter}
    GROUP BY event_name
    ORDER BY metric
  ` as Array<{ metric: string; count: number; p75: number; p95: number }>;
}

// ─── Goals + Funnel ──────────────────────────────────────────────────────────

export type GoalCondition =
  | { type: 'pageview'; path?: string; path_match?: string }
  | { type: 'event'; event_name: string }
  | { type: 'funnel'; steps: GoalCondition[] };

export async function fetchGoalConversions(
  goalId: string,
  period: Period,
  websiteId: string,
) {
  const [goal] = await sql`
    SELECT id, name, type, conditions FROM analytics_goals WHERE id = ${goalId} AND active = true
  ` as Array<{ id: string; name: string; type: string; conditions: GoalCondition }>;

  if (!goal) return null;

  // Distinct visitors that satisfied the goal in the period
  const conditions = goal.conditions as GoalCondition;
  if (goal.type === 'pageview' && 'path' in conditions && conditions.path) {
    const path = conditions.path;
    const [row] = await sql`
      SELECT COUNT(DISTINCT session_id)::int AS conversions
      FROM analytics
      WHERE website_id = ${websiteId}
        AND created_at >= NOW() - CAST(${period} AS INTERVAL)
        AND event_type = 'pageview'
        AND page_path = ${path}
    ` as Array<{ conversions: number }>;
    return { goal, conversions: row?.conversions ?? 0 };
  }
  if (goal.type === 'event' && 'event_name' in conditions && conditions.event_name) {
    const name = conditions.event_name;
    const [row] = await sql`
      SELECT COUNT(DISTINCT session_id)::int AS conversions
      FROM analytics
      WHERE website_id = ${websiteId}
        AND created_at >= NOW() - CAST(${period} AS INTERVAL)
        AND event_type = 'event'
        AND event_name = ${name}
    ` as Array<{ conversions: number }>;
    return { goal, conversions: row?.conversions ?? 0 };
  }
  return { goal, conversions: 0 };
}

/**
 * Funnel computation via per-step CTE chain.
 * Returns count of unique session_id reaching each step in order.
 */
export async function fetchFunnel(
  steps: GoalCondition[],
  period: Period,
  websiteId: string,
) {
  if (steps.length === 0) return [];

  // Build a CTE chain manually. Each step filters sessions from the previous.
  // We use a temp-table-free approach: progressive INNER JOINs on session_id.
  // For simplicity we cap at 6 steps; deeper funnels are uncommon.
  const capped = steps.slice(0, 6);

  const stepConditions = capped.map((step, i) => {
    if (step.type === 'pageview' && step.path) {
      return sql`
        SELECT DISTINCT session_id, MIN(created_at) AS step_at
        FROM analytics
        WHERE website_id = ${websiteId}
          AND created_at >= NOW() - CAST(${period} AS INTERVAL)
          AND event_type = 'pageview'
          AND page_path = ${step.path}
          ${i > 0 ? sql`AND session_id IN (SELECT session_id FROM s${sql.unsafe(String(i - 1))})` : sql``}
        GROUP BY session_id
      `;
    }
    if (step.type === 'event' && step.event_name) {
      return sql`
        SELECT DISTINCT session_id, MIN(created_at) AS step_at
        FROM analytics
        WHERE website_id = ${websiteId}
          AND created_at >= NOW() - CAST(${period} AS INTERVAL)
          AND event_type = 'event'
          AND event_name = ${step.event_name}
          ${i > 0 ? sql`AND session_id IN (SELECT session_id FROM s${sql.unsafe(String(i - 1))})` : sql``}
        GROUP BY session_id
      `;
    }
    return sql`SELECT NULL::text AS session_id, NULL::timestamptz AS step_at WHERE FALSE`;
  });

  // Simpler approach: compute each step independently using IN against previous step
  const results: Array<{ step: number; count: number }> = [];
  let prevIds: string[] | null = null;

  for (let i = 0; i < capped.length; i++) {
    const step = capped[i];
    // Step precedente vuoto: nessuna sessione può proseguire. Senza questo il
    // filtro sugli step precedenti saltava e lo step successivo contava tutte
    // le sessioni (funnel non monotono).
    if (prevIds !== null && prevIds.length === 0) {
      results.push({ step: i + 1, count: 0 });
      continue;
    }
    let rows: Array<{ session_id: string }> = [];

    if (step.type === 'pageview' && step.path) {
      rows = await sql`
        SELECT DISTINCT session_id
        FROM analytics
        WHERE website_id = ${websiteId}
          AND created_at >= NOW() - CAST(${period} AS INTERVAL)
          AND event_type = 'pageview'
          AND page_path = ${step.path}
          AND session_id IS NOT NULL
          ${prevIds && prevIds.length > 0
            ? sql`AND session_id = ANY(${sql.array(prevIds)}::text[])`
            : sql``}
      ` as Array<{ session_id: string }>;
    } else if (step.type === 'event' && step.event_name) {
      rows = await sql`
        SELECT DISTINCT session_id
        FROM analytics
        WHERE website_id = ${websiteId}
          AND created_at >= NOW() - CAST(${period} AS INTERVAL)
          AND event_type = 'event'
          AND event_name = ${step.event_name}
          AND session_id IS NOT NULL
          ${prevIds && prevIds.length > 0
            ? sql`AND session_id = ANY(${sql.array(prevIds)}::text[])`
            : sql``}
      ` as Array<{ session_id: string }>;
    }

    prevIds = rows.map((r) => r.session_id);
    results.push({ step: i + 1, count: prevIds.length });
  }

  void stepConditions; // keep reference to silence linter; CTE variant left for future optimisation
  return results;
}
