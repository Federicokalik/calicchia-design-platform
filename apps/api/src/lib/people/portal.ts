/**
 * Accessi al portale per persona (fase 5, portal_identities).
 *
 * Prima un solo codice per azienda: chi lo riceveva lo girava ai colleghi e
 * revocarlo cacciava tutti. Ora ogni persona del cliente ha il suo codice e
 * le sue sessioni (session_version per identità); il JWT del portale porta
 * `iid` e il middleware controlla quella. I codici dati prima della 181 sono
 * passati al referente principale e restano validi.
 */

import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { sql } from '../../db';
import type { Tx } from '../money/ledger';
import { PeopleError } from './service';

/** Clienti che possono entrare nel portale (come in routes/portal/auth.ts). */
const customerAllowed = (alias = 'c') => sql`${sql(alias)}.status <> 'inactive' AND ${sql(alias)}.deleted_at IS NULL AND ${sql(alias)}.anonymized_at IS NULL`;

export interface PortalIdentity {
  identity_id: string;
  customer_id: string;
  person_id: string;
  session_version: number;
  person_name: string;
  person_email: string | null;
  person_phone: string | null;
  company_name: string | null;
  contact_name: string | null;
  customer_email: string | null;
  portal_logo: string | null;
}

const IDENTITY_SELECT = () => sql`
  pi.id AS identity_id, pi.customer_id, pi.person_id, pi.session_version,
  p.full_name AS person_name, p.email AS person_email, p.phone AS person_phone,
  c.company_name, c.contact_name, c.email AS customer_email, c.portal_logo
`;

/** Prefisso di ricerca del codice (PRJ-<22 caratteri>): i primi 4 dopo PRJ-. */
export function codePrefix(code: string): string | null {
  const tail = code.trim().replace(/^PRJ-/, '');
  return tail.length >= 16 ? tail.slice(0, 4) : null;
}

/**
 * Nuovo codice per la persona del cliente (crea l'accesso se non c'era).
 * Le sessioni aperte con il codice precedente vengono chiuse.
 */
export async function rotateIdentityCode(customerId: string, personId: string, tx: Tx = sql): Promise<{ identityId: string; code: string }> {
  const [link] = await tx`
    SELECT cp.person_id FROM customer_people cp JOIN customers c ON c.id = cp.customer_id
    JOIN people p ON p.id = cp.person_id
    WHERE cp.customer_id = ${customerId} AND cp.person_id = ${personId} AND c.anonymized_at IS NULL AND p.anonymized_at IS NULL
  `;
  if (!link) throw new PeopleError('Persona non collegata al cliente', 404);
  // 128 bit (audit B-010); "PRJ-" resta per i link già nelle email.
  const random = randomBytes(16).toString('base64url');
  const code = `PRJ-${random}`;
  const hash = await bcrypt.hash(code, 12);
  const [row] = await tx`
    INSERT INTO portal_identities (customer_id, person_id, access_code_hash, access_code_prefix, access_code_rotated_at)
    VALUES (${customerId}, ${personId}, ${hash}, ${random.slice(0, 4)}, now())
    ON CONFLICT (customer_id, person_id) DO UPDATE SET
      access_code_hash = EXCLUDED.access_code_hash,
      access_code_prefix = EXCLUDED.access_code_prefix,
      access_code_rotated_at = now(),
      revoked_at = NULL,
      session_version = portal_identities.session_version + 1
    RETURNING id
  `;
  return { identityId: String(row.id), code };
}

/** Codice scelto dall'admin (PUT del cliente con portal_access_code): come la rotazione. */
export async function setIdentityCode(customerId: string, personId: string, code: string, tx: Tx = sql): Promise<string> {
  const trimmed = code.trim();
  const hash = await bcrypt.hash(trimmed, 12);
  const [row] = await tx`
    INSERT INTO portal_identities (customer_id, person_id, access_code_hash, access_code_prefix, access_code_rotated_at)
    VALUES (${customerId}, ${personId}, ${hash}, ${codePrefix(trimmed)}, now())
    ON CONFLICT (customer_id, person_id) DO UPDATE SET
      access_code_hash = EXCLUDED.access_code_hash,
      access_code_prefix = EXCLUDED.access_code_prefix,
      access_code_rotated_at = now(),
      revoked_at = NULL,
      session_version = portal_identities.session_version + 1
    RETURNING id
  `;
  return String(row.id);
}

/** Referente principale del cliente (destinatario di default dell'accesso). */
export async function primaryPersonId(customerId: string, tx: Tx = sql): Promise<string | null> {
  const [row] = await tx`SELECT person_id FROM customer_people WHERE customer_id = ${customerId} AND is_primary`;
  return row ? String(row.person_id) : null;
}

/** Toglie l'accesso alla persona: niente codice, sessioni chiuse. */
export async function revokeIdentity(customerId: string, personId: string): Promise<boolean> {
  const rows = await sql`
    UPDATE portal_identities SET access_code_hash = NULL, access_code_prefix = NULL, revoked_at = now(),
      session_version = session_version + 1
    WHERE customer_id = ${customerId} AND person_id = ${personId}
    RETURNING id
  `;
  return rows.length > 0;
}

/** Chiude tutte le sessioni del cliente (ogni persona; anche i JWT di prima della 181). */
export async function revokeCustomerSessions(customerId: string, tx: Tx = sql): Promise<boolean> {
  const [c] = await tx`UPDATE customers SET session_version = session_version + 1 WHERE id = ${customerId} RETURNING id`;
  if (!c) return false;
  await tx`UPDATE portal_identities SET session_version = session_version + 1 WHERE customer_id = ${customerId}`;
  return true;
}

/** Accesso con il codice (eventualmente con l'email della persona). */
export async function findIdentityByCode(code: string, email?: string | null): Promise<PortalIdentity | null> {
  const provided = code.trim();
  if (!provided) return null;
  const prefix = codePrefix(provided);
  const rows = await sql`
    SELECT ${IDENTITY_SELECT()}, pi.access_code_hash
    FROM portal_identities pi
    JOIN customers c ON c.id = pi.customer_id
    JOIN people p ON p.id = pi.person_id
    WHERE pi.access_code_hash IS NOT NULL AND pi.revoked_at IS NULL AND p.anonymized_at IS NULL
      AND ${customerAllowed()}
      ${prefix ? sql`AND (pi.access_code_prefix = ${prefix} OR pi.access_code_prefix IS NULL)` : sql``}
      ${email ? sql`AND (p.email_norm = ${email.trim().toLowerCase()} OR lower(c.email) = ${email.trim().toLowerCase()})` : sql``}
  `;
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    if (await bcrypt.compare(provided, String(row.access_code_hash))) {
      const { access_code_hash: _h, ...identity } = row;
      return identity as unknown as PortalIdentity;
    }
  }
  return null;
}

/**
 * Persona a cui mandare il link d'accesso per email: chi ha un accesso
 * attivo, oppure il referente principale (l'accesso nasce ora, senza codice).
 */
export async function identityForEmail(email: string): Promise<PortalIdentity | null> {
  const e = email.trim().toLowerCase();
  const [candidate] = await sql`
    SELECT cp.customer_id, cp.person_id, pi.id AS identity_id
    FROM people p
    JOIN customer_people cp ON cp.person_id = p.id
    JOIN customers c ON c.id = cp.customer_id
    LEFT JOIN portal_identities pi ON pi.customer_id = cp.customer_id AND pi.person_id = cp.person_id
    WHERE p.email_norm = ${e} AND p.anonymized_at IS NULL AND ${customerAllowed()}
      AND ((pi.id IS NOT NULL AND pi.revoked_at IS NULL) OR (pi.id IS NULL AND cp.is_primary))
    ORDER BY (pi.id IS NOT NULL) DESC, pi.last_login_at DESC NULLS LAST, cp.is_primary DESC
    LIMIT 1
  `;
  if (!candidate) return null;
  let identityId = candidate.identity_id as string | null;
  if (!identityId) {
    const [row] = await sql`
      INSERT INTO portal_identities (customer_id, person_id) VALUES (${candidate.customer_id}, ${candidate.person_id})
      ON CONFLICT (customer_id, person_id) DO UPDATE SET updated_at = now()
      RETURNING id
    `;
    identityId = String(row.id);
  }
  return identityById(identityId);
}

export async function identityById(identityId: string): Promise<PortalIdentity | null> {
  const [row] = await sql`
    SELECT ${IDENTITY_SELECT()}
    FROM portal_identities pi
    JOIN customers c ON c.id = pi.customer_id
    JOIN people p ON p.id = pi.person_id
    WHERE pi.id = ${identityId} AND pi.revoked_at IS NULL AND p.anonymized_at IS NULL AND ${customerAllowed()}
  `;
  return (row as unknown as PortalIdentity) ?? null;
}

export async function touchIdentityLogin(identityId: string): Promise<void> {
  await sql`UPDATE portal_identities SET last_login_at = now() WHERE id = ${identityId}`;
}
