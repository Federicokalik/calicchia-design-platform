/**
 * Provider Invoicetronic (https://invoicetronic.com, API v1).
 *
 * Autenticazione Basic con la chiave come utente e password vuota
 * (ik_test_… sandbox, ik_live_… produzione). Endpoint usati:
 *   POST /send?validate=true&signature=…   invio (JSON: payload XML, file_name, meta_data)
 *   GET  /update?send_id=…                  esiti SDI di un invio
 *   GET  /receive?last_update_from=…        fatture passive (solo metadati)
 *   GET  /receive/{id}/payload              contenuto di una passiva (1 operazione)
 * Webhook: intestazione `Invoicetronic-Signature: t=<unix>,v1=<hex>`,
 * HMAC-SHA256 di `${t}.${corpo grezzo}` con il segreto del webhook (wh_sec_…),
 * tolleranza 5 minuti. Le consegne possono ripetersi o arrivare fuori ordine:
 * il webhook fa solo da campanello, lo stato si rilegge dall'API.
 *
 * Conservazione: Invoicetronic tiene i documenti 2 anni (sandbox: 15 giorni
 * gli inviati, 24 ore i ricevuti). Non è conservazione sostitutiva: l'XML
 * resta nei file privati del gestionale.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  ProviderError,
  SDI_STATES,
  type EInvoicingProvider,
  type ProviderUpdate,
  type ReceivedDocument,
  type ReceivedMeta,
  type SdiError,
  type SdiState,
  type SendInput,
  type SendResult,
} from './types';

export const DEFAULT_INVOICETRONIC_URL = 'https://api.invoicetronic.com/v1';
export const WEBHOOK_TOLERANCE_SEC = 300;

export interface InvoicetronicConfig {
  apiKey: string;
  webhookSecret?: string | null;
  baseUrl?: string;
  /** Firma digitale: None (default, B2B forfettario), Apply, Force, Auto. */
  signature?: 'None' | 'Apply' | 'Force' | 'Auto';
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

type Json = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);

function parseErrors(v: unknown): SdiError[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((e): e is Json => !!e && typeof e === 'object')
    .map((e) => ({ code: str(e.code) ?? '', description: str(e.description) ?? '', hint: str(e.hint) }));
}

/** Messaggio leggibile da una risposta di errore (ProblemDetails o testo). */
function problemMessage(body: unknown, status: number): { message: string; errors: SdiError[] } {
  if (body && typeof body === 'object') {
    const b = body as Json;
    const pd = (b.problem_details && typeof b.problem_details === 'object' ? b.problem_details : b) as Json;
    const errors = parseErrors(b.errors ?? pd.errors);
    const detail = str(pd.detail) ?? str(pd.title) ?? str(b.message);
    return { message: detail ?? `Invoicetronic: errore ${status}`, errors };
  }
  if (typeof body === 'string' && body.trim()) return { message: body.trim().slice(0, 500), errors: [] };
  return { message: `Invoicetronic: errore ${status}`, errors: [] };
}

export function signWebhook(secret: string, timestamp: number, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

function header(headers: Headers | Record<string, string | undefined>, name: string): string | null {
  if (typeof (headers as Headers).get === 'function') return (headers as Headers).get(name);
  const rec = headers as Record<string, string | undefined>;
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? rec[key] ?? null : null;
}

export class InvoicetronicProvider implements EInvoicingProvider {
  readonly name = 'invoicetronic' as const;
  readonly transmits = true;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: InvoicetronicConfig) {
    if (!config.apiKey) throw new Error('INVOICETRONIC_API_KEY mancante');
    this.baseUrl = (config.baseUrl || DEFAULT_INVOICETRONIC_URL).replace(/\/+$/, '');
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  /** true con una chiave di sandbox (ik_test_…). */
  get sandbox(): boolean {
    return this.config.apiKey.startsWith('ik_test_');
  }

  private async request(method: string, path: string, opts: { query?: Record<string, string | number | boolean | undefined>; body?: unknown; text?: boolean } = {}): Promise<unknown> {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs ?? 30_000);
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.config.apiKey}:`).toString('base64')}`,
          Accept: opts.text ? 'text/plain, application/xml, */*' : 'application/json',
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      throw new ProviderError(`Invoicetronic non raggiungibile: ${(err as Error).message}`, 503);
    } finally {
      clearTimeout(timer);
    }
    const raw = await res.text();
    let body: unknown = raw;
    if (!opts.text || !res.ok) {
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
    }
    if (!res.ok) {
      const { message, errors } = problemMessage(body, res.status);
      throw new ProviderError(message, res.status, errors, res.status === 400 || res.status === 422);
    }
    return body;
  }

  async send(input: SendInput): Promise<SendResult> {
    const body = await this.request('POST', '/send', {
      query: { validate: true, signature: this.config.signature ?? 'None' },
      body: {
        file_name: input.fileName,
        payload: input.xml,
        encoding: 'Xml',
        meta_data: { invoice_id: input.invoiceId },
      },
    }) as Json;
    const id = str(body?.id);
    if (!id) throw new ProviderError('Invoicetronic: risposta senza id dell\'invio', 502);
    return { providerRef: id, sdiIdentifier: str(body.identifier), raw: { id: body.id, file_name: body.file_name, date_sent: body.date_sent } };
  }

  async updates(providerRef: string): Promise<ProviderUpdate[]> {
    const out: ProviderUpdate[] = [];
    for (let page = 1; page <= 10; page++) {
      const list = await this.request('GET', '/update', { query: { send_id: providerRef, page, page_size: 100, sort: 'last_update' } });
      if (!Array.isArray(list) || !list.length) break;
      for (const u of list as Json[]) {
        const state = str(u.state) as SdiState | null;
        if (!state || !SDI_STATES.includes(state)) continue;
        const send = (u.send && typeof u.send === 'object' ? u.send : {}) as Json;
        out.push({
          id: str(u.id) ?? `${providerRef}:${state}:${str(u.last_update) ?? ''}`,
          providerRef: str(u.send_id) ?? providerRef,
          state,
          at: str(u.last_update) ?? str(u.created) ?? new Date().toISOString(),
          description: str(u.description),
          sdiIdentifier: str(send.identifier),
          messageId: str(u.message_id),
          errors: parseErrors(u.errors),
        });
      }
      if (list.length < 100) break;
    }
    return out;
  }

  async listReceived(since: Date | null): Promise<ReceivedMeta[]> {
    const out: ReceivedMeta[] = [];
    for (let page = 1; page <= 20; page++) {
      const list = await this.request('GET', '/receive', {
        query: {
          last_update_from: since ? since.toISOString().replace(/\.\d{3}Z$/, 'Z') : undefined,
          include_payload: false,
          page,
          page_size: 100,
          sort: 'last_update',
        },
      });
      if (!Array.isArray(list) || !list.length) break;
      for (const r of list as Json[]) {
        const id = str(r.id);
        if (!id) continue;
        out.push({
          providerRef: id,
          fileName: str(r.file_name),
          sdiIdentifier: str(r.identifier),
          supplierVat: str(r.prestatore),
          receivedAt: str(r.date_sent) ?? str(r.created),
          documents: Array.isArray(r.documents)
            ? (r.documents as Json[]).map((d) => ({ number: str(d.number), date: str(d.date)?.slice(0, 10) ?? null }))
            : [],
        });
      }
      if (list.length < 100) break;
    }
    return out;
  }

  async fetchReceived(providerRef: string): Promise<ReceivedDocument> {
    // Il solo payload (text/plain): una operazione, segna il documento come letto.
    const payload = await this.request('GET', `/receive/${encodeURIComponent(providerRef)}/payload`, { text: true });
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const trimmed = text.trim();
    // Il payload può tornare tra virgolette JSON.
    const unquoted = trimmed.startsWith('"') && trimmed.endsWith('"') ? JSON.parse(trimmed) as string : trimmed;
    return {
      providerRef,
      fileName: null,
      sdiIdentifier: null,
      supplierVat: null,
      receivedAt: null,
      documents: [],
      payload: unquoted,
      encoding: unquoted.startsWith('<') ? 'Xml' : 'Base64',
    };
  }

  verifyWebhook(rawBody: string, headers: Headers | Record<string, string | undefined>, now = new Date()): boolean {
    const secret = this.config.webhookSecret;
    if (!secret) return false;
    const sig = header(headers, 'Invoicetronic-Signature');
    if (!sig) return false;
    const parts = Object.fromEntries(
      sig.split(',').map((p) => p.trim().split('=')).filter((kv) => kv.length === 2).map(([k, v]) => [k, v]),
    );
    const t = Number(parts.t);
    if (!Number.isInteger(t) || !parts.v1) return false;
    if (Math.abs(Math.floor(now.getTime() / 1000) - t) > WEBHOOK_TOLERANCE_SEC) return false;
    const expected = Buffer.from(signWebhook(secret, t, rawBody), 'hex');
    const given = Buffer.from(parts.v1, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}
