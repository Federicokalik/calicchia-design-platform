/**
 * Public preferences endpoint — accesso senza login tramite preferences_token.
 *
 * Pattern: come un link di disiscrizione, ma granulare per canale/categoria.
 * "Email marketing" spento passa dalla revoca unica (lib/marketing/consent.ts).
 * Rate limit applicato in app.ts.
 *
 * GET   /api/preferences/:token  → ritorna riga corrente (404 se token invalido)
 * PATCH /api/preferences/:token  → aggiorna toggle (transactional non scrivibile)
 */

import { Hono } from 'hono';
import { sql } from '../db';
import { revokeEmailMarketing } from '../lib/marketing/consent';

export const preferencesPublic = new Hono();

const TOKEN_RE = /^[a-f0-9]{48}$/i;

interface PrefsRow {
  id: string;
  whatsapp_transactional: boolean;
  whatsapp_operational: boolean;
  whatsapp_marketing: boolean;
  email_operational: boolean;
  email_marketing: boolean;
  sms_transactional: boolean;
  preferences_token: string;
}

preferencesPublic.get('/:token', async (c) => {
  const token = c.req.param('token');
  if (!TOKEN_RE.test(token)) return c.json({ error: 'Not Found' }, 404);
  const rows = await sql`
    SELECT id, whatsapp_transactional, whatsapp_operational, whatsapp_marketing,
           email_operational, email_marketing, sms_transactional, preferences_token
    FROM communication_preferences
    WHERE preferences_token = ${token}
    LIMIT 1
  ` as PrefsRow[];
  if (!rows.length) return c.json({ error: 'Not Found' }, 404);
  return c.json({ preferences: rows[0] });
});

preferencesPublic.patch('/:token', async (c) => {
  const token = c.req.param('token');
  if (!TOKEN_RE.test(token)) return c.json({ error: 'Not Found' }, 404);
  const body = await c.req.json().catch(() => ({} as any));
  const allowed = ['whatsapp_operational', 'whatsapp_marketing', 'email_operational', 'email_marketing'] as const;
  const updates: Record<string, boolean> = {};
  for (const key of allowed) {
    if (typeof body[key] === 'boolean') updates[key as string] = body[key];
  }
  if (!Object.keys(updates).length) return c.json({ error: 'no_changes' }, 400);

  const updated = await sql`
    UPDATE communication_preferences
    SET ${sql(updates)}, updated_via = 'public-token', updated_at = now()
    WHERE preferences_token = ${token}
    RETURNING id, whatsapp_transactional, whatsapp_operational, whatsapp_marketing,
              email_operational, email_marketing, sms_transactional, preferences_token,
              customer_id, lead_id, email
  ` as Array<PrefsRow & { customer_id: string | null; lead_id: string | null; email: string | null }>;
  if (!updated.length) return c.json({ error: 'Not Found' }, 404);
  const { customer_id: customerId, lead_id: leadId, email, ...preferences } = updated[0];
  // "Email marketing" spento = disiscrizione unica (audience, soppressione,
  // sequenze dei lead). Riaccenderlo da un link non annulla una revoca: serve
  // un nuovo double opt-in (o il portale, per i clienti).
  if (updates.email_marketing === false) {
    await revokeEmailMarketing({ customerId, leadId, email }, { via: 'preferenze' });
  }
  return c.json({ preferences });
});
