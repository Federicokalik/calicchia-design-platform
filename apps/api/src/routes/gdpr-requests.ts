import { type Context, Hono } from 'hono';
import { sql } from '../db';
import { authMiddleware } from '../middleware/auth';
import { captcha } from '../lib/captcha';
import { getClientIp } from '../lib/client-ip';
import { sendEmail } from '../lib/email';
import { calendarErase, type CalendarErasureReport, normalizeErasureEmail } from '../lib/calendar/gdpr';
import { renderGdprRequestEmail } from '../templates/gdpr-request';
import { logger } from '../lib/logger';

const log = logger.child({ scope: 'gdpr' });

/** Attore della cancellazione del calendario (admin:<id>), dal JWT impostato da authMiddleware. */
function adminActor(c: Context): string {
  const user = (c.get as (key: string) => unknown)('user') as { id?: string } | undefined;
  return user?.id ? `admin:${user.id}` : 'admin';
}

export const gdprRequests = new Hono();

const isValidEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 255;

const VALID_TYPES = ['access', 'rectification', 'erasure', 'restriction', 'portability', 'objection'] as const;

const TYPE_LABELS: Record<string, string> = {
  access: 'Accesso ai dati',
  rectification: 'Rettifica',
  erasure: 'Cancellazione',
  restriction: 'Limitazione',
  portability: 'Portabilità',
  objection: 'Opposizione',
};

// ─── Public: Submit GDPR request ───────────────────────────────

gdprRequests.post('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body) return c.json({ error: 'Dati non validi' }, 400);
  const { email, name, request_type, message, turnstile_token } = body;

  // Captcha verification (siteKeyId binds token to the GDPR request form)
  const captchaResult = await captcha.verify(turnstile_token || '', {
    remoteIp: getClientIp(c) ?? undefined,
    siteKeyId: 'gdpr_request',
  });
  if (!captchaResult.ok) {
    return c.json({ error: 'Verifica anti-bot fallita. Ricarica la pagina e riprova.' }, 403);
  }

  if (!email || !isValidEmail(email)) {
    return c.json({ error: 'Email non valida' }, 400);
  }
  if (!request_type || !VALID_TYPES.includes(request_type)) {
    return c.json({ error: 'Tipo di richiesta non valido' }, 400);
  }
  if (typeof name === 'string' && name.length > 100) {
    return c.json({ error: 'Nome troppo lungo' }, 400);
  }
  if (typeof message === 'string' && message.length > 2000) {
    return c.json({ error: 'Messaggio troppo lungo' }, 400);
  }

  // Normalize case so the erase/export matching (below) reliably finds the row.
  const normEmail = String(email).trim().toLowerCase();

  const [inserted] = await sql`
    INSERT INTO gdpr_requests (email, name, request_type, message)
    VALUES (${normEmail}, ${name || null}, ${request_type}, ${message || null})
    RETURNING id
  `;

  // Notify admin (standard transport — SMTP)
  // ADMIN_EMAIL, altrimenti l'email del profilo aziendale (nessun indirizzo nel codice).
  const adminEmail = process.env.ADMIN_EMAIL || await import('../lib/company-profile')
    .then((m) => m.loadCompanyProfile())
    .then((p) => p.email)
    .catch(() => '');
  // Senza destinatario resta la campanella qui sotto.
  if (adminEmail) {
    renderGdprRequestEmail({
      requestType: request_type as 'access' | 'erasure' | 'rectification' | 'portability' | 'objection' | 'restriction',
      email,
      fullName: name ?? null,
      message: message ?? null,
      requestId: String(inserted.id),
    })
      .then(({ subject, html, text }) => sendEmail({ to: adminEmail, subject, html, text }))
      .catch((err) => log.error({ err }, 'Email notify failed'));
  } else {
    log.warn('richiesta GDPR: email all’admin non inviata (ADMIN_EMAIL ed email del profilo vuote)');
  }

  // Campanella + Telegram: la scadenza legale è di 30 giorni (l'email
  // dettagliata parte qui sopra).
  const { notify } = await import('../lib/notify');
  await notify('gdpr.request', {
    title: `Richiesta GDPR (${request_type}) da ${normEmail}`,
    body: 'Risposta dovuta entro 30 giorni.',
    entity: { type: 'gdpr_request', id: String(inserted.id) },
    url: '/privacy/gdpr-requests',
    channels: { email: false },
  });

  return c.json({ success: true, message: 'Richiesta inviata. Riceverai riscontro entro 30 giorni.' });
});

// ─── Admin: List GDPR requests ─────────────────────────────────

gdprRequests.get('/', authMiddleware, async (c) => {
  const status = c.req.query('status');
  const statusFilter = status && status !== 'all'
    ? sql`AND status = ${status}`
    : sql``;

  const requests = await sql`
    SELECT * FROM gdpr_requests
    WHERE 1=1 ${statusFilter}
    ORDER BY created_at DESC
    LIMIT 200
  `;

  const stats = await sql`
    SELECT status, COUNT(*)::int AS count
    FROM gdpr_requests
    GROUP BY status
  `;

  return c.json({ requests, stats });
});

// ─── Admin: Update GDPR request status ─────────────────────────

gdprRequests.put('/:id', authMiddleware, async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json();
  const { status, admin_notes } = body;

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (status) updates.status = status;
  if (admin_notes !== undefined) updates.admin_notes = admin_notes;
  if (status === 'completed') updates.completed_at = new Date().toISOString();

  const [updated] = await sql`
    UPDATE gdpr_requests
    SET ${sql(updates)}
    WHERE id = ${id}
    RETURNING *
  `;

  if (!updated) return c.json({ error: 'Richiesta non trovata' }, 404);
  return c.json({ request: updated });
});

// ─── Audience marketing dell'interessato ──

/** Persone dell'interessato: per email e per le sue trattative (anche arrivate col solo telefono). */
async function marketingPersonIds(email: string, leadIds: string[]): Promise<string[]> {
  const rows = await sql<Array<{ id: string }>>`
    SELECT id FROM people WHERE email_norm = ${email}
    UNION
    SELECT person_id FROM leads WHERE id = ANY(${leadIds}::uuid[]) AND person_id IS NOT NULL`;
  return rows.map((r) => r.id);
}

/**
 * Condizione sui contatti marketing dell'interessato (colonne di mkt_contacts
 * non qualificate): email, cliente, lead, persona e, per i contatti senza
 * email, il telefono della persona. Nuovo frammento a ogni chiamata.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mktContactsOf(q: any, email: string, customerIds: string[], leadIds: string[], personIds: string[]): any {
  return q`(email_norm = ${email}
    OR customer_id = ANY(${customerIds}::uuid[])
    OR lead_id = ANY(${leadIds}::uuid[])
    OR person_id = ANY(${personIds}::uuid[])
    OR (email IS NULL AND norm_phone(phone) IN (
          SELECT phone_e164 FROM people WHERE id = ANY(${personIds}::uuid[]) AND phone_e164 IS NOT NULL)))`;
}

// ─── Admin: Export user data (for access/portability requests) ──

gdprRequests.get('/export/:email', authMiddleware, async (c) => {
  const email = decodeURIComponent(c.req.param('email')).trim().toLowerCase();

  // Lookup customer/lead for cross-channel data (WhatsApp conversations linkate).
  const linked = await sql`
    SELECT id, 'customer' AS kind FROM customers WHERE LOWER(email) = ${email}
    UNION
    SELECT id, 'lead' AS kind FROM leads WHERE LOWER(email) = ${email}
    UNION
    -- Fase 5: anche le trattative della persona arrivate con un altro canale (telefono).
    SELECT l.id, 'lead' AS kind FROM leads l JOIN people p ON p.id = l.person_id WHERE p.email_norm = ${email}
  ` as Array<{ id: string; kind: 'customer' | 'lead' }>;
  const customerIds = linked.filter(r => r.kind === 'customer').map(r => r.id);
  const leadIds = linked.filter(r => r.kind === 'lead').map(r => r.id);
  const personIds = await marketingPersonIds(email, leadIds);

  const anyLinked = customerIds.length > 0 || leadIds.length > 0;
  const [
    contacts,
    waConvs,
    waMessages,
    commPrefs,
    customerRows,
    leadRows,
    mktContacts,
    paletteKits,
    mktConsentReport,
    geoAudits,
    quotes,
    invoices,
    einvoices,
    proformas,
    payments,
  ] = await Promise.all([
    sql`SELECT name, email, phone, company, message, services, sectors, wants_call, wants_meet, source_page, brand_palette, created_at FROM contacts WHERE LOWER(email) = ${email}`,
    customerIds.length || leadIds.length
      ? sql`SELECT id, chat_id, phone, contact_name, customer_id, lead_id, ai_mode, last_message_at, created_at
            FROM whatsapp_conversations
            WHERE (customer_id = ANY(${customerIds as any}) OR lead_id = ANY(${leadIds as any}))`
      : Promise.resolve([] as any[]),
    customerIds.length || leadIds.length
      ? sql`SELECT m.id, m.conversation_id, m.direction, m.category, m.type, m.body, m.created_at
            FROM whatsapp_messages m
            JOIN whatsapp_conversations c ON c.id = m.conversation_id
            WHERE (c.customer_id = ANY(${customerIds as any}) OR c.lead_id = ANY(${leadIds as any}))
            ORDER BY m.created_at`
      : Promise.resolve([] as any[]),
    sql`SELECT customer_id, lead_id, email, phone,
               whatsapp_transactional, whatsapp_operational, whatsapp_marketing,
               email_operational, email_marketing, sms_transactional,
               updated_via, updated_at
        FROM communication_preferences
        WHERE LOWER(email) = ${email}
           OR customer_id = ANY(${customerIds as any})
           OR lead_id = ANY(${leadIds as any})`,
    // Anagrafiche e dati principali: l'export (art. 15/20) li ometteva, cioè
    // proprio i dati che riguardano di più l'interessato.
    customerIds.length
      ? sql`SELECT id, company_name, contact_name, email, phone, billing_address, billing_emails, vat_number, fiscal_code, sdi_code, pec, notes, tags, status, created_at, updated_at
            FROM customers WHERE id = ANY(${customerIds as any})`
      : Promise.resolve([] as any[]),
    leadIds.length
      ? sql`SELECT id, name, email, phone, company, source, status, notes, tags, gdpr_consent, consent_ip, brand_palette, created_at, updated_at
            FROM leads WHERE id = ANY(${leadIds as any})`
      : Promise.resolve([] as any[]),
    // Audience marketing (iscritti alla newsletter compresi, migrazione 186):
    // anche i contatti della persona senza email (solo telefono).
    sql`SELECT email, phone, first_name, last_name, company, role, website, industry, city, country,
               email_consent, consent_basis, wa_consent, consent_source, consent_collected_at, consent_ip,
               consent_user_agent, optin_confirmed_at, optin_confirmed_ip, optin_user_agent,
               consent_revoked_at, consent_revoked_via, tags, status, created_at, updated_at
        FROM mkt_contacts
        WHERE ${mktContactsOf(sql, email, customerIds, leadIds, personIds)}`,
    // Brand kit della Palette di settore: cade in cascata con mkt_contacts
    // nella cancellazione, qui solo l'export.
    sql`SELECT r.palette, r.locale, r.sector_label, r.consent_version, r.request_ip, r.created_at,
               r.confirmed_at, r.confirm_ip, r.sent_at
        FROM palette_kit_requests r
        WHERE r.contact_id IN (SELECT id FROM mkt_contacts WHERE ${mktContactsOf(sql, email, customerIds, leadIds, personIds)})
        ORDER BY r.created_at`,
    sql`SELECT kind, email, detail, created_at FROM mkt_consent_migration_report
        WHERE lower(email) = ${email}
           OR contact_id IN (SELECT id FROM mkt_contacts WHERE ${mktContactsOf(sql, email, customerIds, leadIds, personIds)})
        ORDER BY created_at`,
    sql`SELECT url, score, email, locale, ip, created_at
        FROM geo_audits
        WHERE LOWER(email) = ${email} OR lead_id = ANY(${leadIds as any})`,
    anyLinked
      ? sql`SELECT id, title, total, status, created_at FROM quotes
            WHERE customer_id = ANY(${customerIds as any}) OR lead_id = ANY(${leadIds as any})
            ORDER BY created_at`
      : Promise.resolve([] as any[]),
    customerIds.length
      ? sql`SELECT id, invoice_number, issue_date, total, status FROM invoices
            WHERE customer_id = ANY(${customerIds as any}) ORDER BY issue_date`
      : Promise.resolve([] as any[]),
    // Fase 8: le fatture vere (elettroniche) e la loro copia dei dati del
    // cliente, le proforma e gli incassi: prima l'export li ometteva.
    customerIds.length
      ? sql`SELECT id, document_type, number, issue_date, status, total_cents, customer_snapshot, sdi_state
            FROM e_invoices WHERE customer_id = ANY(${customerIds as any}) AND status <> 'draft'
            ORDER BY issue_date`
      : Promise.resolve([] as any[]),
    customerIds.length
      ? sql`SELECT id, number, issue_date, due_date, status, total_cents, customer_snapshot, paid_at
            FROM proformas WHERE customer_id = ANY(${customerIds as any}) AND status <> 'draft'
            ORDER BY issue_date`
      : Promise.resolve([] as any[]),
    customerIds.length
      ? sql`SELECT id, amount_cents, refunded_cents, currency, received_on, method, payer_name, payer_email, description, voided_at
            FROM payments WHERE customer_id = ANY(${customerIds as any}) OR LOWER(payer_email) = ${email}
            ORDER BY received_on`
      : sql`SELECT id, amount_cents, refunded_cents, currency, received_on, method, payer_name, payer_email, description, voided_at
            FROM payments WHERE LOWER(payer_email) = ${email} ORDER BY received_on`,
  ]);

  return c.json({
    export_date: new Date().toISOString(),
    email,
    customers: customerRows,
    leads: leadRows,
    contacts,
    marketing_contacts: mktContacts,
    marketing_consent_report: mktConsentReport,
    palette_brand_kits: paletteKits,
    geo_audits: geoAudits,
    quotes,
    invoices,
    e_invoices: einvoices,
    proformas,
    payments,
    whatsapp_conversations: waConvs,
    whatsapp_messages: waMessages,
    communication_preferences: commPrefs,
    note: 'Analytics data is anonymized and cannot be linked to individual users.',
  });
});

// ─── Admin: Erase user data (for erasure requests) ─────────────

// GDPR-03 — Erasure policy. Three categories, applied atomically:
//
//  • DELETE — pure-PII records with no retention obligation:
//      contacts, communication_preferences,
//      whatsapp_conversations (whatsapp_messages cascade), portal_login_events,
//      mkt_contacts (audience marketing con gli iscritti alla newsletter, anche
//      per persona e telefono; palette_kit_requests e token in cascata),
//      mkt_consent_migration_report.
//      geo_audits: email e IP azzerati.
//
//  • ANONYMIZE — records that cannot be deleted because fiscal/contractual
//      children (invoices, payments, quotes) reference them under a 10-year
//      legal retention obligation, and the FKs are RESTRICT/NO ACTION/CASCADE
//      (a hard DELETE would either be blocked or destroy fiscal records):
//      customers, leads. Identifying fields are overwritten; the row and its
//      fiscal links survive in anonymized form.
//
//  • RETAINED / MANUAL — not touched here, surfaced in the response:
//      invoices/e_invoices/proformas/payments/quotes (legal retention: le
//      fatture elettroniche tengono la loro copia dei dati), email_messages (mailbox
//      correspondence — controller's business record, manual review),
//      client_uploads files on storage, and the Stripe customer (separate
//      processor). cookie_consents/analytics hold no person-linkable PII.
//
//  • CALENDARIO (fase F3, lib/calendar/gdpr.ts calendarErase): prenotazioni
//      anonimizzate, proiezioni ridotte a "Prenotazione", email tolta dagli
//      eventi e dagli audit, ledger e righe dello strumento di migrazione
//      redatti, versioni dell'indice cancellate, riscrittura su Radicale
//      accodata. Gira dopo la transazione principale ed è idempotente: se
//      fallisce la risposta è 500 e la richiesta si può ripetere.
gdprRequests.delete('/erase/:email', authMiddleware, async (c) => {
  const email = decodeURIComponent(c.req.param('email')).trim().toLowerCase();
  // Un'email vuota o generica farebbe corrispondere qualsiasi testo nella ricerca del calendario.
  if (!normalizeErasureEmail(email)) return c.json({ error: 'Email non valida' }, 400);

  // Resolve linked records BEFORE anonymizing (anonymization changes the email).
  const linked = await sql`
    SELECT id, 'customer' AS kind FROM customers WHERE LOWER(email) = ${email}
    UNION
    SELECT id, 'lead' AS kind FROM leads WHERE LOWER(email) = ${email}
    UNION
    -- Fase 5: anche le trattative della persona arrivate con un altro canale (telefono).
    SELECT l.id, 'lead' AS kind FROM leads l JOIN people p ON p.id = l.person_id WHERE p.email_norm = ${email}
  ` as Array<{ id: string; kind: 'customer' | 'lead' }>;
  const customerIds = linked.filter(r => r.kind === 'customer').map(r => r.id);
  const leadIds = linked.filter(r => r.kind === 'lead').map(r => r.id);
  // Prima dell'anonimizzazione delle persone (che toglie email e telefono).
  const personIds = await marketingPersonIds(email, leadIds);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await sql.begin(async (tx: any) => {
    const deletedContacts = await tx`DELETE FROM contacts WHERE LOWER(email) = ${email} RETURNING id`;
    const deletedPrefs = await tx`
      DELETE FROM communication_preferences
      WHERE LOWER(email) = ${email}
         OR customer_id = ANY(${customerIds as any})
         OR lead_id = ANY(${leadIds as any}) RETURNING id`;
    const deletedWaConvs = customerIds.length || leadIds.length
      ? await tx`
          DELETE FROM whatsapp_conversations
          WHERE customer_id = ANY(${customerIds as any})
             OR lead_id = ANY(${leadIds as any}) RETURNING id`
      : [];
    const deletedLoginEvents = await tx`
      DELETE FROM portal_login_events
      WHERE LOWER(email) = ${email} OR customer_id = ANY(${customerIds as any}) RETURNING id`;
    // Audience marketing (iscritti alla newsletter compresi): senza questo
    // l'interessato restava contatto e continuava a ricevere campagne. Anche i
    // contatti della persona senza email (solo telefono). Le cascade coprono
    // liste, messaggi, automazioni, brand kit e token della newsletter; le
    // fonti della sync notturna (clienti e lead anonimizzati) non hanno più
    // l'email, quindi non viene reinserito.
    const deletedMktContacts = await tx`
      DELETE FROM mkt_contacts
      WHERE ${mktContactsOf(tx, email, customerIds, leadIds, personIds)} RETURNING id`;
    const deletedConsentReport = await tx`
      DELETE FROM mkt_consent_migration_report WHERE lower(email) = ${email} RETURNING id`;
    const anonGeoAudits = await tx`
      UPDATE geo_audits SET email = NULL, ip = NULL
      WHERE LOWER(email) = ${email} OR lead_id = ANY(${leadIds as any}) RETURNING id`;

    // Anonymize customers — keep the row (fiscal children) but strip PII.
    const anonCustomers = customerIds.length
      ? await tx`
          UPDATE customers SET
            contact_name = 'Dato cancellato (GDPR)',
            company_name = NULL,
            email = 'erased-' || id::text || '@deleted.invalid',
            phone = NULL,
            billing_address = '{}'::jsonb,
            billing_emails = '{}'::text[],
            vat_number = NULL,
            fiscal_code = NULL,
            sdi_code = NULL,
            pec = NULL,
            notes = NULL,
            tags = '[]'::jsonb,
            portal_access_code_hash = NULL,
            portal_access_code_prefix = NULL,
            -- Invalida i JWT del portale ancora validi (fino a 30 giorni).
            session_version = session_version + 1,
            anonymized_at = NOW(),
            updated_at = NOW()
          WHERE id = ANY(${customerIds as any}) RETURNING id`
      : [];
    // L'interessato può essere un destinatario amministrativo di un ALTRO
    // cliente (es. il Gmail personale nei billing_emails di un'azienda): il
    // suo indirizzo esce dall'elenco, il cliente resta.
    const strippedBillingEmails = await tx`
      UPDATE customers
      SET billing_emails = ARRAY(SELECT e FROM unnest(billing_emails) AS e WHERE lower(e) <> ${email}),
          updated_at = NOW()
      WHERE EXISTS (SELECT 1 FROM unnest(billing_emails) AS e WHERE lower(e) = ${email})
      RETURNING id`;
    const anonLeads = leadIds.length
      ? await tx`
          UPDATE leads SET
            name = 'Dato cancellato (GDPR)',
            company = NULL,
            email = 'erased-' || id::text || '@deleted.invalid',
            phone = NULL,
            notes = NULL,
            tags = '{}'::text[],
            consent_ip = NULL,
            consent_user_agent = NULL,
            brand_palette = NULL,
            anonymized_at = NOW(),
            updated_at = NOW()
          WHERE id = ANY(${leadIds as any}) RETURNING id`
      : [];

    // Fase 5: la persona (rubrica, accessi al portale) e le note sui clienti anonimizzati.
    const anonPeople = await tx`
      UPDATE people SET full_name = 'Dato cancellato (GDPR)', email = NULL, phone = NULL, notes = NULL, anonymized_at = NOW()
      WHERE email_norm = ${email} AND anonymized_at IS NULL
      RETURNING id`;
    if (anonPeople.length) {
      await tx`
        UPDATE portal_identities SET access_code_hash = NULL, access_code_prefix = NULL, revoked_at = NOW(),
          session_version = session_version + 1
        WHERE person_id = ANY(${anonPeople.map((r: { id: string }) => r.id) as any})`;
    }
    const deletedNotes = customerIds.length
      ? await tx`DELETE FROM notes WHERE linked_type = 'customer' AND linked_id = ANY(${customerIds as any}) RETURNING id`
      : [];

    return {
      anonPeople: anonPeople.length,
      deletedNotes: deletedNotes.length,
      deletedContacts: deletedContacts.length,
      deletedConsentReport: deletedConsentReport.length,
      deletedPrefs: deletedPrefs.length,
      deletedWaConvs: deletedWaConvs.length,
      deletedLoginEvents: deletedLoginEvents.length,
      deletedMktContacts: deletedMktContacts.length,
      anonGeoAudits: anonGeoAudits.length,
      anonCustomers: anonCustomers.length,
      anonLeads: anonLeads.length,
      strippedBillingEmails: strippedBillingEmails.length,
    };
  });

  const deleted = {
    contacts: result.deletedContacts,
    communication_preferences: result.deletedPrefs,
    whatsapp_conversations: result.deletedWaConvs,
    portal_login_events: result.deletedLoginEvents,
    marketing_contacts: result.deletedMktContacts,
    marketing_consent_report: result.deletedConsentReport,
  };
  const anonymized = {
    geo_audits: result.anonGeoAudits,
    customers: result.anonCustomers,
    leads: result.anonLeads,
    customer_billing_emails: result.strippedBillingEmails,
    people: result.anonPeople,
    customer_notes_deleted: result.deletedNotes,
  };

  // Calendario: prenotazioni, eventi, audit, indice, strumento di migrazione e Radicale (design §16.4).
  let calendar: CalendarErasureReport;
  try {
    calendar = await calendarErase(email, { actor: adminActor(c) });
  } catch (err) {
    log.error({ err: err instanceof Error ? err.message : String(err) }, 'cancellazione GDPR dei dati del calendario non riuscita');
    return c.json({
      erased: false,
      email,
      error: 'Dati rimossi dalle anagrafiche, ma la cancellazione dei dati del calendario non è riuscita: ripetere la richiesta (operazione idempotente).',
      deleted,
      anonymized,
    }, 500);
  }

  return c.json({
    erased: true,
    email,
    deleted,
    anonymized,
    calendar,
    retained: 'Fatture, pagamenti e preventivi sono conservati per obbligo fiscale (10 anni); il cliente collegato è stato anonimizzato.',
    manual_followup: [
      "Verificare ed eventualmente eliminare la corrispondenza dell'interessato nella casella email (email_messages).",
      'Eliminare dallo storage i file caricati collegati (client_uploads).',
      "Se l'interessato esiste come cliente Stripe, richiedere la cancellazione anche lì (responsabile esterno).",
      ...calendar.manual_followup,
    ],
  });
});
