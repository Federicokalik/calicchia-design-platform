/**
 * Import dello storico delle fatture elettroniche (Desksite o qualsiasi
 * altro programma): file XML, .xml.p7m o zip che li contiene, anche con le
 * ricevute SDI (RC consegna, MC mancata consegna, NS scarto).
 *
 *  - fatture emesse (cedente = noi): righe `e_invoices` con stato
 *    'imported', numero e data originali, XML conservato; la numerazione
 *    del gestionale continua dal numero più alto dell'anno;
 *  - fatture ricevute (cessionario = noi): `received_invoices` da
 *    confermare come spese;
 *  - ricevute SDI: esito e identificativo SDI sulla fattura con lo stesso
 *    nome file.
 *
 * Due passi, come l'import degli incassi: anteprima (nessuna scrittura) e
 * applicazione (una transazione). Idempotente: una fattura già presente
 * (stesso anno e numero, o stesso file) si salta.
 *
 * Serie (migrazione 191): il progressivo è univoco per anno e serie, quindi
 * "1-2023" e "1-2023-FE" coesistono. Un cessionario che non è tra i clienti
 * si può creare dalla fattura (`createCustomers`).
 */

import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { sql, jsonb } from '../../db';
import { CompanyProfileError, loadCompanyProfile, type CompanyProfile } from '../company-profile';
import { savePrivateFile } from '../private-files';
import { romeDate, type Tx } from '../money/ledger';
import { fatturaXmlFrom } from './p7m';
import { documentTotalCents, parseFatturaPA, type ParsedDocument, type ParsedInvoice, type ParsedParty } from './parse';
import { bumpInvoiceSeq, DEFAULT_NUMBER_TEMPLATE, numberTemplate, seqFromNumber, seriesFromNumber, templateFromNumber } from './numbering';
import { createCustomer, draftFromParty, draftKey, findCustomer, type CustomerDraft } from './import-customers';
import { storeReceived } from './sdi';
import { EInvoiceError } from './service';
import type { SdiState } from './providers/types';
import { statusForState } from './sdi';

export interface UploadedFile {
  name: string;
  data: Buffer;
  /** Percorso dentro lo zip, se viene da uno zip. */
  path?: string;
}

const MAX_FILES = 5000;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;

/** File da importare, con gli zip espansi (anche annidati di un livello). Tiene solo le estensioni di `accept`. */
export function expandFiles(files: UploadedFile[], accept: RegExp = /\.(xml|p7m)$/i): UploadedFile[] {
  const out: UploadedFile[] = [];
  let total = 0;
  const push = (f: UploadedFile) => {
    total += f.data.length;
    if (out.length >= MAX_FILES || total > MAX_TOTAL_BYTES) throw new EInvoiceError('Archivio troppo grande: dividilo in più caricamenti', 413 as 400);
    out.push(f);
  };
  const walk = (f: UploadedFile, depth: number) => {
    if (/\.zip$/i.test(f.name) || (f.data[0] === 0x50 && f.data[1] === 0x4b)) {
      if (depth > 1) return;
      let entries: Record<string, Uint8Array>;
      try {
        entries = unzipSync(new Uint8Array(f.data));
      } catch {
        throw new EInvoiceError(`Zip non leggibile: ${f.name}`, 422);
      }
      for (const [name, bytes] of Object.entries(entries)) {
        if (name.endsWith('/') || /(^|\/)(__MACOSX|\.)/.test(name)) continue;
        walk({ name: name.split('/').pop() ?? name, data: Buffer.from(bytes), path: name }, depth + 1);
      }
      return;
    }
    if (accept.test(f.name)) push(f);
  };
  for (const f of files) walk(f, 0);
  return out;
}

// ─── Ricevute SDI ───────────────────────────────

interface Receipt {
  kind: 'RC' | 'MC' | 'NS';
  file_name: string;
  sdi_identifier: string | null;
  at: string | null;
  message: string | null;
}

const receiptParser = new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, parseTagValue: false, trimValues: true });

function parseReceipt(xml: string): Receipt | null {
  let doc: Record<string, Record<string, unknown>>;
  try {
    doc = receiptParser.parse(xml);
  } catch {
    return null;
  }
  const kinds: Array<[string, Receipt['kind']]> = [['RicevutaConsegna', 'RC'], ['NotificaMancataConsegna', 'MC'], ['NotificaScarto', 'NS']];
  for (const [root, kind] of kinds) {
    const r = doc[root];
    if (!r) continue;
    const errors = (r.ListaErrori as { Errore?: unknown } | undefined)?.Errore;
    const list = (Array.isArray(errors) ? errors : errors ? [errors] : []) as Array<{ Codice?: string; Descrizione?: string }>;
    return {
      kind,
      file_name: String(r.NomeFile ?? ''),
      sdi_identifier: r.IdentificativoSdI ? String(r.IdentificativoSdI) : null,
      at: String(r.DataOraConsegna ?? r.DataOraRicezione ?? '') || null,
      message: list.map((e) => `${e.Codice ?? ''} ${e.Descrizione ?? ''}`.trim()).join('; ') || (r.Descrizione ? String(r.Descrizione) : null),
    };
  }
  return null;
}

const RECEIPT_STATE: Record<Receipt['kind'], SdiState> = { RC: 'Consegnato', MC: 'ImpossibilitaDiRecapito', NS: 'Scartato' };

// ─── Anteprima ───────────────────────────────

export type ImportAction = 'import' | 'duplicate' | 'conflict' | 'received' | 'received_duplicate' | 'skip';

export interface ImportItem {
  file: string;
  action: ImportAction;
  reason?: string;
  document_type?: string;
  number?: string;
  date?: string;
  year?: number;
  seq?: number | null;
  /** Serie di numerazione ("{n}-{yyyy}-FE"). */
  series?: string | null;
  total_cents?: number;
  counterpart?: string | null;
  counterpart_vat?: string | null;
  customer_id?: string | null;
  customer_name?: string | null;
  /** Cessionario non tra i clienti: si crea all'applicazione se richiesto. */
  new_customer?: CustomerDraft | null;
  payment_ids?: string[];
  sdi_state?: SdiState | null;
}

export interface ImportPreview {
  items: ImportItem[];
  counts: Record<ImportAction, number>;
  receipts: number;
  /** Prossimo numero per anno e serie dopo l'import. */
  next_numbers: Array<{ year: number; series: string; next_seq: number }>;
  /** Formato dei numeri letto dall'archivio (es. "{n}/{yyyy}"), se diverso da quello impostato. */
  suggested_template: string | null;
  current_template: string;
}

interface Prepared {
  item: ImportItem;
  file: UploadedFile;
  xml?: string;
  parsed?: ParsedInvoice;
  doc?: ParsedDocument;
}

const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');
const normVat = (v: string | null | undefined) => (v ?? '').toUpperCase().replace(/^IT/, '').replace(/[^0-9A-Z]/g, '');

async function ownIds(): Promise<{ vat: string; cf: string }> {
  let profile: CompanyProfile;
  try {
    profile = await loadCompanyProfile();
  } catch (err) {
    if (err instanceof CompanyProfileError) throw new EInvoiceError(err.message, 422);
    throw err;
  }
  const vat = normVat(profile.vat_number);
  const cf = profile.fiscal_code.toUpperCase().trim();
  if (!vat && !cf) throw new EInvoiceError('Imposta prima P.IVA e codice fiscale in Impostazioni → Profilo aziendale: servono per distinguere fatture emesse e ricevute', 422);
  return { vat, cf };
}

const isUs = (p: ParsedParty, own: { vat: string; cf: string }) =>
  (!!own.vat && normVat(p.vat) === own.vat) || (!!own.cf && (p.fiscal_code ?? '').toUpperCase() === own.cf);

/** Incassi del cliente che la fattura importata documenta (stesso importo, date vicine, non già collegati). */
async function matchPayments(tx: Tx, customerId: string, totalCents: number, date: string, taken: Set<string>): Promise<string[]> {
  const rows = await tx`
    SELECT p.id FROM payments p
    WHERE p.customer_id = ${customerId} AND p.voided_at IS NULL
      AND p.amount_cents - p.refunded_cents = ${totalCents}
      AND p.received_on BETWEEN (${date}::date - 90) AND (${date}::date + 30)
      AND NOT EXISTS (SELECT 1 FROM e_invoice_payments ep JOIN e_invoices e ON e.id = ep.invoice_id
                      WHERE ep.payment_id = p.id AND e.document_type = 'TD01')
    ORDER BY abs(p.received_on - ${date}::date) LIMIT 5
  `;
  const id = rows.map((r: Record<string, unknown>) => String(r.id)).find((x: string) => !taken.has(x));
  return id ? [id] : [];
}

async function prepare(tx: Tx, files: UploadedFile[]): Promise<{ prepared: Prepared[]; receipts: Receipt[] }> {
  const own = await ownIds();
  const expanded = expandFiles(files);
  const prepared: Prepared[] = [];
  const receipts: Receipt[] = [];
  const seenKeys = new Set<string>();
  const seenSeqs = new Map<string, string>();
  const takenPayments = new Set<string>();
  for (const file of expanded) {
    let xml: string;
    try {
      xml = fatturaXmlFrom(file.data, file.name);
    } catch (err) {
      prepared.push({ file, item: { file: file.name, action: 'skip', reason: (err as Error).message } });
      continue;
    }
    if (!/FatturaElettronica/.test(xml.slice(0, 2000))) {
      const receipt = parseReceipt(xml);
      if (receipt) receipts.push(receipt);
      else prepared.push({ file, item: { file: file.name, action: 'skip', reason: 'Non è una fattura né una ricevuta SDI' } });
      continue;
    }
    let parsed: ParsedInvoice;
    try {
      parsed = parseFatturaPA(xml);
    } catch (err) {
      prepared.push({ file, item: { file: file.name, action: 'skip', reason: (err as Error).message } });
      continue;
    }
    const sha = createHash('sha256').update(file.data).digest('hex');
    if (!isUs(parsed.supplier, own)) {
      if (isUs(parsed.customer, own)) {
        const [dup] = await tx`SELECT id FROM received_invoices WHERE xml_sha256 = ${sha} LIMIT 1`;
        const doc = parsed.documents[0];
        prepared.push({
          file, xml, parsed, doc,
          item: {
            file: file.name, action: dup ? 'received_duplicate' : 'received', document_type: doc.document_type,
            number: doc.number, date: doc.date, total_cents: documentTotalCents(doc),
            counterpart: parsed.supplier.name, counterpart_vat: parsed.supplier.vat,
          },
        });
      } else {
        prepared.push({ file, item: { file: file.name, action: 'skip', reason: 'Né cedente né cessionario corrispondono alla tua P.IVA' } });
      }
      continue;
    }
    if (parsed.documents.length > 1) {
      prepared.push({ file, item: { file: file.name, action: 'skip', reason: 'File con più fatture (lotto): non supportato, importa i singoli file' } });
      continue;
    }
    const doc = parsed.documents[0];
    const base: Omit<ImportItem, 'action'> = {
      file: file.name, document_type: doc.document_type, number: doc.number, date: doc.date,
      total_cents: documentTotalCents(doc), counterpart: parsed.customer.name, counterpart_vat: parsed.customer.vat,
    };
    if (doc.document_type !== 'TD01' && doc.document_type !== 'TD04') {
      prepared.push({ file, item: { ...base, action: 'skip', reason: `Tipo documento ${doc.document_type} non gestito (solo TD01 e TD04)` } });
      continue;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(doc.date) || !doc.number) {
      prepared.push({ file, item: { ...base, action: 'skip', reason: 'Numero o data mancanti' } });
      continue;
    }
    const year = Number(doc.date.slice(0, 4));
    const seq = seqFromNumber(doc.number, year);
    const series = seriesFromNumber(doc.number, year);
    const key = `${year}|${doc.number}`;
    if (seenKeys.has(key)) {
      prepared.push({ file, item: { ...base, year, seq, action: 'duplicate', reason: 'Stesso numero già presente nel caricamento' } });
      continue;
    }
    seenKeys.add(key);
    const [existing] = await tx`
      SELECT id, number FROM e_invoices WHERE (year = ${year} AND number = ${doc.number}) OR xml_sha256 = ${sha} LIMIT 1
    `;
    if (existing) {
      prepared.push({ file, item: { ...base, year, seq, action: 'duplicate', reason: 'Già nel gestionale' } });
      continue;
    }
    if (!seq || !series) {
      prepared.push({ file, item: { ...base, year, seq, series, action: 'conflict', reason: 'Progressivo non leggibile dal numero' } });
      continue;
    }
    const seqKey = `${year}|${series}|${seq}`;
    const batchClash = seenSeqs.get(seqKey);
    if (batchClash) {
      prepared.push({ file, item: { ...base, year, seq, series, action: 'conflict', reason: `Progressivo ${seq} della serie ${series} (${year}) già usato dalla fattura ${batchClash} di questo caricamento` } });
      continue;
    }
    const [clash] = await tx`SELECT number FROM e_invoices WHERE year = ${year} AND series = ${series} AND seq = ${seq} LIMIT 1`;
    if (clash) {
      prepared.push({ file, item: { ...base, year, seq, series, action: 'conflict', reason: `Progressivo ${seq} della serie ${series} (${year}) già usato dalla fattura ${clash.number}` } });
      continue;
    }
    seenSeqs.set(seqKey, doc.number);
    const customer = await findCustomer(tx, { vat: parsed.customer.vat, fiscal_code: parsed.customer.fiscal_code });
    const newCustomer = customer ? null : draftFromParty(parsed.customer);
    const paymentIds = customer && doc.document_type === 'TD01'
      ? await matchPayments(tx, customer.id, documentTotalCents(doc), doc.date, takenPayments)
      : [];
    paymentIds.forEach((id) => takenPayments.add(id));
    prepared.push({
      file, xml, parsed, doc,
      item: {
        ...base, year, seq, series, action: 'import',
        customer_id: customer?.id ?? null, customer_name: customer?.name ?? newCustomer?.name ?? null,
        new_customer: newCustomer, payment_ids: paymentIds,
      },
    });
  }
  // Esiti dalle ricevute: per nome file (senza .p7m).
  const byFile = new Map<string, Receipt>();
  for (const r of receipts) {
    const k = r.file_name.replace(/\.p7m$/i, '').toLowerCase();
    const prev = byFile.get(k);
    // Consegna e mancata consegna battono lo scarto di un invio precedente con lo stesso nome (non dovrebbe accadere).
    if (!prev || prev.kind === 'NS') byFile.set(k, r);
  }
  for (const p of prepared) {
    if (p.item.action !== 'import') continue;
    const r = byFile.get(p.file.name.replace(/\.p7m$/i, '').toLowerCase());
    p.item.sdi_state = r ? RECEIPT_STATE[r.kind] : null;
  }
  return { prepared, receipts };
}

function summarize(prepared: Prepared[], receipts: Receipt[], currentTemplate: string, maxBySeries: Map<string, number>): ImportPreview {
  const counts = { import: 0, duplicate: 0, conflict: 0, received: 0, received_duplicate: 0, skip: 0 } as Record<ImportAction, number>;
  for (const p of prepared) counts[p.item.action]++;
  const imported = prepared.filter((p) => p.item.action === 'import');
  const touched = new Set<string>();
  for (const p of imported) {
    const k = `${p.item.year}|${p.item.series}`;
    touched.add(k);
    maxBySeries.set(k, Math.max(maxBySeries.get(k) ?? 0, p.item.seq ?? 0));
  }
  const latest = [...imported].sort((a, b) => (a.item.date! < b.item.date! ? 1 : -1))[0];
  const suggested = latest ? templateFromNumber(latest.item.number!, latest.item.year!) : null;
  return {
    items: prepared.map((p) => p.item),
    counts,
    receipts: receipts.length,
    next_numbers: [...maxBySeries.entries()]
      .filter(([k]) => touched.has(k))
      .map(([k, max]) => { const [y, ...rest] = k.split('|'); return { year: Number(y), series: rest.join('|'), next_seq: max + 1 }; })
      .sort((a, b) => a.year - b.year || a.series.localeCompare(b.series)),
    suggested_template: suggested && suggested !== currentTemplate ? suggested : null,
    current_template: currentTemplate,
  };
}

async function sequenceMax(tx: Tx): Promise<Map<string, number>> {
  const rows = await tx`SELECT year, series, last_number FROM document_sequences WHERE kind = 'invoice'`;
  return new Map(rows.map((r: Record<string, unknown>) => [`${r.year}|${r.series}`, Number(r.last_number)]));
}

export async function previewImport(files: UploadedFile[]): Promise<ImportPreview> {
  const { prepared, receipts } = await prepare(sql, files);
  return summarize(prepared, receipts, await numberTemplate(), await sequenceMax(sql));
}

// ─── Applicazione ───────────────────────────────

function linesFrom(doc: ParsedDocument) {
  return doc.lines.map((l) => {
    const stamp = l.natura === 'N1' && /bollo/i.test(l.description);
    return {
      description: l.description,
      quantity: l.quantity,
      unit_price_cents: l.unit_price_cents,
      amount_cents: l.amount_cents,
      kind: stamp ? 'stamp_duty' as const : 'service' as const,
    };
  });
}

const partySnapshot = (p: ParsedParty) => ({
  name: p.name,
  vat_number: p.vat,
  fiscal_code: p.fiscal_code,
  sdi_code: p.sdi_code ?? null,
  pec_email: p.pec ?? null,
  address: p.address,
  is_company: !!p.vat,
});

export interface ImportResult extends ImportPreview {
  imported: number;
  received_imported: number;
  customers_created: number;
  template_applied: string | null;
}

export async function applyImport(files: UploadedFile[], opts: { applyTemplate?: boolean; createCustomers?: boolean; createdBy?: string | null } = {}): Promise<ImportResult> {
  const currentTemplate = await numberTemplate();
  let preview: ImportPreview | null = null;
  let imported = 0;
  let customersCreated = 0;
  const receivedToStore: Prepared[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await sql.begin(async (tx: any) => {
    // Un import alla volta: la numerazione si sposta.
    await tx`SELECT pg_advisory_xact_lock(hashtext('einvoice-import'))`;
    const { prepared, receipts } = await prepare(tx, files);
    const receiptByFile = new Map(receipts.map((r) => [r.file_name.replace(/\.p7m$/i, '').toLowerCase(), r]));
    const importedByNumber = new Map<string, string>();
    const createdCustomers = new Map<string, string>();
    // TD01 prima delle note di credito, così la nota trova la fattura che storna.
    const ordered = prepared
      .filter((p) => p.item.action === 'import')
      .sort((a, b) => (a.item.document_type === b.item.document_type ? a.item.date!.localeCompare(b.item.date!) : a.item.document_type === 'TD01' ? -1 : 1));
    for (const p of ordered) {
      const doc = p.doc!;
      const parsed = p.parsed!;
      const lines = linesFrom(doc);
      const stamp = lines.filter((l) => l.kind === 'stamp_duty').reduce((s, l) => s + l.amount_cents, 0);
      const total = documentTotalCents(doc);
      const subtotal = Math.max(0, total - stamp);
      const fileSha = createHash('sha256').update(p.file.data).digest('hex');
      const storedName = `imported-${p.item.year}-${fileSha.slice(0, 8)}-${p.file.name.replace(/[^A-Za-z0-9._-]/g, '_')}`.slice(0, 200);
      await savePrivateFile('einvoices', storedName, p.file.data);
      let related: string | null = null;
      if (doc.document_type === 'TD04' && doc.related[0]?.number) {
        const ref = doc.related[0];
        related = importedByNumber.get(`${ref.date?.slice(0, 4) ?? ''}|${ref.number}`) ?? null;
        if (!related) {
          const [orig] = await tx`
            SELECT id FROM e_invoices WHERE number = ${ref.number} AND document_type = 'TD01'
              AND (${ref.date ?? null}::date IS NULL OR issue_date = ${ref.date ?? null}::date) LIMIT 1
          `;
          related = orig ? String(orig.id) : null;
        }
      }
      const receipt = receiptByFile.get(p.file.name.replace(/\.p7m$/i, '').toLowerCase()) ?? null;
      const sdiState = receipt ? RECEIPT_STATE[receipt.kind] : null;
      if (!p.item.customer_id && p.item.new_customer && opts.createCustomers) {
        const key = draftKey(p.item.new_customer);
        let id = createdCustomers.get(key);
        if (!id) {
          id = (await createCustomer(tx, p.item.new_customer, `Creato dall'import della fattura ${doc.number}`)).id;
          createdCustomers.set(key, id);
          customersCreated++;
        }
        p.item.customer_id = id;
      }
      const [row] = await tx`
        INSERT INTO e_invoices ${tx({
          document_type: doc.document_type,
          status: 'imported',
          year: p.item.year,
          series: p.item.series,
          seq: p.item.seq,
          number: doc.number,
          issue_date: doc.date,
          customer_id: p.item.customer_id ?? null,
          customer_snapshot: jsonb(partySnapshot(parsed.customer)),
          supplier_snapshot: jsonb({ fatturapa: partySnapshot(parsed.supplier), regime_fiscale: parsed.supplier.regime_fiscale ?? null }),
          related_invoice_id: related,
          line_items: jsonb(lines),
          subtotal_cents: subtotal,
          stamp_duty_cents: stamp,
          total_cents: total,
          stamp_duty_virtual: doc.stamp_duty_cents > 0,
          payment_method: doc.payment?.method ?? null,
          payment_details: jsonb(doc.payment ? { due_date: doc.payment.due_date, iban: doc.payment.iban } : {}),
          causale: doc.causale,
          provider: 'desksite',
          provider_ref: `import:${createHash('sha256').update(p.file.data).digest('hex').slice(0, 32)}`,
          sdi_identifier: receipt?.sdi_identifier ?? null,
          sdi_state: sdiState,
          sdi_state_at: receipt?.at ? new Date(receipt.at) : null,
          sdi_message: receipt?.message ?? null,
          xml_filename: p.file.name,
          xml_path: `einvoices/${storedName}`,
          xml_sha256: createHash('sha256').update(p.file.data).digest('hex'),
          issued_at: new Date(`${doc.date}T12:00:00Z`),
          delivered_at: sdiState && ['delivered', 'not_delivered'].includes(statusForState(sdiState)) && receipt?.at ? new Date(receipt.at) : null,
          imported_from: 'desksite',
          created_by: opts.createdBy ?? null,
        })}
        RETURNING id
      `;
      importedByNumber.set(`${p.item.year}|${doc.number}`, String(row.id));
      for (const paymentId of p.item.payment_ids ?? []) {
        await tx`
          INSERT INTO e_invoice_payments (invoice_id, payment_id, amount_cents)
          VALUES (${row.id}, ${paymentId}, ${total}) ON CONFLICT DO NOTHING
        `;
      }
      await bumpInvoiceSeq(tx, p.item.year!, p.item.seq!, p.item.series!);
      // I nomi file importati occupano progressivi SDI: la sequenza dei file li supera.
      const fileProg = /^IT[0-9A-Z]+_([0-9A-Z]{1,5})\.xml/i.exec(p.file.name)?.[1];
      if (fileProg) {
        const n = parseInt(fileProg, 36);
        if (Number.isFinite(n) && n > 0) {
          await tx`SELECT setval('e_invoice_file_seq', GREATEST(${n}::bigint, (SELECT last_value FROM e_invoice_file_seq)))`;
        }
      }
      imported++;
    }
    receivedToStore.push(...prepared.filter((p) => p.item.action === 'received'));
    if (opts.applyTemplate) {
      const latest = [...ordered].sort((a, b) => b.item.date!.localeCompare(a.item.date!))[0];
      const tpl = latest ? templateFromNumber(latest.item.number!, latest.item.year!) : null;
      if (tpl) {
        await tx`
          INSERT INTO site_settings (key, value) VALUES ('billing.einvoice', ${jsonb({ number_template: tpl })})
          ON CONFLICT (key) DO UPDATE SET value = site_settings.value || ${jsonb({ number_template: tpl })}
        `;
      }
    }
    preview = summarize(prepared, receipts, currentTemplate, await sequenceMax(tx));
  });
  // Passive fuori dalla transazione principale (file e notifiche, idempotenti).
  let receivedImported = 0;
  for (const p of receivedToStore) {
    const sha = createHash('sha256').update(p.file.data).digest('hex');
    const res = await storeReceived({
      provider: 'desksite', providerRef: `import:${sha.slice(0, 32)}`, fileName: p.file.name,
      sdiIdentifier: null, receivedAt: p.doc?.date ? `${p.doc.date}T12:00:00Z` : null, raw: p.file.data,
    });
    if (res.created) receivedImported++;
  }
  const template = opts.applyTemplate ? await numberTemplate() : null;
  return {
    ...(preview as unknown as ImportPreview),
    imported,
    received_imported: receivedImported,
    customers_created: customersCreated,
    template_applied: template && template !== currentTemplate ? template : null,
  };
}

export { DEFAULT_NUMBER_TEMPLATE, romeDate };
