/**
 * Tunnel per gli errori del browser (Sentry/Bugsink/GlitchTip).
 *
 * Gli adblock bloccano ogni richiesta a `/api/<id>/envelope/?sentry_key=…`,
 * qualunque sia l'host: il client manda l'envelope a una rotta del nostro
 * dominio e il server lo inoltra. Il DSN sta nella prima riga
 * dell'envelope; si inoltra solo a host consentiti (niente open proxy) e solo
 * verso `https://<host>/api/<progetto numerico>/envelope/`.
 */

export const SENTRY_TUNNEL_MAX_BYTES = 1024 * 1024;

/** Tutti gli errori vanno su errors.calicchia.design. */
export const DEFAULT_SENTRY_TUNNEL_HOSTS = ['errors.calicchia.design'];

export interface TunnelTarget {
  url: string;
  host: string;
  projectId: string;
}

export type TunnelResult = { ok: true; target: TunnelTarget } | { ok: false; status: 400 | 403; error: string };

/** Host consentiti: elenco esplicito più gli host dei DSN configurati. */
export function sentryTunnelHosts(list: string | undefined, dsns: Array<string | undefined>): Set<string> {
  const hosts = new Set<string>();
  const explicit = (list ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  for (const h of explicit.length ? explicit : DEFAULT_SENTRY_TUNNEL_HOSTS) hosts.add(h);
  for (const dsn of dsns) {
    if (!dsn) continue;
    try {
      hosts.add(new URL(dsn).hostname.toLowerCase());
    } catch {
      /* DSN non valido: ignorato */
    }
  }
  return hosts;
}

/** Destinazione dell'envelope, dalla sua prima riga ({"dsn": "...", ...}). */
export function sentryTunnelTarget(envelope: string, allowedHosts: Set<string>): TunnelResult {
  const firstLine = envelope.slice(0, Math.min(envelope.length, 8192)).split('\n', 1)[0];
  let header: { dsn?: unknown };
  try {
    header = JSON.parse(firstLine) as { dsn?: unknown };
  } catch {
    return { ok: false, status: 400, error: 'Envelope non valido' };
  }
  if (typeof header?.dsn !== 'string') return { ok: false, status: 400, error: 'DSN mancante' };
  let dsn: URL;
  try {
    dsn = new URL(header.dsn);
  } catch {
    return { ok: false, status: 400, error: 'DSN non valido' };
  }
  const host = dsn.hostname.toLowerCase();
  const projectId = dsn.pathname.replace(/^\/+|\/+$/g, '');
  if (dsn.protocol !== 'https:' || !/^\d{1,12}$/.test(projectId) || !dsn.username) {
    return { ok: false, status: 400, error: 'DSN non valido' };
  }
  if (!allowedHosts.has(host)) return { ok: false, status: 403, error: 'Host non consentito' };
  const port = dsn.port ? `:${dsn.port}` : '';
  return { ok: true, target: { url: `https://${host}${port}/api/${projectId}/envelope/`, host, projectId } };
}
