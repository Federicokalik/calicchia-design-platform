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

/** Progressivo dal numero stampato (es. "FPR 12/2026" → 12): ultimo gruppo di cifre prima dell'anno. */
export function seqFromNumber(number: string, year?: number): number | null {
  const cleaned = year ? number.replace(new RegExp(`[/\\-_.\\s]*(${year}|${String(year).slice(-2)})\\s*$`), '') : number;
  const match = cleaned.match(/(\d+)(?!.*\d)/);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Modello da un numero dell'archivio (es. "FPR 12/2026" → "FPR {n}/{yyyy}"), per continuare lo stesso formato. */
export function templateFromNumber(number: string, year: number): string | null {
  const seq = seqFromNumber(number, year);
  if (!seq) return null;
  const yyyy = String(year);
  const yy = yyyy.slice(-2);
  const seqStr = String(seq);
  const idx = number.lastIndexOf(seqStr, number.length - (number.endsWith(yyyy) ? yyyy.length : number.endsWith(yy) ? yy.length : 0));
  if (idx < 0) return null;
  let tpl = `${number.slice(0, idx)}{n}${number.slice(idx + seqStr.length)}`;
  if (tpl.endsWith(yyyy)) tpl = `${tpl.slice(0, -4)}{yyyy}`;
  else if (tpl.endsWith(yy) && /[/\-_.\s]$/.test(tpl.slice(0, -2))) tpl = `${tpl.slice(0, -2)}{yy}`;
  return tpl;
}

export async function numberTemplate(): Promise<string> {
  const settings = await loadSetting('billing.einvoice') as Record<string, unknown> | null;
  const tpl = typeof settings?.number_template === 'string' ? settings.number_template.trim() : '';
  return tpl || DEFAULT_NUMBER_TEMPLATE;
}

/** Prossimo progressivo dell'anno, dentro la transazione di emissione. */
export async function allocateInvoiceSeq(tx: Tx, year: number): Promise<number> {
  await tx`INSERT INTO document_sequences (kind, year, last_number) VALUES ('invoice', ${year}, 0) ON CONFLICT DO NOTHING`;
  const [row] = await tx`
    UPDATE document_sequences SET last_number = last_number + 1
    WHERE kind = 'invoice' AND year = ${year}
    RETURNING last_number
  `;
  return Number(row.last_number);
}

/** Porta la sequenza almeno a `seq` (import dello storico, numero imposto a mano). */
export async function bumpInvoiceSeq(tx: Tx, year: number, seq: number): Promise<void> {
  await tx`INSERT INTO document_sequences (kind, year, last_number) VALUES ('invoice', ${year}, 0) ON CONFLICT DO NOTHING`;
  await tx`
    UPDATE document_sequences SET last_number = GREATEST(last_number, ${seq}::int)
    WHERE kind = 'invoice' AND year = ${year}
  `;
}
