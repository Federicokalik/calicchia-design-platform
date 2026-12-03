/**
 * Notifiche in-app (fase 1): notify() + API della campanella.
 *
 *  - notify() scrive una riga per admin con evento, gravità, link e canali;
 *  - dedupe: lo stesso evento (es. preventivo aperto) arriva una volta sola;
 *  - GET /api/notifications con etichetta dell'evento e filtro per gruppo;
 *    unread-count, segna letto, archivia;
 *  - un evento reale: la prima apertura del preventivo dal link di firma.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, onDatabaseReady, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api, ensureTestAdmin, TEST_ADMIN } from '../helpers/http';
import { jsonb } from '../../src/db';
import { notify } from '../../src/lib/notify';

useTestDatabase();
const crm = useCrmFixtures('flow-notifications');
const marker = `flow-notif-${randomUUID().slice(0, 8)}`;

onDatabaseReady(async () => {
  await ensureTestAdmin();
});
onBeforeDatabaseClose(async () => {
  await sql`DELETE FROM notifications WHERE metadata->>'marker' = ${marker} OR dedupe_key LIKE ${`%${marker}%`}`;
});

describe('notify()', () => {
  test('una riga per admin, con evento, gravità, link e canali; dedupe', async () => {
    const first = await notify('portal.message', {
      title: 'Messaggio da Cliente Test',
      body: 'Ciao',
      url: '/progetti/x?tab=messaggi',
      dedupeKey: `${marker}:msg`,
      metadata: { marker },
    });
    assert.ok(first.created >= 1);
    assert.equal(first.deduped, false);

    const again = await notify('portal.message', { title: 'Messaggio da Cliente Test', dedupeKey: `${marker}:msg`, metadata: { marker } });
    assert.equal(again.created, 0);
    assert.equal(again.deduped, true);

    const rows = await sql<Array<{ event_key: string; severity: string; action_url: string; channels: Record<string, string> }>>`
      SELECT event_key, severity, action_url, channels FROM notifications
      WHERE user_id = ${TEST_ADMIN.id} AND dedupe_key = ${`${marker}:msg`}
    `;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event_key, 'portal.message');
    assert.equal(rows[0].severity, 'info');
    assert.equal(rows[0].action_url, '/progetti/x?tab=messaggi');
    assert.equal(rows[0].channels.in_app, 'ok');
  });
});

describe('API /api/notifications', () => {
  test('elenco con etichetta, filtro per gruppo, unread-count, letto e archiviato', async () => {
    await notify('payment.received', { title: 'Pagamento ricevuto: 100 EUR', metadata: { marker }, channels: { telegram: false } });

    const list = await api.get('/api/notifications?group=soldi&limit=50', { auth: 'admin' });
    assert.equal(list.status, 200, list.text);
    const item = (list.json.notifications as Array<Record<string, unknown>>).find((n) => (n.metadata as { marker?: string })?.marker === marker);
    assert.ok(item, 'la notifica di pagamento è nel gruppo soldi');
    assert.equal(item!.event_label, 'Pagamento ricevuto');
    const others = (list.json.notifications as Array<{ event_key: string }>).filter((n) => n.event_key === 'portal.message');
    assert.equal(others.length, 0, 'il filtro per gruppo esclude gli altri eventi');

    const before = (await api.get('/api/notifications/unread-count', { auth: 'admin' })).json.count as number;
    assert.equal((await api.patch(`/api/notifications/${item!.id}/read`, { auth: 'admin' })).status, 200);
    const after = (await api.get('/api/notifications/unread-count', { auth: 'admin' })).json.count as number;
    assert.equal(after, before - 1);

    assert.equal((await api.patch(`/api/notifications/${item!.id}/archive`, { auth: 'admin' })).status, 200);
    const archived = await api.get('/api/notifications?archived=true&limit=100', { auth: 'admin' });
    assert.ok((archived.json.notifications as Array<{ id: string }>).some((n) => n.id === item!.id));

    const catalog = await api.get('/api/notifications/catalog', { auth: 'admin' });
    assert.ok((catalog.json.events as Array<{ key: string }>).some((e) => e.key === 'portal.upload'));
  });
});

describe('evento reale: preventivo aperto dal cliente', () => {
  test('la prima apertura notifica, le successive no', async () => {
    const customer = await crm.customer({ company_name: `Notifiche ${marker}` });
    const token = randomUUID();
    const [quote] = await sql<Array<{ id: string }>>`
      INSERT INTO quotes_v2 ${sql({
        customer_id: customer.id,
        title: 'Sito web',
        items: jsonb([{ description: 'Sito', quantity: 1, unit_price: 1000, total: 1000 }]),
        subtotal: 1000,
        total: 1000,
        status: 'sent',
        signature_token: token,
        sent_at: new Date().toISOString(),
        valid_until: '2099-01-01',
      })}
      RETURNING id
    `;
    try {
      for (let i = 0; i < 2; i++) {
        const res = await api.get(`/api/quote-sign/${token}`);
        assert.equal(res.status, 200, res.text);
      }
      const rows = await sql<Array<{ title: string; action_url: string }>>`
        SELECT title, action_url FROM notifications
        WHERE user_id = ${TEST_ADMIN.id} AND dedupe_key = ${`quote:${quote.id}:viewed`}
      `;
      assert.equal(rows.length, 1);
      assert.match(rows[0].title, /ha aperto il preventivo/);
      assert.equal(rows[0].action_url, `/preventivi/${quote.id}`);
    } finally {
      await sql`DELETE FROM notifications WHERE dedupe_key = ${`quote:${quote.id}:viewed`}`;
      await sql`DELETE FROM signature_audit_log WHERE quote_id = ${quote.id}`;
      await sql`DELETE FROM quotes_v2 WHERE id = ${quote.id}`;
    }
  });
});

describe('preferenze per evento', () => {
  test('si salvano, si rileggono e notify() le rispetta', async () => {
    const put = await api.put('/api/notifications/preferences', {
      auth: 'admin',
      body: { events: { 'portal.upload': { telegram: false, email: false } } },
    });
    assert.equal(put.status, 200, put.text);

    const get = await api.get('/api/notifications/preferences', { auth: 'admin' });
    const upload = (get.json.events as Array<{ key: string; telegram: boolean; email: boolean; default: { telegram: boolean } }>)
      .find((e) => e.key === 'portal.upload');
    assert.deepEqual({ telegram: upload!.telegram, email: upload!.email, defaultTelegram: upload!.default.telegram }, { telegram: false, email: false, defaultTelegram: true });

    const res = await notify('portal.upload', { title: 'Upload con preferenze', metadata: { marker } });
    assert.ok(!('telegram' in res.channels), 'Telegram spento dalle preferenze: nessun tentativo');

    const bad = await api.put('/api/notifications/preferences', { auth: 'admin', body: { events: { 'evento.inesistente': { telegram: true, email: true } } } });
    assert.equal(bad.status, 400);

    // Ripristina il default per gli altri test.
    await api.put('/api/notifications/preferences', { auth: 'admin', body: { events: { 'portal.upload': { telegram: true, email: false } } } });
  });
});

describe('job in background non riusciti', () => {
  test('primo fallimento → notifica con link al pannello; i successivi solo a soglie', async () => {
    const { recordJobRun } = await import('../../src/lib/jobs/report');
    const { registerJobFailureNotifications, shouldNotifyJobFailure } = await import('../../src/lib/notify/job-failures');
    const jobName = `test-job-${marker}`;
    const off = registerJobFailureNotifications((name) => (name === jobName ? 'Job di prova' : undefined));
    try {
      for (let i = 0; i < 3; i++) {
        await recordJobRun(jobName, async () => { throw new Error(`guasto ${i + 1}`); }).catch(() => undefined);
      }
      // Gli ascoltatori sono asincroni: attesa breve per le scritture.
      await new Promise((r) => setTimeout(r, 300));
      const rows = await sql<Array<{ title: string; action_url: string; event_key: string }>>`
        SELECT title, action_url, event_key FROM notifications
        WHERE user_id = ${TEST_ADMIN.id} AND metadata->>'job' = ${jobName}
      `;
      assert.equal(rows.length, 1, 'tre fallimenti di fila → una sola notifica (la prima)');
      assert.equal(rows[0].event_key, 'job.failed');
      assert.equal(rows[0].action_url, '/impostazioni?tab=sistema');
      assert.match(rows[0].title, /^Job di prova: non riuscito/);
    } finally {
      off();
      await sql`DELETE FROM notifications WHERE metadata->>'job' = ${jobName}`;
      await sql`DELETE FROM job_runs WHERE job_name = ${jobName}`;
    }
    assert.equal(shouldNotifyJobFailure({ late: false, consecutiveFailures: 5 }), true);
    assert.equal(shouldNotifyJobFailure({ late: false, consecutiveFailures: 6 }), false);
    assert.equal(shouldNotifyJobFailure({ late: true, consecutiveFailures: 1 }), false);
  });
});
