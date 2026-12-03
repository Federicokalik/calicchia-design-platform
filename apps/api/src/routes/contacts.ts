import { Hono } from 'hono';
import { publicContactSchema, firstZodIssue } from '@calicchia/shared';
import { sql, jsonb } from '../db';
import { authMiddleware } from '../middleware/auth';
import { sendContactNotification } from '../lib/email';
import { captcha } from '../lib/captcha';
import { getClientIp } from '../lib/client-ip';
import {
  createBooking,
  BookingConflictError,
  BookingValidationError,
} from '../lib/calendar/booking';
import { isCalendarUnavailable } from '../lib/calendar/errors';
import { computeAvailableSlots } from '../lib/calendar/slots';
import {
  sendBookingConfirmation,
  sendBookingAdminNotification,
  sendBookingPendingRequest,
} from '../lib/calendar/email';
import {
  isAuditLeadSource,
  scheduleAuditOnboardingSequence,
  runLeadAuditSequence,
} from '../jobs/lead-audit-sequence';
import {
  isPaletteLeadSource,
  schedulePaletteOnboardingSequence,
  runLeadPaletteSequence,
} from '../jobs/lead-palette-sequence';
import { logger } from '../lib/logger';

const log = logger.child({ scope: 'contacts' });

export const contacts = new Hono();

// Slug del nuovo event type dedicato al form contatti
const CONTACT_FORM_EVENT_TYPE = process.env.CONTACT_FORM_EVENT_TYPE || 'consulenza-gratuita-30min';

// ─── Public: slot disponibili per il form contatti ──────────────────────────
// Mantiene compatibilità con il vecchio path /cal-slots ma usa il sistema interno.

contacts.get('/cal-slots', async (c) => {
  const date = c.req.query('date');
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return c.json({ error: 'Parametro date richiesto (YYYY-MM-DD)' }, 400);
  }

  try {
    const result = await computeAvailableSlots({
      eventTypeIdOrSlug: CONTACT_FORM_EVENT_TYPE,
      fromDateLocal: date,
      toDateLocal: date,
      onlyPublic: true,
    });

    if (!result) return c.json({ error: 'Tipologia di prenotazione non disponibile' }, 503);

    // Mantiene la shape originale { slots: { 'YYYY-MM-DD': [{time}] } } per compat
    // con MultiStepContactForm finché non viene aggiornato.
    const slotsByDate: Record<string, { time: string }[]> = {};
    for (const [d, list] of Object.entries(result.slotsByDate)) {
      slotsByDate[d] = list.map((s) => ({ time: s.start }));
    }

    return c.json({ slots: slotsByDate });
  } catch (err) {
    // Calendario non verificabile (store Radicale): 503 con il testo del
    // design §9, come le route del calendario pubblico.
    if (isCalendarUnavailable(err)) {
      log.warn({ reason: err.reason, detail: err.detail }, 'cal-slots: calendario non verificabile (503)');
      return c.json(err.toPublicBody(), 503);
    }
    log.error({ err }, 'cal-slots error');
    return c.json({ error: 'Errore nel recupero degli slot disponibili' }, 500);
  }
});

// ─── Public: Submit contact form ───────────────────────────────

contacts.post('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body) return c.json({ error: 'Dati non validi' }, 400);
  const { turnstile_token } = body as { turnstile_token?: string };

  // Captcha verification (siteKeyId binds the token to the public contact form)
  const captchaResult = await captcha.verify(turnstile_token || '', {
    remoteIp: getClientIp(c) ?? undefined,
    siteKeyId: 'contact_form',
  });
  if (!captchaResult.ok) {
    return c.json({ error: 'Verifica anti-bot fallita. Ricarica la pagina e riprova.' }, 403);
  }

  // Audit J-K-11: contract validated via the shared schema (the file used
  // to inline ~30 lines of typeof / .length / regex checks). zod handles
  // trim, lowercase, default-empty-string, transforms; we read the typed
  // result instead of re-asserting types.
  const parsed = publicContactSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: firstZodIssue(parsed.error) }, 400);
  }
  const {
    name, email, message, phone, company,
    services, sectors,
    wants_call, wants_meet, gdpr_consent,
    source_page, source_service, source_profession,
    lead_source,
    meet_slot,
    brand_palette,
  } = parsed.data;

  const safeServices = services ?? null;
  const safeSectors = sectors ?? null;
  const safeLeadSource = lead_source ?? null;
  // Palette dal tool "Palette di settore": già validata da brandPaletteSchema.
  const brandPalette = brand_palette ?? null;

  // Crea booking interno se l'utente ha scelto uno slot
  let calBookingUid: string | null = null;
  let meetingUrl: string | null = null;
  let bookingConflict = false;

  const consentIp = getClientIp(c) ?? null;
  const consentUserAgent = c.req.header('user-agent')?.slice(0, 512) ?? null;

  if (wants_meet && meet_slot) {
    try {
      const { booking, eventType } = await createBooking({
        event_type_slug: CONTACT_FORM_EVENT_TYPE,
        start: meet_slot,
        attendee: {
          name,
          email,
          phone: phone || undefined,
          company: company || undefined,
          timezone: 'Europe/Rome',
          message: message || undefined,
        },
        source: 'contact_form',
        require_available_slot: true,
        source_metadata: {
          source_page: source_page || null,
          source_service: source_service || null,
          source_profession: source_profession || null,
          lead_source: safeLeadSource,
        },
        // GDPR art. 7 — consent proof originates from the same form submission
        consent_ip: consentIp,
        consent_user_agent: consentUserAgent,
      });

      calBookingUid = booking.uid;
      meetingUrl = booking.location_value || null;

      // Email asincrone (non blocca il form). Con requires_approval il booking
      // nasce pending → email "richiesta ricevuta" invece della conferma.
      Promise.allSettled(
        booking.status === 'pending'
          ? [
              sendBookingPendingRequest({ booking, eventType, recipient: 'attendee' }),
              sendBookingPendingRequest({ booking, eventType, recipient: 'admin' }),
            ]
          : [
              sendBookingConfirmation({ booking, eventType }),
              sendBookingAdminNotification({ booking, eventType }),
            ]
      ).catch((err) => log.error({ err }, 'booking email error'));
    } catch (err) {
      if (err instanceof BookingConflictError) {
        bookingConflict = true;
      } else if (err instanceof BookingValidationError) {
        log.warn({ err }, 'booking validation');
      } else {
        log.error({ err }, 'booking create error');
      }
      // Non blocca il form — il messaggio viene salvato comunque
    }
  }

  const [inserted] = await sql`
    INSERT INTO contacts (
      name, email, message, phone, company,
      services, sectors,
      wants_call, wants_meet, gdpr_consent,
      source_page, source_service, source_profession,
      lead_source,
      meet_slot, cal_booking_uid,
      consent_ip, consent_user_agent,
      brand_palette
    )
    VALUES (
      ${name},
      ${email},
      ${message || null},
      ${phone || null},
      ${company || null},
      ${safeServices},
      ${safeSectors},
      ${!!wants_call},
      ${!!wants_meet},
      ${!!gdpr_consent},
      ${typeof source_page === 'string' ? source_page.slice(0, 255) : null},
      ${typeof source_service === 'string' ? source_service.slice(0, 100) : null},
      ${typeof source_profession === 'string' ? source_profession.slice(0, 100) : null},
      ${safeLeadSource},
      ${meet_slot || null},
      ${calBookingUid},
      ${consentIp},
      ${consentUserAgent},
      ${jsonb(brandPalette)}
    )
    RETURNING id
  `;

  if (isAuditLeadSource(safeLeadSource)) {
    scheduleAuditOnboardingSequence(inserted.id, safeLeadSource)
      .then(() => runLeadAuditSequence())
      .catch((err) => log.error({ err }, 'audit sequence schedule failed'));
  }

  if (isPaletteLeadSource(safeLeadSource)) {
    schedulePaletteOnboardingSequence(inserted.id, safeLeadSource, brandPalette)
      .then((scheduled) => (scheduled ? runLeadPaletteSequence() : undefined))
      .catch((err) => log.error({ err }, 'palette sequence schedule failed'));
  }

  // Auto-create lead in pipeline + notify Telegram
  try {
    await sql`
      INSERT INTO leads (name, email, phone, company, source, source_id, status, notes, brand_palette)
      VALUES (
        ${name},
        ${email},
        ${phone || null},
        ${company || null},
        'website_form',
        ${inserted.id},
        'new',
        ${message || null},
        ${jsonb(brandPalette)}
      )
    `;
    // Campanella + Telegram (l'email dettagliata parte qui sotto, come prima).
    import('../lib/notify').then(({ notify }) => notify('lead.new', {
      title: `Nuovo lead dal sito: ${name}${company ? ` (${company})` : ''}`,
      body: `${email}${phone ? `\n${phone}` : ''}`,
      url: '/pipeline',
      channels: { email: false },
    })).catch((err) => log.error({ err }, 'notify failed'));
    // Fire workflow event
    import('../lib/workflow/triggers').then(({ fireEvent }) => {
      fireEvent('nuovo_lead', { name, email, phone, company });
    }).catch((err) => log.error({ err }, 'Workflow trigger failed'));
  } catch (err) {
    log.error({ err }, 'Error auto-creating lead from contact');
  }

  // Send email notification (non-blocking)
  sendContactNotification({
    name, email, company, phone, message,
    services: safeServices,
    sectors: safeSectors,
    wants_call: !!wants_call,
    wants_meet: !!wants_meet,
    source_page, source_service, source_profession,
  }).catch((err) => log.error({ err }, 'Failed to send contact notification'));

  return c.json({
    success: true,
    message: 'Messaggio inviato!',
    id: inserted.id,
    booking: calBookingUid ? { uid: calBookingUid, meetingUrl } : null,
    booking_conflict: bookingConflict || undefined,
  });
});

// ─── Protected: Admin endpoints ───────────────────────────────

contacts.get('/', authMiddleware, async (c) => {
  const filter = c.req.query('filter');

  const unreadFilter = filter === 'unread' ? sql`AND is_read = false` : sql``;
  const readFilter = filter === 'read' ? sql`AND is_read = true` : sql``;
  const archivedFilter = filter === 'archived' ? sql`AND is_archived = true` : sql``;

  const contacts = await sql`
    SELECT * FROM contacts
    WHERE 1=1 ${unreadFilter} ${readFilter} ${archivedFilter}
    ORDER BY created_at DESC
  `;

  return c.json({ contacts });
});

contacts.put('/:id/read', authMiddleware, async (c) => {
  const id = c.req.param('id');
  const { is_read } = await c.req.json();

  await sql`UPDATE contacts SET is_read = ${is_read} WHERE id = ${id}`;
  return c.json({ success: true });
});

contacts.put('/:id/archive', authMiddleware, async (c) => {
  const id = c.req.param('id');
  const { is_archived } = await c.req.json();

  await sql`UPDATE contacts SET is_archived = ${is_archived} WHERE id = ${id}`;
  return c.json({ success: true });
});

contacts.delete('/:id', authMiddleware, async (c) => {
  const id = c.req.param('id');
  await sql`DELETE FROM contacts WHERE id = ${id}`;
  return c.json({ success: true });
});

// ── Promote a generic contact submission to a lead in the CRM pipeline ──
// Audit D-004: contact-form rows without an audit-leadsource never make it to
// /pipeline. This endpoint creates the lead row + back-links contact ↔ lead so
// admins can convert from the inbox UI with a single click.
contacts.post('/:id/promote-to-lead', authMiddleware, async (c) => {
  const id = c.req.param('id');

  const [contact] = await sql`
    SELECT id, name, email, phone, company, message, source_page, source_service
    FROM contacts WHERE id = ${id} LIMIT 1
  ` as Array<{
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    company: string | null;
    message: string | null;
    source_page: string | null;
    source_service: string | null;
  }>;
  if (!contact) return c.json({ error: 'Contatto non trovato' }, 404);

  // Idempotent: if a lead already exists for this contact (auto-created by the
  // audit-sequence flow or by a previous promote click), return it instead of
  // duplicating.
  const [existing] = await sql`
    SELECT id FROM leads WHERE source = 'website_form' AND source_id = ${id} LIMIT 1
  ` as Array<{ id: string }>;
  if (existing) {
    return c.json({ lead: existing, alreadyExisted: true });
  }

  const [lead] = await sql`
    INSERT INTO leads (name, email, phone, company, source, source_id, status, notes)
    VALUES (
      ${contact.name},
      ${contact.email},
      ${contact.phone},
      ${contact.company},
      'website_form',
      ${contact.id},
      'new',
      ${contact.message}
    )
    RETURNING id
  ` as Array<{ id: string }>;

  // Mark the contact as read+archived so the inbox stays clean post-promotion.
  await sql`UPDATE contacts SET is_read = true, is_archived = true WHERE id = ${id}`;

  return c.json({ lead, alreadyExisted: false }, 201);
});
