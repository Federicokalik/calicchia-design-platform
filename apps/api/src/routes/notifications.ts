import { Hono } from 'hono';
import { sql } from '../db';
import { EVENT_CATALOG } from '../lib/notify';

type Env = { Variables: { user: { id: string; email?: string } } };

export const notifications = new Hono<Env>();

const UUID_RE = /^[0-9a-f-]{36}$/i;

function timeAgo(dateStr: string): string {
  const now = Date.now();
  const then = new Date(dateStr).getTime();
  const diffMs = now - then;
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'adesso';
  if (minutes < 60) return `${minutes} min fa`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h fa`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}g fa`;
  return new Date(dateStr).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
}

/** Eventi del catalogo con etichetta e gruppo: servono ai filtri dell'admin. */
notifications.get('/catalog', (c) => {
  const events = Object.entries(EVENT_CATALOG).map(([key, def]) => ({ key, label: def.label, group: def.group }));
  return c.json({ events });
});

/**
 * Preferenze per evento: canali esterni (Telegram, email) oltre alla
 * campanella, che è sempre attiva. Salvate in notification_preferences
 * (una riga per utente, preferences = { [event_key]: { telegram, email } }).
 * notify() legge quelle dell'admin principale.
 */
notifications.get('/preferences', async (c) => {
  const user = c.get('user') as { id: string };
  const [row] = await sql`
    SELECT preferences, email_enabled FROM notification_preferences WHERE user_id = ${user.id}
  ` as Array<{ preferences: Record<string, { telegram?: boolean; email?: boolean }> | null; email_enabled: boolean | null }>;
  const saved = row?.preferences ?? {};
  const events = Object.entries(EVENT_CATALOG).map(([key, def]) => ({
    key,
    label: def.label,
    group: def.group,
    default: { telegram: def.telegram, email: def.email },
    telegram: saved[key]?.telegram ?? def.telegram,
    email: saved[key]?.email ?? def.email,
  }));
  return c.json({ events, email_enabled: row?.email_enabled !== false });
});

notifications.put('/preferences', async (c) => {
  const user = c.get('user') as { id: string };
  const body = (await c.req.json().catch(() => null)) as {
    events?: Record<string, { telegram?: unknown; email?: unknown }>;
    email_enabled?: unknown;
  } | null;
  if (!body || typeof body !== 'object' || (body.events !== undefined && (typeof body.events !== 'object' || body.events === null))) {
    return c.json({ error: 'Formato non valido: { events: { [evento]: { telegram, email } }, email_enabled }' }, 400);
  }
  const prefs: Record<string, { telegram: boolean; email: boolean }> = {};
  for (const [key, value] of Object.entries(body.events ?? {})) {
    if (!(key in EVENT_CATALOG)) return c.json({ error: `Evento sconosciuto: ${key}` }, 400);
    if (typeof value?.telegram !== 'boolean' || typeof value?.email !== 'boolean') {
      return c.json({ error: `Per ${key} servono telegram ed email (true/false)` }, 400);
    }
    prefs[key] = { telegram: value.telegram, email: value.email };
  }
  if (body.email_enabled !== undefined && typeof body.email_enabled !== 'boolean') {
    return c.json({ error: 'email_enabled deve essere true o false' }, 400);
  }
  const emailEnabled = body.email_enabled === undefined ? null : body.email_enabled;
  await sql`
    INSERT INTO notification_preferences (user_id, preferences, email_enabled, in_app_enabled)
    VALUES (${user.id}, ${sql.json(prefs)}, ${emailEnabled ?? true}, true)
    ON CONFLICT (user_id) DO UPDATE SET
      preferences = notification_preferences.preferences || EXCLUDED.preferences,
      email_enabled = COALESCE(${emailEnabled}, notification_preferences.email_enabled),
      updated_at = NOW()
  `;
  return c.json({ success: true });
});

notifications.get('/', async (c) => {
  const user = c.get('user') as { id: string };
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') || '20') || 20, 1), 100);
  const offset = Math.max(parseInt(c.req.query('offset') || '0') || 0, 0);
  const unreadOnly = c.req.query('unread_only') === 'true';
  const archived = c.req.query('archived') === 'true';
  const type = c.req.query('type');
  const group = c.req.query('group');

  const groupKeys = group
    ? Object.entries(EVENT_CATALOG).filter(([, def]) => def.group === group).map(([key]) => key)
    : null;

  const unreadFilter = unreadOnly ? sql`AND read_at IS NULL` : sql``;
  const archivedFilter = archived ? sql`AND archived_at IS NOT NULL` : sql`AND archived_at IS NULL`;
  const typeFilter = type && type !== 'all' ? sql`AND COALESCE(event_key, type) = ${type}` : sql``;
  const groupFilter = groupKeys ? sql`AND COALESCE(event_key, type) = ANY(${groupKeys})` : sql``;

  const items = await sql`
    SELECT id, COALESCE(event_key, type) AS event_key, severity, title, message, action_url, action_label,
           entity_type, entity_id, read_at, archived_at, metadata, created_at,
           COUNT(*) OVER() AS _total_count
    FROM notifications
    WHERE user_id = ${user.id}
      ${archivedFilter} ${unreadFilter} ${typeFilter} ${groupFilter}
    ORDER BY created_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `;

  const count = items[0]?._total_count ? parseInt(items[0]._total_count as string) : 0;
  const enriched = items.map(({ _total_count: _t, ...n }) => ({
    ...n,
    event_label: EVENT_CATALOG[n.event_key as keyof typeof EVENT_CATALOG]?.label ?? null,
    time_ago: timeAgo(n.created_at as string),
  }));

  return c.json({ notifications: enriched, count, has_more: (offset + limit) < count });
});

notifications.get('/unread-count', async (c) => {
  const user = c.get('user') as { id: string };

  const [row] = await sql`
    SELECT COUNT(*) AS count FROM notifications
    WHERE user_id = ${user.id} AND read_at IS NULL AND archived_at IS NULL
  `;
  return c.json({ count: parseInt(row.count as string) || 0 });
});

notifications.patch('/:id/read', async (c) => {
  const user = c.get('user') as { id: string };
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'id non valido' }, 400);

  await sql`
    UPDATE notifications SET read_at = NOW()
    WHERE id = ${id} AND user_id = ${user.id} AND read_at IS NULL
  `;
  return c.json({ success: true });
});

notifications.patch('/:id/archive', async (c) => {
  const user = c.get('user') as { id: string };
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'id non valido' }, 400);

  await sql`
    UPDATE notifications SET archived_at = NOW(), read_at = COALESCE(read_at, NOW())
    WHERE id = ${id} AND user_id = ${user.id} AND archived_at IS NULL
  `;
  return c.json({ success: true });
});

notifications.post('/read-all', async (c) => {
  const user = c.get('user') as { id: string };

  await sql`
    UPDATE notifications SET read_at = NOW()
    WHERE user_id = ${user.id} AND read_at IS NULL
  `;
  return c.json({ success: true });
});
