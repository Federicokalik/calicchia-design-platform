/**
 * Newsletter — rotte pubbliche sottili sopra l'audience marketing
 * (mkt_contacts, migrazione 186). Restano per i link già spediti e per
 * eventuali client esterni; la gestione degli iscritti è nell'Audience
 * (filtro "lista Newsletter").
 *
 *   POST /subscribe            { email, name?, turnstile_token } → email di conferma
 *   GET  /confirm?token=       conferma del double opt-in (token vecchi di
 *                              newsletter_subscribers o del contatto)
 *   GET  /unsubscribe?token=   disiscrizione unica (token vecchi o del contatto)
 *
 * Rate limit in app.ts (POST 3 ogni 10 minuti, GET dei token 20 al minuto).
 */
import { Hono } from 'hono';
import { sql } from '../db';
import { captcha } from '../lib/captcha';
import { getClientIp } from '../lib/client-ip';
import { sendNewsletterConfirmEmail } from '../lib/email';
import { fireTrigger } from '../lib/marketing/automation';
import {
  addToNewsletterList, confirmDoubleOptin, isUuid, needsConfirmation, revokeEmailMarketing, type ConsentState,
} from '../lib/marketing/consent';
import { logger } from '../lib/logger';

const log = logger.child({ scope: 'newsletter' });

export const newsletter = new Hono();

const isValidEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 255;

/** Token di un link: prima quelli spediti prima della 186, poi quelli del contatto. */
async function resolveToken(token: string, kind: 'confirm' | 'unsubscribe'): Promise<{ contactId: string; legacy: boolean } | null> {
  const [legacy] = await sql<Array<{ contact_id: string }>>`
    SELECT contact_id FROM legacy_newsletter_tokens WHERE token = ${token}::uuid AND kind = ${kind}`;
  if (legacy) return { contactId: legacy.contact_id, legacy: true };
  const [ct] = kind === 'confirm'
    ? await sql<Array<{ id: string }>>`SELECT id FROM mkt_contacts WHERE double_optin_token = ${token}::uuid`
    : await sql<Array<{ id: string }>>`SELECT id FROM mkt_contacts WHERE unsubscribe_token = ${token}::uuid`;
  return ct ? { contactId: ct.id, legacy: false } : null;
}

newsletter.post('/subscribe', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body) return c.json({ error: 'Dati non validi' }, 400);
  const { email: rawEmail, name, turnstile_token } = body;
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';

  const clientIp = getClientIp(c);
  const userAgent = (c.req.header('user-agent') ?? '').slice(0, 512) || null;

  // Il site key 'newsletter_subscribe' non è più esposto dal sito: lo usa solo
  // un client esterno configurato (CAP_*/CAPTCHA_PROVIDER_NEWSLETTER_SUBSCRIBE).
  const captchaResult = await captcha.verify(turnstile_token || '', {
    remoteIp: clientIp ?? undefined,
    siteKeyId: 'newsletter_subscribe',
  });
  if (!captchaResult.ok) {
    return c.json({ error: 'Verifica anti-bot fallita. Ricarica la pagina e riprova.' }, 403);
  }
  if (!email) return c.json({ error: 'Email richiesta' }, 400);
  if (!isValidEmail(email)) return c.json({ error: 'Email non valida' }, 400);

  const cleanName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : null;
  // Richiesta registrata con la sua prova (IP, user agent, data); il consenso
  // nasce solo dalla conferma. Revoche e prove già raccolte non si toccano.
  const [contact] = await sql<Array<ConsentState & { id: string; double_optin_token: string }>>`
    INSERT INTO mkt_contacts
      (email, first_name, email_consent, audience_type, consent_source,
       consent_ip, consent_user_agent, consent_collected_at)
    VALUES (${email}, ${cleanName}, 'unconfirmed', 'warm', 'newsletter', ${clientIp}, ${userAgent}, now())
    ON CONFLICT (email_norm) WHERE email IS NOT NULL DO UPDATE SET
      first_name = COALESCE(mkt_contacts.first_name, EXCLUDED.first_name),
      consent_source = CASE WHEN mkt_contacts.optin_confirmed_at IS NULL AND mkt_contacts.consent_revoked_at IS NULL
        THEN EXCLUDED.consent_source ELSE mkt_contacts.consent_source END,
      consent_ip = CASE WHEN mkt_contacts.optin_confirmed_at IS NULL AND mkt_contacts.consent_revoked_at IS NULL
        THEN EXCLUDED.consent_ip ELSE mkt_contacts.consent_ip END,
      consent_user_agent = CASE WHEN mkt_contacts.optin_confirmed_at IS NULL AND mkt_contacts.consent_revoked_at IS NULL
        THEN EXCLUDED.consent_user_agent ELSE mkt_contacts.consent_user_agent END,
      consent_collected_at = CASE WHEN mkt_contacts.optin_confirmed_at IS NULL AND mkt_contacts.consent_revoked_at IS NULL
        THEN EXCLUDED.consent_collected_at ELSE mkt_contacts.consent_collected_at END,
      updated_at = now()
    RETURNING id, double_optin_token, email_consent, consent_revoked_at, optin_confirmed_at, optin_confirmed_ip,
      EXISTS (SELECT 1 FROM mkt_suppression s WHERE s.email_norm = mkt_contacts.email_norm) AS suppressed`;

  // Risposta sempre uguale (niente enumerazione degli indirizzi). Email di
  // conferma solo a chi non ha già la prova e non ha revocato; l'invio non
  // blocca la risposta.
  if (needsConfirmation(contact)) {
    sendNewsletterConfirmEmail({ to: email, confirmationToken: contact.double_optin_token, name: cleanName })
      .then((res) => {
        if (!res.success) log.warn({ err: res.error, via: res.via }, 'newsletter confirm email send failed');
      })
      .catch((err) => log.warn({ err }, 'newsletter confirm email threw'));
  }

  return c.json({ success: true, message: 'Iscrizione ricevuta. Controlla la tua email.' });
});

newsletter.get('/confirm', async (c) => {
  const token = c.req.query('token');
  if (!token) return c.json({ error: 'Token mancante' }, 400);
  if (!isUuid(token)) return c.json({ error: 'Token non valido o gia utilizzato' }, 404);

  const resolved = await resolveToken(token, 'confirm');
  if (!resolved) return c.json({ error: 'Token non valido o gia utilizzato' }, 404);

  const { outcome } = await confirmDoubleOptin(resolved.contactId, {
    ip: getClientIp(c),
    userAgent: c.req.header('user-agent') ?? null,
  });
  // Il link vale una volta: il token vecchio sparisce, quello del contatto è già cambiato.
  if (resolved.legacy) {
    await sql`DELETE FROM legacy_newsletter_tokens WHERE token = ${token}::uuid AND kind = 'confirm'`;
  }
  if (outcome !== 'confirmed') return c.json({ error: 'Token non valido o gia utilizzato' }, 404);

  const listId = await addToNewsletterList(resolved.contactId, 'newsletter');
  fireTrigger('contact_created', resolved.contactId).catch(() => {});
  fireTrigger('list_joined', resolved.contactId, { listId }).catch(() => {});
  return c.json({ success: true, message: 'Email confermata!' });
});

newsletter.get('/unsubscribe', async (c) => {
  const token = c.req.query('token');
  if (!token) return c.json({ error: 'Token mancante' }, 400);
  if (!isUuid(token)) return c.json({ error: 'Token non valido o gia utilizzato' }, 404);

  const resolved = await resolveToken(token, 'unsubscribe');
  if (!resolved) return c.json({ error: 'Token non valido o gia utilizzato' }, 404);

  // Revoca unica: contatto, soppressione, preferenze, sequenze dei lead (art. 21 GDPR).
  await revokeEmailMarketing({ contactId: resolved.contactId }, { via: 'newsletter' });
  return c.json({ success: true, message: 'Disiscrizione completata.' });
});
