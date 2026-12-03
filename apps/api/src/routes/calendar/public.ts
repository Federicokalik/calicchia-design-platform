/**
 * Public booking API.
 * No auth — Turnstile su POST /bookings, token HMAC su GET/POST :uid actions.
 */

import { Hono } from 'hono';
import { publicBookingSchema, firstZodIssue } from '@calicchia/shared';
import { sql } from '../../db';
import { captcha } from '../../lib/captcha';
import { getClientIp } from '../../lib/client-ip';
import { computeAvailableSlots } from '../../lib/calendar/slots';
import { getEventType } from '../../lib/calendar/availability';
import {
  createBooking,
  cancelBooking,
  rescheduleBooking,
  getBookingByUid,
  validateCustomResponses,
  BookingConflictError,
  BookingValidationError,
} from '../../lib/calendar/booking';
import { verifyBookingToken } from '../../lib/calendar/token';
import {
  sendBookingConfirmation,
  sendBookingAdminNotification,
  sendBookingCancelled,
  sendBookingRescheduled,
  sendBookingPendingRequest,
} from '../../lib/calendar/email';
import { buildIcs } from '../../lib/calendar/ics';
import type { EventType } from '../../lib/calendar/types';
import { isCalendarUnavailable } from '../../lib/calendar/errors';
import { logger } from '../../lib/logger';

const log = logger.child({ scope: 'calendar-public' });

export const calendarPublic = new Hono();

/**
 * Calendario non verificabile (CalendarUnavailableError, solo con lo store
 * Radicale o con lo stato del backend illeggibile): 503 con il testo generico
 * del design §9 e `code`, mai il motivo (contratto f2-modules §1.4). Il sito
 * tratta già ogni stato diverso da 400/403/409 come errore generico. Gli altri
 * errori vanno all'handler globale di app.ts come prima.
 */
calendarPublic.onError((err, c) => {
  if (isCalendarUnavailable(err)) {
    log.warn({ reason: err.reason, detail: err.detail, url: c.req.url, method: c.req.method }, 'calendario non verificabile: 503');
    return c.json(err.toPublicBody(), 503);
  }
  throw err;
});

const isValidDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

function publicEventType(et: EventType) {
  return {
    id: et.id,
    slug: et.slug,
    title: et.title,
    description: et.description,
    duration_minutes: et.duration_minutes,
    location_type: et.location_type,
    location_value: et.location_type === 'in_person' ? et.location_value : null,
    color: et.color,
    custom_questions: et.custom_questions,
    min_notice_hours: et.min_notice_hours,
    max_advance_days: et.max_advance_days,
  };
}

// ─── Lista event types pubblici ───────────────────────────────

calendarPublic.get('/event-types', async (c) => {
  const rows = await sql<EventType[]>`
    SELECT id, slug, title, description, duration_minutes,
           buffer_before_minutes, buffer_after_minutes, slot_increment_minutes,
           min_notice_hours, max_advance_days,
           location_type, location_value, color,
           is_active, is_public, requires_approval,
           custom_questions, workflow_event_key, schedule_id, sort_order
    FROM calendar_event_types
    WHERE is_active = true AND is_public = true
    ORDER BY sort_order ASC, title ASC
  `;
  return c.json({ event_types: rows.map(publicEventType) });
});

// ─── Dettaglio per pagina /prenota/[slug] ───────────────────────────────

calendarPublic.get('/event-types/:slug', async (c) => {
  const slug = c.req.param('slug');
  const et = await getEventType(slug, { onlyPublic: true });
  if (!et) return c.json({ error: 'Tipologia di prenotazione non trovata' }, 404);
  return c.json({ event_type: publicEventType(et) });
});

// ─── Slot disponibili ───────────────────────────────

calendarPublic.get('/event-types/:slug/slots', async (c) => {
  const slug = c.req.param('slug');
  const from = c.req.query('from');
  const to = c.req.query('to');
  const tz = c.req.query('tz') || 'Europe/Rome';

  if (!from || !isValidDate(from)) return c.json({ error: 'Parametro from richiesto (YYYY-MM-DD)' }, 400);
  if (!to || !isValidDate(to)) return c.json({ error: 'Parametro to richiesto (YYYY-MM-DD)' }, 400);

  // Cap range a 60 giorni
  const fromMs = new Date(from + 'T00:00:00Z').getTime();
  const toMs = new Date(to + 'T00:00:00Z').getTime();
  if (toMs - fromMs > 60 * 24 * 60 * 60 * 1000) {
    return c.json({ error: 'Range massimo 60 giorni' }, 400);
  }
  if (toMs < fromMs) return c.json({ error: 'to deve essere >= from' }, 400);

  const result = await computeAvailableSlots({
    eventTypeIdOrSlug: slug,
    fromDateLocal: from,
    toDateLocal: to,
    onlyPublic: true,
  });

  if (!result) return c.json({ error: 'Tipologia di prenotazione non trovata' }, 404);

  return c.json({
    timezone: result.timezone,
    duration_minutes: result.eventType.duration_minutes,
    slots_by_date: result.slotsByDate,
    slots: result.slots,
  });
});

// ─── Crea booking ───────────────────────────────

calendarPublic.post('/bookings', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return c.json({ error: 'Body JSON richiesto' }, 400);
  }

  // Captcha (skippa in dev se provider non configurato)
  const clientIp = getClientIp(c) ?? undefined;
  const captchaResult = await captcha.verify(body.turnstile_token || '', {
    remoteIp: clientIp,
    siteKeyId: 'booking_create',
  });
  if (!captchaResult.ok) {
    return c.json({ error: 'Verifica anti-bot fallita. Ricarica la pagina e riprova.' }, 403);
  }

  // Audit J-K-11: validate via shared schema. zod trims+lowercases email,
  // enforces phone regex / length caps / gdpr_consent=true; previously these
  // were ~25 lines of inline typeof/regex checks here.
  const parsed = publicBookingSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: firstZodIssue(parsed.error) }, 400);
  }
  const { event_type_slug: eventTypeSlug, start, attendee } = parsed.data;
  const tz = attendee.timezone && attendee.timezone.length > 0 && attendee.timezone.length < 80
    ? attendee.timezone : 'Europe/Rome';
  const attendeeName = attendee.name;
  const attendeeEmail = attendee.email;
  const attendeePhone = attendee.phone ?? '';
  const attendeeCompany = attendee.company ?? '';
  const attendeeMessage = attendee.message ?? '';

  // Verifica event type pubblico
  const et = await getEventType(eventTypeSlug, { onlyPublic: true });
  if (!et) return c.json({ error: 'Tipologia di prenotazione non disponibile' }, 404);

  try {
    // Enforce required custom_questions server-side (audit F7): sanifica e
    // valida le risposte; BookingValidationError → 400 dal catch sottostante.
    const customResponses = validateCustomResponses(et.custom_questions || [], body.custom_responses);

    const { booking, eventType } = await createBooking({
      event_type_slug: et.slug,
      start,
      attendee: {
        name: attendeeName,
        email: attendeeEmail,
        phone: attendeePhone || undefined,
        company: attendeeCompany || undefined,
        timezone: tz,
        message: attendeeMessage || undefined,
      },
      custom_responses: customResponses,
      source: 'public_page',
      require_available_slot: true,
      source_metadata: {
        source_page: typeof body.source_page === 'string' ? body.source_page.slice(0, 255) : null,
        user_agent: c.req.header('user-agent')?.slice(0, 255) || null,
      },
      // GDPR consent proof (migration 113)
      consent_ip: clientIp ?? null,
      consent_user_agent: c.req.header('user-agent')?.slice(0, 512) ?? null,
    });

    // Auto-create lead in pipeline (best-effort: errori non bloccano il booking,
    // ma vengono loggati con context completo per recovery manuale via uid)
    let leadId: string | null = null;
    try {
      const leadRows = await sql<{ id: string }[]>`
        INSERT INTO leads (name, email, phone, company, source, source_id, status, notes)
        VALUES (
          ${booking.attendee_name},
          ${booking.attendee_email},
          ${booking.attendee_phone || null},
          ${booking.attendee_company || null},
          ${'booking_' + et.slug},
          ${booking.uid},
          'new',
          ${booking.attendee_message || null}
        )
        RETURNING id
      `;
      leadId = leadRows[0]?.id || null;
      if (leadId) {
        await sql`UPDATE calendar_bookings SET lead_id = ${leadId}::uuid WHERE id = ${booking.id}::uuid`;
      }
    } catch (err) {
      log.error({ err }, `Lead auto-create FAILED for booking uid=${booking.uid}`);
      // Notifica admin per recovery manuale (best-effort)
      import('../../lib/telegram').then(({ notifyTelegram }) => {
        notifyTelegram(
          '⚠️ Lead non creato',
          `Booking ${booking.uid} confermato ma lead pipeline NON creato.\nAttendee: ${booking.attendee_email}\nVerifica e crea lead manualmente.`
        ).catch(() => {});
      }).catch(() => {});
    }

    // Campanella dell'admin (email e Telegram per le prenotazioni partono già
    // dai flussi del calendario qui sotto).
    import('../../lib/notify').then(({ notify }) => notify('lead.new', {
      title: `Nuova prenotazione: ${booking.attendee_name || booking.attendee_email}`,
      body: `${eventType?.title ?? 'Appuntamento'} · ${new Date(booking.start_time).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}`,
      entity: leadId ? { type: 'lead', id: leadId } : null,
      url: '/calendario/prenotazioni',
      channels: { telegram: false, email: false },
      dedupeKey: `booking:${booking.uid}:created`,
    })).catch((err) => log.error({ err }, 'notify failed'));

    // Send emails (non-blocking, claim+mark idempotenza in lib/calendar/email.ts).
    // Pending (requires_approval): richiesta ricevuta + avviso admin da approvare;
    // la conferma con .ics parte solo all'approve.
    const isPending = booking.status === 'pending';
    Promise.allSettled(
      isPending
        ? [
            sendBookingPendingRequest({ booking, eventType, recipient: 'attendee' }),
            sendBookingPendingRequest({ booking, eventType, recipient: 'admin' }),
          ]
        : [
            sendBookingConfirmation({ booking, eventType }),
            sendBookingAdminNotification({ booking, eventType }),
          ]
    ).catch((err) => log.error({ err }, 'email send error'));

    // Telegram notification (best-effort, log errori)
    import('../../lib/telegram').then(({ notifyTelegram }) => {
      const where = booking.location_value || eventType.location_type;
      return notifyTelegram(
        isPending ? '⏳ Richiesta prenotazione da approvare' : '📅 Nuova prenotazione',
        `${eventType.title}\n${booking.attendee_name} <${booking.attendee_email}>\n${new Date(booking.start_time).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}\n${where}`
      );
    }).catch((err) => log.error({ err }, 'Telegram notify failed'));

    // Workflow event (booking_creato / workflow_event_key) — centralizzato in
    // lib/calendar/booking.ts createBooking: parte per OGNI percorso.

    return c.json({
      success: true,
      booking: {
        uid: booking.uid,
        status: booking.status,
        start_time: booking.start_time,
        end_time: booking.end_time,
        location_type: booking.location_type,
        location_value: booking.location_value,
      },
    });
  } catch (err) {
    if (err instanceof BookingConflictError) {
      return c.json({ error: err.message, code: 'BOOKING_CONFLICT' }, 409);
    }
    if (err instanceof BookingValidationError) {
      return c.json({ error: err.message, code: 'BOOKING_VALIDATION' }, 400);
    }
    if (isCalendarUnavailable(err)) {
      log.warn({ reason: err.reason, detail: err.detail }, 'prenotazione rifiutata: calendario non verificabile (503)');
      return c.json(err.toPublicBody(), 503);
    }
    log.error({ err }, 'booking create error');
    return c.json({ error: 'Errore creazione prenotazione' }, 500);
  }
});

// ─── Self-service: dettaglio + cancel + reschedule + ICS ───────────────────────────────

function requireToken(c: import('hono').Context, uid: string): boolean {
  const token = c.req.query('token') || '';
  return verifyBookingToken(token, uid) !== null;
}

calendarPublic.get('/bookings/:uid', async (c) => {
  const uid = c.req.param('uid');
  if (!requireToken(c, uid)) return c.json({ error: 'Token mancante o scaduto' }, 401);

  const b = await getBookingByUid(uid);
  if (!b) return c.json({ error: 'Prenotazione non trovata' }, 404);

  return c.json({
    booking: {
      uid: b.uid,
      status: b.status,
      attendee_name: b.attendee_name,
      attendee_email: b.attendee_email,
      attendee_timezone: b.attendee_timezone,
      start_time: b.start_time,
      end_time: b.end_time,
      location_type: b.location_type,
      location_value: b.location_value,
      cancelled_at: b.cancelled_at,
    },
    event_type: publicEventType(b.event_type),
  });
});

calendarPublic.post('/bookings/:uid/cancel', async (c) => {
  const uid = c.req.param('uid');
  if (!requireToken(c, uid)) return c.json({ error: 'Token mancante o scaduto' }, 401);

  const body = await c.req.json().catch(() => ({}));
  const reason = typeof body.reason === 'string' ? body.reason.slice(0, 500) : undefined;

  const result = await cancelBooking(uid, { cancelled_by: 'attendee', reason });
  if (!result) return c.json({ error: 'Prenotazione non trovata' }, 404);

  Promise.allSettled([
    sendBookingCancelled({ ...result, recipient: 'attendee' }),
    sendBookingCancelled({ ...result, recipient: 'admin' }),
  ]).catch((err) => log.error({ err }, 'cancel email error'));

  // Workflow event booking_cancellato — centralizzato in cancelBooking.

  return c.json({ success: true });
});

calendarPublic.post('/bookings/:uid/reschedule', async (c) => {
  const uid = c.req.param('uid');
  if (!requireToken(c, uid)) return c.json({ error: 'Token mancante o scaduto' }, 401);

  const body = await c.req.json().catch(() => ({}));

  // Turnstile verify if the client sent a token (booking-api.ts always does
  // on the reschedule path). The HMAC `requireToken` above already binds the
  // request to a specific booking, but anti-bot still belongs here as defense
  // in depth — and it closes a previous gap where the client sent the field
  // and the server silently ignored it.
  if (body.turnstile_token) {
    const result = await captcha.verify(body.turnstile_token, {
      remoteIp: getClientIp(c) ?? undefined,
      siteKeyId: 'booking_reschedule',
    });
    if (!result.ok) return c.json({ error: 'Verifica anti-bot fallita. Riprova.' }, 403);
  }

  const newStart = typeof body.start === 'string' ? body.start : null;
  if (!newStart || isNaN(Date.parse(newStart))) return c.json({ error: 'start ISO richiesto' }, 400);

  try {
    const previous = await getBookingByUid(uid);
    if (!previous) return c.json({ error: 'Prenotazione non trovata' }, 404);

    const result = await rescheduleBooking(uid, newStart, {
      by: 'attendee',
      reason: body.reason || 'Riprogrammata dal partecipante',
      require_available_slot: true,
    });

    Promise.allSettled([
      sendBookingRescheduled({
        booking: result.booking, eventType: result.eventType,
        previousStart: previous.start_time, recipient: 'attendee',
      }),
      sendBookingRescheduled({
        booking: result.booking, eventType: result.eventType,
        previousStart: previous.start_time, recipient: 'admin',
      }),
    ]).catch((err) => log.error({ err }, 'reschedule email error'));

    // Workflow event booking_riprogrammato — centralizzato in rescheduleBooking.

    return c.json({
      success: true,
      booking: {
        uid: result.booking.uid,
        start_time: result.booking.start_time,
        end_time: result.booking.end_time,
      },
    });
  } catch (err) {
    if (err instanceof BookingConflictError) {
      return c.json({ error: err.message, code: 'BOOKING_CONFLICT' }, 409);
    }
    if (err instanceof BookingValidationError) {
      return c.json({ error: err.message, code: 'BOOKING_VALIDATION' }, 400);
    }
    if (isCalendarUnavailable(err)) {
      log.warn({ reason: err.reason, detail: err.detail }, 'riprogrammazione rifiutata: calendario non verificabile (503)');
      return c.json(err.toPublicBody(), 503);
    }
    log.error({ err }, 'reschedule error');
    return c.json({ error: 'Errore riprogrammazione' }, 500);
  }
});

calendarPublic.get('/bookings/:uid/ics', async (c) => {
  const uid = c.req.param('uid');
  if (!requireToken(c, uid)) return c.json({ error: 'Token mancante o scaduto' }, 401);

  const b = await getBookingByUid(uid);
  if (!b) return c.json({ error: 'Prenotazione non trovata' }, 404);

  const ics = buildIcs({
    booking: b,
    eventType: b.event_type,
    organizerName: process.env.ORGANIZER_NAME || 'Federico Calicchia',
    organizerEmail: process.env.ADMIN_EMAIL || 'info@calicchia.design',
    method: b.status === 'cancelled' ? 'CANCEL' : 'REQUEST',
  });

  return c.body(ics, 200, {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': `attachment; filename="prenotazione-${b.uid}.ics"`,
  });
});
