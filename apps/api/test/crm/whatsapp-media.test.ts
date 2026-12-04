/**
 * WhatsApp: i media non si scaricano da soli (migrazione 183).
 *
 *  - il job whatsapp-media-fetch legge solo le conversazioni con
 *    media_download = true; le altre chat non vengono mai toccate;
 *  - il singolo media si scarica quando l'admin lo chiede;
 *  - l'opzione si attiva e si spegne per conversazione.
 *
 * GOWA è un server HTTP finto che registra ogni download richiesto.
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, onDatabaseClosing, sql, useTestDatabase } from '../helpers/db';

const downloads: string[] = [];
const gowa = createServer((req, res) => {
  const m = /^\/message\/([^/]+)\/download/.exec(req.url ?? '');
  if (m) {
    downloads.push(decodeURIComponent(m[1]));
    res.writeHead(200, { 'content-type': 'image/jpeg' });
    res.end(Buffer.from('jpeg di prova'));
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise<void>((resolve) => gowa.listen(0, '127.0.0.1', resolve));
// Il preload dei test toglie le GOWA_*: l'URL va impostato prima di caricare lib/whatsapp.
process.env.GOWA_URL = `http://127.0.0.1:${(gowa.address() as AddressInfo).port}`;

const { runWhatsAppMediaFetch } = await import('../../src/cron/whatsapp-media-fetch');
const { api } = await import('../helpers/http');

useTestDatabase();

const PREFIX = `wa-media-${Date.now().toString(36)}`;

onBeforeDatabaseClose(async () => {
  await sql`DELETE FROM whatsapp_messages WHERE external_id LIKE ${`${PREFIX}%`}`;
  await sql`DELETE FROM whatsapp_conversations WHERE chat_id LIKE ${`${PREFIX}%`}`;
});
onDatabaseClosing(async () => {
  await new Promise<void>((resolve) => gowa.close(() => resolve()));
});

async function conversation(tag: string, mediaDownload: boolean): Promise<string> {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO whatsapp_conversations (chat_id, phone, contact_name, media_download)
    VALUES (${`${PREFIX}-${tag}@s.whatsapp.net`}, ${'39333' + Math.floor(Math.random() * 1e7)}, ${tag}, ${mediaDownload})
    RETURNING id
  `;
  return row.id;
}

async function media(conversationId: string, tag: string): Promise<{ id: string; external: string }> {
  const external = `${PREFIX}-${tag}`;
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO whatsapp_messages (conversation_id, external_id, direction, category, type, body, meta)
    VALUES (${conversationId}, ${external}, 'inbound', 'inbound', 'image', 'foto', ${sql.json({ media_pending: true })})
    RETURNING id
  `;
  return { id: row.id, external };
}

describe('media WhatsApp solo con consenso esplicito', () => {
  test('il job scarica solo dalle chat che lo consentono', async () => {
    const closed = await conversation('chiusa', false);
    const open = await conversation('aperta', true);
    const privateMedia = await media(closed, 'privato');
    const allowedMedia = await media(open, 'consentito');
    downloads.length = 0;

    await runWhatsAppMediaFetch();

    assert.ok(downloads.includes(allowedMedia.external), 'scaricato il media della chat con consenso');
    assert.ok(!downloads.includes(privateMedia.external), 'mai letto il media della chat senza consenso');
    const rows = await sql<Array<{ id: string; media_path: string | null }>>`
      SELECT id, media_path FROM whatsapp_messages WHERE id IN (${privateMedia.id}, ${allowedMedia.id})
    `;
    const byId = new Map(rows.map((r) => [r.id, r.media_path]));
    assert.ok(byId.get(allowedMedia.id));
    assert.equal(byId.get(privateMedia.id), null);
  });

  test('su richiesta dall\'admin si scarica il singolo media', async () => {
    const closed = await conversation('richiesta', false);
    const m = await media(closed, 'richiesto');
    downloads.length = 0;

    const res = await api.post(`/api/whatsapp-admin/messages/${m.id}/media`, { auth: 'admin' });
    assert.equal(res.status, 200, res.text);
    assert.match(res.json.media_url, /whatsapp/);
    assert.deepEqual(downloads, [m.external]);

    // Già scaricato: nessun secondo download.
    const again = await api.post(`/api/whatsapp-admin/messages/${m.id}/media`, { auth: 'admin' });
    assert.equal(again.status, 200);
    assert.equal(downloads.length, 1);
  });

  test('l\'opzione per conversazione si attiva e si spegne', async () => {
    const id = await conversation('opzione', false);
    assert.equal((await api.post(`/api/whatsapp-admin/conversations/${id}/media-download`, { auth: 'admin', body: { enabled: 'si' } })).status, 400);
    const on = await api.post(`/api/whatsapp-admin/conversations/${id}/media-download`, { auth: 'admin', body: { enabled: true } });
    assert.equal(on.status, 200, on.text);
    const [row] = await sql<Array<{ media_download: boolean }>>`SELECT media_download FROM whatsapp_conversations WHERE id = ${id}`;
    assert.equal(row.media_download, true);
    await api.post(`/api/whatsapp-admin/conversations/${id}/media-download`, { auth: 'admin', body: { enabled: false } });
    const [after] = await sql<Array<{ media_download: boolean }>>`SELECT media_download FROM whatsapp_conversations WHERE id = ${id}`;
    assert.equal(after.media_download, false);
  });
});
