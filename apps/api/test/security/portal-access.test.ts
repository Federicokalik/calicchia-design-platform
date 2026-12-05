/**
 * Fase 0 del refactoring — portale clienti.
 *
 * 1. I commenti ai task (note di lavoro) finivano nella chat del portale: il
 *    flag "interno" partiva disattivato e la query non escludeva task_id.
 * 2. Un cliente disattivato o anonimizzato (erase GDPR) entrava ancora con il
 *    codice e il JWT di 30 giorni restava valido.
 * 3. Un cliente sospeso deve restare dentro: dal portale paga ciò che deve.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import bcrypt from 'bcrypt';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api } from '../helpers/http';

useTestDatabase();
const crm = useCrmFixtures('sec-portal');

const projectIds: string[] = [];
onBeforeDatabaseClose(async () => {
  if (!projectIds.length) return;
  await sql`DELETE FROM project_comments WHERE project_id = ANY(${projectIds}::uuid[])`;
  await sql`DELETE FROM project_tasks WHERE project_id = ANY(${projectIds}::uuid[])`;
  await sql`DELETE FROM client_projects WHERE id = ANY(${projectIds}::uuid[])`;
});

let codeCounter = 0;

/** Cliente con un codice del portale valido (formato legacy, senza prefisso). */
async function portalCustomer(): Promise<{ id: string; code: string }> {
  const customer = await crm.customer({ company_name: 'Portale Srl' });
  const code = `testcode${Date.now().toString(36)}${++codeCounter}`;
  await sql`
    UPDATE customers
    SET portal_access_code_hash = ${await bcrypt.hash(code, 4)}, portal_access_code_prefix = NULL
    WHERE id = ${customer.id}
  `;
  return { id: customer.id, code };
}

async function login(code: string): Promise<{ status: number; cookie: string | null }> {
  const res = await api.post('/api/portal/login-by-code', { body: { access_code: code } });
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = setCookie.match(/portal_token=([^;]+)/);
  return { status: res.status, cookie: match ? `portal_token=${match[1]}` : null };
}

function me(cookie: string) {
  return api.get('/api/portal/me', { headers: { cookie } });
}

describe('accesso al portale e stato del cliente', () => {
  test('cliente attivo: login e sessione valida', async () => {
    const c = await portalCustomer();
    const session = await login(c.code);
    assert.equal(session.status, 200);
    assert.ok(session.cookie);
    assert.equal((await me(session.cookie!)).status, 200);
  });

  test('cliente disattivato: il codice non funziona più e la sessione aperta cade', async () => {
    const c = await portalCustomer();
    const session = await login(c.code);
    assert.ok(session.cookie);
    await sql`UPDATE customers SET status = 'inactive' WHERE id = ${c.id}`;
    assert.equal((await me(session.cookie!)).status, 401, 'la sessione già aperta non vale più');
    assert.equal((await login(c.code)).status, 401, 'il codice non apre più il portale');
  });

  test('cliente anonimizzato (erase GDPR): la sessione aperta cade', async () => {
    const c = await portalCustomer();
    const session = await login(c.code);
    assert.ok(session.cookie);
    await sql`UPDATE customers SET anonymized_at = NOW() WHERE id = ${c.id}`;
    assert.equal((await me(session.cookie!)).status, 401);
  });

  test('cliente sospeso: resta dentro (deve poter pagare)', async () => {
    const c = await portalCustomer();
    await sql`UPDATE customers SET status = 'suspended' WHERE id = ${c.id}`;
    const session = await login(c.code);
    assert.equal(session.status, 200);
    assert.equal((await me(session.cookie!)).status, 200);
  });
});

describe('chat del portale', () => {
  test('i commenti ai task non arrivano al cliente, i messaggi del progetto sì', async () => {
    const c = await portalCustomer();
    const [project] = await sql<Array<{ id: string }>>`
      INSERT INTO client_projects ${sql({ customer_id: c.id, name: 'Progetto portale', visible_to_client: true, status: 'active' })}
      RETURNING id
    `;
    projectIds.push(project.id);
    const [task] = await sql<Array<{ id: string }>>`
      INSERT INTO project_tasks ${sql({ project_id: project.id, title: 'Task interno' })} RETURNING id
    `;
    await sql`
      INSERT INTO project_comments ${sql([
        { project_id: project.id, task_id: null, content: 'Messaggio al cliente', channel: 'client', sender_name: 'Admin' },
        // Anche marcato per sbaglio come canale client, un commento al task resta fuori dal portale.
        { project_id: project.id, task_id: task.id, content: 'Nota di lavoro sul task', channel: 'client', sender_name: 'Admin' },
      ])}
    `;

    const session = await login(c.code);
    assert.ok(session.cookie);
    const res = await api.get(`/api/portal/projects/${project.id}/messages`, { headers: { cookie: session.cookie! } });
    assert.equal(res.status, 200, res.text);
    const contents = (res.json.messages as Array<{ content: string }>).map((m) => m.content);
    assert.deepEqual(contents, ['Messaggio al cliente']);

    const admin = await api.get(`/api/portal-admin/projects/${project.id}/messages`, { auth: 'admin' });
    assert.equal(admin.status, 200, admin.text);
    assert.deepEqual((admin.json.messages as Array<{ content: string }>).map((m) => m.content), ['Messaggio al cliente'],
      'la tab Messaggi dell’admin mostra la stessa conversazione del cliente');
  });
});

describe('fatture e importi nel portale (fase 3)', () => {
  test('le fatture in bozza non si vedono; "da pagare" viene dai crediti aperti del registro', async () => {
    const c = await portalCustomer();
    const [draft] = await sql`
      INSERT INTO invoices ${sql({ customer_id: c.id, status: 'draft', subtotal: 151, total: 151, source: 'proforma' })} RETURNING id
    `;
    const [open] = await sql`
      INSERT INTO invoices ${sql({ customer_id: c.id, status: 'open', subtotal: 65, total: 65, invoice_number: 'FT-PORTALE-1' })} RETURNING id
    `;
    await sql`
      INSERT INTO receivables ${sql({ customer_id: c.id, description: 'Rata di prova', amount_cents: 35_975, kind: 'installment', source: 'manual' })}
    `;
    const session = await login(c.code);
    assert.ok(session.cookie);

    const list = await api.get('/api/portal/invoices', { headers: { cookie: session.cookie! } });
    assert.equal(list.status, 200, list.text);
    const ids = (list.json.invoices as Array<{ id: string }>).map((i) => i.id);
    assert.ok(!ids.includes(draft.id), 'bozza nascosta');
    assert.ok(ids.includes(open.id));
    assert.equal(list.json.totals.total_pending, 65);
    const detail = await api.get(`/api/portal/invoices/${draft.id}`, { headers: { cookie: session.cookie! } });
    assert.equal(detail.status, 404);

    const dash = await api.get('/api/portal/dashboard', { headers: { cookie: session.cookie! } });
    assert.equal(dash.status, 200, dash.text);
    assert.equal(dash.json.stats.total_pending, 359.75);
  });
});
