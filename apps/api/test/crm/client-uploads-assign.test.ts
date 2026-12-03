/**
 * File caricati dal cliente senza progetto (caso reale del 02/12/2026).
 *
 * Il form del portale partiva su "Archivio generale": il file restava con
 * project_id null, invisibile nella scheda del progetto e senza evento in
 * timeline. PATCH /api/portal-admin/uploads/:id lo associa a un progetto
 * dello stesso cliente e scrive l'evento mancante.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api } from '../helpers/http';

useTestDatabase();
const crm = useCrmFixtures('crm-uploads-assign');

const projectIds: string[] = [];
onBeforeDatabaseClose(async () => {
  if (!projectIds.length) return;
  await sql`DELETE FROM timeline_events WHERE project_id = ANY(${projectIds}::uuid[])`;
  await sql`DELETE FROM client_uploads WHERE project_id = ANY(${projectIds}::uuid[]) OR customer_id IN (SELECT customer_id FROM client_projects WHERE id = ANY(${projectIds}::uuid[]))`;
  await sql`DELETE FROM client_projects WHERE id = ANY(${projectIds}::uuid[])`;
});

async function project(customerId: string): Promise<string> {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO client_projects ${sql({ customer_id: customerId, name: 'Progetto upload' })} RETURNING id
  `;
  projectIds.push(row.id);
  return row.id;
}

async function upload(customerId: string): Promise<string> {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO client_uploads ${sql({
      customer_id: customerId,
      project_id: null,
      bucket: 'client-uploads',
      key: `clients/${customerId}/test-bozza.docx`,
      original_name: 'BOZZA CONTENUTI.docx',
      content_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 34043,
      status: 'completed',
    })}
    RETURNING id
  `;
  return row.id;
}

describe('PATCH /api/portal-admin/uploads/:id', () => {
  test('associa il file a un progetto del cliente e scrive l’evento in timeline', async () => {
    const customer = await crm.customer();
    const projectId = await project(customer.id);
    const fileId = await upload(customer.id);

    const res = await api.patch(`/api/portal-admin/uploads/${fileId}`, { auth: 'admin', body: { project_id: projectId } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.file.project_id, projectId);

    const list = await api.get(`/api/portal-admin/uploads?project_id=${projectId}`, { auth: 'admin' });
    assert.deepEqual((list.json.files as Array<{ id: string }>).map((f) => f.id), [fileId], 'ora è nella scheda del progetto');

    const events = await sql<Array<{ type: string; title: string }>>`
      SELECT type, title FROM timeline_events WHERE project_id = ${projectId}
    `;
    assert.deepEqual([...events], [{ type: 'file_uploaded', title: 'File caricato: BOZZA CONTENUTI.docx' }]);
  });

  test('rifiuta un progetto di un altro cliente', async () => {
    const owner = await crm.customer();
    const other = await crm.customer();
    const otherProject = await project(other.id);
    await project(owner.id);
    const fileId = await upload(owner.id);

    const res = await api.patch(`/api/portal-admin/uploads/${fileId}`, { auth: 'admin', body: { project_id: otherProject } });
    assert.equal(res.status, 422, res.text);
  });

  test('accetta solo project_id; null riporta il file all’archivio generale', async () => {
    const customer = await crm.customer();
    const projectId = await project(customer.id);
    const fileId = await upload(customer.id);

    const extra = await api.patch(`/api/portal-admin/uploads/${fileId}`, { auth: 'admin', body: { project_id: projectId, status: 'deleted' } });
    assert.equal(extra.status, 400, extra.text);

    await api.patch(`/api/portal-admin/uploads/${fileId}`, { auth: 'admin', body: { project_id: projectId } });
    const back = await api.patch(`/api/portal-admin/uploads/${fileId}`, { auth: 'admin', body: { project_id: null } });
    assert.equal(back.status, 200, back.text);
    assert.equal(back.json.file.project_id, null);
  });
});
