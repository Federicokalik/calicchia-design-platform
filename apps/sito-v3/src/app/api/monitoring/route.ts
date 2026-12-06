/**
 * /api/monitoring — tunnel degli errori del browser verso il collettore
 * (Sentry/Bugsink). Gli adblock bloccano le richieste dirette a
 * `/api/<id>/envelope/?sentry_key=…`; da qui passano come richieste al
 * nostro dominio. Inoltra solo verso gli host consentiti
 * (SENTRY_TUNNEL_HOSTS, più l'host del DSN configurato): niente open proxy.
 */
import { SENTRY_TUNNEL_MAX_BYTES, sentryTunnelHosts, sentryTunnelTarget } from '@calicchia/shared/sentry-tunnel';

export const dynamic = 'force-dynamic';

// Rate-limit lieve: 60 envelope al minuto per IP (Map in memoria, come /api/revalidate).
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60;
const hits = new Map<string, { count: number; resetAt: number }>();

function limited(ip: string): boolean {
  const now = Date.now();
  if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  const cur = hits.get(ip);
  if (!cur || cur.resetAt <= now) {
    hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  cur.count++;
  return cur.count > MAX_PER_WINDOW;
}

export async function POST(request: Request): Promise<Response> {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  if (limited(ip)) return new Response(null, { status: 429 });
  if (Number(request.headers.get('content-length') ?? 0) > SENTRY_TUNNEL_MAX_BYTES) return new Response(null, { status: 413 });
  const body = await request.text();
  if (!body) return new Response(null, { status: 400 });
  if (body.length > SENTRY_TUNNEL_MAX_BYTES) return new Response(null, { status: 413 });
  const hosts = sentryTunnelHosts(process.env.SENTRY_TUNNEL_HOSTS, [
    process.env.NEXT_PUBLIC_BUGSINK_DSN, process.env.BUGSINK_DSN, process.env.PUBLIC_BUGSINK_DSN,
  ]);
  const result = sentryTunnelTarget(body, hosts);
  if (!result.ok) return new Response(null, { status: result.status });
  try {
    const res = await fetch(result.target.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-sentry-envelope' },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    return new Response(null, { status: res.status });
  } catch {
    return new Response(null, { status: 502 });
  }
}
