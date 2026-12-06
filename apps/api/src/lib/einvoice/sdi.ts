/**
 * Trasmissione allo SDI ed esiti (fase 4).
 *
 *  - sendInvoice: fattura emessa (o scartata e corretta) → provider. Una
 *    scartata riparte con lo stesso numero e la stessa data ma con un file
 *    nuovo (lo SDI rifiuta i nomi già usati); va rinviata entro 5 giorni
 *    dallo scarto (circ. AdE 14/E/2019).
 *  - applyUpdates: esiti dal provider, idempotenti e in ordine qualsiasi
 *    (webhook ripetuti o fuori ordine): vince l'esito definitivo più recente,
 *    "Inviato" non sovrascrive mai un esito definitivo.
 *  - syncSent / syncReceived: giro orario (e campanello del webhook).
 *  - fatture passive: salvate (XML + dati letti) da confermare come spese.
 *  - copia di cortesia: PDF + XML al cliente dopo la consegna, o dopo
 *    "impossibilità di recapito" (la fattura è nel suo cassetto fiscale).
 */

import { createHash } from 'node:crypto';
import { sql, jsonb } from '../../db';
import { logger } from '../logger';
import { loadSetting } from '../settings-store';
import { notify } from '../notify';
import { savePrivateFile, readPrivateFile } from '../private-files';
import { billingRecipients } from '../customer-recipients';
import type { ResolvedAttachment } from '../mail/attachments';
import type { MailAddress } from '../mail/message-schema';
import { loadOutboundAccount, sendFromAccount } from '../mail/outbound';
import { formatEuro } from '../proforma/totals';
import { formatDateIt } from '../proforma/render';
import { getProvider, ProviderError, type EInvoicingProvider } from './providers';
import { SDI_STATES, type ProviderUpdate, type SdiState } from './providers/types';
import { EInvoiceError, getInvoice, invoiceFile, refreshSnapshots, type EInvoiceRow, type EInvoiceStatus } from './service';
import { fatturaXmlFrom } from './p7m';
import { documentTotalCents, parseFatturaPA } from './parse';
import { notConfigured } from '../not-configured';

const log = logger.child({ scope: 'einvoice-sdi' });

// ─── Esiti ───────────────────────────────

/** Stato della fattura per ogni esito SDI. */
export function statusForState(state: SdiState): EInvoiceStatus {
  switch (state) {
    case 'Inviato': return 'sent';
    case 'Scartato': return 'rejected';
    case 'Consegnato':
    case 'AccettatoDalDestinatario':
    case 'DecorrenzaTermini':
    // Rifiuto della PA: la fattura esiste ai fini fiscali, si storna con nota di credito.
    case 'RifiutatoDalDestinatario':
      return 'delivered';
    case 'ImpossibilitaDiRecapito':
    case 'NonConsegnato':
    case 'AttestazioneTrasmissioneFattura':
      return 'not_delivered';
  }
}

const rank = (state: SdiState) => (state === 'Inviato' ? 1 : 2);

function isoAt(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toISOString();
}

/** L'esito che decide lo stato: il definitivo più recente, altrimenti l'ultimo "Inviato". */
export function decisiveUpdate(updates: readonly ProviderUpdate[]): ProviderUpdate | null {
  let best: ProviderUpdate | null = null;
  for (const u of updates) {
    if (!best || rank(u.state) > rank(best.state) || (rank(u.state) === rank(best.state) && u.at >= best.at)) best = u;
  }
  return best;
}

const STATE_LABEL: Record<SdiState, string> = {
  Inviato: 'Inviata allo SDI',
  Consegnato: 'Consegnata al cliente',
  NonConsegnato: 'Non consegnata',
  Scartato: 'Scartata dallo SDI',
  AccettatoDalDestinatario: 'Accettata dal destinatario',
  RifiutatoDalDestinatario: 'Rifiutata dal destinatario',
  ImpossibilitaDiRecapito: 'Nel cassetto fiscale del cliente (recapito non riuscito)',
  DecorrenzaTermini: 'Decorrenza termini',
  AttestazioneTrasmissioneFattura: 'Attestazione di trasmissione',
};

export function stateLabel(state: string | null): string | null {
  return state ? STATE_LABEL[state as SdiState] ?? state : null;
}

interface HistoryEntry {
  id: string;
  provider_ref: string;
  state: string;
  at: string;
  description?: string | null;
  errors?: unknown[];
}

/**
 * Applica gli esiti di un invio alla fattura. Ignora quelli di un invio
 * precedente (fattura scartata e rinviata: provider_ref nuovo).
 */
export async function applyUpdates(invoiceId: string, updates: readonly ProviderUpdate[]): Promise<{ invoice: EInvoiceRow; changed: boolean }> {
  let changedTo: EInvoiceStatus | null = null;
  let previous: EInvoiceStatus | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const invoice = await sql.begin(async (tx: any) => {
    const current = await getInvoice(invoiceId, tx, true);
    if (!current) throw new EInvoiceError('Fattura non trovata', 404);
    previous = current.status;
    const mine = updates.filter((u) => u.providerRef === current.provider_ref);
    const history = (Array.isArray(current.sdi_history) ? current.sdi_history : []) as HistoryEntry[];
    const known = new Set(history.map((h) => h.id));
    const added = mine.filter((u) => !known.has(u.id)).map((u): HistoryEntry => ({
      id: u.id, provider_ref: u.providerRef, state: u.state, at: isoAt(u.at), description: u.description ?? null, errors: u.errors,
    }));
    if (!added.length) return current;
    const merged = [...history, ...added].sort((a, b) => a.at.localeCompare(b.at));
    // Tutta la storia di questo invio (non solo gli arrivati ora): l'esito
    // definitivo più recente vince anche se arriva prima di "Inviato".
    const decisive = decisiveUpdate(
      merged
        .filter((h) => h.provider_ref === current.provider_ref && SDI_STATES.includes(h.state as SdiState))
        .map((h) => ({ id: h.id, providerRef: h.provider_ref, state: h.state as SdiState, at: h.at, errors: [] })),
    );
    const set: Record<string, unknown> = { sdi_history: jsonb(merged), updated_at: new Date() };
    if (decisive) {
      const full = merged.find((h) => h.id === decisive.id) ?? null;
      const status = statusForState(decisive.state);
      Object.assign(set, {
        status,
        sdi_state: decisive.state,
        sdi_state_at: decisive.at,
        sdi_message: full?.description || stateLabel(decisive.state),
        sdi_errors: jsonb(full?.errors ?? []),
      });
      const identifier = mine.map((u) => u.sdiIdentifier).find(Boolean);
      if (identifier) set.sdi_identifier = identifier;
      if ((status === 'delivered' || status === 'not_delivered') && !current.delivered_at) set.delivered_at = decisive.at;
      if (status !== current.status) changedTo = status;
    }
    await tx`UPDATE e_invoices SET ${tx(set)} WHERE id = ${invoiceId}`;
    return (await getInvoice(invoiceId, tx))!;
  });
  if (changedTo && changedTo !== previous) await afterStatusChange(invoice, changedTo);
  return { invoice, changed: !!changedTo };
}

async function afterStatusChange(inv: EInvoiceRow, status: EInvoiceStatus): Promise<void> {
  const label = inv.document_type === 'TD04' ? 'Nota di credito' : 'Fattura';
  const customer = String((inv.customer_snapshot as { name?: string } | null)?.name ?? '');
  const base = { entity: { type: 'e_invoice', id: inv.id }, url: `/fatture?id=${inv.id}` };
  try {
    if (status === 'rejected') {
      const errors = (inv.sdi_errors as Array<{ code?: string; description?: string }>).map((e) => `${e.code ?? ''} ${e.description ?? ''}`.trim()).filter(Boolean);
      await notify('einvoice.rejected', {
        ...base,
        title: `${label} ${inv.number} scartata dallo SDI`,
        body: `${errors.join('; ') || inv.sdi_message || 'Motivo non indicato'}. Correggi e rinvia entro 5 giorni: stesso numero e stessa data.`,
        dedupeKey: `einvoice:${inv.id}:rejected:${inv.provider_ref}`,
      });
    } else if (status === 'delivered') {
      await notify('einvoice.delivered', {
        ...base,
        title: `${label} ${inv.number} consegnata`,
        body: `${customer} · ${formatEuro(inv.total_cents)}`,
        dedupeKey: `einvoice:${inv.id}:delivered`,
      });
    } else if (status === 'not_delivered') {
      await notify('einvoice.not_delivered', {
        ...base,
        title: `${label} ${inv.number} nel cassetto fiscale del cliente`,
        body: 'Lo SDI non è riuscito a recapitarla: la fattura è comunque emessa. Manda al cliente la copia di cortesia.',
        dedupeKey: `einvoice:${inv.id}:not_delivered`,
      });
    }
  } catch (err) {
    log.warn({ err, id: inv.id }, 'notifica esito SDI non inviata');
  }
  if ((status === 'delivered' || status === 'not_delivered') && !inv.courtesy_sent_at) {
    const settings = await loadSetting('billing.einvoice') as { send_courtesy_email?: boolean };
    if (settings.send_courtesy_email !== false) {
      await sendCourtesyCopy(inv.id).catch((err) => log.warn({ err, id: inv.id }, 'copia di cortesia non inviata'));
    }
  }
}

// ─── Invio ───────────────────────────────

export interface SendOutcome {
  invoice: EInvoiceRow;
  /** Errori di validazione del provider (invio non partito: correggi e riprova). */
  errors?: Array<{ code: string; description: string; hint?: string | null }>;
}

export async function sendInvoice(id: string, provider: EInvoicingProvider = getProvider()): Promise<SendOutcome> {
  if (!provider.transmits) {
    throw new EInvoiceError(`${notConfigured('Invio automatico allo SDI non configurato', 'INVOICETRONIC_API_KEY').replace(/\.$/, '')}, oppure scarica l'XML e segna l'esito a mano`, 409);
  }
  let validationErrors: SendOutcome['errors'];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const invoice = await sql.begin(async (tx: any) => {
    // NOWAIT: due invii contemporanei della stessa fattura → il secondo fallisce subito.
    const [locked] = await tx`SELECT id FROM e_invoices WHERE id = ${id} FOR UPDATE NOWAIT`.catch((err: { code?: string }) => {
      if (err.code === '55P03') throw new EInvoiceError('Invio già in corso per questa fattura', 409);
      throw err;
    });
    if (!locked) throw new EInvoiceError('Fattura non trovata', 404);
    let row = (await getInvoice(id, tx))!;
    if (row.status === 'draft') throw new EInvoiceError('Emetti la fattura prima di inviarla', 409);
    if (row.status !== 'issued' && row.status !== 'rejected') {
      throw new EInvoiceError(`Fattura già trasmessa (stato: ${row.status})`, 409);
    }
    // Rinvio dopo uno scarto: file nuovo (lo SDI rifiuta un nome già usato),
    // stessi numero e data, dati del cliente riletti (spesso lo scarto è un
    // codice destinatario o una P.IVA sbagliati, corretti sul cliente). Se la
    // fattura è già stata corretta (updateDraft rigenera l'XML) si manda quello.
    const lastSentFile = (Array.isArray(row.sdi_history) ? row.sdi_history as Array<{ id?: string; file_name?: string }> : [])
      .filter((h) => h.id?.startsWith('send:')).at(-1)?.file_name;
    if (!row.xml_path || (row.status === 'rejected' && (!lastSentFile || lastSentFile === row.xml_filename))) {
      await refreshSnapshots(tx, row);
      row = (await getInvoice(id, tx))!;
    }
    const xml = (await readPrivateFile('einvoices', row.xml_path!.replace(/^einvoices\//, ''))).toString('utf8');
    try {
      const sent = await provider.send({ invoiceId: row.id, fileName: row.xml_filename!, xml });
      const history = [...(Array.isArray(row.sdi_history) ? row.sdi_history : []), {
        id: `send:${sent.providerRef}`, provider_ref: sent.providerRef, state: 'InvioProvider', at: new Date().toISOString(),
        file_name: row.xml_filename, description: `Inviata a ${provider.name} (${row.xml_filename})`,
      }];
      await tx`
        UPDATE e_invoices SET status = 'sent', provider = ${provider.name}, provider_ref = ${sent.providerRef},
          sdi_identifier = ${sent.sdiIdentifier ?? null}, sdi_state = NULL, sdi_state_at = NULL,
          sdi_message = 'In trasmissione allo SDI', sdi_errors = '[]'::jsonb, sdi_history = ${jsonb(history)},
          sent_at = now(), updated_at = now()
        WHERE id = ${id}
      `;
    } catch (err) {
      if (err instanceof ProviderError && err.validation) {
        // Non è arrivata allo SDI: come uno scarto, si corregge (righe o dati
        // del cliente) e si rinvia con lo stesso numero e un XML rigenerato.
        validationErrors = err.errors.length ? err.errors : [{ code: 'validazione', description: err.message }];
        await tx`
          UPDATE e_invoices SET status = 'rejected', sdi_state = NULL,
            sdi_message = ${`Rifiutata dalla validazione del provider (non trasmessa allo SDI): ${err.message}`},
            sdi_errors = ${jsonb(validationErrors)}, updated_at = now()
          WHERE id = ${id}
        `;
      } else {
        throw err;
      }
    }
    return (await getInvoice(id, tx))!;
  });
  return validationErrors ? { invoice, errors: validationErrors } : { invoice };
}

/** Esito segnato a mano (provider manuale, o fattura inviata fuori dal gestionale). */
export async function markManualState(id: string, input: { state: SdiState; sdi_identifier?: string | null; message?: string | null; at?: string | null }): Promise<EInvoiceRow> {
  const current = await getInvoice(id);
  if (!current) throw new EInvoiceError('Fattura non trovata', 404);
  if (current.status === 'draft' || current.status === 'imported') throw new EInvoiceError('Solo una fattura emessa ha un esito SDI', 409);
  if (current.provider && current.provider !== 'manual' && current.status !== 'issued') {
    throw new EInvoiceError(`Fattura trasmessa da ${current.provider}: l'esito arriva dal provider`, 409);
  }
  const at = input.at ? new Date(input.at).toISOString() : new Date().toISOString();
  if (current.provider !== 'manual' || !current.provider_ref) {
    await sql`UPDATE e_invoices SET provider = 'manual', provider_ref = ${`manual:${id}`}, sent_at = COALESCE(sent_at, ${at}), updated_at = now() WHERE id = ${id}`;
  }
  const { invoice } = await applyUpdates(id, [{
    id: `manual:${input.state}:${at}`,
    providerRef: `manual:${id}`,
    state: input.state,
    at,
    description: input.message ?? null,
    sdiIdentifier: input.sdi_identifier ?? null,
    errors: [],
  }]);
  return invoice;
}

// ─── Sincronizzazione ───────────────────────────────

/** Rilegge gli esiti delle fatture in viaggio (stato 'sent'). */
export async function syncSent(provider: EInvoicingProvider = getProvider()): Promise<{ checked: number; changed: number }> {
  if (!provider.transmits) return { checked: 0, changed: 0 };
  const rows = await sql`
    SELECT id, provider_ref FROM e_invoices
    WHERE status = 'sent' AND provider = ${provider.name} AND provider_ref IS NOT NULL
    ORDER BY sent_at NULLS FIRST LIMIT 200
  `;
  let changed = 0;
  for (const r of rows) {
    try {
      const updates = await provider.updates(String(r.provider_ref));
      if (updates.length && (await applyUpdates(String(r.id), updates)).changed) changed++;
    } catch (err) {
      log.warn({ err, id: r.id }, 'esiti SDI non letti');
    }
  }
  return { checked: rows.length, changed };
}

/** Scarica le fatture passive nuove (metadati gratis, contenuto solo per le sconosciute). */
export async function syncReceived(provider: EInvoicingProvider = getProvider()): Promise<{ listed: number; imported: number; failed: number }> {
  if (!provider.transmits) return { listed: 0, imported: 0, failed: 0 };
  const [{ last }] = await sql`SELECT max(received_at) AS last FROM received_invoices WHERE provider = ${provider.name}`;
  // Margine di 3 giorni: consegne arrivate fuori ordine.
  const since = last ? new Date(new Date(last as string).getTime() - 3 * 86_400_000) : null;
  const list = await provider.listReceived(since);
  if (!list.length) return { listed: 0, imported: 0, failed: 0 };
  const known = new Set((await sql`
    SELECT provider_ref FROM received_invoices WHERE provider = ${provider.name} AND provider_ref = ANY(${list.map((l) => l.providerRef)}::text[])
  `).map((r) => String(r.provider_ref)));
  let imported = 0;
  let failed = 0;
  for (const meta of list) {
    if (known.has(meta.providerRef)) continue;
    try {
      const doc = await provider.fetchReceived(meta.providerRef);
      const raw = doc.encoding === 'Base64' ? Buffer.from(doc.payload, 'base64') : Buffer.from(doc.payload, 'utf8');
      await storeReceived({
        provider: provider.name,
        providerRef: meta.providerRef,
        fileName: meta.fileName,
        sdiIdentifier: meta.sdiIdentifier,
        receivedAt: meta.receivedAt,
        raw,
      });
      imported++;
    } catch (err) {
      failed++;
      log.warn({ err, ref: meta.providerRef }, 'fattura passiva non scaricata');
    }
  }
  return { listed: list.length, imported, failed };
}

/**
 * Salva una fattura passiva: file originale nei file privati, dati letti
 * dall'XML. Se l'XML non si legge resta comunque salvata, da guardare a mano.
 */
export async function storeReceived(input: {
  provider: string;
  providerRef: string;
  fileName: string | null;
  sdiIdentifier: string | null;
  receivedAt: string | null;
  raw: Buffer;
}): Promise<{ id: string; created: boolean }> {
  const safeName = (input.fileName ?? `${input.providerRef}.xml`).replace(/[^A-Za-z0-9._-]/g, '_');
  const storedName = `received-${input.provider}-${input.providerRef.replace(/[^A-Za-z0-9_-]/g, '_')}-${safeName}`.slice(0, 200);
  let summary: Record<string, unknown> = {};
  let fields: Record<string, unknown> = {};
  try {
    const xml = fatturaXmlFrom(input.raw, input.fileName);
    const parsed = parseFatturaPA(xml);
    const doc = parsed.documents[0];
    fields = {
      document_type: doc.document_type,
      supplier_vat: parsed.supplier.vat ? `${parsed.supplier.vat_country ?? ''}${parsed.supplier.vat}` : null,
      supplier_fiscal_code: parsed.supplier.fiscal_code,
      supplier_name: parsed.supplier.name,
      number: doc.number || null,
      issue_date: doc.date || null,
      total_cents: parsed.documents.reduce((s, d) => s + documentTotalCents(d), 0),
      currency: doc.currency,
    };
    summary = {
      supplier: parsed.supplier,
      documents: parsed.documents.map((d) => ({
        document_type: d.document_type, number: d.number, date: d.date, total_cents: documentTotalCents(d),
        taxable_cents: d.taxable_cents, tax_cents: d.tax_cents, causale: d.causale, vat_summary: d.vat_summary,
        lines: d.lines.slice(0, 50), payment: d.payment,
      })),
    };
  } catch (err) {
    summary = { parse_error: (err as Error).message };
  }
  await savePrivateFile('einvoices', storedName, input.raw);
  const [row] = await sql`
    INSERT INTO received_invoices ${sql({
      provider: input.provider,
      provider_ref: input.providerRef,
      sdi_identifier: input.sdiIdentifier,
      xml_filename: input.fileName,
      xml_path: `einvoices/${storedName}`,
      xml_sha256: createHash('sha256').update(input.raw).digest('hex'),
      received_at: input.receivedAt ? new Date(input.receivedAt) : new Date(),
      summary: jsonb(summary),
      ...fields,
    })}
    ON CONFLICT (provider, provider_ref) DO NOTHING
    RETURNING id
  `;
  if (!row) {
    const [existing] = await sql`SELECT id FROM received_invoices WHERE provider = ${input.provider} AND provider_ref = ${input.providerRef}`;
    return { id: String(existing.id), created: false };
  }
  await notify('einvoice.received', {
    title: `Fattura passiva ${fields.number ?? ''} da ${fields.supplier_name ?? 'fornitore'}`.replace(/\s+/g, ' ').trim(),
    body: fields.total_cents !== undefined ? formatEuro(Number(fields.total_cents)) : 'Da controllare: XML non letto',
    entity: { type: 'received_invoice', id: String(row.id) },
    url: `/fatture?tab=ricevute&id=${row.id}`,
    dedupeKey: `received_invoice:${input.provider}:${input.providerRef}`,
  }).catch(() => undefined);
  return { id: String(row.id), created: true };
}

/** Webhook del provider: solo un campanello, lo stato si rilegge dall'API. */
export async function handleWebhook(rawBody: string, headers: Headers, provider: EInvoicingProvider = getProvider()): Promise<{ ok: boolean; synced?: string[] }> {
  if (!provider.verifyWebhook(rawBody, headers)) return { ok: false };
  let endpoint = '';
  try {
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    endpoint = String(body.Endpoint ?? body.endpoint ?? body.Event ?? body.event ?? '').toLowerCase();
  } catch {
    // Corpo non JSON: si rilegge tutto.
  }
  const synced: string[] = [];
  try {
    if (!endpoint || endpoint.includes('update') || endpoint.includes('send')) {
      await syncSent(provider);
      synced.push('sent');
    }
    if (!endpoint || endpoint.includes('receive')) {
      await syncReceived(provider);
      synced.push('received');
    }
  } catch (err) {
    // Il giro orario recupera: il provider non deve ritentare all'infinito.
    log.warn({ err }, 'sincronizzazione dal webhook non riuscita');
  }
  return { ok: true, synced };
}

// ─── Copia di cortesia ───────────────────────────────

export async function sendCourtesyCopy(id: string, input: { to?: MailAddress[]; account_id?: string } = {}): Promise<{ invoice: EInvoiceRow; to: string[] }> {
  const inv = await getInvoice(id);
  if (!inv) throw new EInvoiceError('Fattura non trovata', 404);
  if (!inv.number || inv.status === 'draft') throw new EInvoiceError('La fattura non è ancora emessa', 409);
  const snap = (inv.customer_snapshot ?? {}) as { name?: string; email?: string | null; billing_emails?: string[] };
  let to = input.to?.length ? input.to : null;
  if (!to) {
    const [c] = inv.customer_id
      ? await sql<Array<{ email: string | null; billing_emails: string[] | null }>>`SELECT email, billing_emails FROM customers WHERE id = ${inv.customer_id}`
      : [];
    const list = billingRecipients(c ?? { email: snap.email ?? null, billing_emails: snap.billing_emails ?? [] });
    if (!list.length) throw new EInvoiceError('Il cliente non ha indirizzi email: indica "to"', 422);
    to = list.map((address) => ({ name: '', address }));
  }
  const account = await loadOutboundAccount(null, input.account_id);
  if (!account) throw new EInvoiceError('Nessuna casella email configurata in Posta', 422);
  const attachments: ResolvedAttachment[] = [];
  for (const kind of ['pdf', 'xml'] as const) {
    const f = await invoiceFile(id, kind);
    attachments.push({
      filename: f.filename, contentType: f.contentType, content: f.buffer, size: f.buffer.length,
      sha256: createHash('sha256').update(f.buffer).digest('hex'), source: 'private',
    });
  }
  const label = inv.document_type === 'TD04' ? 'la nota di credito' : 'la fattura';
  const text = [
    `Buongiorno${snap.name ? ` ${snap.name}` : ''},`,
    '',
    `in allegato la copia di cortesia del${inv.document_type === 'TD04' ? 'la nota di credito' : 'la fattura'} ${inv.number} del ${formatDateIt(inv.issue_date)} di ${formatEuro(inv.total_cents)}.`,
    inv.status === 'not_delivered'
      ? `Il Sistema di Interscambio non è riuscito a recapitare ${label} al vostro canale: l'originale elettronico è disponibile nella vostra area riservata del sito dell'Agenzia delle Entrate (Fatture e Corrispettivi).`
      : `L'originale elettronico vi è stato recapitato tramite il Sistema di Interscambio.`,
    '',
    'Grazie e buona giornata.',
  ].join('\n');
  await sendFromAccount(account, {
    to,
    subject: `${inv.document_type === 'TD04' ? 'Nota di credito' : 'Fattura'} ${inv.number}`,
    text,
    attachments,
  });
  const addresses = to.map((a) => a.address);
  await sql`UPDATE e_invoices SET courtesy_sent_at = now(), courtesy_sent_to = ${addresses}::text[], updated_at = now() WHERE id = ${id}`;
  return { invoice: (await getInvoice(id))!, to: addresses };
}

// ─── Fatture passive → spese ───────────────────────────────

export const EXPENSE_CATEGORIES = ['software', 'hardware', 'office', 'travel', 'meals', 'training', 'marketing', 'professional_services', 'utilities', 'other'] as const;

export async function confirmReceived(id: string, input: { category: (typeof EXPENSE_CATEGORIES)[number]; description?: string | null; deductible_percent?: number; project_id?: string | null }): Promise<Record<string, unknown>> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return sql.begin(async (tx: any) => {
    const [r] = await tx`SELECT * FROM received_invoices WHERE id = ${id} FOR UPDATE`;
    if (!r) throw new EInvoiceError('Fattura passiva non trovata', 404);
    if (r.status === 'confirmed') return r;
    if (r.document_type === 'TD04') {
      // Nota di credito del fornitore: niente spesa negativa, solo presa d'atto.
      const [row] = await tx`UPDATE received_invoices SET status = 'confirmed', updated_at = now() WHERE id = ${id} RETURNING *`;
      return row;
    }
    if (r.total_cents === null || r.issue_date === null) throw new EInvoiceError('Importo o data non letti dall\'XML: inserisci la spesa a mano', 422);
    const summary = (r.summary ?? {}) as { documents?: Array<{ tax_cents?: number; causale?: string | null; lines?: Array<{ description: string }> }> };
    const tax = (summary.documents ?? []).reduce((s, d) => s + Number(d.tax_cents ?? 0), 0);
    const description = input.description?.trim()
      || summary.documents?.[0]?.causale
      || summary.documents?.[0]?.lines?.map((l) => l.description).slice(0, 3).join('; ')
      || `Fattura ${r.number ?? ''}`;
    const [expense] = await tx`
      INSERT INTO expenses ${tx({
        occurred_on: r.issue_date,
        vendor: r.supplier_name,
        amount: Number(r.total_cents) / 100,
        vat_amount: tax / 100,
        category: input.category,
        description: String(description).slice(0, 1000),
        receipt_path: r.xml_path,
        project_id: input.project_id ?? null,
        deductible_percent: input.deductible_percent ?? 100,
        currency: r.currency ?? 'EUR',
        notes: `Fattura elettronica ${r.number ?? ''} (SDI ${r.sdi_identifier ?? 'n/d'})`.trim(),
      })}
      RETURNING id
    `;
    const [row] = await tx`
      UPDATE received_invoices SET status = 'confirmed', expense_id = ${expense.id}, updated_at = now() WHERE id = ${id} RETURNING *
    `;
    return row;
  });
}

export async function ignoreReceived(id: string): Promise<Record<string, unknown>> {
  const [row] = await sql`
    UPDATE received_invoices SET status = 'ignored', updated_at = now() WHERE id = ${id} AND status <> 'confirmed' RETURNING *
  `;
  if (!row) {
    const [exists] = await sql`SELECT status FROM received_invoices WHERE id = ${id}`;
    if (!exists) throw new EInvoiceError('Fattura passiva non trovata', 404);
    throw new EInvoiceError('Fattura passiva già registrata come spesa', 409);
  }
  return row;
}

/** Usata dal giro orario: entrambi i versi, errori nel log. */
export async function runEInvoiceSync(): Promise<void> {
  const provider = getProvider();
  if (!provider.transmits) return;
  const sent = await syncSent(provider);
  const received = await syncReceived(provider);
  log.info({ sent, received }, 'sincronizzazione SDI');
}

export function einvoiceProviderConfigured(): boolean {
  return getProvider().transmits;
}
