/**
 * Screenshot dell'admin per il README (docs/screenshots/admin-*.png), sui
 * dati dimostrativi di e2e/readme/seed.ts: nessun dato reale.
 *
 * Prerequisiti, come per e2e/crawl:
 *   1. cd apps/api && TEST_DATABASE_URL=…/caldes_readme_test \
 *        pnpm exec tsx --import ./test/helpers/preload.mjs ../admin/e2e/readme/seed.ts
 *   2. stesso TEST_DATABASE_URL: pnpm exec tsx --import ./test/helpers/preload.mjs ../admin/e2e/crawl/stack.ts
 *   3. cd apps/admin && pnpm build && pnpm exec vite preview --port 4173 --strictPort
 *   4. pnpm --filter @calicchia/admin exec tsx e2e/readme/shots.ts
 *      (CHROMIUM_PATH=/percorso/chromium se la versione di Playwright del
 *      progetto non ha il suo browser installato)
 *
 * Le pagine pubbliche (sito, login) restano a scripts/readme-screenshots.mjs.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '@playwright/test';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:4173';
const CONTROL_URL = `http://127.0.0.1:${process.env.E2E_CONTROL_PORT || 3002}`;
const OUT = resolve(fileURLToPath(new URL('../../../../docs/screenshots', import.meta.url)));
const ids = JSON.parse(readFileSync(fileURLToPath(new URL('./.ids.json', import.meta.url)), 'utf8')) as Record<string, string>;

interface Shot {
  name: string;
  path: string;
  /** Testo che deve comparire prima dello scatto. */
  ready: string | RegExp;
  /** Testo da portare in alto prima dello scatto (sezioni sotto la piega). */
  scrollTo?: string | RegExp;
  /** Quale occorrenza di scrollTo (default la prima). */
  scrollNth?: number;
  public?: boolean;
}

const SHOTS: Shot[] = [
  { name: 'admin-home.png', path: '/', ready: /Oggi|Buongiorno|Buonasera|Ciao/ },
  { name: 'admin-preventivi.png', path: '/preventivi', ready: 'Sito vetrina con prenotazioni' },
  { name: 'admin-preventivo-firmato.png', path: `/preventivi/${ids.signedQuote}`, ready: 'Copia firmata', scrollTo: 'Piano dei pagamenti' },
  { name: 'admin-piano-rate.png', path: `/preventivi/${ids.draftQuote}/edit`, ready: 'E-commerce vini', scrollTo: 'Consigliata', scrollNth: 1 },
  { name: 'admin-firma-cliente.png', path: `/firma/${ids.viewedToken}`, ready: 'Restyling e SEO locale', scrollTo: /Scegli|modalità di pagamento/i, public: true },
  { name: 'admin-incassi.png', path: '/incassi', ready: 'Rinnovo hosting annuale' },
  { name: 'admin-cliente.png', path: `/clienti/${ids.customer}`, ready: 'Forno Aurora srl' },
  { name: 'admin-pipeline.png', path: '/pipeline', ready: 'Agriturismo Colle Alto' },
];

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  // Animazioni di ingresso e skeleton.
  await page.waitForTimeout(800);
}

async function main(): Promise<void> {
  const res = await fetch(`${CONTROL_URL}/session`, { method: 'POST' });
  const { cookies } = (await res.json()) as { cookies: Array<{ name: string; value: string }> };

  // CHROMIUM_PATH: un Chromium già installato quando la versione di Playwright del progetto non ha il suo.
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    colorScheme: 'light',
    locale: 'it-IT',
    timezoneId: 'Europe/Rome',
  });
  const host = new URL(BASE_URL).hostname;
  await context.addCookies(cookies.map(({ name, value }) => ({ name, value, domain: host, path: '/', httpOnly: true, secure: false, sameSite: 'Lax' as const })));
  // Niente tour né banner di benvenuto negli scatti.
  await context.addInitScript(() => {
    try {
      localStorage.setItem('theme', 'light');
      localStorage.setItem('onboarding-dismissed', '1');
      // Avviso "Knowledge base AI incompleta" (kb-missing-dialog.tsx): nei dati dimostrativi non c'è la KB.
      sessionStorage.setItem('kb-missing-dismissed', '1');
    } catch { /* storage non disponibile */ }
  });

  const failures: string[] = [];
  for (const shot of SHOTS) {
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}${shot.path}`, { waitUntil: 'domcontentloaded' });
      await page.getByText(shot.ready).locator('visible=true').first().waitFor({ timeout: 20_000 });
      await settle(page);
      if (shot.scrollTo) {
        const target = page.getByText(shot.scrollTo).locator('visible=true').nth(shot.scrollNth ?? 0);
        if (await target.count()) {
          await target.evaluate((el) => {
            const top = el.getBoundingClientRect().top + window.scrollY - 96;
            const scroller = document.querySelector('main') as HTMLElement | null;
            if (scroller && scroller.scrollHeight > scroller.clientHeight) scroller.scrollBy({ top: el.getBoundingClientRect().top - 96 });
            else window.scrollTo({ top });
          });
          await page.waitForTimeout(400);
        }
      }
      await page.screenshot({ path: resolve(OUT, shot.name), type: 'png' });
      console.log(`saved ${shot.name}`);
    } catch (err) {
      failures.push(`${shot.name}: ${(err as Error).message.split('\n')[0]}`);
      await page.screenshot({ path: resolve(OUT, `FAILED-${shot.name}`), type: 'png' }).catch(() => undefined);
    } finally {
      await page.close();
    }
  }
  await browser.close();
  if (failures.length) {
    console.error(`\nNon riusciti:\n${failures.join('\n')}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
