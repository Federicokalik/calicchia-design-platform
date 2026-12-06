/**
 * Import delle fatture cartacee (PDF): lo storico dei forfettari non tenuti
 * alla fattura elettronica (fino al 2023).
 *
 * Il testo di questi PDF è spesso una scansione con un OCR inaffidabile
 * (date e importi illeggibili), quindi non si legge: dal nome del file
 * ("Fattura 7-2022 Nome Cliente.pdf") vengono numero, anno e nome del
 * cliente; data, totale ed eventuale bollo li conferma chi importa
 * nell'anteprima. Il PDF originale resta allegato alla fattura.
 *
 * Due passi:
 *  - anteprima: righe proposte, nessuna scrittura;
 *  - applicazione: le righe confermate (stesso file, riconosciuto
 *    dall'impronta SHA-256) in una transazione, tutto o niente: una riga da
 *    correggere annulla l'import e torna nell'elenco `details.problems`.
 *    Idempotente: un file già importato si salta.
 *
 * La fattura cartacea è una riga di e_invoices con format = 'paper' e stato
 * 'imported': nessun XML, nessuno SDI, nessuna nota di credito dal gestionale.
 * Ha la sua serie ("{n}-{yyyy}"), che coesiste con quella elettronica
 * dello stesso anno ("{n}-{yyyy}-FE").
 */

import { createHash } from 'node:crypto';
import { sql, jsonb } from '../../db';
import { loadCompanyProfile } from '../company-profile';
import { savePrivateFile } from '../private-files';
import type { Tx } from '../money/ledger';
import { expandFiles, type UploadedFile } from './import-desksite';
import { createCustomer, draftKey, findCustomer, normalizeFiscalCode, normalizeVat, type CustomerDraft } from './import-customers';
import { bumpInvoiceSeq, seqFromNumber, seriesFromNumber } from './numbering';
import { EInvoiceError } from './service';

export type PaperAction = 'import' | 'duplicate' | 'conflict' | 'skip';

export interface PaperItem {
  file: string;
  /** Impronta del PDF: lega la riga confermata al file caricato. */
  sha256: string;
  action: PaperAction;
  reason?: string;
  number: string | null;
  year: number | null;
  seq: number | null;
  series: string | null;
  /** Da confermare nell'anteprima (il PDF non si legge in modo affidabile). */
  date: string | null;
  total_cents: number | null;
  stamp_duty_cents: number;
  customer_id: string | null;
  customer_name: string | null;
  new_customer: CustomerDraft | null;
}

export interface PaperPreview {
  items: PaperItem[];
  counts: Record<PaperAction, number>;
}

export interface PaperRow {
  sha256: string;
  number: string;
  date: string;
  total_cents: number;
  stamp_duty_cents?: number;
  description?: string | null;
  customer_id?: string | null;
  new_customer?: { name: string; kind?: 'company' | 'individual'; vat_number?: string | null; fiscal_code?: string | null } | null;
}

export interface PaperResult extends PaperPreview {
  imported: number;
  customers_created: number;
}

const COMPANY_RE = /\b(s\.?\s?r\.?\s?l\.?s?|s\.?\s?p\.?\s?a\.?|s\.?\s?n\.?\s?c\.?|s\.?\s?a\.?\s?s\.?|soc\.?|società|societa|coop\w*|srls|onlus|associazione|studio|school|consorzio)\b/i;

/** Numero, anno e nome del cliente dal nome del file ("Fattura 7-2022 Nome Cliente.pdf"). */
export function parsePaperFileName(fileName: string): { number: string; year: number; seq: number; customer: string | null } | null {
  const base = fileName.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim();
  const m = /(?:^|\b)fattura\s*(?:n[°.]?\s*)?(\d{1,5})\s*[-/]\s*((?:19|20)\d{2})\b\s*(.*)$/i.exec(base)
    ?? /^(\d{1,5})\s*[-/]\s*((?:19|20)\d{2})\b\s*(.*)$/.exec(base);
  if (!m) return null;
  const seq = Number(m[1]);
  const year = Number(m[2]);
  if (!Number.isInteger(seq) || seq <= 0) return null;
  const customer = m[3].replace(/^[-–—:\s]+/, '').replace(/\s+(copia|copy|\(\d+\))$/i, '').replace(/\s+/g, ' ').trim();
  return { number: `${seq}-${year}`, year, seq, customer: customer || null };
}

function guessDraft(name: string): CustomerDraft {
  return {
    name,
    kind: COMPANY_RE.test(name) ? 'company' : 'individual',
    vat_number: null,
    fiscal_code: null,
    sdi_code: null,
    pec: null,
    address: null,
  };
}

const squash = (v: string) => v.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');

/**
 * I nostri nomi (ragione sociale, insegna, titolare): molti programmi mettono
 * nel nome del file l'emittente invece del cliente, e non va preso per cliente.
 */
async function ownNames(): Promise<string[]> {
  try {
    const p = await loadCompanyProfile();
    const owner = `${p.owner?.first_name ?? ''} ${p.owner?.last_name ?? ''}`.trim();
    return [p.company_name, p.trade_name, owner, `${p.owner?.last_name ?? ''} ${p.owner?.first_name ?? ''}`.trim()]
      .map((n) => squash(n ?? '')).filter((n) => n.length >= 4);
  } catch {
    return [];
  }
}

const isOwnName = (name: string, own: string[]) => {
  const n = squash(name);
  return own.some((o) => n === o || n.includes(o) || (n.length >= 6 && o.includes(n)));
};

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const providerRef = (sha: string) => `paper:${sha.slice(0, 32)}`;

async function prepare(tx: Tx, files: UploadedFile[]): Promise<Array<{ file: UploadedFile; item: PaperItem }>> {
  const expanded = expandFiles(files, /\.pdf$/i);
  if (!expanded.length) throw new EInvoiceError('Nessun PDF nei file caricati', 422);
  const out: Array<{ file: UploadedFile; item: PaperItem }> = [];
  const seenSha = new Set<string>();
  const seenNumber = new Map<string, string>();
  const own = await ownNames();
  for (const file of expanded) {
    const sha = sha256(file.data);
    const base: PaperItem = {
      file: file.path ?? file.name, sha256: sha, action: 'import', number: null, year: null, seq: null, series: null,
      date: null, total_cents: null, stamp_duty_cents: 0, customer_id: null, customer_name: null, new_customer: null,
    };
    if (file.data.subarray(0, 5).toString('latin1') !== '%PDF-') {
      out.push({ file, item: { ...base, action: 'skip', reason: 'Non è un PDF' } });
      continue;
    }
    // Copia di cortesia di una fattura elettronica: si importa il suo XML, non il PDF.
    if (/fattura\s*elettronica|[-_\s]FE(\b|[-_.\s])/i.test(file.name)) {
      out.push({ file, item: { ...base, action: 'skip', reason: "PDF di una fattura elettronica: importa l'XML da Elettroniche" } });
      continue;
    }
    if (seenSha.has(sha)) {
      out.push({ file, item: { ...base, action: 'duplicate', reason: 'Stesso file già nel caricamento' } });
      continue;
    }
    seenSha.add(sha);
    const parsed = parsePaperFileName(file.name);
    const item: PaperItem = parsed
      ? { ...base, number: parsed.number, year: parsed.year, seq: parsed.seq, series: seriesFromNumber(parsed.number, parsed.year) }
      : { ...base, action: 'conflict', reason: 'Numero non leggibile dal nome del file: indicalo a mano' };
    const [dupFile] = await tx`SELECT number FROM e_invoices WHERE provider = 'paper' AND provider_ref = ${providerRef(sha)} LIMIT 1`;
    if (dupFile) {
      out.push({ file, item: { ...item, action: 'duplicate', reason: `Già importato (fattura ${dupFile.number})` } });
      continue;
    }
    if (parsed && item.series) {
      const k = `${parsed.year}|${item.series}|${parsed.seq}`;
      const other = seenNumber.get(k);
      if (other) {
        out.push({ file, item: { ...item, action: 'duplicate', reason: `Stesso numero di ${other}: è un'altra copia? Se non lo è, correggi il numero` } });
        continue;
      }
      seenNumber.set(k, item.file);
      const [clash] = await tx`
        SELECT number, format FROM e_invoices WHERE year = ${parsed.year} AND series = ${item.series} AND seq = ${parsed.seq} LIMIT 1
      `;
      if (clash) {
        out.push({
          file,
          item: clash.format === 'paper' && clash.number === parsed.number
            ? { ...item, action: 'duplicate', reason: `Fattura ${clash.number} già nel gestionale` }
            : { ...item, action: 'conflict', reason: `Numero già usato dalla fattura ${clash.number}` },
        });
        continue;
      }
    }
    const hint = parsed?.customer ?? null;
    const name = hint && !isOwnName(hint, own) ? hint : null;
    const customer = name ? await findCustomer(tx, { name }, { byName: true }) : null;
    out.push({
      file,
      item: {
        ...item,
        customer_id: customer?.id ?? null,
        customer_name: customer?.name ?? name,
        new_customer: !customer && name ? guessDraft(name) : null,
      },
    });
  }
  return out;
}

function counts(items: PaperItem[]): Record<PaperAction, number> {
  const c: Record<PaperAction, number> = { import: 0, duplicate: 0, conflict: 0, skip: 0 };
  for (const i of items) c[i.action]++;
  return c;
}

export async function previewPaperImport(files: UploadedFile[]): Promise<PaperPreview> {
  const prepared = await prepare(sql, files);
  const items = prepared.map((p) => p.item);
  return { items, counts: counts(items) };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validRow(r: PaperRow): string | null {
  if (!r.number?.trim()) return 'numero mancante';
  if (!ISO_DATE.test(r.date ?? '') || Number.isNaN(Date.parse(`${r.date}T12:00:00Z`))) return 'data mancante o non valida';
  if (!Number.isInteger(r.total_cents) || r.total_cents <= 0) return 'totale mancante';
  const stamp = r.stamp_duty_cents ?? 0;
  if (!Number.isInteger(stamp) || stamp < 0 || stamp >= r.total_cents) return 'bollo non valido';
  if (!r.customer_id && !r.new_customer?.name?.trim()) return 'cliente mancante';
  return null;
}

/**
 * Applica le righe confermate. Ogni riga indica il file (impronta) e i dati
 * definitivi; i file senza riga si ignorano.
 */
export async function applyPaperImport(files: UploadedFile[], rows: PaperRow[], opts: { createdBy?: string | null } = {}): Promise<PaperResult> {
  if (!rows.length) throw new EInvoiceError('Nessuna fattura confermata', 422);
  const bySha = new Map(rows.map((r) => [r.sha256, r]));
  if (bySha.size !== rows.length) throw new EInvoiceError('Lo stesso file compare in due righe', 422);
  let imported = 0;
  let customersCreated = 0;
  let items: PaperItem[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await sql.begin(async (tx: any) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('einvoice-import'))`;
    const prepared = await prepare(tx, files);
    const byFileSha = new Map(prepared.map((p) => [p.item.sha256, p]));
    for (const sha of bySha.keys()) {
      if (!byFileSha.has(sha)) throw new EInvoiceError('Una riga confermata non corrisponde a nessun PDF caricato: ricarica i file', 422);
    }
    const created = new Map<string, string>();
    const taken = new Set<string>();
    const problems: Array<{ sha256: string; file: string; reason: string }> = [];
    for (const p of prepared) {
      const row = bySha.get(p.item.sha256);
      if (!row) continue;
      if (p.item.action === 'skip' || (p.item.action === 'duplicate' && p.item.reason?.startsWith('Già importato'))) continue;
      const problem = validRow(row);
      const number = row.number.trim();
      const year = Number(row.date.slice(0, 4));
      const seq = problem ? null : seqFromNumber(number, year);
      const series = problem ? null : seriesFromNumber(number, year);
      const fail = (reason: string) => { problems.push({ sha256: p.item.sha256, file: p.item.file, reason }); };
      if (problem) { fail(`Fattura ${number || p.item.file}: ${problem}`); continue; }
      if (!seq || !series) { fail(`Fattura ${number}: progressivo non leggibile (l'anno del numero deve essere quello della data)`); continue; }
      const key = `${year}|${series}|${seq}`;
      if (taken.has(key)) { fail(`Fattura ${number}: numero ripetuto tra le righe confermate`); continue; }
      const [clash] = await tx`SELECT number FROM e_invoices WHERE year = ${year} AND series = ${series} AND seq = ${seq} LIMIT 1`;
      if (clash) { fail(`Numero già usato dalla fattura ${clash.number}`); continue; }
      taken.add(key);

      let customerId = row.customer_id ?? null;
      let snapshot: Record<string, unknown>;
      if (customerId) {
        const [c] = await tx`
          SELECT id, company_name, contact_name, vat_number, fiscal_code, sdi_code, pec, billing_address, kind
          FROM customers WHERE id = ${customerId} AND anonymized_at IS NULL
        `;
        if (!c) { fail(`Fattura ${number}: cliente non trovato`); continue; }
        snapshot = {
          name: c.company_name || c.contact_name, vat_number: c.vat_number, fiscal_code: c.fiscal_code,
          sdi_code: c.sdi_code, pec_email: c.pec, address: c.billing_address ?? {}, is_company: c.kind === 'company',
        };
      } else {
        const nc = row.new_customer!;
        const draft: CustomerDraft = {
          name: nc.name.replace(/\s+/g, ' ').trim(),
          kind: nc.kind ?? 'company',
          vat_number: normalizeVat(nc.vat_number),
          fiscal_code: normalizeFiscalCode(nc.fiscal_code),
          sdi_code: null, pec: null, address: null,
        };
        const existing = await findCustomer(tx, { vat: draft.vat_number, fiscal_code: draft.fiscal_code, name: draft.name }, { byName: true });
        customerId = existing?.id ?? created.get(draftKey(draft)) ?? null;
        if (!customerId) {
          customerId = (await createCustomer(tx, draft, `Creato dall'import della fattura cartacea ${number}`)).id;
          created.set(draftKey(draft), customerId);
          customersCreated++;
        }
        snapshot = {
          name: draft.name, vat_number: draft.vat_number, fiscal_code: draft.fiscal_code,
          sdi_code: null, pec_email: null, address: {}, is_company: draft.kind === 'company',
        };
      }

      const stamp = row.stamp_duty_cents ?? 0;
      const subtotal = row.total_cents - stamp;
      const lines = [
        { description: row.description?.trim() || 'Fattura cartacea (dettaglio nel PDF)', quantity: 1, unit_price_cents: subtotal, amount_cents: subtotal, kind: 'service' as const },
        ...(stamp > 0 ? [{ description: 'Imposta di bollo', quantity: 1, unit_price_cents: stamp, amount_cents: stamp, kind: 'stamp_duty' as const }] : []),
      ];
      const storedName = `paper-${year}-${p.item.sha256.slice(0, 8)}-${p.file.name.replace(/[^A-Za-z0-9._-]/g, '_')}`.slice(0, 200);
      await savePrivateFile('einvoices', storedName, p.file.data);
      await tx`
        INSERT INTO e_invoices ${tx({
          document_type: 'TD01',
          format: 'paper',
          status: 'imported',
          year,
          series,
          seq,
          number,
          issue_date: row.date,
          customer_id: customerId,
          customer_snapshot: jsonb(snapshot),
          supplier_snapshot: jsonb({}),
          line_items: jsonb(lines),
          subtotal_cents: subtotal,
          stamp_duty_cents: stamp,
          total_cents: row.total_cents,
          stamp_duty_virtual: false,
          payment_details: jsonb({}),
          provider: 'paper',
          provider_ref: providerRef(p.item.sha256),
          pdf_path: `einvoices/${storedName}`,
          issued_at: new Date(`${row.date}T12:00:00Z`),
          imported_from: 'paper',
          created_by: opts.createdBy ?? null,
        })}
      `;
      await bumpInvoiceSeq(tx, year, seq, series);
      p.item = { ...p.item, action: 'import', reason: undefined, number, year, seq, series, date: row.date, total_cents: row.total_cents, stamp_duty_cents: stamp, customer_id: customerId };
      imported++;
    }
    // Tutto o niente: con una riga da correggere non si importa nulla.
    if (problems.length) {
      throw new EInvoiceError(
        problems.length === 1 ? problems[0].reason : `${problems.length} fatture da correggere prima dell'import`,
        422,
        { problems },
      );
    }
    items = prepared.map((p) => p.item);
  });
  return { items, counts: counts(items), imported, customers_created: customersCreated };
}
