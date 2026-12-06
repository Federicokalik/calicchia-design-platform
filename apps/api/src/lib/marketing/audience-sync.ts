/**
 * Audience sync — proietta lead e clienti nell'audience marketing
 * (`mkt_contacts`). Gli iscritti alla newsletter vivono già lì (migrazione
 * 186): non c'è più una fonte separata da copiare.
 *
 * Invarianti:
 *  - ONE-WAY: lead e clienti restano la fonte; mkt_contacts è una proiezione.
 *  - IL CONSENSO NON SI CREA QUI: i contatti nascono 'unconfirmed' e senza
 *    prova. La base giuridica (consent_basis) la calcola il database: un lead
 *    non è inviabile, un cliente lo è se ha comprato (incasso o preventivo
 *    firmato), chiunque lo è dopo un double opt-in con prova.
 *  - ENRICHMENT-ONLY: i campi già valorizzati restano (COALESCE), le modifiche
 *    a mano dall'admin non vengono sovrascritte.
 *  - IDEMPOTENT: dedup sull'indice unico parziale di email_norm + ON CONFLICT.
 *  - Contatti eliminati a mano dall'Audience (soppressione 'manual') non
 *    vengono reimportati.
 *    Solo righe CON email (senza un arbitro sul telefono la sync duplicherebbe
 *    i contatti di solo telefono: quelli si aggiungono a mano).
 */

import { sql } from '../../db';
import { logger } from '../logger';
import { refreshConsentBasis } from './eligibility';

const log = logger.child({ scope: 'audience-sync' });

/** Sync leads → mkt_contacts (warm, senza consenso: non ricevono campagne). */
export async function syncFromLeads(): Promise<number> {
  const res = await sql`
    INSERT INTO mkt_contacts
      (email, first_name, phone, company, lead_id, email_consent,
       audience_type, consent_source, tags)
    SELECT l.email, l.name, l.phone, l.company, l.id,
      'unconfirmed', 'warm', COALESCE('lead:' || l.source, 'lead'),
      COALESCE(l.tags, '{}')
    FROM leads l
    WHERE l.email IS NOT NULL AND l.anonymized_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM mkt_suppression s WHERE s.email_norm = lower(btrim(l.email)) AND s.reason = 'manual')
    ON CONFLICT (email_norm) WHERE email IS NOT NULL DO UPDATE SET
      lead_id    = COALESCE(mkt_contacts.lead_id, EXCLUDED.lead_id),
      first_name = COALESCE(mkt_contacts.first_name, EXCLUDED.first_name),
      phone      = COALESCE(mkt_contacts.phone, EXCLUDED.phone),
      company    = COALESCE(mkt_contacts.company, EXCLUDED.company),
      updated_at = now()
  `;
  return res.count;
}

/** Sync customers → mkt_contacts (soft opt-in solo se hanno comprato: lo decide il database). */
export async function syncFromCustomers(): Promise<number> {
  const res = await sql`
    INSERT INTO mkt_contacts
      (email, first_name, phone, company, customer_id, email_consent,
       audience_type, consent_source)
    SELECT c.email, c.contact_name, c.phone, c.company_name, c.id,
      'unconfirmed', 'warm', 'customer'
    FROM customers c
    WHERE c.email IS NOT NULL AND c.anonymized_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM mkt_suppression s WHERE s.email_norm = lower(btrim(c.email)) AND s.reason = 'manual')
    ON CONFLICT (email_norm) WHERE email IS NOT NULL DO UPDATE SET
      customer_id = COALESCE(mkt_contacts.customer_id, EXCLUDED.customer_id),
      first_name  = COALESCE(mkt_contacts.first_name, EXCLUDED.first_name),
      phone       = COALESCE(mkt_contacts.phone, EXCLUDED.phone),
      company     = COALESCE(mkt_contacts.company, EXCLUDED.company),
      updated_at  = now()
  `;
  return res.count;
}

/**
 * Mirror the WhatsApp marketing opt-in/out from communication_preferences into
 * mkt_contacts.wa_consent, matched by the linked customer_id / lead_id (the
 * reliable keys). Contacts with no CRM link stay wa_consent='none' → not
 * broadcastable (correct: no explicit opt-in). The authoritative per-send check
 * still runs via canSendWhatsApp() at drain time.
 */
export async function syncWaConsent(): Promise<number> {
  const byCustomer = await sql`
    UPDATE mkt_contacts mc
    SET wa_consent = CASE WHEN cp.whatsapp_marketing THEN 'opted_in' ELSE 'opted_out' END,
        updated_at = now()
    FROM communication_preferences cp
    WHERE cp.customer_id IS NOT NULL AND cp.customer_id = mc.customer_id
      AND mc.wa_consent IS DISTINCT FROM (CASE WHEN cp.whatsapp_marketing THEN 'opted_in' ELSE 'opted_out' END)`;
  const byLead = await sql`
    UPDATE mkt_contacts mc
    SET wa_consent = CASE WHEN cp.whatsapp_marketing THEN 'opted_in' ELSE 'opted_out' END,
        updated_at = now()
    FROM communication_preferences cp
    WHERE cp.lead_id IS NOT NULL AND cp.lead_id = mc.lead_id
      AND mc.wa_consent IS DISTINCT FROM (CASE WHEN cp.whatsapp_marketing THEN 'opted_in' ELSE 'opted_out' END)`;
  return byCustomer.count + byLead.count;
}

/** Full audience sync — run by the cron. Each source is isolated so one failing
 *  source doesn't abort the others. */
export async function syncAudience(): Promise<void> {
  for (const [name, fn] of [
    ['leads', syncFromLeads],
    ['customers', syncFromCustomers],
    ['wa-consent', syncWaConsent],
    // Ultima: incassi e preventivi firmati del giorno cambiano la base.
    ['consent-basis', refreshConsentBasis],
  ] as const) {
    try {
      const n = await fn();
      log.info({ source: name, affected: n }, 'audience sync');
    } catch (err) {
      log.error({ err, source: name }, 'audience sync failed');
    }
  }
}
