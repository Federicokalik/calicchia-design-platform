/**
 * Livello A della strategia di test: sweep automatico di TUTTE le GET admin.
 *
 * Le route vengono lette dalla tabella reale dell'app Hono (`app.routes`):
 * sono "admin" le GET sotto i prefissi protetti da authMiddleware in app.ts
 * più quelli con l'auth inline (contacts, newsletter, gdpr-requests,
 * cookie-consent), cioè `getAdminPrefixes()` del gateway MCP. Per ognuna, con
 * fixture realistiche create una volta (_admin-sweep-fixtures.ts):
 *
 * - senza token risponde 401 (nessuna GET admin pubblica per sbaglio);
 * - con il JWT admin risponde 2xx (mai 5xx; un 4xx vuol dire fixture o
 *   parametri sbagliati, oppure una route rotta), o lo stato dichiarato con
 *   `expect` nello snapshot;
 * - nel JSON nessuna chiave di credenziali o segreti (FORBIDDEN_KEYS, a
 *   qualunque profondità) con un valore presente; nell'intestazione dei CSV
 *   nessuna colonna con quei nomi; nel corpo nessun segreto piantato nelle
 *   fixture né hash bcrypt;
 * - le risposte delle route senza parametri di percorso (elenchi) stanno
 *   sotto LIST_BUDGET_BYTES.
 *
 * Copertura: __snapshots__/admin-get-routes.json classifica ogni GET admin:
 *   "tested"                              chiamata, 2xx atteso
 *   { "expect": 409, "reason": "..." }    chiamata, stato atteso diverso da 2xx
 *   { "skip": "<motivo>" }                non chiamata (stream, binari, servizi
 *                                         esterni, effetti collaterali, pubblica)
 * Il test fallisce se l'app ha una GET admin non classificata o se lo
 * snapshot ne elenca una che non esiste più. Aggiornamento (aggiunge le nuove
 * come "tested", toglie le sparite, conserva le classificazioni esistenti):
 *
 *   UPDATE_SNAPSHOTS=1 pnpm test test/smoke/admin-sweep.test.ts
 *   pnpm test test/smoke/admin-sweep.test.ts -- --test-update-snapshots
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getAdminPrefixes } from '../../src/lib/mcp/api-gateway';
import { isFilteredRun, isUpdatingSnapshots } from '../contracts/_json-contract';
import { api, app, TEST_ADMIN, type TestResponse } from '../helpers/http';
import { useSweepFixtures, type SweepIds } from './_admin-sweep-fixtures';

const SNAPSHOT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '__snapshots__/admin-get-routes.json');

/** Budget del corpo delle risposte di elenco (route senza parametri di percorso). */
const LIST_BUDGET_BYTES = 300 * 1024;

/**
 * Chiavi che non devono mai comparire con un valore nelle risposte admin:
 * hash e cifrati di credenziali, OTP, token-capability grezzi, secret. Il
 * confronto ignora maiuscole, '_' e '-' (webhookSecret = webhook_secret).
 * Nomi presi dalle colonne reali del database (\d): customers e collaborators
 * (portal_access_code_hash, search_vector anche in blog_posts, projects e
 * notes), users (password_hash, mfa_secret, mfa_backup_codes), admin_sessions
 * (refresh_token_hash, previous_refresh_token_hash), quotes e
 * signable_documents (otp_code, otp_hash, signature_token, sign_token),
 * mcp_tokens, caldav_app_passwords, device_tokens e portal_login_tokens
 * (token_hash), mcp_otp_codes (code_hash), api_keys (key_hash), email_accounts
 * (password_enc/iv/tag), webhooks (secret), workflows.trigger_config
 * (webhook_secret).
 */
const FORBIDDEN_KEYS = [
  'search_vector',
  'portal_access_code_hash',
  'portal_access_code',
  'password',
  'password_hash',
  'mfa_secret',
  'mfa_backup_codes',
  'otp_code',
  'otp_hash',
  'signature_token',
  'sign_token',
  'refresh_token_hash',
  'previous_refresh_token_hash',
  'token_hash',
  'code_hash',
  'key_hash',
  'secret',
  'client_secret',
  'webhook_secret',
  'encryption_key',
  'password_enc',
  'password_iv',
  'password_tag',
];

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[_-]/g, '');
const FORBIDDEN = new Set(FORBIDDEN_KEYS.map(normalizeKey));

/** Valori che non contano come "presenti": assenti o mascherati. */
function isRedacted(value: unknown): boolean {
  if (value === null || value === undefined || typeof value === 'boolean') return true;
  if (typeof value === 'string') return value === '' || /^(\[redacted\]|\*+|•+)$/i.test(value);
  return false;
}

/** Percorsi JSON delle chiavi vietate con un valore presente. */
function findForbiddenKeys(value: unknown, path = '$', found: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((item, i) => findForbiddenKeys(item, `${path}[${i}]`, found));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN.has(normalizeKey(key)) && !isRedacted(child)) found.push(`${path}.${key}`);
      findForbiddenKeys(child, `${path}.${key}`, found);
    }
  }
  return found;
}

/** Colonne vietate nell'intestazione di un CSV. */
function findForbiddenCsvColumns(text: string): string[] {
  const header = text.replace(/^﻿/, '').split(/\r?\n/, 1)[0] ?? '';
  return header
    .split(/[;,]/)
    .map((c) => c.trim().replace(/^"|"$/g, ''))
    .filter((c) => FORBIDDEN.has(normalizeKey(c)));
}

const BCRYPT_RE = /\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/;

// ─── Route admin dall'app e snapshot ───────────────────────────────

type Classification = 'tested' | { expect: number; reason: string } | { skip: string };
type Snapshot = Record<string, Classification>;

/** "GET /api/..." per ogni GET sotto un prefisso admin, ordinate. */
function adminGetRoutes(): string[] {
  const prefixes = getAdminPrefixes();
  const keys = new Set<string>();
  for (const route of app.routes) {
    if (route.method !== 'GET') continue;
    const path = route.path.length > 1 ? route.path.replace(/\/+$/, '') : route.path;
    if (prefixes.some((p) => path === p || path.startsWith(`${p}/`))) keys.add(`GET ${path}`);
  }
  return [...keys].sort();
}

function loadSnapshot(): Snapshot {
  if (!existsSync(SNAPSHOT_PATH)) return {};
  return JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')) as Snapshot;
}

function writeSnapshot(snapshot: Snapshot): void {
  mkdirSync(dirname(SNAPSHOT_PATH), { recursive: true });
  const sorted = Object.fromEntries(Object.keys(snapshot).sort().map((k) => [k, snapshot[k]]));
  writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8');
}

function isValidClassification(value: unknown): value is Classification {
  if (value === 'tested') return true;
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const reasonOk = (r: unknown) => typeof r === 'string' && r.trim().length >= 10;
  if ('skip' in v) return Object.keys(v).length === 1 && reasonOk(v.skip);
  if ('expect' in v) {
    return Object.keys(v).length === 2 && Number.isInteger(v.expect) && (v.expect as number) >= 300 && (v.expect as number) < 500 && reasonOk(v.reason);
  }
  return false;
}

const ROUTES = adminGetRoutes();
const SNAPSHOT = loadSnapshot();

// ─── Richieste: parametri di percorso e query obbligatorie ───────────────────

/**
 * Valore di un parametro di percorso secondo il tratto di route che lo
 * precede (es. '/api/workflows/:id/executions' → id dell'esecuzione).
 * I valori sono nomi logici delle fixture (SweepIds).
 */
const PARAM_BY_RESOURCE: Record<string, string> = {
  '/api/admin/calendar/bookings': 'booking',
  '/api/admin/calendar/calendars': 'calendar',
  '/api/admin/calendar/event-types': 'eventType',
  '/api/admin/calendar/events': 'calendarEvent',
  '/api/admin/calendar/migration/runs': 'migrationRun',
  '/api/admin/calendar/v2/calendars': 'calendar',
  '/api/admin/calendar/v2/objects': 'calendarEvent',
  '/api/analytics/goals': 'analyticsGoal',
  '/api/blog/demos': 'blogPost',
  '/api/blog/logs': 'blogLog',
  '/api/blog/posts': 'blogPost',
  '/api/boards': 'board',
  '/api/brain/conversations': 'brainConversation',
  '/api/calcom/bookings': 'calcomBooking',
  '/api/client-projects': 'project',
  '/api/collaborators': 'collaborator',
  '/api/collaborators-v2': 'collaborator',
  '/api/customers': 'customer',
  '/api/deliverables': 'deliverable',
  '/api/domains': 'domain',
  '/api/email-marketing/automations': 'mktAutomation',
  '/api/email-marketing/campaigns': 'mktCampaign',
  '/api/email-marketing/contacts': 'mktContact',
  '/api/email-marketing/forms': 'mktForm',
  '/api/email-marketing/lists': 'mktList',
  '/api/expenses': 'expense',
  '/api/gdpr-requests/export': 'gdprEmail',
  '/api/invoices': 'invoice',
  '/api/leads': 'lead',
  '/api/mail/drafts': 'mailDraft',
  '/api/mail/messages': 'mailMessage',
  '/api/mail/messages/:id/attachments': 'mailAttachment',
  '/api/mail/sync': 'mailAccount',
  '/api/marketing/campaigns': 'marketingCampaign',
  '/api/marketing/campaigns/:id/assets': 'campaignAsset',
  '/api/money/customers': 'customer',
  '/api/money/payments': 'payment',
  '/api/money/receivables': 'receivable',
  '/api/notes': 'note',
  '/api/payments/schedules': 'paymentSchedule',
  '/api/portal-admin/preview': 'customer',
  '/api/portal-admin/projects': 'project',
  '/api/portal-admin/reports': 'customer',
  '/api/portal-admin/timeline': 'project',
  '/api/portal-admin/uploads': 'clientUpload',
  '/api/project-tasks/by-project': 'project',
  '/api/proformas': 'proforma',
  '/api/einvoices': 'einvoice',
  '/api/people': 'person',
  '/api/projects': 'portfolio',
  '/api/case-studies': 'portfolio',
  '/api/quotes-v2': 'quoteV2',
  '/api/services': 'service',
  '/api/signables': 'signable',
  '/api/subscriptions': 'subscription',
  '/api/websites': 'website',
  '/api/whatsapp-admin/conversations': 'waConversation',
  '/api/workflows': 'workflow',
  '/api/workflows/:id/executions': 'workflowExecution',
};

interface SweepRequest {
  path: string;
  query?: Record<string, string>;
  /** Altre query che cambiano la forma della risposta (es. format=json): stessi controlli. */
  variants: Array<Record<string, string>>;
}

interface RequestOverride {
  /** Valori espliciti di parametri di percorso. */
  params?: Record<string, string>;
  /** Query obbligatorie lette dall'handler. */
  query?: Record<string, string>;
  /** Varianti da provare oltre alla richiesta base (aggiunte alla query base). */
  variants?: Array<Record<string, string>>;
}

/** Export con il CSV di default e la variante JSON, che restituisce le righe intere. */
const CSV_AND_JSON: RequestOverride = { variants: [{ format: 'json' }] };

/** Richieste che vogliono più dei soli id (letto negli handler). */
const OVERRIDES: Record<string, (ids: SweepIds) => RequestOverride> = {
  'GET /api/admin/calendar/events': () => ({ query: { from: '2027-01-01T00:00:00Z', to: '2027-02-01T00:00:00Z' } }),
  'GET /api/admin/calendar/event-types/:idOrSlug/slots': () => ({ query: { from: '2027-01-11', to: '2027-01-15' } }),
  'GET /api/admin/calendar/v2/occurrences': () => ({ query: { from: '2027-01-01T00:00:00Z', to: '2027-02-01T00:00:00Z' } }),
  'GET /api/admin/calendar/v2/overlays': () => ({ query: { from: '2027-01-01T00:00:00Z', to: '2027-02-01T00:00:00Z' } }),
  'GET /api/admin/calendar/v2/jobs/:jobId': () => ({ params: { jobId: randomUUID() } }),
  'GET /api/admin/calendar/v2/objects/:id/versions/:versionId': () => ({ params: { versionId: randomUUID() } }),
  'GET /api/admin/calendar/migration/runs/:id/report': () => ({ variants: [{ format: 'csv' }] }),
  // Unici file .md del repository nella cartella KB (KB_DIR, tolta dall'ambiente dei test).
  'GET /api/admin/kb/files/:name': () => ({ params: { name: 'profile_knowledge_base.example.md' } }),
  'GET /api/analytics/breakdown': () => ({ query: { dimension: 'page' } }),
  // Storico di un job reale dello scheduler (registro job_runs, fase 1).
  'GET /api/system/jobs/:name/runs': () => ({ params: { name: 'quote-expiry' } }),
  'GET /api/analytics/export': () => ({ variants: [{ format: 'csv' }] }),
  'GET /api/blog/demos/:postId/:index': () => ({ params: { index: '0' } }),
  'GET /api/customer-notes': (ids) => ({ query: { customer_id: ids.customer } }),
  // Fase 7: i commenti si leggono per progetto o per task (prima: tutti).
  'GET /api/project-comments': (ids) => ({ query: { project_id: ids.project } }),
  // Il PDF di cortesia si genera con Chrome: nello sweep basta l'XML conservato.
  'GET /api/einvoices/:id/file/:kind': () => ({ params: { kind: 'xml' } }),
  'GET /api/export/collaborators': () => CSV_AND_JSON,
  'GET /api/export/customers': () => CSV_AND_JSON,
  'GET /api/export/domains': () => CSV_AND_JSON,
  'GET /api/export/invoices': () => CSV_AND_JSON,
  'GET /api/export/newsletter': () => CSV_AND_JSON,
  'GET /api/mail/links/entity/:type/:id': (ids) => ({ params: { type: 'cliente', id: ids.customer } }),
  'GET /api/mail/messages': (ids) => ({ query: { account_id: ids.mailAccount } }),
  'GET /api/portal-admin/translations/:entity/:id': (ids) => ({ params: { entity: 'client_projects', id: ids.project } }),
  'GET /api/portal-admin/uploads': (ids) => ({ query: { customer_id: ids.customer } }),
  'GET /api/projects/:id/capture/session/:sid': () => ({ params: { sid: randomUUID() } }),
  'GET /api/case-studies/:id/capture/session/:sid': () => ({ params: { sid: randomUUID() } }),
  // Ricerche con termini che trovano le fixture (senza q rispondono vuote).
  'GET /api/search': (ids) => ({ query: { q: ids.searchTerm } }),
  'GET /api/search/fulltext': () => ({ query: { q: 'articolo' }, variants: [{ table: 'case_studies', q: 'studio' }, { table: 'projects', q: 'studio' }] }),
  'GET /api/settings/:key': () => ({ params: { key: 'business.profile' } }),
  'GET /api/time-entries/timer/active': () => ({ query: { user_id: TEST_ADMIN.id } }),
};

function resolveRequest(key: string, ids: SweepIds): SweepRequest {
  const route = key.slice('GET '.length);
  const override = OVERRIDES[key]?.(ids) ?? {};
  const path = route.replace(/:([A-Za-z_]+)/g, (match, name: string, offset: number) => {
    const explicit = override.params?.[name];
    if (explicit !== undefined) return encodeURIComponent(explicit);
    const resource = route.slice(0, offset).replace(/\/$/, '');
    const logical = PARAM_BY_RESOURCE[resource];
    const value = logical ? ids[logical] : undefined;
    assert.ok(value, `${key}: nessuna fixture per ${match} (aggiungi '${resource}' a PARAM_BY_RESOURCE o la route a OVERRIDES)`);
    return encodeURIComponent(value);
  });
  return { path, query: override.query, variants: (override.variants ?? []).map((v) => ({ ...override.query, ...v })) };
}

/** Controlli su una risposta admin: stato, chiavi e colonne riservate, segreti piantati, budget. */
function checkAdminResponse(label: string, isList: boolean, res: TestResponse, expected: number | null, planted: string[]): void {
  const snippet = res.text.slice(0, 500);
  assert.ok(res.status < 500, `${label} → ${res.status}: ${snippet}`);
  if (expected !== null) {
    assert.equal(res.status, expected, `${label} → ${res.status}, atteso ${expected} (snapshot): ${snippet}`);
  } else {
    assert.ok(res.status >= 200 && res.status < 300, `${label} → ${res.status} (fixture o parametri mancanti?): ${snippet}`);
  }

  if (res.json !== undefined) {
    assert.deepEqual(findForbiddenKeys(res.json), [], `${label}: chiavi riservate nella risposta`);
  } else if (res.contentType?.includes('csv')) {
    assert.deepEqual(findForbiddenCsvColumns(res.text), [], `${label}: colonne riservate nel CSV`);
  }
  const found = planted.filter((v) => res.text.includes(v));
  assert.deepEqual(found.map((v) => `${v.slice(0, 12)}…`), [], `${label}: segreti delle fixture nel corpo`);
  assert.ok(!BCRYPT_RE.test(res.text), `${label}: hash bcrypt nel corpo`);

  if (isList) {
    const size = Buffer.byteLength(res.text);
    assert.ok(size <= LIST_BUDGET_BYTES, `${label}: ${Math.round(size / 1024)} KB oltre il budget di ${LIST_BUDGET_BYTES / 1024} KB`);
  }
}

// ─── Test ───────────────────────────────

const fx = useSweepFixtures();

describe('copertura delle GET admin', () => {
  test('ogni GET admin è classificata nello snapshot e lo snapshot non ha route sparite', () => {
    const inApp = new Set(ROUTES);
    const known = new Set(Object.keys(SNAPSHOT));
    const missing = ROUTES.filter((k) => !known.has(k));
    const stale = [...known].filter((k) => !inApp.has(k));
    if (isUpdatingSnapshots() && !isFilteredRun()) {
      const next: Snapshot = {};
      for (const k of ROUTES) next[k] = SNAPSHOT[k] ?? 'tested';
      writeSnapshot(next);
      return;
    }
    assert.deepEqual(
      { missing, stale },
      { missing: [], stale: [] },
      `${SNAPSHOT_PATH} non è allineato all'app: classifica le GET nuove ("tested", { "expect", "reason" } o { "skip" }) ` +
        'e togli quelle sparite (UPDATE_SNAPSHOTS=1 pnpm test test/smoke/admin-sweep.test.ts)',
    );
    const invalid = Object.entries(SNAPSHOT).filter(([, v]) => !isValidClassification(v)).map(([k]) => k);
    assert.deepEqual(invalid, [], 'classificazioni non valide (motivo di almeno 10 caratteri, expect fra 300 e 499)');
  });
});

describe('sweep delle GET admin', () => {
  for (const key of ROUTES) {
    const entry = SNAPSHOT[key] ?? 'tested';
    const skip = typeof entry === 'object' && 'skip' in entry ? entry.skip : false;
    const expected = typeof entry === 'object' && 'expect' in entry ? entry.expect : null;

    // Timeout: una route che non chiude la risposta (stream) fallisce invece di bloccare il run.
    test(key, { skip, timeout: 20_000 }, async () => {
      const { path, query, variants } = resolveRequest(key, fx.ids);
      const isList = !key.includes('/:');

      const anon = await api.get(path, { query });
      assert.equal(anon.status, 401, `${key} senza token deve rispondere 401, non ${anon.status}`);

      checkAdminResponse(key, isList, await api.get(path, { auth: 'admin', query }), expected, fx.secrets.values);
      for (const variant of variants) {
        const label = `${key}?${new URLSearchParams(variant).toString()}`;
        checkAdminResponse(label, isList, await api.get(path, { auth: 'admin', query: variant }), expected, fx.secrets.values);
      }
    });
  }
});
