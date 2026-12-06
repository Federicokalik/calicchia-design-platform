import { Hono } from 'hono';
import { z } from 'zod';
import { currentUserId } from '../lib/auth/current-user';
import { buildHome, markAttentionNotificationsRead } from '../lib/home';
import { parseOr400 } from '../lib/validation';

/**
 * Home dell'admin (fase 8): sostituisce /api/my-work, /api/inbox e gli
 * endpoint della dashboard che nessuno chiamava. La stessa risposta serve la
 * pagina Home e il menu "Da fare" della topbar (lib/home.ts).
 */
export const home = new Hono();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Id dell'admin per le notifiche; null per i token interni senza utente. */
function adminId(c: Parameters<typeof currentUserId>[0]): string | null {
  const id = currentUserId(c);
  return id && UUID_RE.test(id) ? id : null;
}

// GET /api/home — oggi (giorno di Roma), "Da guardare", trattative, scadenze.
home.get('/', async (c) => {
  return c.json(await buildHome(adminId(c)));
});

const seenSchema = z.object({
  notification_ids: z.array(z.string().uuid()).min(1).max(100),
}).strict();

// POST /api/home/seen — { notification_ids } dei messaggi o file del cliente
// aperti dalla Home: le notifiche corrispondenti diventano lette.
home.post('/seen', async (c) => {
  const userId = adminId(c);
  if (!userId) return c.json({ error: 'Utente non riconosciuto' }, 403);
  const body = parseOr400(seenSchema, await c.req.json().catch(() => null));
  const marked = await markAttentionNotificationsRead(userId, body.notification_ids);
  return c.json({ success: true, marked });
});
