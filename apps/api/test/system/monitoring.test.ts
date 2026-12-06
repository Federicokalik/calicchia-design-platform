/**
 * Tunnel degli errori del browser (POST /api/monitoring): inoltra l'envelope
 * solo al collettore del DSN se l'host è consentito; niente open proxy.
 */

import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { useTestDatabase } from '../helpers/db';
import { withEnv } from '../helpers/env';
import { api } from '../helpers/http';

useTestDatabase();

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const envelope = (dsn: string) => `${JSON.stringify({ dsn, sent_at: '2026-12-06T10:00:00Z' })}\n{"type":"event"}\n{"message":"boom"}`;

describe('tunnel degli errori', () => {
  test('inoltra al progetto del DSN e restituisce lo stato del collettore', async () => {
    const calls: Array<{ url: string; body: string; type: string | null }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith('https://errors.calicchia.design/')) return realFetch(input, init);
      calls.push({ url, body: String(init?.body), type: new Headers(init?.headers).get('content-type') });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const body = envelope('https://8127d9f85a6044cab7d19aad30cb1e6b@errors.calicchia.design/2');
    const res = await withEnv({ SENTRY_TUNNEL_HOSTS: undefined }, () => api.post('/api/monitoring', { body, headers: { 'Content-Type': 'text/plain;charset=UTF-8' } }));
    assert.equal(res.status, 200, res.text);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://errors.calicchia.design/api/2/envelope/');
    assert.equal(calls[0].body, body);
    assert.equal(calls[0].type, 'application/x-sentry-envelope');
  });

  test('host non consentito, DSN mancante, envelope vuoto: niente inoltro', async () => {
    let forwarded = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('https://evil.example')) forwarded++;
      return realFetch(input, init);
    }) as typeof fetch;
    assert.equal((await api.post('/api/monitoring', { body: envelope('https://k@evil.example/2') })).status, 403);
    assert.equal((await api.post('/api/monitoring', { body: '{"sent_at":"x"}\n{}' })).status, 400);
    assert.equal((await api.post('/api/monitoring', { body: '' })).status, 400);
    assert.equal(forwarded, 0);
  });

  test('collettore irraggiungibile: 502', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('https://errors.calicchia.design/')) throw new Error('ECONNREFUSED');
      return realFetch(input, init);
    }) as typeof fetch;
    const res = await api.post('/api/monitoring', { body: envelope('https://k@errors.calicchia.design/2') });
    assert.equal(res.status, 502);
  });
});
