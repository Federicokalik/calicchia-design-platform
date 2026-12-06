/**
 * Clienti dalle fatture importate (storico elettronico e cartaceo).
 *
 * Un cliente si riconosce da P.IVA o codice fiscale; per le fatture cartacee,
 * dove spesso c'è solo il nome, anche dal nome esatto (senza maiuscole e
 * spazi doppi). Se non c'è, l'import può crearlo con i dati della fattura:
 * nessun contatto (email, telefono), che si aggiunge dopo dalla scheda.
 */

import { jsonb } from '../../db';
import type { Tx } from '../money/ledger';
import type { ParsedParty } from './parse';

export interface CustomerDraft {
  name: string;
  kind: 'company' | 'individual';
  vat_number: string | null;
  fiscal_code: string | null;
  sdi_code: string | null;
  pec: string | null;
  address: { street: string | null; postal_code: string | null; city: string | null; province: string | null; country: string | null } | null;
}

export interface CustomerRef {
  id: string;
  name: string;
}

const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim();

/** P.IVA nel formato della scheda cliente: 11 cifre per l'Italia, codice paese + identificativo per l'estero. */
export function normalizeVat(vat: string | null | undefined, country?: string | null): string | null {
  const raw = (vat ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (!raw) return null;
  const it = raw.replace(/^IT/, '');
  if (/^\d{11}$/.test(it)) return it;
  const c = (country ?? '').toUpperCase();
  const foreign = c && c !== 'IT' && !raw.startsWith(c) ? `${c}${raw}` : raw;
  return /^[A-Z]{2}[0-9A-Z]{2,28}$/.test(foreign) ? foreign : null;
}

export function normalizeFiscalCode(cf: string | null | undefined): string | null {
  const v = (cf ?? '').toUpperCase().replace(/\s+/g, '');
  return /^([A-Z0-9]{16}|[0-9]{11})$/.test(v) ? v : null;
}

export function normalizeSdi(code: string | null | undefined): string | null {
  const v = (code ?? '').toUpperCase().trim();
  // 0000000: nessun codice destinatario (privato o PEC).
  return /^[A-Z0-9]{6,7}$/.test(v) && !/^0+$/.test(v) ? v : null;
}

export function normalizePec(pec: string | null | undefined): string | null {
  const v = (pec ?? '').toLowerCase().trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/** Bozza di cliente dal cessionario di una FatturaPA. */
export function draftFromParty(p: ParsedParty): CustomerDraft | null {
  const name = clean(p.name);
  if (!name) return null;
  const vat = normalizeVat(p.vat, p.vat_country);
  return {
    name,
    // Nome e Cognome (senza Denominazione): persona fisica, anche con P.IVA (ditta individuale).
    kind: p.is_person ? 'individual' : 'company',
    vat_number: vat,
    fiscal_code: normalizeFiscalCode(p.fiscal_code),
    sdi_code: normalizeSdi(p.sdi_code),
    pec: normalizePec(p.pec),
    address: p.address,
  };
}

/** Chiave per non creare due volte lo stesso cliente nello stesso import. */
export function draftKey(d: CustomerDraft): string {
  if (d.vat_number) return `vat:${d.vat_number}`;
  if (d.fiscal_code) return `cf:${d.fiscal_code}`;
  return `name:${d.name.toLowerCase()}`;
}

/** Cliente esistente: P.IVA, poi codice fiscale, poi (se `byName`) nome esatto. */
export async function findCustomer(
  tx: Tx,
  q: { vat?: string | null; fiscal_code?: string | null; name?: string | null },
  opts: { byName?: boolean } = {},
): Promise<CustomerRef | null> {
  const vat = normalizeVat(q.vat) ?? '';
  const cf = normalizeFiscalCode(q.fiscal_code) ?? (q.fiscal_code ?? '').toUpperCase().trim();
  const name = opts.byName ? clean(q.name).toLowerCase() : '';
  if (!vat && !cf && !name) return null;
  const [c] = await tx`
    SELECT id, COALESCE(NULLIF(company_name, ''), contact_name, email) AS name,
           CASE
             WHEN ${vat} <> '' AND upper(regexp_replace(COALESCE(vat_number, ''), '^IT|[^0-9A-Za-z]', '', 'gi')) = ${vat} THEN 1
             WHEN ${cf} <> '' AND upper(trim(COALESCE(fiscal_code, ''))) = ${cf} THEN 2
             ELSE 3
           END AS rank
    FROM customers
    WHERE anonymized_at IS NULL AND (
         (${vat} <> '' AND upper(regexp_replace(COALESCE(vat_number, ''), '^IT|[^0-9A-Za-z]', '', 'gi')) = ${vat})
      OR (${cf} <> '' AND upper(trim(COALESCE(fiscal_code, ''))) = ${cf})
      OR (${name} <> '' AND (
            lower(regexp_replace(btrim(COALESCE(company_name, '')), '\\s+', ' ', 'g')) = ${name}
         OR lower(regexp_replace(btrim(contact_name), '\\s+', ' ', 'g')) = ${name}))
    )
    ORDER BY rank, created_at LIMIT 1
  `;
  return c ? { id: String(c.id), name: String(c.name ?? '') } : null;
}

/** Crea il cliente dalla bozza (senza contatti e senza Stripe). */
export async function createCustomer(tx: Tx, d: CustomerDraft, note: string): Promise<CustomerRef> {
  const address = d.address
    ? Object.fromEntries(Object.entries(d.address).filter(([, v]) => v))
    : {};
  const [row] = await tx`
    INSERT INTO customers ${tx({
      company_name: d.kind === 'company' ? d.name : null,
      contact_name: d.name,
      kind: d.kind,
      vat_number: d.vat_number,
      fiscal_code: d.fiscal_code,
      sdi_code: d.sdi_code,
      pec: d.pec,
      billing_address: jsonb(address),
      notes: note,
    })}
    RETURNING id
  `;
  return { id: String(row.id), name: d.name };
}
