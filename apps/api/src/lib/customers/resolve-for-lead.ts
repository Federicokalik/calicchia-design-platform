/**
 * Cliente di un lead in conversione: si riusa prima di crearne uno.
 *
 * Prima /convert faceva sempre INSERT: con un cliente già esistente con la
 * stessa email l'indice unico (migrazione 108) faceva fallire la conversione
 * con un 500, e ripetere la conversione avrebbe creato un secondo cliente.
 * In produzione 3 lead su 4 avevano un cliente creato a parte e nessuno era
 * collegato.
 *
 * Ordine: cliente già collegato al lead → stessa email (senza distinzione di
 * maiuscole) → stesso telefono (ultime 10 cifre) → nuovo cliente. Un cliente
 * disattivato che torna viene riattivato; i suoi dati non vengono
 * sovrascritti con quelli del lead. Mai un cliente anonimizzato (GDPR).
 */

type Tx = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- TransactionSql di postgres.js (stesso schema delle rotte)

export interface LeadForConversion {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  converted_customer_id: string | null;
}

export interface ResolvedCustomer {
  customer: Record<string, unknown> & { id: string };
  /** true se il cliente è stato creato ora, false se esisteva già. */
  created: boolean;
}

function phoneDigits(phone: string | null): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(-10) : null;
}

export async function findOrCreateCustomerForLead(tx: Tx, lead: LeadForConversion): Promise<ResolvedCustomer> {
  if (lead.converted_customer_id) {
    const [linked] = await tx`
      SELECT * FROM customers WHERE id = ${lead.converted_customer_id} AND anonymized_at IS NULL LIMIT 1
    `;
    if (linked) return { customer: linked, created: false };
  }

  const email = (lead.email ?? '').trim().toLowerCase();
  const digits = phoneDigits(lead.phone);
  let existing: (Record<string, unknown> & { id: string }) | undefined;

  if (email) {
    [existing] = await tx`
      SELECT * FROM customers
      WHERE lower(email) = ${email} AND anonymized_at IS NULL
      ORDER BY (status = 'active') DESC, created_at ASC
      LIMIT 1
    `;
  }
  if (!existing && digits) {
    [existing] = await tx`
      SELECT * FROM customers
      WHERE anonymized_at IS NULL
        AND right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = ${digits}
      ORDER BY (status = 'active') DESC, created_at ASC
      LIMIT 1
    `;
  }

  if (existing) {
    const [reactivated] = await tx`
      UPDATE customers
      SET status = CASE WHEN status = 'inactive' THEN 'active' ELSE status END,
          lead_id = COALESCE(lead_id, ${lead.id}),
          updated_at = now()
      WHERE id = ${existing.id}
      RETURNING *
    `;
    return { customer: reactivated, created: false };
  }

  const [created] = await tx`
    INSERT INTO customers (contact_name, email, phone, company_name, lead_id, status)
    VALUES (${lead.name || lead.company || 'Cliente'}, ${email || null}, ${lead.phone}, ${lead.company}, ${lead.id}, 'active')
    RETURNING *
  `;
  return { customer: created, created: true };
}
