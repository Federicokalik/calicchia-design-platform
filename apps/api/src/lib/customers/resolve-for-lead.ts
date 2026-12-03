/**
 * Cliente di un lead in conversione: si riusa prima di crearne uno.
 *
 * Prima /convert faceva sempre INSERT: con un cliente già esistente con la
 * stessa email l'indice unico (migrazione 108) faceva fallire la conversione
 * con un 500, e ripetere la conversione avrebbe creato un secondo cliente.
 * In produzione 3 lead su 4 avevano un cliente creato a parte e nessuno era
 * collegato.
 *
 * Ordine: cliente già collegato al lead → cliente della persona del lead
 * (fase 5: chi torna è già nelle anagrafiche) → stessa email (senza
 * distinzione di maiuscole) → stesso telefono (ultime 10 cifre) → nuovo
 * cliente. Un cliente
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
  person_id?: string | null;
  customer_id?: string | null;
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

  // Cliente che torna: la trattativa lo sa già (customer_id dalla persona).
  if (lead.customer_id) {
    [existing] = await tx`SELECT * FROM customers WHERE id = ${lead.customer_id} AND anonymized_at IS NULL LIMIT 1`;
  }
  if (!existing && lead.person_id) {
    [existing] = await tx`
      SELECT c.* FROM customer_people cp JOIN customers c ON c.id = cp.customer_id
      WHERE cp.person_id = ${lead.person_id} AND c.anonymized_at IS NULL
      ORDER BY cp.is_primary DESC, (c.status = 'active') DESC, c.created_at ASC
      LIMIT 1
    `;
  }

  if (!existing && email) {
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
    await linkLeadPerson(tx, lead, reactivated.id);
    return { customer: reactivated, created: false };
  }

  const [created] = await tx`
    INSERT INTO customers (contact_name, email, phone, company_name, lead_id, status)
    VALUES (${lead.name || lead.company || 'Cliente'}, ${email || null}, ${lead.phone}, ${lead.company}, ${lead.id}, 'active')
    RETURNING *
  `;
  await linkLeadPerson(tx, lead, created.id);
  return { customer: created, created: true };
}

/**
 * La persona del lead diventa una persona del cliente (se non lo era: es.
 * cliente trovato per telefono con un altro referente) e la sua
 * conversazione WhatsApp e la sua posta passano al cliente.
 */
async function linkLeadPerson(tx: Tx, lead: LeadForConversion, customerId: string): Promise<void> {
  if (lead.person_id) {
    await tx`
      INSERT INTO customer_people (customer_id, person_id, roles)
      VALUES (${customerId}, ${lead.person_id}, ARRAY['project'])
      ON CONFLICT (customer_id, person_id) DO NOTHING
    `;
  }
  await tx`
    UPDATE whatsapp_conversations SET customer_id = ${customerId}, updated_at = now()
    WHERE customer_id IS NULL AND (lead_id = ${lead.id} ${lead.person_id ? tx`OR person_id = ${lead.person_id}` : tx``})
  `;
  await tx`
    INSERT INTO email_links (message_id, entity_type, entity_id, auto)
    SELECT el.message_id, 'cliente', ${customerId}, true FROM email_links el
    WHERE el.entity_type = 'lead' AND el.entity_id = ${lead.id}
      AND NOT EXISTS (SELECT 1 FROM email_links x WHERE x.message_id = el.message_id AND x.entity_type = 'cliente' AND x.entity_id = ${customerId})
  `;
}
