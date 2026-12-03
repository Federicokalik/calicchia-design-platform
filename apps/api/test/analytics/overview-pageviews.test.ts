/**
 * Analytics: identità degli hit senza consenso e KPI della panoramica.
 *
 * Regressione dell'incidente del 22/11/2026: in produzione le pageview (che il
 * sito invia solo con il consenso analytics) erano a 0 mentre "visitatori" e
 * "sessioni" restavano alti, perché contavano gli id derivati anche dai web
 * vital inviati senza consenso (53 pageview, 430 visitatori, 476 sessioni,
 * bounce 98,3%, durata 0 su 30 giorni).
 *
 * - POST /api/track: un web vital senza `consent: true` non riceve
 *   session_id/visit_id; pageview e web vital con consenso sì.
 * - GET /api/analytics/overview e /timeseries: visitatori, sessioni, bounce e
 *   durata sulla stessa popolazione delle pageview; i caricamenti anonimi
 *   (TTFB) restano visibili in page_loads.
 *
 * Ogni test usa un website_id proprio con il prefisso `tst-pv`, ripulito
 * prima e dopo.
 */

import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, test } from 'node:test';
import { withEnv } from '../helpers/env';
import { sql, useTestDatabase } from '../helpers/db';
import { api } from '../helpers/http';

useTestDatabase();

const SITE_PREFIX = 'tst-pv';
const PEPPER = { ANALYTICS_PEPPER: Buffer.alloc(32, 7).toString('base64') };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

let siteCounter = 0;
function newSite(): string {
  siteCounter += 1;
  return `${SITE_PREFIX}-${process.pid}-${siteCounter}`;
}

async function cleanup(): Promise<void> {
  await sql`DELETE FROM analytics WHERE website_id LIKE ${`${SITE_PREFIX}-%`}`;
}

/** Partizioni mensili del mese scorso, corrente e prossimo (il DB dei test può essere stato migrato mesi fa). */
async function ensureAnalyticsPartitions(): Promise<void> {
  await sql`
    DO $$
    DECLARE
      m DATE := (date_trunc('month', NOW()) - INTERVAL '1 month')::date;
      name TEXT;
    BEGIN
      WHILE m <= (date_trunc('month', NOW()) + INTERVAL '1 month')::date LOOP
        name := 'analytics_y' || to_char(m, 'YYYY') || 'm' || to_char(m, 'MM');
        IF to_regclass(format('public.%I', name)) IS NULL THEN
          EXECUTE format(
            'CREATE TABLE public.%I PARTITION OF public.analytics FOR VALUES FROM (%L) TO (%L)',
            name, m, (m + INTERVAL '1 month')::date
          );
        END IF;
        m := (m + INTERVAL '1 month')::date;
      END LOOP;
    END $$;
  `;
}

/** POST /api/track come sendBeacon: text/plain, user agent di un browser. */
function track(payload: Record<string, unknown>, ip: string) {
  return api.post('/api/track', {
    body: JSON.stringify(payload),
    headers: { 'content-type': 'text/plain;charset=UTF-8', 'user-agent': UA },
    ip,
  });
}

before(ensureAnalyticsPartitions);
beforeEach(cleanup);
afterEach(cleanup);

test('track: web vital senza consenso resta anonimo, con consenso e pageview portano l\'identità', async () => {
  const site = newSite();
  const ip = '198.51.100.23';

  await withEnv(PEPPER, async () => {
    const anon = await track({ type: 'web_vital', website: site, page: '/', event_name: 'TTFB', event_value: 310 }, ip);
    assert.equal(anon.status, 204);
    const denied = await track({ type: 'web_vital', website: site, page: '/', event_name: 'FCP', event_value: 900, consent: false }, ip);
    assert.equal(denied.status, 204);
    const pv = await track({ type: 'pageview', website: site, page: '/', referrer: null }, ip);
    assert.equal(pv.status, 204);
    const consented = await track({ type: 'web_vital', website: site, page: '/', event_name: 'LCP', event_value: 1200, consent: true }, ip);
    assert.equal(consented.status, 204);
  });

  const rows = await sql`
    SELECT event_type, event_name, session_id, visit_id
    FROM analytics WHERE website_id = ${site}
  ` as Array<{ event_type: string; event_name: string | null; session_id: string | null; visit_id: string | null }>;
  const byName = new Map(rows.map((r) => [r.event_name ?? r.event_type, r]));
  assert.equal(rows.length, 4);

  for (const name of ['TTFB', 'FCP']) {
    assert.equal(byName.get(name)?.session_id, null, `${name} senza consenso: nessun session_id`);
    assert.equal(byName.get(name)?.visit_id, null, `${name} senza consenso: nessun visit_id`);
  }
  const pageview = byName.get('pageview');
  assert.ok(pageview?.session_id && pageview.visit_id, 'la pageview porta l\'identità');
  // Il web vital con consenso appartiene alla stessa visita della pageview.
  assert.equal(byName.get('LCP')?.session_id, pageview.session_id);
  assert.equal(byName.get('LCP')?.visit_id, pageview.visit_id);
});

test('overview: visitatori, sessioni, bounce e durata sulle visite con pageview; page_loads dai TTFB', async () => {
  const site = newSite();

  // Visita 1 (visitatore A, con consenso): due pageview e un CLS 90 s dopo l'inizio.
  // Visita 2 (visitatore A, ora dopo): una pageview e il suo TTFB 1 s dopo → rimbalzo.
  // Cinque visite storiche di chi non ha dato il consenso: solo TTFB, ma con
  // id (come prima della correzione). Tre TTFB anonimi (dopo la correzione).
  // Una richiesta markdown di un crawler, senza id.
  await sql`
    INSERT INTO analytics (website_id, event_type, event_name, page_path, session_id, visit_id, created_at)
    VALUES
      (${site}, 'pageview', NULL, '/', 'sess-a', 'visit-1', NOW() - INTERVAL '3 hours'),
      (${site}, 'pageview', NULL, '/lavori', 'sess-a', 'visit-1', NOW() - INTERVAL '3 hours' + INTERVAL '60 seconds'),
      (${site}, 'web_vital', 'CLS', '/lavori', 'sess-a', 'visit-1', NOW() - INTERVAL '3 hours' + INTERVAL '90 seconds'),
      (${site}, 'pageview', NULL, '/contatti', 'sess-a', 'visit-2', NOW() - INTERVAL '1 hour'),
      (${site}, 'web_vital', 'TTFB', '/contatti', 'sess-a', 'visit-2', NOW() - INTERVAL '1 hour' + INTERVAL '1 second'),
      (${site}, 'web_vital', 'TTFB', '/', 'sess-x1', 'visit-x1', NOW() - INTERVAL '2 hours'),
      (${site}, 'web_vital', 'TTFB', '/', 'sess-x2', 'visit-x2', NOW() - INTERVAL '2 hours'),
      (${site}, 'web_vital', 'TTFB', '/', 'sess-x3', 'visit-x3', NOW() - INTERVAL '2 hours'),
      (${site}, 'web_vital', 'TTFB', '/', 'sess-x4', 'visit-x4', NOW() - INTERVAL '2 hours'),
      (${site}, 'web_vital', 'TTFB', '/', 'sess-x5', 'visit-x5', NOW() - INTERVAL '2 hours'),
      (${site}, 'web_vital', 'TTFB', '/', NULL, NULL, NOW() - INTERVAL '30 minutes'),
      (${site}, 'web_vital', 'TTFB', '/', NULL, NULL, NOW() - INTERVAL '20 minutes'),
      (${site}, 'web_vital', 'TTFB', '/', NULL, NULL, NOW() - INTERVAL '10 minutes'),
      (${site}, 'event', 'markdown_request', '/llms.txt', NULL, NULL, NOW() - INTERVAL '5 minutes'),
      -- Periodo precedente (7 giorni prima): una visita con una pageview.
      (${site}, 'pageview', NULL, '/', 'sess-b', 'visit-0', NOW() - INTERVAL '8 days')
  `;

  const res = await api.get('/api/analytics/overview', { query: { site, period: '7d', compare: 'true' }, auth: 'admin' });
  assert.equal(res.status, 200, res.text);

  // Prima della correzione: visitors 6, sessions 7, bounce 85.7, durata 0.
  assert.deepEqual(res.json.current, {
    pageviews: 3,
    visitors: 1,
    sessions: 2,
    bounce_rate: 50,
    avg_duration_ms: 45_500,
    page_loads: 9,
  });
  assert.deepEqual(res.json.previous, {
    pageviews: 1,
    visitors: 1,
    sessions: 1,
    bounce_rate: 100,
    avg_duration_ms: 0,
    page_loads: 0,
  });
  assert.equal(res.json.delta.pageviews, 200);
  assert.equal(res.json.delta.sessions, 100);

  // Serie: visitatori e sessioni contano solo chi ha pageview.
  for (const [metric, expected] of [['pageviews', 3], ['visitors', 1], ['sessions', 2]] as const) {
    const ts = await api.get('/api/analytics/timeseries', { query: { site, period: '7d', metric }, auth: 'admin' });
    assert.equal(ts.status, 200, ts.text);
    const total = (ts.json.series as Array<{ value: number }>).reduce((sum, b) => sum + b.value, 0);
    assert.equal(total, expected, `timeseries ${metric}`);
  }
});

test('overview: senza nessuna pageview i KPI di visita sono a zero, page_loads no', async () => {
  const site = newSite();
  await sql`
    INSERT INTO analytics (website_id, event_type, event_name, page_path, session_id, visit_id, created_at)
    VALUES
      (${site}, 'web_vital', 'TTFB', '/', 'sess-x1', 'visit-x1', NOW() - INTERVAL '2 hours'),
      (${site}, 'web_vital', 'TTFB', '/', NULL, NULL, NOW() - INTERVAL '1 hour')
  `;

  const res = await api.get('/api/analytics/overview', { query: { site, period: '7d' }, auth: 'admin' });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json.current, {
    pageviews: 0,
    visitors: 0,
    sessions: 0,
    bounce_rate: 0,
    avg_duration_ms: 0,
    page_loads: 2,
  });
  assert.equal(res.json.previous, null);
});
