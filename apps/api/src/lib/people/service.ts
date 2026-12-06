/**
 * Persone e ruoli nel cliente (fase 5, migrazione 181).
 *
 * Una persona esiste una volta sola (people), con email e telefono
 * normalizzati. Il cliente ha le sue persone con i ruoli (customer_people):
 * owner, billing (destinatari delle fatture), project, marketing, e un
 * referente principale.
 *
 * Compatibilità con i lettori di prima: customers.contact_name/email/phone
 * sono il referente principale e customers.billing_emails le email delle
 * persone con ruolo billing. Qui ogni modifica alle persone aggiorna quelle
 * colonne; il trigger customers_people_sync fa il verso opposto per chi
 * scrive ancora direttamente sul cliente (Stripe, assistente, import).
 */

import { sql } from '../../db';
import type { Tx } from '../money/ledger';
import { normEmail, normPhone } from './normalize';

export const PERSON_ROLES = ['owner', 'billing', 'project', 'marketing'] as const;
export type PersonRole = (typeof PERSON_ROLES)[number];

export class PeopleError extends Error {
  constructor(message: string, public status: 400 | 404 | 409 | 422 = 400) {
    super(message);
    this.name = 'PeopleError';
  }
}

export interface PersonRow {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  email_norm: string | null;
  phone_e164: string | null;
  notes: string | null;
  source: string | null;
  anonymized_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerPersonRow extends PersonRow {
  customer_id: string;
  roles: PersonRole[];
  is_primary: boolean;
  portal: {
    identity_id: string;
    has_code: boolean;
    revoked: boolean;
    last_login_at: string | null;
    rotated_at: string | null;
  } | null;
}

/** Trova la persona (email, poi telefono) o la crea; completa i dati mancanti. */
export async function upsertPerson(
  input: { name?: string | null; email?: string | null; phone?: string | null; source?: string | null },
  tx: Tx = sql,
): Promise<string> {
  const [row] = await tx`
    SELECT upsert_person(${input.name ?? null}, ${input.email ?? null}, ${input.phone ?? null}, ${input.source ?? null}) AS id
  `;
  return String(row.id);
}

export async function getPerson(id: string, tx: Tx = sql): Promise<PersonRow | null> {
  const [row] = await tx`SELECT * FROM people WHERE id = ${id}`;
  return (row as PersonRow) ?? null;
}

export async function findPersonByContact(email?: string | null, phone?: string | null, tx: Tx = sql): Promise<PersonRow | null> {
  const e = normEmail(email);
  const p = normPhone(phone);
  if (e) {
    const [row] = await tx`SELECT * FROM people WHERE email_norm = ${e}`;
    if (row) return row as PersonRow;
  }
  if (p) {
    const [row] = await tx`SELECT * FROM people WHERE phone_e164 = ${p} AND anonymized_at IS NULL ORDER BY created_at LIMIT 1`;
    if (row) return row as PersonRow;
  }
  return null;
}

/**
 * Cliente di un indirizzo email: una qualunque persona del cliente
 * (referente, amministrazione, progetto…), non solo customers.email del
 * referente principale. A parità vince chi ha quell'email come referente,
 * poi il cliente aggiornato più di recente. Clienti eliminati o anonimizzati
 * esclusi.
 */
export async function customerIdByEmail(email: string | null | undefined, tx: Tx = sql): Promise<string | null> {
  const e = normEmail(email);
  if (!e) return null;
  const [row] = await tx`
    SELECT c.id FROM customers c
    LEFT JOIN customer_people cp ON cp.customer_id = c.id
    LEFT JOIN people p ON p.id = cp.person_id
    WHERE c.deleted_at IS NULL AND c.anonymized_at IS NULL
      AND (p.email_norm = ${e} OR lower(c.email) = ${e})
    ORDER BY (lower(c.email) = ${e}) DESC, cp.is_primary DESC NULLS LAST, c.updated_at DESC
    LIMIT 1
  `;
  return row ? String(row.id) : null;
}

export async function listCustomerPeople(customerId: string, tx: Tx = sql): Promise<CustomerPersonRow[]> {
  const rows = await tx`
    SELECT p.*, cp.customer_id, cp.roles, cp.is_primary,
      CASE WHEN pi.id IS NULL THEN NULL ELSE jsonb_build_object(
        'identity_id', pi.id,
        'has_code', pi.access_code_hash IS NOT NULL,
        'revoked', pi.revoked_at IS NOT NULL,
        'last_login_at', pi.last_login_at,
        'rotated_at', pi.access_code_rotated_at
      ) END AS portal
    FROM customer_people cp
    JOIN people p ON p.id = cp.person_id
    LEFT JOIN portal_identities pi ON pi.customer_id = cp.customer_id AND pi.person_id = cp.person_id
    WHERE cp.customer_id = ${customerId}
    ORDER BY cp.is_primary DESC, ('billing' = ANY (cp.roles)) DESC, p.full_name
  `;
  return rows as CustomerPersonRow[];
}

/**
 * Riallinea le colonne del cliente usate dai lettori di prima: referente
 * principale (contact_name, email, phone) e destinatari amministrativi
 * (billing_emails). Il trigger customers_people_sync, scattando su questi
 * valori, ritrova le stesse persone: nessun ciclo.
 */
export async function syncCustomerContactColumns(customerId: string, tx: Tx): Promise<void> {
  const [primary] = await tx`
    SELECT p.full_name, p.email, p.phone FROM customer_people cp JOIN people p ON p.id = cp.person_id
    WHERE cp.customer_id = ${customerId} AND cp.is_primary
  `;
  const billing = (await tx`
    SELECT p.email_norm FROM customer_people cp JOIN people p ON p.id = cp.person_id
    WHERE cp.customer_id = ${customerId} AND 'billing' = ANY (cp.roles) AND p.email_norm IS NOT NULL
    ORDER BY cp.is_primary DESC, cp.created_at
    LIMIT 20
  `).map((r: { email_norm: string }) => r.email_norm);
  const set: Record<string, unknown> = { billing_emails: billing, updated_at: new Date() };
  if (primary) {
    set.contact_name = primary.full_name;
    set.email = primary.email ?? null;
    set.phone = primary.phone ?? null;
  }
  await tx`UPDATE customers SET ${tx(set)} WHERE id = ${customerId}`;
}

function cleanRoles(roles: readonly string[] | undefined, fallback: PersonRole[]): PersonRole[] {
  const list = (roles ?? fallback).filter((r): r is PersonRole => (PERSON_ROLES as readonly string[]).includes(r));
  return [...new Set(list)];
}

export interface CustomerPersonInput {
  person_id?: string;
  full_name?: string;
  email?: string | null;
  phone?: string | null;
  roles?: PersonRole[];
  is_primary?: boolean;
}

/** Aggiunge (o ritrova) una persona al cliente con i suoi ruoli. */
export async function addCustomerPerson(customerId: string, input: CustomerPersonInput): Promise<CustomerPersonRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return sql.begin(async (tx: any) => {
    const [customer] = await tx`SELECT id, anonymized_at FROM customers WHERE id = ${customerId} FOR UPDATE`;
    if (!customer) throw new PeopleError('Cliente non trovato', 404);
    if (customer.anonymized_at) throw new PeopleError('Cliente anonimizzato', 409);
    let personId = input.person_id ?? null;
    if (personId) {
      const person = await getPerson(personId, tx);
      if (!person) throw new PeopleError('Persona non trovata', 404);
    } else {
      if (!input.full_name?.trim() && !normEmail(input.email) && !normPhone(input.phone)) {
        throw new PeopleError('Serve almeno nome, email o telefono');
      }
      if (input.email && !normEmail(input.email)) throw new PeopleError('Email non valida', 422);
      if (input.phone && !normPhone(input.phone)) throw new PeopleError('Telefono non valido', 422);
      personId = await upsertPerson({ name: input.full_name, email: input.email, phone: input.phone, source: 'customer' }, tx);
    }
    const roles = cleanRoles(input.roles, ['project']);
    if (!roles.length) throw new PeopleError('Serve almeno un ruolo');
    if (roles.includes('billing')) {
      const person = (await getPerson(personId, tx))!;
      if (!person.email_norm) throw new PeopleError('Per ricevere le fatture serve un\'email', 422);
    }
    await tx`
      INSERT INTO customer_people (customer_id, person_id, roles)
      VALUES (${customerId}, ${personId}, ${roles})
      ON CONFLICT (customer_id, person_id) DO UPDATE
        SET roles = (SELECT array_agg(DISTINCT r ORDER BY r) FROM unnest(customer_people.roles || EXCLUDED.roles) r)
    `;
    if (input.is_primary) {
      await tx`UPDATE customer_people SET is_primary = false WHERE customer_id = ${customerId} AND is_primary AND person_id <> ${personId}`;
      await tx`UPDATE customer_people SET is_primary = true WHERE customer_id = ${customerId} AND person_id = ${personId}`;
    }
    await syncCustomerContactColumns(customerId, tx);
    return (await listCustomerPeople(customerId, tx)).find((p) => p.id === personId)!;
  });
}

/** Ruoli e referente principale di una persona del cliente; anche nome, email e telefono. */
export async function updateCustomerPerson(customerId: string, personId: string, patch: {
  roles?: PersonRole[];
  is_primary?: boolean;
  full_name?: string;
  email?: string | null;
  phone?: string | null;
}): Promise<CustomerPersonRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return sql.begin(async (tx: any) => {
    const [link] = await tx`
      SELECT * FROM customer_people WHERE customer_id = ${customerId} AND person_id = ${personId} FOR UPDATE
    `;
    if (!link) throw new PeopleError('Persona non collegata al cliente', 404);
    if (patch.full_name !== undefined || patch.email !== undefined || patch.phone !== undefined) {
      await updatePersonTx(tx, personId, patch);
    }
    if (patch.roles) {
      const roles = cleanRoles(patch.roles, []);
      if (!roles.length && !(patch.is_primary ?? link.is_primary)) throw new PeopleError('Serve almeno un ruolo');
      if (roles.includes('billing')) {
        const person = (await getPerson(personId, tx))!;
        if (!person.email_norm) throw new PeopleError('Per ricevere le fatture serve un\'email', 422);
      }
      await tx`UPDATE customer_people SET roles = ${roles} WHERE customer_id = ${customerId} AND person_id = ${personId}`;
    }
    if (patch.is_primary === true && !link.is_primary) {
      await tx`UPDATE customer_people SET is_primary = false WHERE customer_id = ${customerId} AND is_primary`;
      await tx`UPDATE customer_people SET is_primary = true WHERE customer_id = ${customerId} AND person_id = ${personId}`;
    } else if (patch.is_primary === false && link.is_primary) {
      throw new PeopleError('Scegli prima un altro referente principale', 409);
    }
    await syncCustomerContactColumns(customerId, tx);
    return (await listCustomerPeople(customerId, tx)).find((p) => p.id === personId)!;
  });
}

/** Toglie la persona dal cliente (la persona resta: può avere lead, conversazioni, altri clienti). */
export async function removeCustomerPerson(customerId: string, personId: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await sql.begin(async (tx: any) => {
    const [link] = await tx`SELECT is_primary FROM customer_people WHERE customer_id = ${customerId} AND person_id = ${personId} FOR UPDATE`;
    if (!link) throw new PeopleError('Persona non collegata al cliente', 404);
    if (link.is_primary) throw new PeopleError('È il referente principale: scegline un altro prima di toglierla', 409);
    // Niente accesso al portale per chi non è più del cliente.
    await tx`DELETE FROM portal_identities WHERE customer_id = ${customerId} AND person_id = ${personId}`;
    await tx`DELETE FROM customer_people WHERE customer_id = ${customerId} AND person_id = ${personId}`;
    await syncCustomerContactColumns(customerId, tx);
  });
}

/**
 * Modifica nome, email, telefono della persona. Un'email già di un'altra
 * persona è un conflitto (sono due persone: vanno unite, non sovrascritte).
 */
async function updatePersonTx(tx: Tx, personId: string, patch: { full_name?: string; email?: string | null; phone?: string | null }) {
  const person = await getPerson(personId, tx);
  if (!person) throw new PeopleError('Persona non trovata', 404);
  if (person.anonymized_at) throw new PeopleError('Persona anonimizzata', 409);
  const set: Record<string, unknown> = {};
  if (patch.full_name !== undefined) {
    if (!patch.full_name.trim()) throw new PeopleError('Il nome non può essere vuoto');
    set.full_name = patch.full_name.trim();
  }
  if (patch.email !== undefined) {
    const e = patch.email ? normEmail(patch.email) : null;
    if (patch.email && !e) throw new PeopleError('Email non valida', 422);
    if (e && e !== person.email_norm) {
      const [other] = await tx`SELECT id, full_name FROM people WHERE email_norm = ${e} AND id <> ${personId}`;
      if (other) throw new PeopleError(`Email già di un'altra persona (${other.full_name})`, 409);
    }
    set.email = patch.email ? patch.email.trim() : null;
  }
  if (patch.phone !== undefined) {
    if (patch.phone && !normPhone(patch.phone)) throw new PeopleError('Telefono non valido', 422);
    set.phone = patch.phone ? patch.phone.trim() : null;
  }
  if (!Object.keys(set).length) return;
  await tx`UPDATE people SET ${tx(set)} WHERE id = ${personId}`;
  // Le colonne di compatibilità di ogni cliente in cui la persona è referente o destinataria.
  const customers = await tx`
    SELECT DISTINCT customer_id FROM customer_people
    WHERE person_id = ${personId} AND (is_primary OR 'billing' = ANY (roles))
  `;
  for (const c of customers) await syncCustomerContactColumns(String(c.customer_id), tx);
}

export async function updatePerson(personId: string, patch: { full_name?: string; email?: string | null; phone?: string | null; notes?: string | null }): Promise<PersonRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return sql.begin(async (tx: any) => {
    await updatePersonTx(tx, personId, patch);
    if (patch.notes !== undefined) await tx`UPDATE people SET notes = ${patch.notes} WHERE id = ${personId}`;
    return (await getPerson(personId, tx))!;
  });
}

/** Cliente di una persona (referente o con ruolo): il principale per primo. */
export async function customerForPerson(personId: string, tx: Tx = sql): Promise<string | null> {
  const [row] = await tx`
    SELECT cp.customer_id FROM customer_people cp JOIN customers c ON c.id = cp.customer_id
    WHERE cp.person_id = ${personId} AND c.anonymized_at IS NULL
    ORDER BY cp.is_primary DESC, cp.created_at LIMIT 1
  `;
  return row ? String(row.customer_id) : null;
}

/** Tutto quello che si sa di una persona: clienti, trattative, conversazioni, posta. */
export async function personOverview(personId: string) {
  const person = await getPerson(personId);
  if (!person) throw new PeopleError('Persona non trovata', 404);
  const [customers, leads, conversations, emails] = await Promise.all([
    sql`
      SELECT c.id, COALESCE(NULLIF(c.company_name, ''), c.contact_name) AS name, c.status, cp.roles, cp.is_primary
      FROM customer_people cp JOIN customers c ON c.id = cp.customer_id
      WHERE cp.person_id = ${personId} ORDER BY cp.is_primary DESC, c.created_at
    `,
    sql`
      SELECT id, name, status, source, customer_id, estimated_value, created_at, updated_at
      FROM leads WHERE person_id = ${personId} ORDER BY created_at DESC LIMIT 50
    `,
    sql`
      SELECT id, phone, contact_name, last_message_at, last_message_preview, unread_count, customer_id, lead_id
      FROM whatsapp_conversations WHERE person_id = ${personId} ORDER BY last_message_at DESC NULLS LAST LIMIT 20
    `,
    person.email_norm
      ? sql`
          SELECT m.id, m.subject, m.from_addr, m.from_name, m.received_at, m.snippet
          FROM email_messages m
          WHERE lower(m.from_addr) = ${person.email_norm}
             OR m.to_addrs::text ILIKE ${'%' + person.email_norm + '%'}
             OR m.cc_addrs::text ILIKE ${'%' + person.email_norm + '%'}
          ORDER BY m.received_at DESC NULLS LAST LIMIT 20
        `
      : Promise.resolve([]),
  ]);
  return { person, customers, leads, conversations, emails };
}

/** Ricerca per nome, email o telefono (rubrica). */
export async function searchPeople(q: string, limit = 20): Promise<PersonRow[]> {
  const term = q.trim();
  if (!term) {
    // Senza ricerca: le persone toccate di recente.
    const recent = await sql`SELECT * FROM people WHERE anonymized_at IS NULL ORDER BY updated_at DESC LIMIT ${Math.min(Math.max(limit, 1), 100)}`;
    return recent as unknown as PersonRow[];
  }
  const phone = normPhone(term);
  const like = `%${term.toLowerCase()}%`;
  const rows = await sql`
    SELECT * FROM people
    WHERE anonymized_at IS NULL
      AND (lower(full_name) LIKE ${like} OR email_norm LIKE ${like} ${phone ? sql`OR phone_e164 = ${phone}` : sql``})
    ORDER BY (email_norm = ${term.toLowerCase()}) DESC, updated_at DESC
    LIMIT ${Math.min(Math.max(limit, 1), 100)}
  `;
  return rows as unknown as PersonRow[];
}
