/**
 * Numerazione delle fatture elettroniche: progressivo per anno, senza buchi.
 *
 * Il numero si assegna all'emissione, nella stessa transazione che emette la
 * fattura: UPDATE document_sequences ... RETURNING blocca la riga dell'anno,
 * quindi due emissioni concorrenti prendono numeri consecutivi e un errore
 * annulla anche l'incremento. Le bozze non hanno numero.
 *
 * L'import dello storico (Desksite) porta la sequenza al massimo importato:
 * il primo numero emesso dal gestionale continua da lì.
 *
 * Serie (migrazione 191): il formato del numero con progressivo e anno come
 * segnaposto ("{n}-{yyyy}", "{n}-{yyyy}-FE"). Serie diverse coesistono nello
 * stesso anno con progressivi e sequenze indipendenti.
 */

import { loadSetting } from '../settings-store';
import type { Tx } from '../money/ledger';

export const DEFAULT_NUMBER_TEMPLATE = '{n}';

/** Formato del numero stampato: {n} progressivo, {nnn} con zeri, {yyyy} e {yy} anno. */
export function formatInvoiceNumber(template: string, seq: number, year: number): string {
  const tpl = template?.trim() || DEFAULT_NUMBER_TEMPLATE;
  return tpl
    .replace(/\{(n+)\}/g, (_m, ns: string) => String(seq).padStart(ns.length, '0'))
    .replace(/\{yyyy\}/g, String(year))
    .replace(/\{yy\}/g, String(year).slice(-2));
}

const YEAR_MARK = '\u0001';
const YY_MARK = '\u0002';

/**
 * Il numero con l'anno sostituito da un segnaposto: l'anno a 4 cifre ovunque
 * compaia come gruppo a sé ("FPR 12/2026", "2026/12", "1-2023-FE"), altrimenti
 * le 2 cifre finali dopo un separatore ("12/26").
 */
function markYear(number: string, year: number): string {
  const yyyy = String(year);
  const full = new RegExp(`(^|[^0-9])${yyyy}(?![0-9])`);
  if (full.test(number)) return number.replace(full, `$1${YEAR_MARK}`);
  const short = new RegExp(`([/\\-_.\\s])${yyyy.slice(-2)}(\\s*)$`);
  return number.replace(short, `$1${YY_MARK}$2`);
}

/**
 * Progressivo dal numero stampato: ultimo gruppo di cifre che non è l'anno
 * (es. "FPR 12/2026" → 12, "2026/12" → 12, "1-2023-FE" → 1).
 */
export function seqFromNumber(number: string, year?: number): number | null {
  const cleaned = year ? markYear(number, year) : number;
  const match = cleaned.match(/(\d+)(?!.*\d)/) ?? number.match(/(\d+)(?!.*\d)/);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Modello da un numero dell'archivio (es. "FPR 12/2026" → "FPR {n}/{yyyy}", "1-2023-FE" → "{n}-{yyyy}-FE"), per continuare lo stesso formato. */
export function templateFromNumber(number: string, year: number): string | null {
  const marked = markYear(number, year);
  const match = marked.match(/(\d+)(?!.*\d)/);
  if (!match || match.index === undefined) return null;
  const n = Number(match[1]);
  if (!Number.isInteger(n) || n <= 0) return null;
  // Zeri iniziali ("007") → {nnn}, così il formato resta lo stesso.
  const placeholder = match[1].startsWith('0') ? `{${'n'.repeat(match[1].length)}}` : '{n}';
  const tpl = `${marked.slice(0, match.index)}${placeholder}${marked.slice(match.index + match[1].length)}`;
  return tpl.replace(YEAR_MARK, '{yyyy}').replace(YY_MARK, '{yy}');
}

/** Serie di un modello di numerazione: gli zeri non contano ("FPR {nnn}/{yy}" → "FPR {n}/{yy}"). Come e_invoice_template_series in SQL. */
export function seriesOf(template: string | null | undefined): string {
  return (template?.trim() || DEFAULT_NUMBER_TEMPLATE).replace(/\{n+\}/g, '{n}');
}

/** Serie di un numero stampato ("1-2023-FE" → "{n}-{yyyy}-FE"). Come e_invoice_series in SQL. */
export function seriesFromNumber(number: string, year: number): string | null {
  const tpl = templateFromNumber(number, year);
  return tpl ? seriesOf(tpl) : null;
}

export async function numberTemplate(): Promise<string> {
  const settings = await loadSetting('billing.einvoice') as Record<string, unknown> | null;
  const tpl = typeof settings?.number_template === 'string' ? settings.number_template.trim() : '';
  return tpl || DEFAULT_NUMBER_TEMPLATE;
}

/** Prossimo progressivo dell'anno nella serie, dentro la transazione di emissione. */
export async function allocateInvoiceSeq(tx: Tx, year: number, series: string): Promise<number> {
  await tx`INSERT INTO document_sequences (kind, series, year, last_number) VALUES ('invoice', ${series}, ${year}, 0) ON CONFLICT DO NOTHING`;
  const [row] = await tx`
    UPDATE document_sequences SET last_number = last_number + 1
    WHERE kind = 'invoice' AND series = ${series} AND year = ${year}
    RETURNING last_number
  `;
  return Number(row.last_number);
}

/** Porta la sequenza almeno a `seq` (import dello storico, numero imposto a mano). */
export async function bumpInvoiceSeq(tx: Tx, year: number, seq: number, series: string): Promise<void> {
  await tx`INSERT INTO document_sequences (kind, series, year, last_number) VALUES ('invoice', ${series}, ${year}, 0) ON CONFLICT DO NOTHING`;
  await tx`
    UPDATE document_sequences SET last_number = GREATEST(last_number, ${seq}::int)
    WHERE kind = 'invoice' AND series = ${series} AND year = ${year}
  `;
}
