import { Hono } from 'hono';

/**
 * Le milestone sono diventate le fasi del progetto (fase 7, migrazione 184):
 * /api/client-projects/:id/phases. Questa rotta risponde 410 per i client
 * rimasti indietro, invece di un 404 muto.
 */
export const milestones = new Hono();

milestones.all('*', (c) =>
  c.json({ error: 'Le milestone sono diventate le fasi del progetto: /api/client-projects/:id/phases' }, 410));
