/**
 * Home dell'admin (fase 8): GET /api/home e POST /api/home/seen.
 *
 *  - "oggi" è il giorno di Roma, non CURRENT_DATE del database (UTC): con
 *    l'orologio fermo a ridosso della mezzanotte di Roma i task passano da
 *    "oggi" a "in ritardo" all'ora giusta;
 *  - i conteggi sono veri anche oltre le righe degli elenchi (limitati a 20):
 *    prima my-work contava la lunghezza di elenchi tagliati a 30;
 *  - i crediti scaduti vengono dal registro (residuo dei crediti con scadenza
 *    passata), non dalla tabella legacy `invoices`;
 *  - "Da guardare": messaggi e file del cliente (notifiche non lette), richieste
 *    dal sito non lette, consegne scadute, progetti oltre la fine, preventivi
 *    visti in scadenza; le trattative da ricontattare e le scadenze.
 *
 * Le date sono nel 2001: con l'orologio fermo lì "oggi", "in ritardo" e le
 * scadenze contengono solo le righe di questo file, anche se altri file di
 * test scrivono task e crediti nello stesso momento.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, onDatabaseReady, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { withFrozenTime } from '../helpers/clock';
import { api, ensureTestAdmin, TEST_ADMIN } from '../helpers/http';
import { jsonb } from '../../src/db';
import { createReceivable, recordPayment } from '../../src/lib/money/ledger';

useTestDatabase();
const crm = useCrmFixtures('flow-home');
const marker = `flow-home-${randomUUID().slice(0, 8)}`;

/** 00:30 dell'11 marzo 2001 a Roma (CET, UTC+1): in UTC è ancora il 10. */
const JUST_AFTER_MIDNIGHT = '2001-03-10T23:30:00Z';
/** 23:59 dell'11 marzo a Roma. */
const JUST_BEFORE_MIDNIGHT = '2001-03-11T22:59:00Z';
/** 00:00 del 12 marzo a Roma. */
const NEXT_DAY = '2001-03-11T23:00:00Z';

const projectIds: string[] = [];
const contactIds: string[] = [];
const peopleIds: string[] = [];

onDatabaseReady(async () => {
  await ensureTestAdmin();
});

onBeforeDatabaseClose(async () => {
  await sql`DELETE FROM notifications WHERE metadata->>'marker' = ${marker}`;
  if (projectIds.length) {
    await sql`DELETE FROM project_deliverables WHERE project_id = ANY(${projectIds}::uuid[])`;
    await sql`DELETE FROM project_tasks WHERE project_id = ANY(${projectIds}::uuid[])`;
    await sql`DELETE FROM client_projects WHERE id = ANY(${projectIds}::uuid[])`;
  }
  if (contactIds.length) await sql`DELETE FROM contacts WHERE id = ANY(${contactIds}::uuid[])`;
  if (peopleIds.length) {
    await sql`DELETE FROM leads WHERE person_id = ANY(${peopleIds}::uuid[])`;
    await sql`DELETE FROM people WHERE id = ANY(${peopleIds}::uuid[])`;
  }
});

async function project(fields: Record<string, unknown> = {}): Promise<{ id: string; customer_id: string }> {
  const customer = await crm.customer({ company_name: `${marker} cliente` });
  const [row] = await sql<Array<{ id: string; customer_id: string }>>`
    INSERT INTO client_projects ${sql({ customer_id: customer.id, name: `${marker} progetto`, status: 'active', ...fields })}
    RETURNING id, customer_id
  `;
  projectIds.push(row.id);
  return row;
}

async function home(at: string) {
  const res = await withFrozenTime(at, () => api.get('/api/home', { auth: 'admin' }));
  assert.equal(res.status, 200, res.text);
  return res.json;
}

describe('GET /api/home: oggi è il giorno di Roma, conteggi veri', () => {
  test('35 task di oggi e 33 in ritardo: conteggi interi, elenchi da 20, cambio di giorno alla mezzanotte di Roma', async () => {
    const p = await project();
    const rows = [
      ...Array.from({ length: 35 }, (_, i) => ({ project_id: p.id, title: `${marker} oggi ${i}`, status: 'todo', due_date: '2001-03-11', priority: 3 })),
      ...Array.from({ length: 33 }, (_, i) => ({ project_id: p.id, title: `${marker} ieri ${i}`, status: i === 0 ? 'blocked' : 'todo', due_date: '2001-03-10', priority: 3 })),
      { project_id: p.id, title: `${marker} settimana`, status: 'in_progress', due_date: '2001-03-14', priority: 2 },
      { project_id: p.id, title: `${marker} fatto`, status: 'done', due_date: '2001-03-11', priority: 3 },
      { project_id: p.id, title: `${marker} bloccato oggi`, status: 'blocked', due_date: '2001-03-11', priority: 3 },
    ];
    await sql`INSERT INTO project_tasks ${sql(rows)}`;

    const morning = await home(JUST_AFTER_MIDNIGHT);
    assert.equal(morning.today, '2001-03-11', 'alle 00:30 di Roma è già l’11 (in UTC è il 10)');
    assert.equal(morning.counts.tasks_today, 35, 'fatti e bloccati non sono "di oggi"');
    assert.equal(morning.tasks.today.length, 20, 'l’elenco resta limitato');
    assert.equal(morning.counts.tasks_overdue, 33, 'il task bloccato e scaduto resta tra i ritardi');
    assert.equal(morning.tasks.overdue.length, 20);
    assert.equal(morning.tasks.overdue[0].days_overdue, 1);
    assert.equal(morning.counts.tasks_week, 1);
    assert.equal(morning.tasks.week[0].due_date, '2001-03-14');
    assert.ok(!('_total' in morning.tasks.today[0]));
    assert.ok(morning.counts.todo >= morning.counts.tasks_today + morning.counts.tasks_overdue);

    const evening = await home(JUST_BEFORE_MIDNIGHT);
    assert.equal(evening.today, '2001-03-11');
    assert.equal(evening.counts.tasks_today, 35);

    const tomorrow = await home(NEXT_DAY);
    assert.equal(tomorrow.today, '2001-03-12', 'a mezzanotte di Roma cambia il giorno');
    assert.equal(tomorrow.counts.tasks_today, 0);
    assert.equal(tomorrow.counts.tasks_overdue, 33 + 35 + 1, 'quelli di ieri, di oggi (anche il bloccato)');

    // Un progetto annullato esce dai conteggi.
    await sql`UPDATE client_projects SET status = 'cancelled' WHERE id = ${p.id}`;
    const cancelled = await home(JUST_AFTER_MIDNIGHT);
    assert.equal(cancelled.counts.tasks_today, 0);
    assert.equal(cancelled.counts.tasks_overdue, 0);
  });

  test('crediti scaduti dal registro: residuo, niente pagati, annullati o in scadenza oggi', async () => {
    const customer = await crm.customer({ company_name: `${marker} crediti` });
    const partial = await createReceivable({ customerId: customer.id, description: `${marker} rata 1`, amountCents: 50_000, dueOn: '2001-03-01' });
    const open = await createReceivable({ customerId: customer.id, description: `${marker} rata 2`, amountCents: 12_345, dueOn: '2001-03-10' });
    const paid = await createReceivable({ customerId: customer.id, description: `${marker} rata pagata`, amountCents: 10_000, dueOn: '2001-02-01' });
    const cancelled = await createReceivable({ customerId: customer.id, description: `${marker} annullata`, amountCents: 7_000, dueOn: '2001-02-15' });
    await createReceivable({ customerId: customer.id, description: `${marker} scade oggi`, amountCents: 9_000, dueOn: '2001-03-11' });
    await sql`UPDATE receivables SET cancelled_at = now(), cancel_reason = 'test' WHERE id = ${cancelled.id}`;
    await recordPayment({
      amountCents: 30_000,
      receivedOn: '2001-03-05',
      method: 'bank_transfer',
      source: 'manual',
      customerId: customer.id,
      description: `${marker} acconto`,
      allocations: [{ receivableId: partial.id, amountCents: 20_000 }, { receivableId: paid.id, amountCents: 10_000 }],
    });

    const data = await home(JUST_AFTER_MIDNIGHT);
    const group = data.attention.receivables_overdue;
    assert.equal(group.count, 2);
    assert.equal(group.total_cents, 30_000 + 12_345, 'somma dei residui, non degli importi');
    assert.deepEqual(group.items.map((r: { id: string }) => r.id), [partial.id, open.id], 'dal più vecchio');
    assert.equal(group.items[0].outstanding_cents, 30_000);
    assert.equal(group.items[0].days_overdue, 10);
    assert.equal(group.items[0].customer_name, `${marker} crediti`);
  });
});

describe('GET /api/home: da guardare, trattative, scadenze', () => {
  test('consegne scadute, progetti oltre la fine, preventivi visti in scadenza, trattative ferme, domini', async () => {
    const p = await project({ target_end_date: '2001-03-01', start_date: '2001-01-01' });
    const late = await project({ status: 'review', target_end_date: '2001-03-20', start_date: '2001-01-01' });
    await sql`
      INSERT INTO project_deliverables ${sql([
        { project_id: p.id, title: `${marker} logo`, status: 'in_progress', due_date: '2001-03-05' },
        { project_id: p.id, title: `${marker} inviato`, status: 'client_review', due_date: '2001-03-05' },
        { project_id: p.id, title: `${marker} sito`, status: 'pending', due_date: '2001-03-25' },
      ])}
    `;
    const [quote] = await sql<Array<{ id: string }>>`
      INSERT INTO quotes ${sql({ customer_id: p.customer_id, title: `${marker} preventivo`, total: 1500, subtotal: 1500, status: 'viewed', viewed_at: '2001-03-09T10:00:00Z', valid_until: '2001-03-15' })}
      RETURNING id
    `;
    await sql`
      INSERT INTO quotes ${sql({ customer_id: p.customer_id, title: `${marker} solo inviato`, total: 900, subtotal: 900, status: 'sent', valid_until: '2001-03-15' })}
    `;
    const [person] = await sql<Array<{ id: string }>>`INSERT INTO people ${sql({ full_name: `${marker} persona` })} RETURNING id`;
    peopleIds.push(person.id);
    const [lead] = await sql<Array<{ id: string }>>`
      INSERT INTO leads ${sql({ name: `${marker} trattativa`, person_id: person.id, status: 'proposal', estimated_value: 2500, updated_at: '2001-03-01T09:00:00Z', created_at: '2001-02-01T09:00:00Z' })}
      RETURNING id
    `;
    await crm.domain(p.customer_id, { registration_date: '2000-03-20', expiration_date: '2001-03-20' });

    const data = await home(JUST_AFTER_MIDNIGHT);

    assert.equal(data.attention.deliverables_overdue.count, 1, 'in revisione dal cliente non è una consegna scaduta');
    assert.equal(data.attention.deliverables_overdue.items[0].title, `${marker} logo`);
    assert.equal(data.attention.deliverables_overdue.items[0].days_overdue, 6);

    assert.equal(data.attention.projects_past_end.count, 1);
    assert.equal(data.attention.projects_past_end.items[0].id, p.id);
    assert.equal(data.attention.projects_past_end.items[0].days_overdue, 10);

    assert.equal(data.attention.quotes_expiring.count, 1, 'solo i preventivi aperti dal cliente');
    assert.equal(data.attention.quotes_expiring.items[0].id, quote.id);
    assert.equal(data.attention.quotes_expiring.items[0].days_left, 4);

    assert.equal(data.counts.leads_recontact, 1);
    assert.equal(data.leads_recontact[0].id, lead.id);
    assert.equal(data.leads_recontact[0].days_since_contact, 10);
    assert.equal(data.leads_recontact[0].estimated_value, 2500);

    const kinds = data.deadlines.items.map((d: { kind: string; days_left: number }) => `${d.kind}:${d.days_left}`);
    assert.deepEqual([...kinds].sort(), ['deliverable:14', 'domain:9', 'project:9']);
    const days = data.deadlines.items.map((d: { days_left: number }) => d.days_left);
    assert.deepEqual(days, [...days].sort((a: number, b: number) => a - b), 'dalla più vicina');
    assert.equal(data.deadlines.items.find((d: { kind: string }) => d.kind === 'project').href, `/progetti/${late.id}`);
    assert.equal(data.deadlines.domains_expiring_30, 1);

    assert.equal(data.projects.active_count >= 2, true);
    assert.equal(typeof data.pipeline.by_status.proposal.count, 'number');
    assert.equal(data.greeting_name, 'Admin', 'dal profilo dell’admin, primo nome');
  });

  test('messaggi e file del cliente non letti; aprirli dalla Home li segna letti', async () => {
    const p = await project();
    const [upload] = await sql<Array<{ id: string }>>`
      INSERT INTO client_uploads ${sql({ customer_id: p.customer_id, project_id: p.id, bucket: 'test', key: `${marker}/brief.pdf`, original_name: 'brief.pdf', content_type: 'application/pdf', size: 1024, status: 'completed' })}
      RETURNING id
    `;
    const notifications = await sql<Array<{ id: string; event_key: string }>>`
      INSERT INTO notifications ${sql([
        { user_id: TEST_ADMIN.id, type: 'portal.message', event_key: 'portal.message', title: 'Messaggio 1', entity_type: 'project', entity_id: p.id, metadata: jsonb({ marker }) },
        { user_id: TEST_ADMIN.id, type: 'portal.message', event_key: 'portal.message', title: 'Messaggio 2', entity_type: 'project', entity_id: p.id, metadata: jsonb({ marker }) },
        { user_id: TEST_ADMIN.id, type: 'portal.upload', event_key: 'portal.upload', title: 'File', entity_type: 'client_upload', entity_id: upload.id, metadata: jsonb({ marker }) },
      ])}
      RETURNING id, event_key
    `;
    const [contact] = await sql<Array<{ id: string }>>`
      INSERT INTO contacts ${sql({ name: `${marker} richiesta`, email: `${marker}@example.test`, subject: 'Preventivo sito' })}
      RETURNING id
    `;
    contactIds.push(contact.id);

    const data = (await api.get('/api/home', { auth: 'admin' })).json;
    const thread = data.attention.client_messages.items.find((m: { project_id: string }) => m.project_id === p.id);
    assert.ok(thread, 'il progetto con messaggi non letti è nella Home');
    assert.equal(thread.count, 2);
    assert.equal(thread.notification_ids.length, 2);
    assert.ok(data.attention.client_messages.count >= 2);
    const file = data.attention.client_uploads.items.find((u: { upload_id: string }) => u.upload_id === upload.id);
    assert.ok(file);
    assert.equal(file.project_id, p.id);
    assert.ok(data.attention.site_requests.items.some((r: { id: string }) => r.id === contact.id));
    assert.equal(data.counts.attention, Object.values(data.attention as Record<string, { count: number }>).reduce((s, g) => s + g.count, 0));

    const seen = await api.post('/api/home/seen', { auth: 'admin', body: { notification_ids: notifications.map((n) => n.id) } });
    assert.equal(seen.status, 200, seen.text);
    assert.equal(seen.json.marked, 3);

    const after = (await api.get('/api/home', { auth: 'admin' })).json;
    assert.ok(!after.attention.client_messages.items.some((m: { project_id: string }) => m.project_id === p.id));
    assert.ok(!after.attention.client_uploads.items.some((u: { upload_id: string }) => u.upload_id === upload.id));

    // Un file eliminato non resta tra le cose da guardare.
    await sql`UPDATE notifications SET read_at = NULL WHERE id = ${notifications[2].id}`;
    await sql`UPDATE client_uploads SET status = 'deleted' WHERE id = ${upload.id}`;
    const deleted = (await api.get('/api/home', { auth: 'admin' })).json;
    assert.ok(!deleted.attention.client_uploads.items.some((u: { upload_id: string }) => u.upload_id === upload.id));
  });

  test('POST /api/home/seen valida gli id e tocca solo le notifiche di messaggi e file', async () => {
    const bad = await api.post('/api/home/seen', { auth: 'admin', body: { notification_ids: ['non-un-uuid'] } });
    assert.equal(bad.status, 400);
    const [other] = await sql<Array<{ id: string }>>`
      INSERT INTO notifications ${sql({ user_id: TEST_ADMIN.id, type: 'payment.received', event_key: 'payment.received', title: 'Pagamento', metadata: jsonb({ marker }) })}
      RETURNING id
    `;
    const res = await api.post('/api/home/seen', { auth: 'admin', body: { notification_ids: [other.id] } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.marked, 0);
    const [row] = await sql<Array<{ read_at: string | null }>>`SELECT read_at FROM notifications WHERE id = ${other.id}`;
    assert.equal(row.read_at, null);
  });

  test('senza autenticazione: 401', async () => {
    assert.equal((await api.get('/api/home')).status, 401);
  });
});
