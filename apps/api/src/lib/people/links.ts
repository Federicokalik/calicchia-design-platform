/**
 * Collegamenti delle comunicazioni alla persona (fase 5).
 *
 * WhatsApp: a ogni messaggio (non solo quando nasce la conversazione) il
 * numero si confronta in E.164 con le persone: la conversazione prende la
 * persona, il suo cliente e la sua trattativa aperta se non li ha già.
 * Prima il confronto era per cifre esatte e solo alla creazione: un numero
 * salvato senza +39 non si collegava mai.
 */

import { sql } from '../../db';
import type { Tx } from '../money/ledger';

export async function linkWhatsappConversation(conversationId: string, tx: Tx = sql): Promise<void> {
  const [row] = await tx`
    WITH conv AS (
      SELECT id, phone, person_id, customer_id, lead_id FROM whatsapp_conversations
      WHERE id = ${conversationId} AND NOT COALESCE(is_group, false) AND kind = 'chat'
    ),
    person AS (
      SELECT COALESCE(conv.person_id, (
        SELECT p.id FROM people p WHERE p.phone_e164 = norm_phone(conv.phone) AND p.anonymized_at IS NULL
        ORDER BY p.created_at LIMIT 1)) AS id
      FROM conv
    )
    SELECT conv.person_id AS cur_person, conv.customer_id AS cur_customer, conv.lead_id AS cur_lead, person.id AS person_id,
      (SELECT cp.customer_id FROM customer_people cp JOIN customers c ON c.id = cp.customer_id
        WHERE cp.person_id = person.id AND c.anonymized_at IS NULL
        ORDER BY cp.is_primary DESC, cp.created_at LIMIT 1) AS customer_id,
      (SELECT l.id FROM leads l WHERE l.person_id = person.id AND l.status NOT IN ('won', 'lost') AND l.anonymized_at IS NULL
        ORDER BY l.updated_at DESC LIMIT 1) AS lead_id
    FROM conv, person
  `;
  if (!row?.person_id) return;
  const next = {
    person_id: row.person_id,
    customer_id: row.cur_customer ?? row.customer_id ?? null,
    lead_id: row.cur_lead ?? row.lead_id ?? null,
  };
  if (next.person_id === row.cur_person && next.customer_id === row.cur_customer && next.lead_id === row.cur_lead) return;
  await tx`
    UPDATE whatsapp_conversations SET
      person_id = ${next.person_id}, customer_id = ${next.customer_id}, lead_id = ${next.lead_id}, updated_at = now()
    WHERE id = ${conversationId}
  `;
}

/**
 * Collegamento manuale (dall'admin) a un cliente o a una trattativa: tocca
 * solo quello indicato (prima collegare un lead azzerava il cliente) e, se
 * il numero non era di nessuno, lo aggiunge alla persona giusta così i
 * messaggi successivi si collegano da soli.
 */
export async function linkWhatsappConversationManually(
  conversationId: string,
  target: { customer_id?: string | null; lead_id?: string | null },
): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await sql.begin(async (tx: any) => {
    const [conv] = await tx`SELECT id, phone, contact_name, person_id FROM whatsapp_conversations WHERE id = ${conversationId} FOR UPDATE`;
    if (!conv) return;
    const set: Record<string, unknown> = { updated_at: new Date() };
    if (target.customer_id !== undefined) set.customer_id = target.customer_id;
    if (target.lead_id !== undefined) set.lead_id = target.lead_id;
    let personId: string | null = conv.person_id ?? null;
    if (!personId && target.lead_id) {
      const [lead] = await tx`SELECT person_id FROM leads WHERE id = ${target.lead_id}`;
      personId = lead?.person_id ?? null;
      if (personId) {
        // Il telefono della chat completa la persona del lead (se non ne ha uno).
        await tx`UPDATE people SET phone = ${'+' + String(conv.phone).replace(/\D/g, '')} WHERE id = ${personId} AND phone_e164 IS NULL`;
      }
    }
    if (!personId && target.customer_id) {
      const [{ id }] = await tx`SELECT upsert_person(${conv.contact_name ?? null}, NULL, ${'+' + String(conv.phone).replace(/\D/g, '')}, 'whatsapp') AS id`;
      personId = id;
      await tx`
        INSERT INTO customer_people (customer_id, person_id, roles) VALUES (${target.customer_id}, ${personId}, ARRAY['project'])
        ON CONFLICT (customer_id, person_id) DO NOTHING
      `;
    }
    if (personId) set.person_id = personId;
    await tx`UPDATE whatsapp_conversations SET ${tx(set)} WHERE id = ${conversationId}`;
  });
}
