/**
 * Clienti sulle fatture già importate (migrazione 193).
 *
 * Lo storico importato prima di avere i clienti in anagrafica ha
 * customer_id vuoto. Qui le fatture senza cliente si raggruppano per
 * P.IVA, codice fiscale o nome (dai dati stampati, customer_snapshot); per
 * ogni gruppo si propone il cliente esistente o uno nuovo dai dati della
 * fattura. Collegare imposta solo customer_id: i dati stampati non cambiano.
 */

import { sql } from '../../db';
import type { Tx } from '../money/ledger';
import {
  createCustomer, findCustomer, normalizeFiscalCode, normalizePec, normalizeSdi, normalizeVat,
  type CustomerDraft, type CustomerRef,
} from './import-customers';
import { EInvoiceError } from './service';

export interface UnlinkedGroup {
  key: string;
  name: string;
  vat_number: string | null;
  fiscal_code: string | null;
  invoices: number;
  total_cents: number;
  first_date: string | null;
  last_date: string | null;
  numbers: string[];
  /** Cliente esistente con la stessa P.IVA, codice fiscale o nome. */
  match: CustomerRef | null;
  /** Cliente che verrebbe creato dai dati della fattura. */
  draft: CustomerDraft;
}

interface Row {
  id: string;
  number: string | null;
  issue_date: string | null;
  total_cents: number | string;
  document_type: string;
  customer_snapshot: Record<string, unknown> | null;
}

const str = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

function draftFromSnapshot(s: Record<string, unknown>): CustomerDraft | null {
  const name = str(s.name);
  if (!name) return null;
  const a = (s.address && typeof s.address === 'object' ? s.address : {}) as Record<string, unknown>;
  return {
    name,
    kind: s.is_company === false ? 'individual' : 'company',
    vat_number: normalizeVat(str(s.vat_number) || null, str(a.country) || null),
    fiscal_code: normalizeFiscalCode(str(s.fiscal_code) || null),
    sdi_code: normalizeSdi(str(s.sdi_code) || null),
    pec: normalizePec(str(s.pec_email) || null),
    address: {
      street: str(a.street) || null, postal_code: str(a.postal_code) || null, city: str(a.city) || null,
      province: str(a.province) || null, country: str(a.country) || null,
    },
  };
}

const groupKey = (d: CustomerDraft) =>
  d.vat_number ? `vat:${d.vat_number}` : d.fiscal_code ? `cf:${d.fiscal_code}` : `name:${d.name.toLowerCase()}`;

async function groups(tx: Tx): Promise<Array<UnlinkedGroup & { ids: string[] }>> {
  const rows = await tx`
    SELECT id, number, issue_date::text AS issue_date, total_cents, document_type, customer_snapshot
    FROM e_invoices
    WHERE customer_id IS NULL AND status <> 'draft' AND customer_snapshot IS NOT NULL
    ORDER BY issue_date, seq
  ` as Row[];
  const byKey = new Map<string, UnlinkedGroup & { ids: string[] }>();
  for (const r of rows) {
    const draft = draftFromSnapshot(r.customer_snapshot ?? {});
    if (!draft) continue;
    const key = groupKey(draft);
    let g = byKey.get(key);
    if (!g) {
      g = {
        key, name: draft.name, vat_number: draft.vat_number, fiscal_code: draft.fiscal_code,
        invoices: 0, total_cents: 0, first_date: null, last_date: null, numbers: [], match: null, draft, ids: [],
      };
      byKey.set(key, g);
    }
    g.ids.push(r.id);
    g.invoices++;
    const sign = r.document_type === 'TD04' ? -1 : 1;
    g.total_cents += sign * Number(r.total_cents);
    if (r.number) g.numbers.push(r.number);
    if (r.issue_date) {
      if (!g.first_date || r.issue_date < g.first_date) g.first_date = r.issue_date;
      if (!g.last_date || r.issue_date > g.last_date) g.last_date = r.issue_date;
    }
  }
  for (const g of byKey.values()) {
    g.match = await findCustomer(tx, { vat: g.vat_number, fiscal_code: g.fiscal_code, name: g.name }, { byName: true });
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name, 'it'));
}

/** Gruppi di fatture senza cliente, con la proposta per ognuno. */
export async function unlinkedCustomerGroups(): Promise<UnlinkedGroup[]> {
  return (await groups(sql)).map(({ ids: _ids, ...g }) => g);
}

export interface LinkChoice {
  key: string;
  /** Cliente esistente; altrimenti `create`. */
  customer_id?: string | null;
  create?: boolean;
}

/** Collega i gruppi scelti (cliente esistente o creato dalla fattura), in una transazione. */
export async function linkCustomerGroups(choices: LinkChoice[]): Promise<{ linked: number; created: number }> {
  if (!choices.length) throw new EInvoiceError('Nessun gruppo scelto', 422);
  let linked = 0;
  let created = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await sql.begin(async (tx: any) => {
    const current = new Map((await groups(tx)).map((g) => [g.key, g]));
    for (const choice of choices) {
      const g = current.get(choice.key);
      if (!g) throw new EInvoiceError('Un gruppo non ha più fatture senza cliente: ricarica l\'elenco', 409);
      let customerId = choice.customer_id ?? null;
      if (customerId) {
        const [c] = await tx`SELECT 1 FROM customers WHERE id = ${customerId} AND anonymized_at IS NULL`;
        if (!c) throw new EInvoiceError(`Cliente non trovato per ${g.name}`, 422);
      } else if (choice.create) {
        // Un cliente uguale comparso nel frattempo si riusa invece di duplicarlo.
        const existing = await findCustomer(tx, { vat: g.draft.vat_number, fiscal_code: g.draft.fiscal_code });
        customerId = existing?.id ?? (await createCustomer(tx, g.draft, `Creato dalle fatture importate (${g.numbers.slice(0, 5).join(', ')})`)).id;
        if (!existing) created++;
      } else {
        throw new EInvoiceError(`Scegli un cliente o "crea" per ${g.name}`, 422);
      }
      const rows = await tx`
        UPDATE e_invoices SET customer_id = ${customerId}, updated_at = now()
        WHERE id = ANY(${g.ids}::uuid[]) AND customer_id IS NULL
        RETURNING id
      `;
      linked += rows.length;
    }
  });
  return { linked, created };
}

/** Collega una singola fattura senza cliente a un cliente esistente. */
export async function linkInvoiceCustomer(invoiceId: string, customerId: string): Promise<void> {
  const [inv] = await sql`SELECT customer_id, status FROM e_invoices WHERE id = ${invoiceId}`;
  if (!inv) throw new EInvoiceError('Fattura non trovata', 404);
  if (inv.customer_id) throw new EInvoiceError('La fattura ha già un cliente collegato', 409);
  const [c] = await sql`SELECT 1 FROM customers WHERE id = ${customerId} AND anonymized_at IS NULL`;
  if (!c) throw new EInvoiceError('Cliente non trovato', 422);
  await sql`UPDATE e_invoices SET customer_id = ${customerId}, updated_at = now() WHERE id = ${invoiceId} AND customer_id IS NULL`;
}
