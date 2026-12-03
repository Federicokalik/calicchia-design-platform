/**
 * notify(): il canale unico con cui un evento arriva all'admin.
 *
 * Prima ogni rotta decideva da sé: alcune mandavano solo Telegram (upload,
 * messaggi del portale), altre un'email, molte niente (pagamenti, firme dei
 * documenti, lead dall'embed); la campanella dell'admin non leggeva la tabella
 * notifications. Se il bot Telegram era giù, l'evento si perdeva.
 *
 * Ora per ogni evento:
 *  1. una riga in notifications per ogni admin (la campanella), con link
 *     diretto all'elemento e dedupe opzionale;
 *  2. Telegram ed email secondo il catalogo (lib/notify/catalog.ts) e le
 *     preferenze dell'utente; se Telegram è previsto ma fallisce, si ripiega
 *     sull'email;
 *  3. l'esito di ogni canale resta in notifications.channels;
 *  4. un evento in-process ('notification') per aggiornamenti in tempo reale.
 *
 * Non lancia mai: un errore di notifica non deve far fallire l'azione che
 * l'ha generata (upload, pagamento, firma…).
 */

import { EventEmitter } from 'node:events';
import { sql, jsonb } from '../../db';
import { logger } from '../logger';
import { EVENT_CATALOG, type EventKey, type NotifySeverity } from './catalog';

export { EVENT_CATALOG, type EventKey, type NotifySeverity } from './catalog';

const log = logger.child({ scope: 'notify' });

export interface NotifyInput {
  title: string;
  body?: string | null;
  /** Elemento a cui si riferisce (per filtri e link). */
  entity?: { type: string; id: string | null | undefined } | null;
  /** Percorso dell'admin da aprire (es. /progetti/<id>?tab=file-cliente). */
  url?: string | null;
  severity?: NotifySeverity;
  /** Stesso evento una volta sola: es. `quote:<id>:viewed`. */
  dedupeKey?: string | null;
  metadata?: Record<string, unknown>;
  /** Forza i canali esterni (es. false se la rotta manda già la sua email). */
  channels?: Partial<{ telegram: boolean; email: boolean }>;
}

export interface NotifyResult {
  created: number;
  deduped: boolean;
  channels: Record<string, string>;
}

export const notificationEvents = new EventEmitter();
notificationEvents.setMaxListeners(50);

interface AdminRecipient {
  id: string;
  email: string | null;
  preferences: Record<string, { telegram?: boolean; email?: boolean }> | null;
  email_enabled: boolean | null;
}

async function adminRecipients(): Promise<AdminRecipient[]> {
  return (await sql`
    SELECT u.id, u.email, np.preferences, np.email_enabled
    FROM users u
    LEFT JOIN notification_preferences np ON np.user_id = u.id
    WHERE u.role = 'admin'
    ORDER BY u.created_at ASC
  `) as AdminRecipient[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function adminUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  const base = (process.env.ADMIN_URL || '').replace(/\/$/, '');
  return base ? `${base}${path}` : null;
}

export async function notify(event: EventKey, input: NotifyInput): Promise<NotifyResult> {
  const result: NotifyResult = { created: 0, deduped: false, channels: {} };
  try {
    const def = EVENT_CATALOG[event];
    const severity = input.severity ?? def.severity;
    const entityId = input.entity?.id && UUID_RE.test(input.entity.id) ? input.entity.id : null;
    const recipients = await adminRecipients();

    const insertedIds: string[] = [];
    for (const r of recipients) {
      const rows = (await sql`
        INSERT INTO notifications ${sql({
          user_id: r.id,
          type: event,
          event_key: event,
          severity,
          title: input.title.slice(0, 300),
          message: input.body ?? null,
          action_url: input.url ?? null,
          entity_type: input.entity?.type ?? null,
          entity_id: entityId,
          dedupe_key: input.dedupeKey ?? null,
          metadata: jsonb(input.metadata ?? {}),
        })}
        ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
        RETURNING id
      `) as Array<{ id: string }>;
      if (rows[0]) insertedIds.push(rows[0].id);
    }
    result.created = insertedIds.length;
    result.channels.in_app = recipients.length ? 'ok' : 'nessun admin';

    // Evento già notificato (dedupe): niente secondi messaggi esterni.
    if (input.dedupeKey && recipients.length && insertedIds.length === 0) {
      result.deduped = true;
      return result;
    }

    // Preferenze: l'admin principale decide i canali esterni (sono condivisi).
    const prefs = recipients[0]?.preferences?.[event] ?? {};
    const wantTelegram = input.channels?.telegram ?? prefs.telegram ?? def.telegram;
    const emailEnabled = recipients[0]?.email_enabled !== false;
    let wantEmail = (input.channels?.email ?? prefs.email ?? def.email) && emailEnabled;

    const text = [input.body, adminUrl(input.url)].filter(Boolean).join('\n');

    if (wantTelegram) {
      try {
        const { notifyTelegram, isTelegramConfigured } = await import('../telegram');
        if (!isTelegramConfigured()) {
          result.channels.telegram = 'non configurato';
          wantEmail = emailEnabled; // ripiego: l'evento deve arrivare comunque
        } else if (await notifyTelegram(input.title, text)) {
          result.channels.telegram = 'ok';
        } else {
          result.channels.telegram = 'errore';
          wantEmail = emailEnabled;
        }
      } catch (err) {
        result.channels.telegram = 'errore';
        wantEmail = emailEnabled;
        log.warn({ err, event }, 'notify: telegram failed');
      }
    }

    if (wantEmail) {
      const to = process.env.ADMIN_EMAIL || recipients[0]?.email;
      if (!to) {
        result.channels.email = 'nessun destinatario';
      } else {
        try {
          const { sendEmail } = await import('../email');
          const link = adminUrl(input.url);
          const sent = await sendEmail({
            to,
            subject: input.title,
            text,
            html: `<p><strong>${escapeHtml(input.title)}</strong></p>${input.body ? `<p>${escapeHtml(input.body).replace(/\n/g, '<br>')}</p>` : ''}${link ? `<p><a href="${escapeHtml(link)}">Apri nell'admin</a></p>` : ''}`,
          });
          result.channels.email = sent.success ? 'ok' : `errore: ${sent.error ?? 'invio fallito'}`;
        } catch (err) {
          result.channels.email = 'errore';
          log.warn({ err, event }, 'notify: email failed');
        }
      }
    }

    if (insertedIds.length) {
      await sql`
        UPDATE notifications SET channels = ${jsonb(result.channels)}
        WHERE id = ANY(${insertedIds}::uuid[])
      `;
      notificationEvents.emit('notification', { event, title: input.title, ids: insertedIds });
    }
  } catch (err) {
    log.error({ err, event }, 'notify failed');
    result.channels.error = 'notify failed';
  }
  return result;
}
