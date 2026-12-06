/**
 * Fase 0 del refactoring — scritture ristrette ai campi ammessi.
 *
 * Prima: POST/PUT di progetti e task, PUT di fatture e iscritti newsletter (oggi PATCH dei contatti dell'Audience)
 * passavano il corpo della richiesta a `sql(body)`: qualsiasi colonna era
 * scrivibile (progress_percentage gestito da trigger, deleted_at, stato
 * fiscale e pagamenti di una fattura, stato e token di consenso di un
 * iscritto). Ora un campo non ammesso è un 400 che lo nomina.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api } from '../helpers/http';
import { jsonb } from '../../src/db';

useTestDatabase();
const crm = useCrmFixtures('sec-mass-assign');

const projectIds: string[] = [];
const invoiceIds: string[] = [];
const subscriberEmails: string[] = [];
onBeforeDatabaseClose(async () => {
  if (projectIds.length) {
    await sql`DELETE FROM project_tasks WHERE project_id = ANY(${projectIds}::uuid[])`;
    await sql`DELETE FROM client_projects WHERE id = ANY(${projectIds}::uuid[])`;
  }
  if (invoiceIds.length) await sql`DELETE FROM invoices WHERE id = ANY(${invoiceIds}::uuid[])`;
  if (subscriberEmails.length) await sql`DELETE FROM mkt_contacts WHERE email_norm = ANY(${subscriberEmails})`;
});

async function newProject(): Promise<string> {
  const customer = await crm.customer();
  const res = await api.post('/api/client-projects', { auth: 'admin', body: { name: 'Progetto mass assignment', customer_id: customer.id } });
  assert.equal(res.status, 201, res.text);
  projectIds.push(res.json.project.id);
  return res.json.project.id;
}

describe('progetti', () => {
  test('POST con un campo calcolato dal trigger → 400 che lo nomina', async () => {
    const customer = await crm.customer();
    const res = await api.post('/api/client-projects', {
      auth: 'admin',
      body: { name: 'X', customer_id: customer.id, progress_percentage: 100 },
    });
    assert.equal(res.status, 400, res.text);
    assert.match(res.json.error, /progress_percentage/);
  });

  test('PUT dei campi usati dall’admin funziona; deleted_at no', async () => {
    const id = await newProject();
    const ok = await api.put(`/api/client-projects/${id}`, {
      auth: 'admin',
      body: { status: 'active', visible_to_client: false, internal_notes: 'nota' },
    });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.project.status, 'active');
    assert.equal(ok.json.project.visible_to_client, false);

    // pipeline_steps e current_step non esistono più (fase 7: le fasi hanno la loro API).
    const gone = await api.put(`/api/client-projects/${id}`, { auth: 'admin', body: { pipeline_steps: ['Analisi'] } });
    assert.equal(gone.status, 400, gone.text);
    assert.match(gone.json.error, /pipeline_steps/);

    const ko = await api.put(`/api/client-projects/${id}`, { auth: 'admin', body: { deleted_at: new Date().toISOString() } });
    assert.equal(ko.status, 400, ko.text);
    const [row] = await sql<Array<{ deleted_at: string | null }>>`SELECT deleted_at FROM client_projects WHERE id = ${id}`;
    assert.equal(row.deleted_at, null);
  });
});

describe('task', () => {
  test('POST con source (riservato al server) → 400', async () => {
    const projectId = await newProject();
    const res = await api.post('/api/project-tasks', { auth: 'admin', body: { project_id: projectId, title: 'T', source: 'client' } });
    assert.equal(res.status, 400, res.text);
    assert.match(res.json.error, /source/);
  });

  test('POST e PUT dei campi del pannello task', async () => {
    const projectId = await newProject();
    const created = await api.post('/api/project-tasks', { auth: 'admin', body: { project_id: projectId, title: 'Nuovo task', status: 'todo' } });
    assert.equal(created.status, 201, created.text);
    const taskId = created.json.task.id;

    const updated = await api.put(`/api/project-tasks/${taskId}`, {
      auth: 'admin',
      body: { status: 'in_progress', priority: 3, due_date: '2026-12-31', tags: ['a', 'b'], estimated_hours: 2 },
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.json.task.status, 'in_progress');

    const ko = await api.put(`/api/project-tasks/${taskId}`, { auth: 'admin', body: { project_id: randomUUID() } });
    assert.equal(ko.status, 400, 'il task non si sposta di progetto con un PUT');
  });
});

describe('fatture', () => {
  test('fatture di prima: PUT non scrive più nulla (410)', async () => {
    const customer = await crm.customer();
    const [inv] = await sql<Array<{ id: string }>>`
      INSERT INTO invoices ${sql({ customer_id: customer.id, subtotal: 100, total: 100, status: 'draft', line_items: jsonb([]) })}
      RETURNING id
    `;
    invoiceIds.push(inv.id);

    // Fase 8: le fatture di prima sono uno storico in sola lettura: nessun
    // campo si scrive più, né lo stato né quelli descrittivi.
    for (const field of ['status', 'amount_paid', 'paid_at', 'sdi_status', 'public_token', 'notes']) {
      const res = await api.put(`/api/invoices/${inv.id}`, { auth: 'admin', body: { [field]: field === 'amount_paid' ? 100 : 'x' } });
      assert.equal(res.status, 410, `${field}: ${res.text}`);
    }
    const [row] = await sql`SELECT status, notes FROM invoices WHERE id = ${inv.id}`;
    assert.deepEqual({ ...row }, { status: 'draft', notes: null });
  });
});

// Dalla 186 gli iscritti alla newsletter sono contatti dell'Audience: il
// consenso (prova del double opt-in, base giuridica) non si scrive a mano.
describe('audience marketing', () => {
  test('PATCH non tocca consenso, prova e base giuridica; l’anagrafica sì', async () => {
    const email = `sec-mass-${randomUUID().slice(0, 8)}@example.test`;
    subscriberEmails.push(email);
    const [ct] = await sql<Array<{ id: string }>>`
      INSERT INTO mkt_contacts ${sql({ email, consent_source: 'newsletter' })} RETURNING id`;

    for (const body of [
      { email_consent: 'confirmed' },
      { consent_basis: 'double_optin' },
      { optin_confirmed_at: new Date().toISOString(), optin_confirmed_ip: '203.0.113.1' },
      { email_legal_basis: 'legitimate_interest_b2b' },
      { consent_revoked_at: null },
    ]) {
      const ko = await api.patch(`/api/email-marketing/contacts/${ct.id}`, { auth: 'admin', body });
      assert.equal(ko.status, 400, `${Object.keys(body).join(',')}: ${ko.text}`);
    }
    const ok = await api.patch(`/api/email-marketing/contacts/${ct.id}`, { auth: 'admin', body: { first_name: 'Mario' } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.contact.email_block_reason, 'awaiting_confirmation');
    const [row] = await sql<Array<{ email_consent: string; consent_basis: string; first_name: string; optin_confirmed_at: Date | null }>>`
      SELECT email_consent, consent_basis, first_name, optin_confirmed_at FROM mkt_contacts WHERE id = ${ct.id}`;
    assert.deepEqual(row, { email_consent: 'unconfirmed', consent_basis: 'none', first_name: 'Mario', optin_confirmed_at: null });

    // consent_basis non si scrive nemmeno con SQL diretto: la calcola il trigger.
    await sql`UPDATE mkt_contacts SET consent_basis = 'double_optin' WHERE id = ${ct.id}`;
    const [after] = await sql<Array<{ consent_basis: string }>>`SELECT consent_basis FROM mkt_contacts WHERE id = ${ct.id}`;
    assert.equal(after.consent_basis, 'none');
  });
});
