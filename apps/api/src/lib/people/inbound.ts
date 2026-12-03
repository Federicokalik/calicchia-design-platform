/**
 * upsertInbound(): punto unico di arrivo dei contatti (fase 5).
 *
 * Prima ogni form, prenotazione, GEO audit o form incorporato inseriva un
 * lead nuovo, senza guardare se la persona c'era già: la stessa persona
 * finiva tre volte in pipeline e un cliente che tornava sembrava un
 * estraneo. Qui:
 *  - la persona si trova per email, poi telefono (o si crea);
 *  - se ha già una trattativa aperta e recente, il nuovo messaggio si
 *    aggiunge a quella (niente doppioni in pipeline);
 *  - altrimenti nasce una trattativa nuova, collegata al cliente se la
 *    persona è già cliente (cliente che torna);
 *  - stesso riferimento della sorgente (es. id del contatto, uid della
 *    prenotazione) = stesso lead: ritentare non duplica.
 * L'avviso lead.new parte sempre, con la trattativa come riferimento.
 */

import { sql, jsonb } from '../../db';
import { logger } from '../logger';
import { romeDate, type Tx } from '../money/ledger';

const log = logger.child({ scope: 'inbound' });

/** Una trattativa aperta toccata negli ultimi N giorni assorbe i nuovi messaggi. */
export const REUSE_OPEN_LEAD_DAYS = 90;

export interface InboundInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  company?: string | null;
  /** website_form, embed_form, booking_<slug>, geo_audit, whatsapp... */
  source: string;
  /** Riferimento nella sorgente (id del contatto, uid della prenotazione). */
  sourceId?: string | null;
  /** false se sourceId non identifica il singolo invio (es. token del form incorporato). */
  idempotent?: boolean;
  message?: string | null;
  tags?: string[];
  estimatedValue?: number | null;
  consent?: { gdpr?: boolean; ip?: string | null; userAgent?: string | null };
  brandPalette?: unknown;
  /** Prenotazione da collegare alla trattativa. */
  bookingUid?: string | null;
  /** Avviso nella campanella (default true). */
  notify?: boolean;
  /** Titolo dell'avviso (default "Nuovo lead: …"). */
  notifyTitle?: string;
  notifyBody?: string;
  notifyUrl?: string;
  notifyChannels?: Partial<{ telegram: boolean; email: boolean }>;
}

export interface InboundResult {
  leadId: string;
  personId: string;
  customerId: string | null;
  /** true: trattativa nuova; false: messaggio aggiunto a una aperta (o stesso invio). */
  created: boolean;
  /** true: stesso riferimento della sorgente già registrato. */
  duplicate: boolean;
}

function noteLine(input: InboundInput): string {
  const when = romeDate();
  const head = `— ${when} · ${input.source}`;
  return input.message?.trim() ? `${head}\n${input.message.trim()}` : head;
}

export async function upsertInbound(input: InboundInput, outerTx?: Tx): Promise<InboundResult> {
  const name = input.name?.trim() || input.email?.split('@')[0] || input.phone || 'Senza nome';
  const run = async (tx: Tx): Promise<InboundResult> => {
    if (input.sourceId && input.idempotent !== false) {
      const [same] = await tx`
        SELECT id, person_id, customer_id FROM leads WHERE source = ${input.source} AND source_id = ${input.sourceId} LIMIT 1
      `;
      if (same) {
        await linkBooking(tx, input.bookingUid, String(same.id));
        return { leadId: String(same.id), personId: String(same.person_id), customerId: same.customer_id ?? null, created: false, duplicate: true };
      }
    }
    const [{ id: personId }] = await tx`
      SELECT upsert_person(${name}, ${input.email ?? null}, ${input.phone ?? null}, ${'inbound:' + input.source}) AS id
    `;
    const [open] = await tx`
      SELECT id, customer_id FROM leads
      WHERE person_id = ${personId} AND status NOT IN ('won', 'lost') AND anonymized_at IS NULL
        AND updated_at > now() - make_interval(days => ${REUSE_OPEN_LEAD_DAYS})
      ORDER BY updated_at DESC LIMIT 1
      FOR UPDATE
    `;
    if (open) {
      await tx`
        UPDATE leads SET
          notes = CASE WHEN COALESCE(notes, '') = '' THEN ${noteLine(input)} ELSE notes || E'\n\n' || ${noteLine(input)} END,
          company = COALESCE(NULLIF(company, ''), ${input.company ?? null}),
          email = COALESCE(email, ${input.email ?? null}),
          phone = COALESCE(phone, ${input.phone ?? null}),
          tags = (SELECT array_agg(DISTINCT t) FROM unnest(COALESCE(tags, '{}') || ${input.tags ?? []}::text[]) t),
          brand_palette = COALESCE(${input.brandPalette ? jsonb(input.brandPalette) : null}::jsonb, brand_palette),
          gdpr_consent = COALESCE(gdpr_consent, false) OR ${!!input.consent?.gdpr},
          updated_at = now()
        WHERE id = ${open.id}
      `;
      await linkBooking(tx, input.bookingUid, String(open.id));
      return { leadId: String(open.id), personId: String(personId), customerId: open.customer_id ?? null, created: false, duplicate: false };
    }
    const [lead] = await tx`
      INSERT INTO leads ${tx({
        name,
        email: input.email ?? null,
        phone: input.phone ?? null,
        company: input.company ?? null,
        source: input.source,
        source_id: input.sourceId ?? null,
        status: 'new',
        notes: input.message?.trim() || null,
        tags: input.tags ?? [],
        estimated_value: input.estimatedValue ?? null,
        gdpr_consent: input.consent?.gdpr ?? null,
        consent_ip: input.consent?.ip ?? null,
        consent_user_agent: input.consent?.userAgent ?? null,
        brand_palette: input.brandPalette ? jsonb(input.brandPalette) : null,
        person_id: personId,
      })}
      RETURNING id, customer_id
    `;
    await linkBooking(tx, input.bookingUid, String(lead.id));
    return { leadId: String(lead.id), personId: String(personId), customerId: lead.customer_id ?? null, created: true, duplicate: false };
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = outerTx ? await run(outerTx) : await sql.begin((tx: any) => run(tx)) as InboundResult;

  if (input.notify !== false && !result.duplicate) {
    const returning = result.customerId && result.created;
    const title = input.notifyTitle
      ?? (returning ? `Cliente che torna: ${name}` : result.created ? `Nuovo lead: ${name}` : `Nuovo messaggio da ${name} (trattativa aperta)`);
    import('../notify').then(({ notify }) => notify('lead.new', {
      title,
      body: input.notifyBody ?? [input.company, input.email, input.phone].filter(Boolean).join(' · '),
      entity: { type: 'lead', id: result.leadId },
      url: input.notifyUrl ?? `/pipeline?lead=${result.leadId}`,
      channels: input.notifyChannels,
      dedupeKey: input.sourceId ? `inbound:${input.source}:${input.sourceId}` : null,
    })).catch((err) => log.error({ err }, 'notify failed'));
  }
  if (result.created) {
    import('../workflow/triggers').then(({ fireEvent }) => {
      fireEvent('nuovo_lead', { name, email: input.email ?? null, phone: input.phone ?? null, company: input.company ?? null, lead_id: result.leadId });
    }).catch((err) => log.error({ err }, 'workflow trigger failed'));
  }
  return result;
}

async function linkBooking(tx: Tx, bookingUid: string | null | undefined, leadId: string) {
  if (!bookingUid) return;
  await tx`UPDATE calendar_bookings SET lead_id = ${leadId}::uuid WHERE uid = ${bookingUid} AND lead_id IS NULL`;
}
