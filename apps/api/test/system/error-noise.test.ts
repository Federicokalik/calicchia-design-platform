/**
 * Rumore nel tracker errori (issue #54 #57 #58 #67):
 *  - rubrica WhatsApp: GOWA scollegato (409) o gateway giù (5xx) → giro
 *    saltato senza eccezione; gli altri errori restano errori;
 *  - campanello del calendario: avviso solo se gli errori durano ≥ 2 minuti.
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import { onDatabaseClosing, useTestDatabase } from '../helpers/db';

let gowaStatus = 409;
let gowaBody = '{"code":"DEVICE_NOT_READY","message":"WhatsApp is disconnected, please reconnect"}';
const gowa = createServer((_req, res) => {
  res.writeHead(gowaStatus, { 'content-type': 'application/json' });
  res.end(gowaBody);
});
await new Promise<void>((resolve) => gowa.listen(0, '127.0.0.1', resolve));
// Il preload dei test toglie le GOWA_*: l'URL va impostato prima di caricare lib/whatsapp.
process.env.GOWA_URL = `http://127.0.0.1:${(gowa.address() as AddressInfo).port}`;

const { runWhatsAppContactsSync } = await import('../../src/cron/whatsapp-contacts-sync');
const { GowaHttpError, isGowaUnavailable } = await import('../../src/lib/whatsapp');
const { shouldAlertWatcherError, WATCHER_ERROR_ALERT_AFTER_MS } = await import('../../src/lib/calendar/radicale/watcher');
const { api } = await import('../helpers/http');

useTestDatabase();
onDatabaseClosing(async () => {
  await new Promise<void>((resolve) => gowa.close(() => resolve()));
});

describe('rubrica WhatsApp con GOWA non disponibile', () => {
  test('sessione scollegata (409): giro saltato, nessuna eccezione', async () => {
    gowaStatus = 409;
    const result = await runWhatsAppContactsSync();
    assert.deepEqual(result, { updated: 0, skipped: 'gowa_unavailable' });
  });

  test('gateway giù (502): giro saltato', async () => {
    gowaStatus = 502;
    gowaBody = '{"title":"Error 502: Bad gateway"}';
    const result = await runWhatsAppContactsSync();
    assert.equal(result.skipped, 'gowa_unavailable');
  });

  test('errore non di disponibilità (401): resta un errore', async () => {
    gowaStatus = 401;
    gowaBody = '{"message":"unauthorized"}';
    await assert.rejects(runWhatsAppContactsSync(), (err: unknown) => err instanceof GowaHttpError && err.status === 401);
  });

  test('isGowaUnavailable distingue i casi', () => {
    assert.ok(isGowaUnavailable(new GowaHttpError('/x', 409, '')));
    assert.ok(isGowaUnavailable(new GowaHttpError('/x', 503, '')));
    assert.ok(isGowaUnavailable(new TypeError('fetch failed')));
    assert.ok(!isGowaUnavailable(new GowaHttpError('/x', 400, '')));
    assert.ok(!isGowaUnavailable(new Error('altro')));
    // Il messaggio resta quello di prima (log e ricerche esistenti).
    assert.equal(new GowaHttpError('/user/my/contacts', 409, 'body').message, 'GOWA /user/my/contacts failed 409: body');
  });
});

describe('avviso del campanello del calendario', () => {
  test('un errore isolato non avvisa; una serie lunga avvisa una volta', () => {
    const start = 1_000;
    assert.equal(shouldAlertWatcherError(null, start, false), false);
    assert.equal(shouldAlertWatcherError(start, start, false), false, 'primo errore');
    assert.equal(shouldAlertWatcherError(start, start + WATCHER_ERROR_ALERT_AFTER_MS - 1, false), false);
    assert.equal(shouldAlertWatcherError(start, start + WATCHER_ERROR_ALERT_AFTER_MS, false), true);
    assert.equal(shouldAlertWatcherError(start, start + WATCHER_ERROR_ALERT_AFTER_MS * 3, true), false, 'già avvisato');
  });
});
