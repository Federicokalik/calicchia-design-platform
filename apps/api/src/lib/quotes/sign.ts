/**
 * Firma del preventivo (fase 6): cosa succede quando il cliente firma.
 *
 * Nella stessa transazione (riga del preventivo bloccata):
 *   1. il preventivo passa a 'signed' con la firma, l'hash probatorio, la
 *      modalità di pagamento scelta e lo snapshot del fornitore (profilo
 *      aziendale e conto di quel momento: copie rigenerate ed email della
 *      firma non cambiano se poi cambia il profilo);
 *   2. nasce il progetto (ensureProjectForQuote, idempotente);
 *   3. le rate della modalità scelta diventano rate del progetto e quindi
 *      crediti (createSchedulesForSignedQuote);
 *   4. la trattativa d'origine passa a vinta, con cliente e progetto.
 * Progetto e rate girano in savepoint: se falliscono la firma resta valida
 * (l'admin li crea a mano dall'avviso), non si perde la firma del cliente.
 *
 * Dopo il commit (deliverSignedQuote): PDF firmato in signed_pdf_path e
 * email al firmatario con la copia firmata, le rate e l'IBAN.
 */

import { formatIban, type DocumentSupplier } from '@calicchia/shared';
import { sql, jsonb } from '../../db';
import { loadDocumentSupplier } from '../company-profile';
import type { Tx } from '../money/ledger';
import { logger } from '../logger';
import { sendEmail } from '../email';
import { readPrivateFile, signFileUrl } from '../private-files';
import { renderContractSignedEmail } from '../../templates/contract-signed';
import { ensureProjectForQuote, type QuoteProject } from './project';
import {
  createSchedulesForSignedQuote,
  getPaymentPlan,
  installmentDueDate,
  optionAmounts,
  quoteStampSettings,
  type PaymentOption,
} from './plan';
import { formatEuroAmount, quoteDisplayTitle } from './format';
import { quotePdfAvailable, quotePdfName, quoteSupplier, renderAndStoreQuotePdf } from './pdf';

const log = logger.child({ scope: 'quote-sign' });

export class SignError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 410 = 400) {
    super(message);
    this.name = 'SignError';
  }
}

/** Oggi a Roma (le scadenze e la validità dei preventivi sono date civili italiane). */
export function todayRome(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
}

/** SQL: il preventivo è scaduto (validità passata, giorno di Roma). */
export const EXPIRED_SQL = (alias = 'q') =>
  sql`(${sql(alias)}.valid_until IS NOT NULL AND ${sql(alias)}.valid_until < (now() AT TIME ZONE 'Europe/Rome')::date)`;

/**
 * Modalità scelta dal cliente: obbligatoria se il preventivo ne propone più
 * di una, implicita se ce n'è una sola, nessuna se il piano è vuoto.
 */
export function resolvePaymentChoice(options: PaymentOption[], requested: unknown): PaymentOption | null {
  if (!options.length) return null;
  if (requested == null || requested === '') {
    if (options.length === 1) return options[0];
    throw new SignError('Scegli la modalità di pagamento', 400);
  }
  const chosen = options.find((o) => o.id === requested);
  if (!chosen) throw new SignError('Modalità di pagamento non valida', 400);
  return chosen;
}

export interface CommitInput {
  quoteId: string;
  /** Hash dell'OTP verificato: se nel frattempo è cambiato, la firma non passa. */
  otpHash: string;
  signedAtIso: string;
  signerName: string | null;
  signerEmail: string | null;
  signatureImage: string;
  ip: string;
  ua: string;
  evidenceHash: string;
  vessatorieList: Array<{ numero: number; titolo: string }> | null;
  option: PaymentOption | null;
}

export interface CommitResult {
  project: QuoteProject | null;
  schedules: Array<{ id: string; installment_id: string; title: string; amount_cents: number; due_date: string | null }>;
  signedOn: string;
  warnings: string[];
}

export async function markLeadWon(tx: Tx, leadId: string | null, customerId: string | null, projectId: string | null): Promise<void> {
  if (!leadId) return;
  await tx`
    UPDATE leads SET
      status = 'won',
      converted_customer_id = COALESCE(converted_customer_id, ${customerId}),
      converted_project_id = COALESCE(converted_project_id, ${projectId}),
      updated_at = now()
    WHERE id = ${leadId}
  `;
}

export async function commitSignature(input: CommitInput): Promise<CommitResult> {
  // Letto prima della transazione (con il pool). Un profilo non valido non
  // blocca la firma del cliente: lo snapshot si scrive alla prima generazione
  // del PDF firmato (quoteSupplier), quando il profilo è stato corretto.
  let supplier: DocumentSupplier | null = null;
  try {
    supplier = await loadDocumentSupplier();
  } catch (err) {
    log.error({ err, quoteId: input.quoteId }, 'supplier snapshot not available at signature');
  }
  return sql.begin(async (tx: Tx) => {
    const [quote] = await tx`
      SELECT id, title, total, currency, status, customer_id, lead_id, otp_hash,
             ${EXPIRED_SQL('quotes')} AS is_expired
      FROM quotes WHERE id = ${input.quoteId}
      FOR UPDATE
    `;
    if (!quote) throw new SignError('Non trovato', 404);
    if (quote.status === 'signed') throw new SignError('Già firmato', 400);
    if (!['sent', 'viewed'].includes(quote.status) || quote.is_expired) {
      throw new SignError('Preventivo non più valido o scaduto', 410);
    }
    // Un'altra richiesta ha usato o cambiato il codice tra la verifica e qui.
    if (quote.otp_hash !== input.otpHash) throw new SignError('Codice OTP non valido o scaduto', 400);

    const vessatorie = input.vessatorieList ? jsonb(input.vessatorieList) : null;
    await tx`
      UPDATE quotes SET
        status = 'signed', signed_at = ${input.signedAtIso},
        signer_name = ${input.signerName}, signer_email = ${input.signerEmail},
        signature_image = ${input.signatureImage}, signature_ip = ${input.ip},
        signature_user_agent = ${input.ua}, pdf_hash_sha256 = ${input.evidenceHash},
        vessatorie_approved_at = ${input.vessatorieList ? sql`now()` : null},
        vessatorie_snapshot = ${vessatorie},
        chosen_payment_option_id = ${input.option?.id ?? null},
        supplier_snapshot = ${supplier ? jsonb(supplier) : null},
        otp_code = NULL, otp_hash = NULL, otp_expires_at = NULL, otp_attempts = 0,
        updated_at = now()
      WHERE id = ${input.quoteId}
    `;

    if (input.vessatorieList) {
      await tx`INSERT INTO signature_audit_log (quote_id, action, ip_address, user_agent, metadata)
               VALUES (${input.quoteId}, 'vessatorie_approved', ${input.ip}, ${input.ua}, ${vessatorie})`;
    }
    await tx`INSERT INTO signature_audit_log (quote_id, action, ip_address, user_agent, metadata)
             VALUES (${input.quoteId}, 'signature_submitted', ${input.ip}, ${input.ua},
                     ${jsonb({ signer_name: input.signerName, pdf_hash: input.evidenceHash, payment_option: input.option?.label ?? null })})`;

    const signedOn = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date(input.signedAtIso));
    const warnings: string[] = [];

    let project: QuoteProject | null = null;
    try {
      project = await tx.savepoint((sp: Tx) => ensureProjectForQuote(sp, input.quoteId));
    } catch (err) {
      log.error({ err, quoteId: input.quoteId }, 'project creation on signature failed');
      warnings.push('Progetto non creato: crealo dal preventivo');
    }

    let schedules: CommitResult['schedules'] = [];
    if (input.option) {
      if (!input.option.installments.length) {
        warnings.push(`La modalità "${input.option.label}" non ha rate valide: crea le rate a mano`);
      } else {
        try {
          const stamp = await quoteStampSettings(tx);
          schedules = await tx.savepoint((sp: Tx) => createSchedulesForSignedQuote(
            sp,
            { id: input.quoteId, title: quote.title, total: quote.total, currency: quote.currency, project_id: project?.id ?? null },
            input.option!,
            signedOn,
            stamp,
          ));
        } catch (err) {
          log.error({ err, quoteId: input.quoteId }, 'schedules on signature failed');
          warnings.push('Rate non create: aggiungile dal progetto');
        }
      }
    }

    await markLeadWon(tx, quote.lead_id, quote.customer_id, project?.id ?? null);
    return { project, schedules, signedOn, warnings };
  }) as Promise<CommitResult>;
}

function dueLabel(inst: PaymentOption['installments'][number], signedOn: string): string {
  const due = installmentDueDate(inst, signedOn);
  if (inst.due_rule === 'milestone') return inst.milestone || inst.label;
  if (!due) return '—';
  const [y, m, d] = due.split('-');
  const date = `${d}/${m}/${y}`;
  return inst.due_rule === 'on_sign' ? `alla firma (${date})` : date;
}

/** Esito della consegna della copia firmata. */
export interface SignedCopyDelivery {
  pdf: boolean;
  emailed: boolean;
  sha256: string | null;
  error?: string;
}

async function logDelivery(quoteId: string, action: 'signed_copy_sent' | 'signed_copy_failed', metadata: Record<string, unknown>) {
  await sql`INSERT INTO signature_audit_log (quote_id, action, metadata) VALUES (${quoteId}, ${action}, ${jsonb(metadata)})`;
}

/**
 * Copia firmata al firmatario: PDF firmato (generato una volta e hashato;
 * `regenerate` ne fa uno nuovo) allegato all'email di conferma con la
 * modalità scelta, le rate e l'IBAN. Senza PDF l'email non parte: il cliente
 * deve ricevere il documento, non una conferma vuota. Ogni tentativo va nel
 * registro della firma (signed_copy_sent / signed_copy_failed) e il job
 * quote-signed-copy riprova quelli falliti. Non lancia mai.
 */
export async function deliverSignedQuote(quoteId: string, opts: { regenerate?: boolean; trigger?: string } = {}): Promise<SignedCopyDelivery> {
  const trigger = opts.trigger ?? 'signature';
  let stored;
  try {
    stored = await renderAndStoreQuotePdf(quoteId, { regenerate: opts.regenerate });
  } catch (err) {
    log.error({ err, quoteId }, 'signed PDF render failed');
    await logDelivery(quoteId, 'signed_copy_failed', { stage: 'pdf', trigger, error: (err as Error).message?.slice(0, 300) ?? 'errore' })
      .catch(() => undefined);
    return { pdf: false, emailed: false, sha256: null, error: 'Generazione del PDF firmato non riuscita' };
  }

  try {
    const [quote] = await sql`
      SELECT q.id, q.title, q.total, q.status, q.signed_at, q.signer_name, q.signer_email,
             q.chosen_payment_option_id, q.supplier_snapshot, c.contact_name
      FROM quotes q LEFT JOIN customers c ON c.id = q.customer_id
      WHERE q.id = ${quoteId}
    `;
    if (!quote || quote.status !== 'signed') return { pdf: true, emailed: false, sha256: stored.pdfHash, error: 'Preventivo non firmato' };
    if (!quote.signer_email) {
      await logDelivery(quoteId, 'signed_copy_failed', { stage: 'email', trigger, sha256: stored.pdfHash, error: 'firmatario senza email' });
      return { pdf: true, emailed: false, sha256: stored.pdfHash, error: 'Il firmatario non ha un indirizzo email' };
    }

    const signedOn = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date(quote.signed_at));
    const plan = await getPaymentPlan(quoteId);
    const option = plan.find((o) => o.id === quote.chosen_payment_option_id) ?? null;
    const stamp = await quoteStampSettings();
    const amounts = option ? optionAmounts(quote, option, stamp) : null;
    // Lo stesso fornitore del PDF firmato allegato (snapshot della firma).
    const supplier = await quoteSupplier(quote);
    const iban = String(supplier.iban ?? '').trim();

    const title = quoteDisplayTitle(quote.title) || 'Preventivo';
    const total = amounts ? amounts.base_cents / 100 : Number(quote.total ?? 0);
    const email = await renderContractSignedEmail({
      contactName: quote.signer_name || quote.contact_name,
      quoteTitle: title,
      totalLabel: `€ ${formatEuroAmount(total)}`,
      signedAt: new Date(quote.signed_at).toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'long', timeStyle: 'short' }),
      payment: option && amounts && option.installments.length
        ? {
            option: option.label,
            method: option.method,
            lines: option.installments.map((inst, i) => ({
              label: inst.label,
              amount: `€ ${formatEuroAmount(amounts.installments[i].amount_cents / 100)}`,
              due: dueLabel(inst, signedOn),
            })),
          }
        : null,
      bank: iban
        ? {
            iban: formatIban(iban),
            bic: String(supplier.bic ?? '').trim() || null,
            holder: String(supplier.holder || supplier.legal_name || supplier.name || '').trim() || null,
          }
        : null,
      brand: String(supplier.name ?? '').trim() || null,
    });

    const pdfName = quotePdfName(stored.pdfPath);
    const content = pdfName ? await readPrivateFile('quotes', pdfName) : null;
    if (!content) throw new Error('PDF firmato non trovato nello storage');

    const sent = await sendEmail({
      to: quote.signer_email,
      subject: email.subject,
      html: email.html,
      text: email.text,
      attachments: [{
        filename: `Preventivo firmato - ${title}.pdf`.replace(/[\\/:*?"<>|]+/g, ' '),
        content,
        contentType: 'application/pdf',
      }],
    });
    if (!sent.success) {
      log.error({ quoteId, error: sent.error }, 'signed copy email failed');
      await logDelivery(quoteId, 'signed_copy_failed', { stage: 'email', trigger, sha256: stored.pdfHash, error: String(sent.error ?? 'invio fallito').slice(0, 300) });
      return { pdf: true, emailed: false, sha256: stored.pdfHash, error: 'Invio email non riuscito' };
    }
    await logDelivery(quoteId, 'signed_copy_sent', { trigger, sha256: stored.pdfHash, to: quote.signer_email, message_id: sent.messageId ?? null });
    return { pdf: true, emailed: true, sha256: stored.pdfHash };
  } catch (err) {
    log.error({ err, quoteId }, 'signed copy delivery failed');
    await logDelivery(quoteId, 'signed_copy_failed', { stage: 'email', trigger, sha256: stored.pdfHash, error: (err as Error).message?.slice(0, 300) ?? 'errore' })
      .catch(() => undefined);
    return { pdf: true, emailed: false, sha256: stored.pdfHash, error: 'Invio della copia firmata non riuscito' };
  }
}

/** Stato della copia firmata per la scheda del preventivo (admin). */
export async function signedCopyStatus(quoteId: string): Promise<{
  pdf_url: string | null;
  sha256: string | null;
  evidence_sha256: string | null;
  last_sent_at: string | null;
  last_sent_to: string | null;
  last_error: { at: string; stage: string; error: string } | null;
  attempts: number;
}> {
  const [q] = await sql`SELECT status, signed_pdf_path, signed_pdf_sha256, pdf_hash_sha256 FROM quotes WHERE id = ${quoteId}`;
  if (!q || q.status !== 'signed') {
    return { pdf_url: null, sha256: null, evidence_sha256: null, last_sent_at: null, last_sent_to: null, last_error: null, attempts: 0 };
  }
  const name = quotePdfName(q.signed_pdf_path);
  const events = await sql`
    SELECT action, metadata, created_at FROM signature_audit_log
    WHERE quote_id = ${quoteId} AND action IN ('signed_copy_sent', 'signed_copy_failed')
    ORDER BY created_at DESC
  `;
  const sent = events.find((e: Record<string, any>) => e.action === 'signed_copy_sent');
  const failed = events.find((e: Record<string, any>) => e.action === 'signed_copy_failed');
  const lastError = failed && (!sent || new Date(failed.created_at) > new Date(sent.created_at))
    ? { at: new Date(failed.created_at).toISOString(), stage: String(failed.metadata?.stage ?? ''), error: String(failed.metadata?.error ?? '') }
    : null;
  return {
    pdf_url: name && quotePdfAvailable(q.signed_pdf_path) ? signFileUrl('quotes', name) : null,
    sha256: q.signed_pdf_sha256 ?? null,
    evidence_sha256: q.pdf_hash_sha256 ?? null,
    last_sent_at: sent ? new Date(sent.created_at).toISOString() : null,
    last_sent_to: sent ? (sent.metadata?.to ?? null) : null,
    last_error: lastError,
    attempts: events.length,
  };
}

/**
 * Job quote-signed-copy: firmati negli ultimi 7 giorni la cui copia non è
 * mai partita (PDF o email falliti, processo riavviato a metà) — al più 3
 * tentativi, e non prima di 2 minuti dalla firma per non sovrapporsi
 * all'invio fatto dalla firma stessa.
 */
export async function retryUndeliveredSignedCopies(): Promise<number> {
  const due = await sql`
    SELECT q.id FROM quotes q
    WHERE q.status = 'signed'
      AND q.signed_at BETWEEN now() - interval '7 days' AND now() - interval '2 minutes'
      AND NOT EXISTS (SELECT 1 FROM signature_audit_log a WHERE a.quote_id = q.id AND a.action = 'signed_copy_sent')
      AND (SELECT count(*) FROM signature_audit_log a WHERE a.quote_id = q.id AND a.action = 'signed_copy_failed') < 3
    ORDER BY q.signed_at
    LIMIT 5
  `;
  let delivered = 0;
  for (const row of due) {
    // eslint-disable-next-line no-await-in-loop
    const res = await deliverSignedQuote(String(row.id), { trigger: 'retry' });
    if (res.emailed) delivered++;
  }
  return delivered;
}
