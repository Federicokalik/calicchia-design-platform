/**
 * Tunnel degli errori dell'admin (Sentry nel browser): POST /api/monitoring.
 * Pubblico per necessità (gli errori arrivano anche prima del login), ma
 * inoltra solo envelope con un DSN verso gli host consentiti
 * (SENTRY_TUNNEL_HOSTS, più gli host dei DSN configurati). Vedi
 * @calicchia/shared/sentry-tunnel.
 */

import { Hono } from 'hono';
import { SENTRY_TUNNEL_MAX_BYTES, sentryTunnelHosts, sentryTunnelTarget } from '@calicchia/shared/sentry-tunnel';
import { logger } from '../lib/logger';

const log = logger.child({ scope: 'monitoring-tunnel' });

export const monitoring = new Hono();

monitoring.post('/', async (c) => {
  const length = Number(c.req.header('content-length') ?? 0);
  if (length > SENTRY_TUNNEL_MAX_BYTES) return c.json({ error: 'Envelope troppo grande' }, 413);
  const body = await c.req.text();
  if (!body || body.length > SENTRY_TUNNEL_MAX_BYTES) return c.json({ error: 'Envelope vuoto o troppo grande' }, body ? 413 : 400);
  const hosts = sentryTunnelHosts(process.env.SENTRY_TUNNEL_HOSTS, [
    process.env.BUGSINK_DSN, process.env.VITE_BUGSINK_DSN, process.env.PUBLIC_BUGSINK_DSN, process.env.NEXT_PUBLIC_BUGSINK_DSN,
  ]);
  const result = sentryTunnelTarget(body, hosts);
  if (!result.ok) return c.json({ error: result.error }, result.status);
  try {
    const res = await fetch(result.target.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-sentry-envelope' },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    // Lo stato del collettore torna al client (429 compreso: l'SDK rallenta).
    return new Response(null, { status: res.status === 200 ? 200 : res.status });
  } catch (err) {
    log.warn({ err: (err as Error).message, host: result.target.host }, 'inoltro non riuscito');
    return c.json({ error: 'Collettore degli errori non raggiungibile' }, 502);
  }
});
