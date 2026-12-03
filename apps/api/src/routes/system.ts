/**
 * Sistema — stato dei job in background (pannello Impostazioni → Sistema).
 *
 *   GET /api/system/jobs                  ogni job: pianificazione, stato, ultimo run,
 *                                         ultimo successo e fallimento, fallimenti di
 *                                         fila, prossimo avvio
 *   GET /api/system/jobs/:name/runs?limit storico dei run (1-200, default 50)
 *
 * Solo admin (protectedPaths in app.ts). Le definizioni vengono dallo
 * scheduler (cron/index.ts), gli esiti da job_runs (lib/jobs/status.ts).
 */

import { Hono } from 'hono';
import { getCronEngineInfo, listCronJobs } from '../cron';
import { buildJobsOverview, listJobRuns } from '../lib/jobs/status';
import { fail } from '../lib/responses';

export const system = new Hono();

const JOB_NAME = /^[a-z0-9][a-z0-9-]{0,99}$/;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

system.get('/jobs', async (c) => {
  const overview = await buildJobsOverview(listCronJobs(), { engine: getCronEngineInfo() });
  return c.json(overview);
});

system.get('/jobs/:name/runs', async (c) => {
  const name = c.req.param('name');
  if (!JOB_NAME.test(name)) fail('Nome del job non valido', 400);

  const rawLimit = c.req.query('limit');
  let limit = DEFAULT_LIMIT;
  if (rawLimit !== undefined) {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1) fail('limit deve essere un intero positivo', 400);
    limit = Math.min(parsed, MAX_LIMIT);
  }

  const runs = await listJobRuns(name, limit);
  const known = listCronJobs().some((j) => j.name === name);
  if (!known && runs.length === 0) fail('Job sconosciuto', 404);
  return c.json({ job: name, limit, runs });
});
