/**
 * Peperoni (special_agreements, migrazione 192): CRUD, validazione di tipo,
 * cliente e progetto, filtri e totali.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api } from '../helpers/http';

useTestDatabase();
const crm = useCrmFixtures('special-agreements');
const marker = `pep-${randomUUID().slice(0, 8)}`;

onBeforeDatabaseClose(async () => {
  await sql`DELETE FROM special_agreements WHERE title LIKE ${marker + '%'}`;
  await sql`DELETE FROM client_projects WHERE name LIKE ${marker + '%'}`;
});

describe('Peperoni', () => {
  test('solo admin', async () => {
    assert.equal((await api.get('/api/special-agreements')).status, 401);
    assert.equal((await api.post('/api/special-agreements', { body: { title: 'x', kind: 'free' } })).status, 401);
  });

  test('crea, filtra, aggiorna, chiude, elimina', async () => {
    const customer = await crm.customer({ company_name: `${marker} cliente` });
    const created = await api.post('/api/special-agreements', {
      auth: 'admin',
      body: { title: `${marker} sito associazione`, kind: 'free', customer_id: customer.id, value_cents: 150_000, reminder_on: '2000-01-01' },
    });
    assert.equal(created.status, 201, created.text);
    const a = created.json.agreement;
    assert.equal(a.kind, 'free');
    assert.equal(a.status, 'open');
    assert.equal(a.customer_name, `${marker} cliente`);

    const pep = await api.post('/api/special-agreements', {
      auth: 'admin',
      body: { title: `${marker} accordo libero`, kind: 'pepperoni', counterpart: 'condizioni scritte a mano' },
    });
    assert.equal(pep.status, 201, pep.text);

    const list = await api.get('/api/special-agreements', { auth: 'admin', query: { kind: 'pepperoni', q: marker } });
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.agreements.map((r: { title: string }) => r.title), [`${marker} accordo libero`]);
    assert.ok(list.json.totals.due >= 1, 'promemoria scaduto contato');
    assert.ok(list.json.totals.open_value_cents >= 150_000);

    const upd = await api.patch(`/api/special-agreements/${a.id}`, { auth: 'admin', body: { status: 'closed', notes: 'fatto' } });
    assert.equal(upd.status, 200);
    assert.equal(upd.json.agreement.status, 'closed');
    assert.equal(upd.json.agreement.notes, 'fatto');

    assert.equal((await api.delete(`/api/special-agreements/${a.id}`, { auth: 'admin' })).status, 200);
    assert.equal((await api.get(`/api/special-agreements/${a.id}`, { auth: 'admin' })).status, 404);
  });

  test('validazione: tipo, campi sconosciuti, cliente e progetto', async () => {
    const bad = async (body: unknown) => (await api.post('/api/special-agreements', { auth: 'admin', body })).status;
    assert.equal(await bad({ title: `${marker} x`, kind: 'nero' }), 400);
    assert.equal(await bad({ title: `${marker} x`, kind: 'free', incassato_cents: 100 }), 400, 'niente campi fuori schema');
    assert.equal(await bad({ title: ' ', kind: 'free' }), 400);
    assert.equal(await bad({ title: `${marker} x`, kind: 'free', customer_id: randomUUID() }), 422);
    const c1 = await crm.customer({ company_name: `${marker} uno` });
    const c2 = await crm.customer({ company_name: `${marker} due` });
    const [project] = await sql`INSERT INTO client_projects (name, customer_id, status) VALUES (${`${marker} progetto`}, ${c1.id}, 'active') RETURNING id`;
    assert.equal(await bad({ title: `${marker} x`, kind: 'barter', customer_id: c2.id, project_id: project.id }), 422);
    const ok = await api.post('/api/special-agreements', {
      auth: 'admin', body: { title: `${marker} permuta`, kind: 'barter', customer_id: c1.id, project_id: project.id, counterpart: 'servizio fotografico' },
    });
    assert.equal(ok.status, 201, ok.text);
    assert.ok(ok.json.agreement.project_name);
  });
});
