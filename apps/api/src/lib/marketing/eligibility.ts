/**
 * Idoneità all'invio marketing — regola stretta sul consenso (migrazione 186).
 *
 * Email: un contatto riceve campagne e automazioni solo se
 *   - ha una base giuridica: double opt-in con prova (data e IP della
 *     conferma) oppure cliente che ha comprato (almeno un incasso valido o un
 *     preventivo firmato: soft opt-in, art. 130 c. 4 Codice privacy);
 *   - è attivo, ha l'email, non ha revocato (disiscrizione da qualunque
 *     strada), non è in mkt_suppression, non si è opposto nelle preferenze.
 * Lead, contatti importati e confermati senza prova restano nell'audience ma
 * non ricevono nulla finché non confermano con il double opt-in.
 *
 * La regola vive in Postgres (mkt_email_block_reason in 186): la stessa
 * funzione dà l'esito qui, nelle anteprime e il motivo nell'Audience.
 *
 * WhatsApp: telefono e opt-in esplicito (wa_consent); la verifica per singolo
 * invio resta canSendWhatsApp() al momento dello scarico.
 */
import { sql } from '../../db';

// I frammenti composti di postgres-js non hanno un tipo pubblico pulito: `any`
// li lascia inserire (`${emailEligibility()}`) come nel resto del codice.
/** Frammento per `... WHERE mc.status='active' ${emailEligibility()}` (alias mc). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function emailEligibility(): any {
  return sql`AND mkt_email_block_reason(mc) IS NULL`;
}

/**
 * Aggiorna la base giuridica salvata (consent_basis) di tutti i contatti:
 * incassi e preventivi firmati la cambiano senza toccare il contatto. Gira
 * ogni notte e prima di accodare una campagna; l'esito dell'invio non dipende
 * da questo (mkt_email_block_reason ricalcola sempre), i filtri per base sì.
 */
export async function refreshConsentBasis(): Promise<number> {
  const [row] = await sql<Array<{ n: number }>>`SELECT mkt_refresh_consent_basis() AS n`;
  return row?.n ?? 0;
}

/** Motivo per cui il contatto non riceve email marketing adesso (null = inviabile). */
export async function emailBlockReason(contactId: string): Promise<string | null> {
  const [row] = await sql<Array<{ reason: string | null }>>`
    SELECT mkt_email_block_reason(mc) AS reason FROM mkt_contacts mc WHERE mc.id = ${contactId}`;
  return row ? row.reason : 'no_email';
}

/** true se il contatto può ricevere email marketing adesso (automazioni). */
export async function isEmailEligible(contactId: string): Promise<boolean> {
  return (await emailBlockReason(contactId)) === null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function whatsappEligibility(): any {
  return sql`
    AND mc.phone IS NOT NULL
    AND mc.wa_consent = 'opted_in'`;
}
