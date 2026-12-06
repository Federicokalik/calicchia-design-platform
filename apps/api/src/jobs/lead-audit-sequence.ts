import { sql } from '../db';
import { sendEmail } from '../lib/email';
import { renderAuditEmail1 } from '../templates/audit-email-1';
import { renderAuditEmail2 } from '../templates/audit-email-2';
import { renderAuditEmail3 } from '../templates/audit-email-3';
import { reportJobProblem } from '../lib/jobs/report';
import { logger } from '../lib/logger';
import { leadSequenceConsent, leadSequenceUnsubscribeUrl } from '../lib/marketing/consent';

/**
 * Sequenza "audit-onboarding" per chi chiede un audit dal sito (lead_source
 * 'audit-<servizio>'): 3 email, la 2 dopo 48 h, la 3 dopo altre 72 h; stop se
 * il lead prenota o risponde.
 *
 * Consenso (regola stretta, migrazione 186). L'audit è un servizio chiesto
 * dal lead: lo step 1 (conferma della richiesta e domande per prepararlo) e
 * lo step 2 (quello che è emerso guardando il sito) consegnano il servizio e
 * non richiedono il consenso al marketing; lo step 2 però non parte se nel
 * frattempo il lead si è disiscritto o opposto. Lo step 3 ("caso veloce",
 * prima di lasciar perdere) è promozionale: parte solo con una base valida
 * (double opt-in con prova o cliente che ha comprato). Senza, la sequenza si
 * chiude; nessuna richiesta di conferma parte in automatico. Ogni email porta
 * il link di disiscrizione unico (/api/mkt-track/sequenza) e gli header
 * List-Unsubscribe.
 */

const log = logger.child({ scope: 'lead-audit-sequence' });
const JOB = 'lead-audit-sequence';

/** Step che consegnano il servizio chiesto (niente consenso al marketing, ma rispettano l'opposizione dopo il primo). */
const SERVICE_STEPS = new Set([1, 2]);

const SEQUENCE_TYPE = 'audit-onboarding';
const DEFAULT_EVENT_TYPE_SLUG = process.env.CONTACT_FORM_EVENT_TYPE || 'consulenza-gratuita-30min';
const SITE_URL = process.env.PUBLIC_SITE_URL || process.env.SITE_URL || 'https://calicchia.design';
const BOOKING_URL =
  process.env.AUDIT_BOOKING_URL || `${SITE_URL.replace(/\/$/, '')}/prenota/${DEFAULT_EVENT_TYPE_SLUG}`;

const SERVICE_LABELS: Record<string, string> = {
  'web-design': 'web design',
  'e-commerce': 'e-commerce',
  'sviluppo-web': 'sviluppo web',
  seo: 'SEO',
  branding: 'branding',
  'manutenzione-siti': 'manutenzione siti',
  'assistenza-wordpress': 'assistenza WordPress',
  'wordpress-migrazione': 'migrazione e hosting WordPress',
};

interface AuditSequenceRow {
  id: number;
  contact_id: string;
  step: number;
  name: string;
  email: string;
  company: string | null;
  message: string | null;
  services: string[] | null;
  source_service: string | null;
  lead_source: string | null;
  cal_booking_uid: string | null;
  contact_created_at: string;
  lead_id: string | null;
}

export function isAuditLeadSource(source: string | null | undefined): source is string {
  return typeof source === 'string' && source.startsWith('audit-');
}

export async function scheduleAuditOnboardingSequence(
  contactId: string,
  leadSource: string | null | undefined
): Promise<void> {
  if (!isAuditLeadSource(leadSource)) return;

  await sql`
    INSERT INTO email_sequences (contact_id, sequence_type, step, scheduled_at)
    VALUES (${contactId}::uuid, ${SEQUENCE_TYPE}, 1, NOW())
    ON CONFLICT (contact_id, sequence_type, step) DO NOTHING
  `;
}

function getServiceSlug(row: AuditSequenceRow): string | null {
  if (isAuditLeadSource(row.lead_source)) {
    return row.lead_source.slice('audit-'.length) || null;
  }

  if (row.source_service) return row.source_service;
  return row.services?.[0] ?? null;
}

function getServiceLabel(row: AuditSequenceRow): string {
  const slug = getServiceSlug(row);
  if (!slug) return 'il sito';
  return SERVICE_LABELS[slug] ?? slug.replace(/-/g, ' ');
}

function extractWebsiteUrl(message: string | null): string {
  const match = message?.match(/https?:\/\/[^\s)]+/i);
  return match?.[0] ?? 'il sito indicato';
}

function getIndustrySimilar(row: AuditSequenceRow): string {
  const service = getServiceLabel(row);
  return row.company ? `${row.company}` : service;
}

function getMicroCase(row: AuditSequenceRow): string {
  const service = getServiceLabel(row);
  return `In un progetto ${service}, il problema non era "rifare il sito": era togliere attrito nei primi 30 secondi. Abbiamo chiarito la promessa, accorciato il percorso verso il contatto e reso misurabile ogni richiesta. Meno rumore, più richieste buone.`;
}

/**
 * Il lead ha già prenotato una call o risposto a un'email dopo il contatto?
 * Usata anche dalla sequenza palette-onboarding (jobs/lead-palette-sequence.ts).
 */
export async function hasClientRespondedOrBooked(
  row: Pick<AuditSequenceRow, 'cal_booking_uid' | 'email' | 'contact_created_at'>
): Promise<boolean> {
  if (row.cal_booking_uid) return true;

  const [booking] = await sql<{ exists: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM calendar_bookings
      WHERE LOWER(attendee_email) = LOWER(${row.email})
        AND created_at >= ${row.contact_created_at}::timestamptz
        AND status IN ('confirmed', 'rescheduled', 'completed')
    ) AS exists
  `;
  if (booking?.exists) return true;

  const [reply] = await sql<{ exists: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM email_messages
      WHERE LOWER(from_addr) = LOWER(${row.email})
        AND COALESCE(received_at, synced_at) >= ${row.contact_created_at}::timestamptz
    ) AS exists
  `;

  return Boolean(reply?.exists);
}

function renderStep(row: AuditSequenceRow, unsubscribeUrl: string): { subject: string; html: string } {
  if (row.step === 1) {
    return renderAuditEmail1({
      name: row.name,
      service: getServiceLabel(row),
      bookingUrl: BOOKING_URL,
      siteUrl: SITE_URL,
      unsubscribeUrl,
    });
  }

  if (row.step === 2) {
    return renderAuditEmail2({
      name: row.name,
      siteUrl: extractWebsiteUrl(row.message),
      bookingUrl: BOOKING_URL,
      unsubscribeUrl,
    });
  }

  return renderAuditEmail3({
    name: row.name,
    industrySimilar: getIndustrySimilar(row),
    microCase: getMicroCase(row),
    bookingUrl: BOOKING_URL,
    unsubscribeUrl,
  });
}

async function scheduleNextStep(row: AuditSequenceRow): Promise<void> {
  if (row.step >= 3) return;

  const nextStep = row.step + 1;
  const delay = row.step === 1 ? sql`INTERVAL '48 hours'` : sql`INTERVAL '72 hours'`;

  await sql`
    INSERT INTO email_sequences (contact_id, sequence_type, step, scheduled_at)
    VALUES (${row.contact_id}::uuid, ${SEQUENCE_TYPE}, ${nextStep}, NOW() + ${delay})
    ON CONFLICT (contact_id, sequence_type, step) DO NOTHING
  `;
}

async function closePendingRow(rowId: number): Promise<void> {
  await sql`
    UPDATE email_sequences
    SET sent_at = NOW()
    WHERE id = ${rowId}
      AND sent_at IS NULL
  `;
}

async function processSequenceRow(row: AuditSequenceRow): Promise<void> {
  if (row.step > 1 && await hasClientRespondedOrBooked(row)) {
    await closePendingRow(row.id);
    return;
  }

  // Dopo il primo step: niente a chi si è opposto; lo step promozionale solo
  // con una base valida. Chiudere lo step in attesa chiude la sequenza.
  if (row.step > 1) {
    const consent = await leadSequenceConsent(row);
    const allowed = SERVICE_STEPS.has(row.step) ? !consent.opposed : consent.consent;
    if (!allowed) {
      log.info({ contactId: row.contact_id, step: row.step, opposed: consent.opposed }, 'sequenza chiusa: opposizione o consenso mancante');
      await closePendingRow(row.id);
      return;
    }
  }

  const unsubscribeUrl = leadSequenceUnsubscribeUrl(row.contact_id);
  const rendered = renderStep(row, unsubscribeUrl);
  const result = await sendEmail({
    to: row.email,
    subject: rendered.subject,
    html: rendered.html,
    headers: {
      'List-Unsubscribe': `<${unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  });

  if (!result.success) {
    log.warn({
      contactId: row.contact_id,
      step: row.step,
      error: result.error,
    }, 'email not sent');
    // Resta in coda e riprova al prossimo giro, ma il fallimento è visibile.
    reportJobProblem(JOB, `Email ${row.step} della sequenza audit non inviata: ${result.error ?? 'errore sconosciuto'}`, {
      contact_id: row.contact_id,
      step: row.step,
    });
    return;
  }

  await closePendingRow(row.id);

  if (!await hasClientRespondedOrBooked(row)) {
    await scheduleNextStep(row);
  }
}

export async function runLeadAuditSequence(): Promise<void> {
  const pending = await sql<AuditSequenceRow[]>`
    SELECT
      es.id,
      es.contact_id,
      es.step,
      c.name,
      c.email,
      c.company,
      c.message,
      c.services,
      c.source_service,
      c.lead_source,
      c.cal_booking_uid,
      c.created_at AS contact_created_at,
      c.lead_id
    FROM email_sequences es
    JOIN contacts c ON c.id = es.contact_id
    WHERE es.sequence_type = ${SEQUENCE_TYPE}
      AND es.scheduled_at <= NOW()
      AND es.sent_at IS NULL
    ORDER BY es.scheduled_at ASC
    LIMIT 25
  `;

  if (!pending.length) return;

  log.info(`${pending.length} email pending`);

  for (const row of pending) {
    try {
      await processSequenceRow(row);
    } catch (err) {
      log.error({
        id: row.id,
        contactId: row.contact_id,
        step: row.step,
        err,
      }, 'row error');
      reportJobProblem(JOB, `Sequenza audit, email ${row.step}: ${err instanceof Error ? err.message : String(err)}`, {
        contact_id: row.contact_id,
        step: row.step,
      });
    }
  }
}
