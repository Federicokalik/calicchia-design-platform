/**
 * Flusso completo dell'upload dal portale (caso reale del 02/12/2026: file su
 * S4 ma invisibile in admin e nessuna notifica).
 *
 * init → URL presigned → PUT del chunk su S3 (server finto) → done:
 *  - client_uploads completed, con il progetto scelto;
 *  - evento "file caricato" nella timeline del progetto;
 *  - notifica in-app all'admin con link diretto alla tab del progetto
 *    (o alla scheda cliente se il file è senza progetto);
 *  - contenuto che non corrisponde al tipo dichiarato → rifiutato, nessuna notifica.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import bcrypt from 'bcrypt';
import { onBeforeDatabaseClose, onDatabaseClosing, onDatabaseReady, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api, ensureTestAdmin, TEST_ADMIN } from '../helpers/http';
import { startFakeS3, type FakeS3 } from '../helpers/fake-s3';

useTestDatabase();
const crm = useCrmFixtures('flow-portal-upload');

let s3: FakeS3;
onDatabaseReady(async () => {
  s3 = await startFakeS3();
  // lib/s4.ts crea il client al primo uso: l'ambiente va impostato prima.
  Object.assign(process.env, {
    S4_ENDPOINT: s3.endpoint,
    S4_ACCESS_KEY_ID: 'test-key',
    S4_SECRET_ACCESS_KEY: 'test-secret',
    S4_REGION: 'eu-central-1',
  });
  await ensureTestAdmin();
});
onDatabaseClosing(async () => {
  await s3?.close();
});

const customerIds: string[] = [];
onBeforeDatabaseClose(async () => {
  if (!customerIds.length) return;
  await sql`DELETE FROM notifications WHERE metadata->>'customer_id' = ANY(${customerIds})`;
  await sql`DELETE FROM timeline_events WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM client_uploads WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM client_projects WHERE customer_id = ANY(${customerIds}::uuid[])`;
});

let codeCounter = 0;
async function portalCustomerWithSession(): Promise<{ id: string; cookie: string }> {
  const customer = await crm.customer({ company_name: 'Upload Srl' });
  customerIds.push(customer.id);
  const code = `uploadcode${Date.now().toString(36)}${++codeCounter}`;
  await sql`UPDATE customers SET portal_access_code_hash = ${await bcrypt.hash(code, 4)} WHERE id = ${customer.id}`;
  const res = await api.post('/api/portal/login-by-code', { body: { access_code: code } });
  assert.equal(res.status, 200, res.text);
  const match = (res.headers.get('set-cookie') ?? '').match(/portal_token=([^;]+)/);
  assert.ok(match, 'cookie del portale');
  return { id: customer.id, cookie: `portal_token=${match[1]}` };
}

async function uploadViaPortal(cookie: string, file: { name: string; type: string; bytes: Buffer }, projectId?: string) {
  const headers = { cookie };
  const init = await api.post('/api/portal/upload/init', {
    headers,
    body: { fileName: file.name, fileSize: file.bytes.length, contentType: file.type, ...(projectId ? { projectId } : {}) },
  });
  assert.equal(init.status, 200, init.text);
  const { uploadId, key, dbId } = init.json as { uploadId: string; key: string; dbId: string };

  const part = await api.post('/api/portal/upload/url', { headers, body: { uploadId, key, partNumber: 1 } });
  assert.equal(part.status, 200, part.text);
  const put = await fetch(part.json.url as string, { method: 'PUT', body: file.bytes });
  assert.equal(put.status, 200, 'PUT del chunk sullo storage');

  const done = await api.post('/api/portal/upload/done', {
    headers,
    body: { uploadId, key, parts: [{ PartNumber: 1, ETag: put.headers.get('etag') }] },
  });
  return { done, dbId };
}

const PDF = { name: 'BOZZA CONTENUTI.pdf', type: 'application/pdf', bytes: Buffer.from('%PDF-1.4\n% test\n'.repeat(20)) };

describe('upload dal portale', () => {
  test('con progetto: file completato, evento in timeline, notifica con link alla tab del progetto', async () => {
    const c = await portalCustomerWithSession();
    const [project] = await sql<Array<{ id: string }>>`
      INSERT INTO client_projects ${sql({ customer_id: c.id, name: 'Sito web', visible_to_client: true, status: 'in_progress' })} RETURNING id
    `;

    const { done, dbId } = await uploadViaPortal(c.cookie, PDF, project.id);
    assert.equal(done.status, 200, done.text);

    const [upload] = await sql<Array<{ status: string; project_id: string }>>`SELECT status, project_id FROM client_uploads WHERE id = ${dbId}`;
    assert.deepEqual({ ...upload }, { status: 'completed', project_id: project.id });
    assert.ok(s3.objects.size > 0, 'oggetto scritto sullo storage');

    const events = await sql<Array<{ type: string }>>`SELECT type FROM timeline_events WHERE project_id = ${project.id}`;
    assert.deepEqual(events.map((e) => e.type), ['file_uploaded']);

    const [n] = await sql<Array<{ event_key: string; action_url: string; title: string; channels: Record<string, string> }>>`
      SELECT event_key, action_url, title, channels FROM notifications
      WHERE user_id = ${TEST_ADMIN.id} AND entity_id = ${dbId}
    `;
    assert.ok(n, 'notifica in-app creata');
    assert.equal(n.event_key, 'portal.upload');
    assert.equal(n.action_url, `/progetti/${project.id}?tab=file-cliente`);
    assert.match(n.title, /Upload Srl ha caricato un file/);
    assert.equal(n.channels.in_app, 'ok');
    assert.equal(n.channels.telegram, 'non configurato', 'senza bot si registra il motivo e si ripiega sull’email');
  });

  test('senza progetto: la notifica porta alla scheda cliente e lo dice', async () => {
    const c = await portalCustomerWithSession();
    const { done, dbId } = await uploadViaPortal(c.cookie, PDF);
    assert.equal(done.status, 200, done.text);

    const [n] = await sql<Array<{ action_url: string; message: string }>>`
      SELECT action_url, message FROM notifications WHERE user_id = ${TEST_ADMIN.id} AND entity_id = ${dbId}
    `;
    assert.equal(n.action_url, `/clienti/${c.id}?tab=files`);
    assert.match(n.message, /Senza progetto/);
  });

  test('contenuto diverso dal tipo dichiarato: rifiutato, nessuna notifica', async () => {
    const c = await portalCustomerWithSession();
    const fake = { name: 'finto.pdf', type: 'application/pdf', bytes: Buffer.from('non sono un pdf '.repeat(10)) };
    const { done, dbId } = await uploadViaPortal(c.cookie, fake);
    assert.equal(done.status, 400, done.text);
    const [upload] = await sql<Array<{ status: string }>>`SELECT status FROM client_uploads WHERE id = ${dbId}`;
    assert.equal(upload.status, 'rejected');
    const rows = await sql`SELECT 1 FROM notifications WHERE entity_id = ${dbId}`;
    assert.equal(rows.length, 0);
  });
});
