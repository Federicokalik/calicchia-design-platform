import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sentryTunnelHosts, sentryTunnelTarget } from './sentry-tunnel';

const hosts = sentryTunnelHosts('', ['https://k@errors.calicchia.design/2']);
const env = (dsn: unknown) => `${JSON.stringify({ dsn, sent_at: '2026-12-06T00:00:00Z' })}\n{"type":"event"}\n{}`;

test('inoltra al progetto del DSN su un host consentito', () => {
  const r = sentryTunnelTarget(env('https://8127d9f85a6044cab7d19aad30cb1e6b@errors.calicchia.design/2'), hosts);
  assert.deepEqual(r, { ok: true, target: { url: 'https://errors.calicchia.design/api/2/envelope/', host: 'errors.calicchia.design', projectId: '2' } });
});

test('rifiuta host non consentiti, DSN sbagliati e envelope rotti', () => {
  assert.deepEqual(sentryTunnelTarget(env('https://k@evil.example/2'), hosts), { ok: false, status: 403, error: 'Host non consentito' });
  assert.equal((sentryTunnelTarget(env('http://k@errors.calicchia.design/2'), hosts) as { status: number }).status, 400);
  assert.equal((sentryTunnelTarget(env('https://k@errors.calicchia.design/../x'), hosts) as { status: number }).status, 400);
  assert.equal((sentryTunnelTarget(env('https://errors.calicchia.design/2'), hosts) as { status: number }).status, 400, 'senza chiave');
  assert.equal((sentryTunnelTarget('non json', hosts) as { status: number }).status, 400);
  assert.equal((sentryTunnelTarget(env(42), hosts) as { status: number }).status, 400);
});

test('elenco esplicito degli host', () => {
  const only = sentryTunnelHosts('a.example, B.example', []);
  assert.deepEqual([...only], ['a.example', 'b.example']);
  assert.ok(sentryTunnelHosts(undefined, []).has('errors.calicchia.design'));
});
