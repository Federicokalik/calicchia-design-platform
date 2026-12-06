/**
 * Esplorazione automatica dell'admin: visita ogni rotta di App.tsx (una per
 * pagina, redirect esclusi), apre ogni tab e registra, per pagina e per
 * tab: errori di console, eccezioni JS, risposte /api >= 400, richieste
 * fallite, toast di errore, pagine vuote. Salva uno screenshot per stato.
 *
 * Non clicca azioni (salva, invia, elimina): solo navigazione e tab.
 *
 * Prerequisiti: stack (e2e/crawl/stack.ts) su 3001/3002 e admin buildato
 * servito da `vite preview` su 4173. Uscita in CRAWL_OUT (default
 * ./crawl-results): report.json, report.md, shots/*.png.
 *
 *   pnpm --filter @calicchia/admin exec tsx e2e/crawl/crawl.ts
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type ConsoleMessage, type Page, type Response } from '@playwright/test';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:4173';
const CONTROL_URL = `http://127.0.0.1:${process.env.E2E_CONTROL_PORT || 3002}`;
const OUT = resolve(process.env.CRAWL_OUT || 'crawl-results');
const SHOTS = join(OUT, 'shots');
const APP_TSX = resolve(new URL('../../src/App.tsx', import.meta.url).pathname);
const ONLY = process.env.CRAWL_ONLY ? new RegExp(process.env.CRAWL_ONLY) : null;

/** Id dei dati dimostrativi (seed-demo.sql) per i parametri delle rotte. */
const PARAMS: Record<string, string | null> = {
  'clienti/:id': '10000000-0000-4000-8000-000000000001',
  'progetti/:id': '20000000-0000-4000-8000-000000000002',
  'preventivi/:id': '30000000-0000-4000-8000-000000000001',
  'preventivi/:id/edit': '30000000-0000-4000-8000-000000000002',
  'blog/:id': 'd0000000-0000-4000-8000-000000000001',
  'portfolio/:id': 'e0000000-0000-4000-8000-000000000001',
  'notes/:id': 'a0000000-0000-4000-8000-000000000001',
};

/** Pagine di dettaglio aggiuntive (stessa rotta, dati diversi). */
const EXTRA_PATHS = [
  '/clienti/10000000-0000-4000-8000-000000000002',
  '/progetti/20000000-0000-4000-8000-000000000001',
  '/progetti/20000000-0000-4000-8000-000000000003',
  '/preventivi/30000000-0000-4000-8000-000000000002',
];

interface ApiError { method: string; url: string; status: number; body: string }
interface StateResult {
  label: string;
  screenshot: string;
  consoleErrors: string[];
  pageErrors: string[];
  apiErrors: ApiError[];
  failedRequests: string[];
  errorToasts: string[];
  empty: boolean;
  heading: string | null;
  ms: number;
}
interface PageResult { path: string; element: string; finalUrl: string; states: StateResult[]; dialogsOnLoad: string[] }

/**
 * Rotte protette di App.tsx. Le pagine sono componenti `React.lazy`
 * (`const XPage = page(() => import('@/pages/x'))`) montati come
 * `<Route path="x" element={<XPage …/>} />` dentro `<AppLayout />`; i
 * redirect (`element={<Navigate … />}`, es. /oggi → /) non sono pagine.
 */
function routesFromApp(): Array<{ path: string; element: string }> {
  const src = readFileSync(APP_TSX, 'utf8');
  const layoutAt = src.indexOf('<AppLayout />');
  if (layoutAt < 0) throw new Error('App.tsx: <AppLayout /> non trovato, il formato delle rotte è cambiato');
  const protectedPart = src.slice(layoutAt);
  const re = /<Route\s+(?:index\s+)?(?:path="([^"]*)"\s+)?element=\{<([A-Za-z]+)((?:\s+[a-zA-Z]+(?:="[^"]*")?)*)\s*\/>\}/g;
  const seen = new Set<string>();
  const out: Array<{ path: string; element: string }> = [];
  for (const m of protectedPart.matchAll(re)) {
    const path = m[1] ?? '';
    if (path === '*' || m[2] === 'Navigate') continue;
    const key = `${m[2]}${m[3].trim()}`;
    if (seen.has(key)) continue; // stessa pagina su più percorsi (es. editor nuovo/modifica)
    seen.add(key);
    let resolved = path;
    if (path.includes(':')) {
      const id = PARAMS[path];
      if (!id) continue;
      resolved = path.replace(/:[a-zA-Z]+/, id);
    }
    out.push({ path: `/${resolved}`, element: key });
  }
  return out;
}

function slug(s: string): string {
  return s.replace(/^\//, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/_+$/, '').slice(0, 80) || 'home';
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
  await page.waitForTimeout(400);
}

async function main(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const res = await fetch(`${CONTROL_URL}/session`, { method: 'POST' });
  const { cookies } = (await res.json()) as { cookies: Array<{ name: string; value: string }> };

  const browser = await chromium.launch({
    executablePath: process.env.E2E_CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'it-IT',
    timezoneId: 'Europe/Rome',
  });
  await context.addCookies(cookies.map(({ name, value }) => ({ name, value, domain: new URL(BASE_URL).hostname, path: '/', httpOnly: true, secure: false, sameSite: 'Lax' as const })));
  const page = await context.newPage();

  // Collettori condivisi, svuotati a ogni stato.
  let consoleErrors: string[] = [];
  let pageErrors: string[] = [];
  let apiErrors: ApiError[] = [];
  let failedRequests: string[] = [];
  const pending: Promise<void>[] = [];
  // Rumore dell'ambiente locale (build senza .env di produzione), non della UI.
  const NOISE = [/\[public-urls\] VITE_/];
  page.on('console', (msg: ConsoleMessage) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (NOISE.some((re) => re.test(text))) return;
    consoleErrors.push(text.slice(0, 300));
  });

  /** Chiude un dialog aperto senza azione dell'utente e ne restituisce il titolo. */
  const dismissDialogs = async (): Promise<string[]> => {
    const titles: string[] = [];
    for (let i = 0; i < 3; i++) {
      const dialog = page.locator('[role="dialog"]:visible, [role="alertdialog"]:visible').first();
      if (!(await dialog.count())) break;
      const title = (await dialog.locator('h2, [id$="-title"]').first().innerText({ timeout: 300 }).catch(() => '')) || 'dialog';
      titles.push(title.trim());
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
    }
    return titles;
  };
  page.on('pageerror', (err) => pageErrors.push(String(err.message).slice(0, 300)));
  page.on('response', (r: Response) => {
    const url = r.url();
    if (!url.includes('/api/') || r.status() < 400) return;
    pending.push((async () => {
      let body = '';
      try { body = (await r.text()).slice(0, 200); } catch { /* stream */ }
      apiErrors.push({ method: r.request().method(), url: url.replace(BASE_URL, ''), status: r.status(), body });
    })());
  });
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (url.includes('/api/')) failedRequests.push(`${req.method()} ${url.replace(BASE_URL, '')} — ${req.failure()?.errorText ?? ''}`);
  });

  const capture = async (label: string, file: string, started: number): Promise<StateResult> => {
    await Promise.all(pending.splice(0));
    const errorToasts = await page.locator('[data-sonner-toast][data-type="error"]').allInnerTexts().catch(() => []);
    const mainText = (await page.locator('main').innerText().catch(() => '')) || (await page.locator('body').innerText().catch(() => ''));
    const heading = await page.locator('h1').first().innerText({ timeout: 500 }).catch(() => null);
    const shot = join(SHOTS, `${file}.png`);
    await page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
    const state: StateResult = {
      label,
      screenshot: shot,
      consoleErrors,
      pageErrors,
      apiErrors,
      failedRequests,
      errorToasts: errorToasts.map((t) => t.slice(0, 200)),
      empty: mainText.trim().length < 40,
      heading: heading?.trim() || null,
      ms: Date.now() - started,
    };
    consoleErrors = []; pageErrors = []; apiErrors = []; failedRequests = [];
    return state;
  };

  const targets = [...routesFromApp(), ...EXTRA_PATHS.map((path) => ({ path, element: `extra:${path}` }))]
    .filter((t) => !ONLY || ONLY.test(t.path));
  const results: PageResult[] = [];

  for (const target of targets) {
    const started = Date.now();
    await page.goto(`${BASE_URL}${target.path}`, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await settle(page);
    const base = slug(target.path);
    const result: PageResult = { path: target.path, element: target.element, finalUrl: page.url().replace(BASE_URL, ''), states: [], dialogsOnLoad: [] };
    await page.screenshot({ path: join(SHOTS, `${base}__on-load.png`) }).catch(() => undefined);
    result.dialogsOnLoad = await dismissDialogs();
    result.states.push(await capture('pagina', base, started));

    const tabs = page.getByRole('tab');
    const count = await tabs.count();
    for (let i = 0; i < count; i++) {
      const tab = tabs.nth(i);
      if (!(await tab.isVisible().catch(() => false))) continue;
      const name = ((await tab.innerText().catch(() => `tab${i}`)) || `tab${i}`).replace(/\s+/g, ' ').trim();
      if ((await tab.getAttribute('aria-selected')) === 'true' && i === 0) continue;
      const t0 = Date.now();
      await tab.click({ timeout: 3_000 }).catch(() => undefined);
      await settle(page);
      result.states.push(await capture(`tab: ${name}`, `${base}__${slug(name)}`, t0));
    }
    results.push(result);
    const errs = result.states.reduce((n, s) => n + s.apiErrors.length + s.pageErrors.length + s.consoleErrors.length, 0);
    console.log(`${errs ? '✗' : '✓'} ${target.path} (${result.states.length} stati, ${errs} errori)`);
  }

  await browser.close();
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(results, null, 2));
  writeFileSync(join(OUT, 'report.md'), toMarkdown(results));
  console.log(`\nReport: ${join(OUT, 'report.md')}`);
}

function toMarkdown(results: PageResult[]): string {
  const lines: string[] = ['# Esplorazione admin', ''];
  const all = results.flatMap((r) => r.states.map((s) => ({ r, s })));
  const bad = all.filter(({ s }) => s.apiErrors.length || s.pageErrors.length || s.consoleErrors.length || s.errorToasts.length || s.empty || s.failedRequests.length);
  lines.push(`Pagine: ${results.length} · stati (pagine + tab): ${all.length} · stati con problemi: ${bad.length}`, '');
  const redirected = results.filter((r) => r.finalUrl.split('?')[0] !== r.path);
  if (redirected.length) {
    lines.push('## Redirect inattesi', '');
    for (const r of redirected) lines.push(`- \`${r.path}\` → \`${r.finalUrl}\``);
    lines.push('');
  }
  const dialogs = results.filter((r) => r.dialogsOnLoad.length);
  if (dialogs.length) {
    lines.push('## Dialog aperti al caricamento (senza azione dell\'utente)', '');
    for (const r of dialogs) lines.push(`- \`${r.path}\`: ${r.dialogsOnLoad.join(' · ')}`);
    lines.push('');
  }
  lines.push('## Problemi per pagina', '');
  for (const { r, s } of bad) {
    lines.push(`### ${r.path} — ${s.label}${s.heading ? ` («${s.heading}»)` : ''}`);
    if (s.empty) lines.push('- pagina vuota');
    for (const e of s.apiErrors) lines.push(`- API ${e.status} ${e.method} \`${e.url}\` — ${e.body.replace(/\s+/g, ' ')}`);
    for (const e of s.failedRequests) lines.push(`- richiesta fallita: ${e}`);
    for (const e of s.pageErrors) lines.push(`- eccezione JS: ${e}`);
    for (const e of s.consoleErrors) lines.push(`- console: ${e}`);
    for (const e of s.errorToasts) lines.push(`- toast errore: ${e}`);
    lines.push(`- screenshot: ${s.screenshot}`, '');
  }
  return lines.join('\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
