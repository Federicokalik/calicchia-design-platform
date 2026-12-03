/**
 * Conversione lead → cliente senza duplicati.
 *
 * Prima: /convert e /convert-to-quote facevano sempre INSERT del cliente.
 * Con un cliente già presente con la stessa email l'indice unico faceva
 * fallire la conversione (500), quindi un cliente che torna non si
 * convertiva; ripetere la conversione creava un secondo progetto. Il tool MCP
 * update_lead_status aggiornava tutti i lead con un nome simile.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api } from '../helpers/http';
import { executeTool } from '../../src/lib/agent/tools';

useTestDatabase();
const crm = useCrmFixtures('crm-lead-convert');

const leadIds: string[] = [];
onBeforeDatabaseClose(async () => {
  if (!leadIds.length) return;
  await sql`DELETE FROM quotes_v2 WHERE lead_id = ANY(${leadIds}::uuid[])`;
  await sql`UPDATE customers SET lead_id = NULL WHERE lead_id = ANY(${leadIds}::uuid[])`;
  const projects = await sql<Array<{ id: string }>>`
    SELECT converted_project_id AS id FROM leads WHERE id = ANY(${leadIds}::uuid[]) AND converted_project_id IS NOT NULL
  `;
  await sql`UPDATE leads SET converted_project_id = NULL, converted_customer_id = NULL WHERE id = ANY(${leadIds}::uuid[])`;
  if (projects.length) await sql`DELETE FROM client_projects WHERE id = ANY(${projects.map((p) => p.id)}::uuid[])`;
  await sql`DELETE FROM leads WHERE id = ANY(${leadIds}::uuid[])`;
});

async function lead(fields: { name: string; email?: string | null; phone?: string | null; company?: string | null }): Promise<string> {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO leads ${sql({ status: 'proposal', email: null, phone: null, company: null, ...fields })} RETURNING id
  `;
  leadIds.push(row.id);
  return row.id;
}

describe('POST /api/leads/:id/convert', () => {
  test('cliente esistente con la stessa email: lo riusa invece di fallire', async () => {
    const existing = await crm.customer({ company_name: 'Già cliente' });
    const leadId = await lead({ name: crm.name('torna'), email: existing.email!.toUpperCase() });

    const res = await api.post(`/api/leads/${leadId}/convert`, { auth: 'admin', body: {} });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.customer.id, existing.id);
    assert.equal(res.json.customer_created, false);
    assert.ok(!('portal_access_code_hash' in res.json.customer) && !('search_vector' in res.json.customer));

    const [row] = await sql<Array<{ status: string; converted_customer_id: string }>>`
      SELECT status, converted_customer_id FROM leads WHERE id = ${leadId}
    `;
    assert.deepEqual({ ...row }, { status: 'won', converted_customer_id: existing.id });
  });

  test('cliente disattivato che torna: riattivato, dati non sovrascritti', async () => {
    const existing = await crm.customer({ company_name: 'Ritorno Srl' });
    await sql`UPDATE customers SET status = 'inactive' WHERE id = ${existing.id}`;
    const leadId = await lead({ name: 'Nome diverso dal lead', email: existing.email });

    const res = await api.post(`/api/leads/${leadId}/convert`, { auth: 'admin', body: {} });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.customer.id, existing.id);
    assert.equal(res.json.customer.status, 'active');
    assert.equal(res.json.customer.contact_name, existing.contact_name);
  });

  test('stesso telefono scritto diversamente: riconosciuto', async () => {
    const existing = await crm.customer({ phone: '+39 333 123 4567' });
    const leadId = await lead({ name: crm.name('tel'), phone: '3331234567' });
    const res = await api.post(`/api/leads/${leadId}/convert`, { auth: 'admin', body: {} });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.customer.id, existing.id);
  });

  test('ripetere la conversione non crea un secondo cliente né un secondo progetto', async () => {
    const leadId = await lead({ name: crm.name('nuovo'), email: crm.email('nuovo') });
    const first = await api.post(`/api/leads/${leadId}/convert`, { auth: 'admin', body: { project_name: 'Sito nuovo' } });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.customer_created, true);

    const second = await api.post(`/api/leads/${leadId}/convert`, { auth: 'admin', body: { project_name: 'Sito nuovo' } });
    assert.equal(second.status, 200, second.text);
    assert.equal(second.json.customer.id, first.json.customer.id);
    assert.equal(second.json.project.id, first.json.project.id);
    const [{ n }] = await sql<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM client_projects WHERE customer_id = ${first.json.customer.id}
    `;
    assert.equal(n, 1);
  });
});

describe('POST /api/leads/:id/convert-to-quote', () => {
  test('cliente esistente: riusato, preventivo creato', async () => {
    const existing = await crm.customer();
    const leadId = await lead({ name: crm.name('quote'), email: existing.email });
    const res = await api.post(`/api/leads/${leadId}/convert-to-quote`, { auth: 'admin', body: { title: 'Preventivo' } });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.json.customer.id, existing.id);
    assert.equal(res.json.quote.customer_id, existing.id);
  });
});

describe('tool MCP update_lead_status', () => {
  test('nome ambiguo: non aggiorna nulla e propone i candidati', async () => {
    const base = crm.name('omonimo');
    const a = await lead({ name: `${base} Uno` });
    const b = await lead({ name: `${base} Due` });
    const out = JSON.parse(await executeTool('update_lead_status', { lead_name: base, status: 'lost' }));
    assert.match(out.error, /Più lead/);
    assert.equal(out.candidates.length, 2);
    const rows = await sql<Array<{ status: string }>>`SELECT status FROM leads WHERE id = ANY(${[a, b]}::uuid[])`;
    assert.deepEqual(rows.map((r) => r.status), ['proposal', 'proposal']);
  });

  test('per id o con corrispondenza unica: aggiorna un solo lead', async () => {
    const id = await lead({ name: crm.name('unico') });
    const out = JSON.parse(await executeTool('update_lead_status', { lead_id: id, status: 'contacted' }));
    assert.equal(out.updated.id, id);
    assert.equal(out.updated.status, 'contacted');
  });
});
