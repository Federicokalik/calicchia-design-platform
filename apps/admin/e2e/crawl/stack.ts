/**
 * Stack leggero per l'esplorazione automatica dell'admin (e2e/crawl):
 * l'API vera (src/app.ts) sul database dei test, senza Radicale né job in
 * background, più un server di controllo su loopback che rilascia la sessione
 * admin. Il calendario resta nel modo "postgres" della baseline.
 *
 * Avvio (da apps/api, come lo stack degli e2e):
 *   TEST_DATABASE_URL=postgresql://caldes:caldes@localhost:5432/caldes_test \
 *   pnpm exec tsx --import ./test/helpers/preload.mjs ../admin/e2e/crawl/stack.ts
 *
 * I dati dimostrativi si caricano a parte con e2e/crawl/seed-demo.sql.
 * Porte: E2E_API_PORT (3001, destinazione del proxy /api di vite preview) e
 * E2E_CONTROL_PORT (3002).
 */

import '../../../api/test/helpers/env';
import '../stack/origins';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { runPendingMigrations } from '../../../api/src/lib/db-migrate';

// E2E_ADMIN_URL: origine da cui si apre l'admin (es. http://localhost:4173),
// per provare le passkey (WebAuthn vuole un dominio, non un IP). Va impostata
// prima di caricare l'app: Better Auth legge ADMIN_URL alla creazione.
if (process.env.E2E_ADMIN_URL) {
  process.env.ADMIN_URL = process.env.E2E_ADMIN_URL;
  process.env.CORS_ORIGINS = [process.env.E2E_ADMIN_URL, process.env.CORS_ORIGINS].filter(Boolean).join(',');
}
const { adminSessionCookies, app, ensureTestAdmin } = await import('../../../api/test/helpers/http');

const API_PORT = Number(process.env.E2E_API_PORT || 3001);
const CONTROL_PORT = Number(process.env.E2E_CONTROL_PORT || 3002);

async function main(): Promise<void> {
  await runPendingMigrations();
  await ensureTestAdmin();

  const requireFromApi = createRequire(new URL('../../../api/package.json', import.meta.url));
  const { serve } = (await import(pathToFileURL(requireFromApi.resolve('@hono/node-server')).href)) as {
    serve: (opts: { fetch: (req: Request) => Response | Promise<Response>; hostname: string; port: number }) => { close: () => void };
  };
  const apiServer = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: API_PORT });

  const control = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET' && path === '/health') return send(200, { ok: true });
      if (req.method === 'POST' && path === '/session') return send(200, { cookies: await adminSessionCookies() });
      return send(404, { error: 'not found' });
    })().catch((err) => {
      res.writeHead(500);
      res.end(String(err));
    });
  });
  control.listen(CONTROL_PORT, '127.0.0.1');

  const stop = () => {
    control.close();
    apiServer.close();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  console.log(`crawl stack: api http://127.0.0.1:${API_PORT}, control http://127.0.0.1:${CONTROL_PORT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
