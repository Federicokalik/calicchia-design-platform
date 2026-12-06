/**
 * Fase 0 del refactoring — integrità dei dati.
 *
 * 1. Eliminare un iscritto alla newsletter lasciava il contatto 'confirmed'
 *    nell'audience marketing: continuava a ricevere le campagne.
 * 2. Le fatture erano ON DELETE CASCADE dal cliente (migrazione 174 → RESTRICT);
 *    il collegamento al progetto passa a SET NULL.
 * 3. /api/inbox contava la lunghezza di elenchi limitati a 20 e ignorava i
 *    task bloccati scaduti. Dalla fase 8 il menu "Da fare" legge /api/home
 *    (stessi conteggi della Home): la regola resta, sull'endpoint nuovo.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api } from '../helpers/http';
import { jsonb } from '../../src/db';

useTestDatabase();
const crm = useCrmFixtures('crm-integrity');

const emails: string[] = [];
const projectIds: string[] = [];
onBeforeDatabaseClose(async () => {
  if (emails.length) {
    await sql`DELETE FROM mkt_suppression WHERE email_norm = ANY(${emails})`;
    await sql`DELETE FROM mkt_contacts WHERE email_norm = ANY(${emails})`;
    await sql`DELETE FROM newsletter_subscribers WHERE email = ANY(${emails})`;
  }
  if (projectIds.length) {
    await sql`DELETE FROM project_tasks WHERE project_id = ANY(${projectIds}::uuid[])`;
    await sql`DELETE FROM client_projects WHERE id = ANY(${projectIds}::uuid[])`;
  }
});

describe('newsletter: eliminazione = stop alle campagne', () => {
  test('il contatto marketing passa a unsubscribed e l’email è soppressa', async () => {
    const email = `crm-integrity-${randomUUID().slice(0, 8)}@example.test`;
    emails.push(email);
    const [sub] = await sql<Array<{ id: string }>>`
      INSERT INTO newsletter_subscribers ${sql({ email, status: 'confirmed' })} RETURNING id
    `;
    await sql`
      INSERT INTO mkt_contacts ${sql({ email, email_consent: 'confirmed', subscriber_id: sub.id })}
    `;

    const res = await api.delete(`/api/newsletter/${sub.id}`, { auth: 'admin' });
    assert.equal(res.status, 200, res.text);

    const [contact] = await sql<Array<{ email_consent: string }>>`SELECT email_consent FROM mkt_contacts WHERE email_norm = ${email}`;
    assert.equal(contact.email_consent, 'unsubscribed');
    const [supp] = await sql<Array<{ reason: string }>>`SELECT reason FROM mkt_suppression WHERE email_norm = ${email}`;
    assert.equal(supp.reason, 'manual', 'la sync notturna non deve reinserirlo');
  });
});

describe('vincoli dei documenti fiscali (174)', () => {
  test('un cliente con fatture non si cancella fisicamente', async () => {
    const customer = await crm.customer();
    await sql`INSERT INTO invoices ${sql({ customer_id: customer.id, subtotal: 10, total: 10, line_items: jsonb([]) })}`;
    await assert.rejects(sql`DELETE FROM customers WHERE id = ${customer.id}`, /invoices_customer_id_fkey/);
  });

  test('eliminare un progetto lascia la fattura, senza collegamento', async () => {
    const customer = await crm.customer();
    const [project] = await sql<Array<{ id: string }>>`
      INSERT INTO client_projects ${sql({ customer_id: customer.id, name: 'Da eliminare' })} RETURNING id
    `;
    const [invoice] = await sql<Array<{ id: string }>>`
      INSERT INTO invoices ${sql({ customer_id: customer.id, project_id: project.id, subtotal: 10, total: 10, line_items: jsonb([]) })} RETURNING id
    `;
    await sql`DELETE FROM client_projects WHERE id = ${project.id}`;
    const [row] = await sql<Array<{ project_id: string | null }>>`SELECT project_id FROM invoices WHERE id = ${invoice.id}`;
    assert.equal(row.project_id, null);
  });
});

describe('/api/home (menu "Da fare")', () => {
  test('conteggi reali oltre le 20 righe, task bloccati scaduti inclusi', async () => {
    const customer = await crm.customer();
    const [project] = await sql<Array<{ id: string }>>`
      INSERT INTO client_projects ${sql({ customer_id: customer.id, name: 'Inbox', status: 'active' })} RETURNING id
    `;
    projectIds.push(project.id);
    const before = await api.get('/api/home', { auth: 'admin' });
    const baseline = before.json.counts.tasks_overdue as number;

    const rows = Array.from({ length: 24 }, (_, i) => ({
      project_id: project.id,
      title: `Scaduto ${i}`,
      status: i === 0 ? 'blocked' : 'todo',
      due_date: '2020-01-01',
    }));
    await sql`INSERT INTO project_tasks ${sql(rows)}`;

    const res = await api.get('/api/home', { auth: 'admin' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.counts.tasks_overdue, baseline + 24);
    assert.equal(res.json.tasks.overdue.length, 20, 'l’elenco resta limitato');
    assert.ok(!('_total' in res.json.tasks.overdue[0]));

    // Un progetto annullato esce dai conteggi.
    await sql`UPDATE client_projects SET status = 'cancelled' WHERE id = ${project.id}`;
    const after = await api.get('/api/home', { auth: 'admin' });
    assert.equal(after.json.counts.tasks_overdue, baseline);
  });
});
