/**
 * Cliente incorporato in altre risorse (fatture, abbonamenti, preventivi).
 *
 * Mai `to_jsonb(c.*)`: la riga intera porta con sé portal_access_code_hash
 * (bcrypt del codice del portale), search_vector e colonne interne, che
 * finirebbero nelle risposte dell'admin e, tramite il gateway MCP, nel
 * contesto dei modelli. Qui solo i campi che servono a mostrare il cliente e a
 * costruire i documenti fiscali (cessionario della fattura SDI).
 *
 * Il frammento presuppone che la tabella customers sia joinata con alias `c`.
 */

import { sql } from '../../db';

export const CUSTOMER_EMBED_FIELDS = [
  'id',
  'company_name',
  'contact_name',
  'email',
  'phone',
  'status',
  'billing_address',
  'billing_emails',
  'vat_number',
  'fiscal_code',
  'sdi_code',
  'pec',
] as const;

/** `jsonb_build_object(...)` dei campi sicuri del cliente `c`; NULL se il join non trova righe. */
export function customerEmbedJson() {
  return sql`
    CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', c.id,
      'company_name', c.company_name,
      'contact_name', c.contact_name,
      'email', c.email,
      'phone', c.phone,
      'status', c.status,
      'billing_address', c.billing_address,
      'billing_emails', c.billing_emails,
      'vat_number', c.vat_number,
      'fiscal_code', c.fiscal_code,
      'sdi_code', c.sdi_code,
      'pec', c.pec
    ) END
  `;
}

/** Colonne interne del cliente che non devono mai uscire dall'API. */
// Fase 5: anche prefisso del codice e versione di sessione (prima uscivano in
// GET /api/customers, nell'export e nel gateway MCP).
const CUSTOMER_INTERNAL_KEYS = [
  'portal_access_code',
  'portal_access_code_hash',
  'portal_access_code_prefix',
  'session_version',
  'search_vector',
  'has_portal_identity',
] as const;

/** Rimuove le colonne interne da una riga `customers` letta con `c.*`. */
export function withoutCustomerInternals<T extends Record<string, unknown>>(row: T): Omit<T, (typeof CUSTOMER_INTERNAL_KEYS)[number]> {
  const copy: Record<string, unknown> = { ...row };
  for (const key of CUSTOMER_INTERNAL_KEYS) delete copy[key];
  return copy as Omit<T, (typeof CUSTOMER_INTERNAL_KEYS)[number]>;
}
