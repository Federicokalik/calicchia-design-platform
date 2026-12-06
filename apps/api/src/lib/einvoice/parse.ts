/**
 * Lettura di un XML FatturaPA (FPR12/FPA12), per le fatture passive e per
 * l'import dello storico: parti, documenti (un file può contenerne più di
 * uno), righe, riepiloghi IVA, bollo, pagamento. Gli importi tornano in
 * centesimi.
 */

import { XMLParser } from 'fast-xml-parser';

type Rec = Record<string, unknown>;

export interface ParsedParty {
  vat: string | null;
  vat_country: string | null;
  fiscal_code: string | null;
  name: string | null;
  /** Nome e Cognome invece della Denominazione. */
  is_person?: boolean;
  address: { street: string | null; postal_code: string | null; city: string | null; province: string | null; country: string | null };
  regime_fiscale?: string | null;
  sdi_code?: string | null;
  pec?: string | null;
}

export interface ParsedLine {
  description: string;
  quantity: number;
  unit_price_cents: number;
  amount_cents: number;
  vat_rate: number;
  natura: string | null;
}

export interface ParsedDocument {
  document_type: string;
  number: string;
  date: string;
  currency: string;
  total_cents: number | null;
  causale: string | null;
  stamp_duty_cents: number;
  related: Array<{ number: string | null; date: string | null }>;
  lines: ParsedLine[];
  vat_summary: Array<{ rate: number; natura: string | null; taxable_cents: number; tax_cents: number }>;
  taxable_cents: number;
  tax_cents: number;
  payment: { method: string | null; due_date: string | null; amount_cents: number | null; iban: string | null } | null;
}

export interface ParsedInvoice {
  format: string | null;
  progressivo: string | null;
  sdi_code: string | null;
  supplier: ParsedParty;
  customer: ParsedParty;
  documents: ParsedDocument[];
}

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ['FatturaElettronicaBody', 'DettaglioLinee', 'DatiRiepilogo', 'DatiPagamento', 'DettaglioPagamento', 'DatiFattureCollegate', 'Causale'].includes(name),
});

const s = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'object') return s((v as Rec)['#text']);
  const t = String(v).trim();
  return t ? t : null;
};
const obj = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const arr = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(obj) : v ? [obj(v)] : []);
const cents = (v: unknown): number | null => {
  const t = s(v);
  if (t === null) return null;
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};
const num = (v: unknown, d = 0): number => {
  const t = s(v);
  const n = t === null ? NaN : Number(t.replace(',', '.'));
  return Number.isFinite(n) ? n : d;
};

function party(node: Rec, kind: 'cedente' | 'cessionario'): ParsedParty {
  const anag = obj(node.DatiAnagrafici);
  const idIva = obj(anag.IdFiscaleIVA);
  const a = obj(anag.Anagrafica);
  const name = s(a.Denominazione) ?? ([s(a.Nome), s(a.Cognome)].filter(Boolean).join(' ') || null);
  const sede = obj(node.Sede);
  return {
    vat: s(idIva.IdCodice),
    vat_country: s(idIva.IdPaese),
    fiscal_code: s(anag.CodiceFiscale),
    name,
    is_person: !s(a.Denominazione) && !!(s(a.Nome) || s(a.Cognome)),
    address: {
      street: [s(sede.Indirizzo), s(sede.NumeroCivico)].filter(Boolean).join(' ') || null,
      postal_code: s(sede.CAP),
      city: s(sede.Comune),
      province: s(sede.Provincia),
      country: s(sede.Nazione),
    },
    ...(kind === 'cedente' ? { regime_fiscale: s(anag.RegimeFiscale) } : {}),
  };
}

export function parseFatturaPA(xml: string): ParsedInvoice {
  let doc: Rec;
  try {
    doc = parser.parse(xml) as Rec;
  } catch (err) {
    throw new Error(`XML non valido: ${(err as Error).message}`);
  }
  const root = obj(doc.FatturaElettronica);
  if (!Object.keys(root).length) throw new Error('Non è una fattura elettronica (manca FatturaElettronica)');
  const header = obj(root.FatturaElettronicaHeader);
  const trasm = obj(header.DatiTrasmissione);
  const customer = party(obj(header.CessionarioCommittente), 'cessionario');
  customer.sdi_code = s(trasm.CodiceDestinatario);
  customer.pec = s(trasm.PECDestinatario);

  const documents: ParsedDocument[] = arr(root.FatturaElettronicaBody).map((body) => {
    const general = obj(obj(body.DatiGenerali).DatiGeneraliDocumento);
    const goods = obj(body.DatiBeniServizi);
    const lines: ParsedLine[] = arr(goods.DettaglioLinee).map((l) => ({
      description: s(l.Descrizione) ?? '',
      quantity: num(l.Quantita, 1),
      unit_price_cents: cents(l.PrezzoUnitario) ?? 0,
      amount_cents: cents(l.PrezzoTotale) ?? 0,
      vat_rate: num(l.AliquotaIVA),
      natura: s(l.Natura),
    }));
    const summary = arr(goods.DatiRiepilogo).map((r) => ({
      rate: num(r.AliquotaIVA),
      natura: s(r.Natura),
      taxable_cents: cents(r.ImponibileImporto) ?? 0,
      tax_cents: cents(r.Imposta) ?? 0,
    }));
    const taxable = summary.reduce((sum, r) => sum + r.taxable_cents, 0);
    const tax = summary.reduce((sum, r) => sum + r.tax_cents, 0);
    const bollo = obj(general.DatiBollo);
    const pay = arr(body.DatiPagamento).flatMap((p) => arr(p.DettaglioPagamento))[0];
    const rawCausale = (Array.isArray(general.Causale) ? (general.Causale as unknown[]) : [general.Causale]).map(s).filter(Boolean);
    return {
      document_type: s(general.TipoDocumento) ?? 'TD01',
      number: s(general.Numero) ?? '',
      date: (s(general.Data) ?? '').slice(0, 10),
      currency: s(general.Divisa) ?? 'EUR',
      total_cents: cents(general.ImportoTotaleDocumento),
      causale: rawCausale.length ? rawCausale.join(' ') : null,
      stamp_duty_cents: s(bollo.BolloVirtuale) === 'SI' ? cents(bollo.ImportoBollo) ?? 0 : 0,
      related: arr(obj(body.DatiGenerali).DatiFattureCollegate).map((r) => ({ number: s(r.IdDocumento), date: s(r.Data)?.slice(0, 10) ?? null })),
      lines,
      vat_summary: summary,
      taxable_cents: taxable,
      tax_cents: tax,
      payment: pay
        ? { method: s(pay.ModalitaPagamento), due_date: s(pay.DataScadenzaPagamento)?.slice(0, 10) ?? null, amount_cents: cents(pay.ImportoPagamento), iban: s(pay.IBAN) }
        : null,
    };
  });
  if (!documents.length) throw new Error('Fattura senza documenti (FatturaElettronicaBody)');

  return {
    format: s(trasm.FormatoTrasmissione) ?? s(root['@_versione']),
    progressivo: s(trasm.ProgressivoInvio),
    sdi_code: s(trasm.CodiceDestinatario),
    supplier: party(obj(header.CedentePrestatore), 'cedente'),
    customer,
    documents,
  };
}

/** Totale del documento: ImportoTotaleDocumento o, se manca, imponibile + imposta + bollo. */
export function documentTotalCents(d: ParsedDocument): number {
  return d.total_cents ?? d.taxable_cents + d.tax_cents;
}
