/**
 * Consenso all'email marketing: double opt-in con prova, revoca unica e lista
 * di sistema "Newsletter" (migrazione 186).
 *
 * Revoca: ogni strada (link /api/mkt-track/u, link della newsletter e delle
 * sequenze dei lead, disiscrizione della Palette, preferenze pubbliche e del
 * portale, admin) passa da revokeEmailMarketing, che porta tutto nello
 * stesso stato:
 *   - i contatti marketing della persona: email_consent 'unsubscribed' e
 *     consent_revoked_at/_via;
 *   - mkt_suppression per ogni email (vale per tutte le campagne, anche se il
 *     contatto viene poi cancellato);
 *   - communication_preferences.email_marketing = false per i clienti e i
 *     lead della persona (righe create se mancano) e per le righe con la
 *     stessa email;
 *   - le sequenze dei lead in attesa chiuse.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from '../../db';

/** Chiave della lista di sistema della newsletter (mkt_lists.system_key). */
export const NEWSLETTER_LIST_KEY = 'newsletter';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string | null | undefined): value is string => !!value && UUID_RE.test(value);

export function normalizeEmail(email: string | null | undefined): string | null {
  const e = (email ?? '').trim().toLowerCase();
  return e ? e : null;
}

/** Id della lista "Newsletter" (creata dalla 186; ricreata se qualcuno l'ha eliminata). */
export async function ensureNewsletterList(): Promise<string> {
  const [found] = await sql<Array<{ id: string }>>`SELECT id FROM mkt_lists WHERE system_key = ${NEWSLETTER_LIST_KEY}`;
  if (found) return found.id;
  const [created] = await sql<Array<{ id: string }>>`
    INSERT INTO mkt_lists (name, description, kind, system_key)
    VALUES ('Newsletter', 'Iscritti alla newsletter con double opt-in (sito, brand kit della Palette di settore, link esterni).',
            'static', ${NEWSLETTER_LIST_KEY})
    ON CONFLICT (system_key) WHERE system_key IS NOT NULL DO UPDATE SET updated_at = mkt_lists.updated_at
    RETURNING id`;
  return created.id;
}

export async function addToNewsletterList(contactId: string, source: string): Promise<string> {
  const listId = await ensureNewsletterList();
  await sql`INSERT INTO mkt_list_members (list_id, contact_id, source)
            VALUES (${listId}, ${contactId}, ${source}) ON CONFLICT DO NOTHING`;
  return listId;
}

// ─── Double opt-in ───────────────────────────────

export interface OptinProof {
  ip: string | null;
  userAgent: string | null;
}

export type ConfirmOutcome =
  /** Prima conferma con prova registrata adesso. */
  | 'confirmed'
  /** La prova c'era già: niente da fare. */
  | 'already'
  /** Revocato, rimbalzato o in soppressione: la conferma non riattiva nulla. */
  | 'revoked'
  | 'invalid';

/**
 * Registra la conferma del double opt-in con la sua prova (data, IP e user
 * agent del clic). Il token del contatto cambia: il link vale una volta.
 * `wasUnconfirmed` serve ai trigger delle automazioni (contact_created), che
 * prima partivano solo al passaggio da 'unconfirmed'.
 */
export async function confirmDoubleOptin(
  contactId: string,
  proof: OptinProof,
): Promise<{ outcome: ConfirmOutcome; wasUnconfirmed: boolean }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tipo tx di postgres-js
  return sql.begin(async (tx: any) => {
    const [row] = await tx`
      SELECT c.email_consent, c.consent_revoked_at, c.optin_confirmed_at, c.optin_confirmed_ip,
             EXISTS (SELECT 1 FROM mkt_suppression s WHERE s.email_norm = c.email_norm) AS suppressed
      FROM mkt_contacts c WHERE c.id = ${contactId} AND c.email IS NOT NULL
      FOR UPDATE`;
    if (!row) return { outcome: 'invalid' as const, wasUnconfirmed: false };
    if (!['unconfirmed', 'confirmed'].includes(row.email_consent) || row.consent_revoked_at || row.suppressed) {
      return { outcome: 'revoked' as const, wasUnconfirmed: false };
    }
    if (row.optin_confirmed_at && row.optin_confirmed_ip) {
      return { outcome: 'already' as const, wasUnconfirmed: false };
    }
    await tx`
      UPDATE mkt_contacts SET
        email_consent = 'confirmed',
        optin_confirmed_at = now(),
        optin_confirmed_ip = ${proof.ip},
        optin_user_agent = ${proof.userAgent ? proof.userAgent.slice(0, 512) : null},
        consent_collected_at = COALESCE(consent_collected_at, now()),
        double_optin_token = gen_random_uuid(),
        updated_at = now()
      WHERE id = ${contactId}`;
    return { outcome: 'confirmed' as const, wasUnconfirmed: row.email_consent === 'unconfirmed' };
  });
}

/**
 * Serve una (nuova) email di conferma? Sì se il contatto non ha ancora la
 * prova e non ha revocato. Chi chiede l'iscrizione adesso la riceve anche se
 * risultava "confermato" senza prova (importato): è una risposta alla sua
 * richiesta, non un invio a freddo.
 */
export interface ConsentState {
  email_consent: string;
  consent_revoked_at: Date | string | null;
  optin_confirmed_at: Date | string | null;
  optin_confirmed_ip: string | null;
  suppressed?: boolean;
}

export function needsConfirmation(c: ConsentState): boolean {
  if (c.suppressed || c.consent_revoked_at) return false;
  if (!['unconfirmed', 'confirmed'].includes(c.email_consent)) return false;
  return !(c.optin_confirmed_at && c.optin_confirmed_ip);
}

// ─── Revoca unica ───────────────────────────────

export type RevokeVia = 'link' | 'newsletter' | 'sequenza' | 'palette' | 'preferenze' | 'portale' | 'admin';

/** updated_via di communication_preferences (valori già in uso dalla 096). */
const PREF_VIA: Record<RevokeVia, string> = {
  link: 'email-link',
  newsletter: 'email-link',
  sequenza: 'email-link',
  palette: 'email-link',
  preferenze: 'public-token',
  portale: 'portal',
  admin: 'admin',
};

export interface RevokeTarget {
  /** mkt_contacts.id */
  contactId?: string | null;
  email?: string | null;
  leadId?: string | null;
  customerId?: string | null;
  personId?: string | null;
}

export interface RevokeResult {
  /** Contatti passati adesso da consenso (anche non confermato) a revocato. */
  revoked: string[];
  emails: string[];
}

/**
 * Disiscrizione dall'email marketing da qualunque strada. Idempotente: una
 * seconda chiamata non cambia nulla e `revoked` torna vuoto. La soppressione
 * usa `reason` (manual quando l'admin elimina il contatto dall'Audience).
 */
export async function revokeEmailMarketing(
  target: RevokeTarget,
  opts: { via: RevokeVia; reason?: 'unsubscribed' | 'manual' },
): Promise<RevokeResult> {
  const via = opts.via;
  const reason = opts.reason ?? 'unsubscribed';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tipo tx di postgres-js
  return sql.begin(async (tx: any) => {
    const emails = new Set<string>();
    const contactIds = new Set<string>();
    const personIds = new Set<string>();
    const leadIds = new Set<string>();
    const customerIds = new Set<string>();
    const add = (set: Set<string>, v: string | null | undefined) => { if (v) set.add(v); };

    const email = normalizeEmail(target.email);
    add(emails, email);
    if (isUuid(target.contactId)) {
      add(contactIds, target.contactId);
      const [c] = await tx`SELECT email_norm, person_id, lead_id, customer_id FROM mkt_contacts WHERE id = ${target.contactId}`;
      if (c) {
        add(emails, c.email_norm);
        add(personIds, c.person_id);
        add(leadIds, c.lead_id);
        add(customerIds, c.customer_id);
      }
    }
    if (isUuid(target.leadId)) {
      add(leadIds, target.leadId);
      const [l] = await tx`
        SELECT person_id, COALESCE(converted_customer_id, customer_id) AS customer_id FROM leads
        WHERE id = ${target.leadId} AND anonymized_at IS NULL`;
      if (l) {
        add(personIds, l.person_id);
        add(customerIds, l.customer_id);
      }
    }
    const directCustomerIds: string[] = [];
    if (isUuid(target.customerId)) {
      // Opposizione del cliente (portale, link delle preferenze): vale per il
      // suo indirizzo e per chi lo rappresenta (referente, titolare, marketing).
      add(customerIds, target.customerId);
      directCustomerIds.push(target.customerId);
      const [cu] = await tx`SELECT email FROM customers WHERE id = ${target.customerId} AND anonymized_at IS NULL`;
      add(emails, normalizeEmail(cu?.email));
      for (const cp of await tx`
        SELECT person_id FROM customer_people
        WHERE customer_id = ${target.customerId} AND (is_primary OR roles && ARRAY['owner', 'marketing']::text[])`) {
        personIds.add(cp.person_id);
      }
    }
    if (isUuid(target.personId)) add(personIds, target.personId);

    // La stessa persona: le sue email e trattative, e i clienti che
    // rappresenta (non quelli di cui è solo destinataria delle fatture).
    if (emails.size) {
      for (const p of await tx`SELECT id FROM people WHERE email_norm = ANY(${[...emails]}::text[]) AND anonymized_at IS NULL`) {
        personIds.add(p.id);
      }
    }
    if (personIds.size) {
      const persons = [...personIds];
      for (const p of await tx`SELECT email_norm FROM people WHERE id = ANY(${persons}::uuid[]) AND email_norm IS NOT NULL`) emails.add(p.email_norm);
      for (const l of await tx`SELECT id FROM leads WHERE person_id = ANY(${persons}::uuid[]) AND anonymized_at IS NULL`) leadIds.add(l.id);
      for (const cp of await tx`
        SELECT customer_id FROM customer_people
        WHERE person_id = ANY(${persons}::uuid[]) AND (is_primary OR roles && ARRAY['owner', 'marketing']::text[])`) {
        customerIds.add(cp.customer_id);
      }
    }

    const emailList = [...emails];
    const rows = await tx`
      WITH target AS (
        SELECT id, email_consent FROM mkt_contacts
        WHERE id = ANY(${[...contactIds]}::uuid[])
           OR email_norm = ANY(${emailList}::text[])
           OR person_id = ANY(${[...personIds]}::uuid[])
           OR customer_id = ANY(${directCustomerIds}::uuid[])
        FOR UPDATE
      )
      UPDATE mkt_contacts c SET
        email_consent = CASE WHEN c.email_consent IN ('bounced', 'complained') THEN c.email_consent ELSE 'unsubscribed' END,
        consent_revoked_at = COALESCE(c.consent_revoked_at, now()),
        consent_revoked_via = COALESCE(c.consent_revoked_via, ${via}),
        updated_at = now()
      FROM target t
      WHERE c.id = t.id
        AND (c.email_consent IN ('unconfirmed', 'confirmed') OR c.consent_revoked_at IS NULL)
      RETURNING c.id, c.email_norm, t.email_consent AS before`;
    for (const r of rows) add(emails, r.email_norm);
    const allEmails = [...emails];

    if (allEmails.length) {
      await tx`
        INSERT INTO mkt_suppression (email_norm, reason)
        SELECT e, ${reason} FROM unnest(${allEmails}::text[]) AS e
        ON CONFLICT (email_norm) DO NOTHING`;
    }

    const prefVia = PREF_VIA[via];
    const customers = [...customerIds];
    const leads = [...leadIds];
    await tx`
      UPDATE communication_preferences
      SET email_marketing = false, updated_via = ${prefVia}, updated_at = now()
      WHERE (customer_id = ANY(${customers}::uuid[])
          OR lead_id = ANY(${leads}::uuid[])
          OR lower(btrim(email)) = ANY(${allEmails}::text[]))
        AND (email_marketing OR updated_via IS NULL)`;
    if (customers.length) {
      await tx`
        INSERT INTO communication_preferences (customer_id, email, email_marketing, updated_via)
        SELECT c.id, c.email, false, ${prefVia} FROM customers c
        WHERE c.id = ANY(${customers}::uuid[]) AND c.anonymized_at IS NULL
        ON CONFLICT (customer_id) DO NOTHING`;
    }
    if (leads.length) {
      await tx`
        INSERT INTO communication_preferences (lead_id, email, email_marketing, updated_via)
        SELECT l.id, l.email, false, ${prefVia} FROM leads l
        WHERE l.id = ANY(${leads}::uuid[]) AND l.anonymized_at IS NULL
        ON CONFLICT (lead_id) DO NOTHING`;
    }

    // Sequenze dei lead: gli step in attesa si chiudono, i successivi non
    // vengono più pianificati (lo step dopo nasce solo da un invio riuscito).
    await tx`
      UPDATE email_sequences SET sent_at = now()
      WHERE sent_at IS NULL AND contact_id IN (
        SELECT id FROM contacts
        WHERE lower(btrim(email)) = ANY(${allEmails}::text[]) OR lead_id = ANY(${leads}::uuid[]))`;

    return {
      revoked: rows.filter((r: { before: string }) => r.before === 'unconfirmed' || r.before === 'confirmed').map((r: { id: string }) => r.id),
      emails: allEmails,
    };
  });
}

/**
 * Il cliente riattiva l'email marketing dal portale (autenticato): la revoca
 * per disiscrizione dei suoi contatti decade e la base torna quella dei fatti
 * (cliente con acquisti, o double opt-in già provato). Non tocca rimbalzi,
 * segnalazioni di spam né eliminazioni dall'Audience (soppressione 'manual').
 */
export async function restoreEmailMarketingForCustomer(customerId: string): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tipo tx di postgres-js
  return sql.begin(async (tx: any) => {
    const persons: string[] = (await tx`
      SELECT person_id FROM customer_people
      WHERE customer_id = ${customerId} AND (is_primary OR roles && ARRAY['owner', 'marketing']::text[])`)
      .map((r: { person_id: string }) => r.person_id);
    const rows = await tx`
      UPDATE mkt_contacts SET
        email_consent = CASE WHEN optin_confirmed_at IS NOT NULL THEN 'confirmed' ELSE 'unconfirmed' END,
        consent_revoked_at = NULL,
        consent_revoked_via = NULL,
        updated_at = now()
      WHERE email_consent = 'unsubscribed'
        AND (customer_id = ${customerId}
             OR email_norm = (SELECT lower(btrim(email)) FROM customers WHERE id = ${customerId})
             OR person_id = ANY(${persons}::uuid[]))
      RETURNING email_norm`;
    const emails: string[] = rows.map((r: { email_norm: string | null }) => r.email_norm).filter(Boolean);
    if (emails.length) {
      await tx`DELETE FROM mkt_suppression WHERE reason = 'unsubscribed' AND email_norm = ANY(${emails}::text[])`;
    }
    // Le preferenze che la disiscrizione aveva spento sui lead della persona e
    // sulle righe con la stessa email (la riga del cliente l'ha già accesa il portale).
    await tx`
      UPDATE communication_preferences SET email_marketing = true, updated_via = 'portal', updated_at = now()
      WHERE email_marketing = false
        AND (lead_id IN (SELECT id FROM leads WHERE person_id = ANY(${persons}::uuid[]))
             OR lower(btrim(email)) = ANY(${emails}::text[]))`;
    return rows.length;
  });
}

// ─── Sequenze dei lead ───────────────────────────────

/**
 * Consenso per le email delle sequenze dei lead (audit, palette): `opposed` =
 * revoca, soppressione o "email marketing" disattivato nelle preferenze;
 * `consent` = base valida per le email promozionali (double opt-in con prova
 * o cliente che ha comprato) e nessuna opposizione.
 */
export async function leadSequenceConsent(row: { email: string; lead_id: string | null }): Promise<{ opposed: boolean; consent: boolean }> {
  const email = normalizeEmail(row.email);
  const leadId = isUuid(row.lead_id) ? row.lead_id : null;
  const [r] = await sql<Array<{ opposed: boolean; consent: boolean }>>`
    WITH lead AS (SELECT id, person_id FROM leads WHERE id = ${leadId}::uuid),
    person AS (
      SELECT person_id AS id FROM lead
      UNION SELECT id FROM people WHERE email_norm = ${email}
    ),
    opposed AS (
      SELECT EXISTS (SELECT 1 FROM mkt_suppression WHERE email_norm = ${email})
          OR EXISTS (SELECT 1 FROM mkt_contacts WHERE email IS NOT NULL AND email_norm = ${email}
                      AND (email_consent IN ('unsubscribed', 'bounced', 'complained') OR consent_revoked_at IS NOT NULL))
          OR EXISTS (
               SELECT 1 FROM communication_preferences cp
               WHERE cp.email_marketing = false AND cp.updated_via IS NOT NULL
                 AND (lower(btrim(cp.email)) = ${email}
                      OR cp.lead_id IN (SELECT id FROM leads WHERE id = ${leadId}::uuid OR person_id IN (SELECT id FROM person))
                      OR cp.customer_id IN (SELECT customer_id FROM customer_people WHERE person_id IN (SELECT id FROM person))))
          AS v
    )
    SELECT (SELECT v FROM opposed) AS opposed,
           NOT (SELECT v FROM opposed) AND (
             EXISTS (SELECT 1 FROM mkt_contacts mc WHERE mc.email IS NOT NULL AND mc.email_norm = ${email}
                      AND mkt_email_block_reason(mc) IS NULL)
             OR EXISTS (SELECT 1 FROM person p WHERE mkt_is_buyer(NULL, p.id, ${leadId}::uuid))
             OR (${leadId}::uuid IS NOT NULL AND mkt_is_buyer(NULL, NULL, ${leadId}::uuid))
           ) AS consent`;
  return { opposed: !!r?.opposed, consent: !!r?.consent };
}

function apiUrl(): string {
  return (process.env.API_URL || 'http://localhost:3001').replace(/\/$/, '');
}

function sequenceSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET richiesto per firmare i link di disiscrizione');
  return secret;
}

function sequenceSignature(contactId: string): Buffer {
  // Prefisso di dominio: la stessa chiave firma JWT, file privati e i link palette.
  return createHmac('sha256', sequenceSecret()).update(`lead-sequence-unsubscribe:${contactId.toLowerCase()}`).digest();
}

export function signLeadSequenceUnsubscribe(contactId: string): string {
  return sequenceSignature(contactId).toString('base64url');
}

export function verifyLeadSequenceUnsubscribe(contactId: string, token: string): boolean {
  if (!isUuid(contactId) || !token || token.length > 64) return false;
  let provided: Buffer;
  let expected: Buffer;
  try {
    provided = Buffer.from(token, 'base64url');
    expected = sequenceSignature(contactId);
  } catch {
    return false;
  }
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

/** Link di disiscrizione delle sequenze dei lead (id di `contacts`, firmato). */
export function leadSequenceUnsubscribeUrl(contactId: string): string {
  const params = new URLSearchParams({ c: contactId, t: signLeadSequenceUnsubscribe(contactId) });
  return `${apiUrl()}/api/mkt-track/sequenza?${params}`;
}

/** Disiscrizione dal messaggio del form (`contacts`): stessa revoca di tutte le altre strade. */
export async function revokeFromFormContact(contactId: string, via: RevokeVia): Promise<boolean> {
  const [c] = await sql<Array<{ email: string | null; lead_id: string | null }>>`
    SELECT email, lead_id FROM contacts WHERE id = ${contactId}::uuid`;
  if (!c) return false;
  await revokeEmailMarketing({ email: c.email, leadId: c.lead_id }, { via });
  return true;
}
