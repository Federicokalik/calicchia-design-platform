/**
 * API admin v1 del calendario: tipi di prenotazione, schedule e override,
 * chiusure, prenotazioni, anteprima degli slot e iscrizioni ICS.
 * Tutte le route richiedono authMiddleware (mountato in app.ts).
 *
 * Eventi e calendari non passano più da qui (fase 8 del piano di refactoring,
 * "calendario solo v2"): l'admin li gestisce con l'API v2 (admin-v2.ts, store
 * Radicale), compresi il feed ICS (attivazione con PATCH /v2/calendars/:id,
 * rigenerazione del token con POST /v2/calendars/:id/rotate-token).
 *
 * Fase F2 del passaggio a Radicale (design §7, §12; contratto f2-modules §9):
 * le letture del calendario passano dalla facade e quindi dallo store scelto
 * dal modo del backend (PgLegacyStore in mode postgres): GET /closures da
 * listClosures(). Errori del calendario (onError del router):
 * CalendarUnavailableError → 503 {error, code}; conflitti di ricorrenza e CAS
 * per campo → 409 {error, code, conflicts?}. Gli altri errori proseguono verso
 * l'handler globale di app.ts.
 */

import { Hono } from 'hono';
import { fromZonedTime } from 'date-fns-tz';
import { sql, sqlInsert } from '../../db';
import { computeAvailableSlots } from '../../lib/calendar/slots';
import { getEventType, loadScheduleForEventType } from '../../lib/calendar/availability';
import {
  createBooking,
  cancelBooking,
  rescheduleBooking,
  updateBookingLocation,
  approveBooking,
  rejectBooking,
  getBookingByUid,
  BookingConflictError,
  BookingValidationError,
} from '../../lib/calendar/booking';
import {
  sendBookingConfirmation,
  sendBookingAdminNotification,
  sendBookingCancelled,
  sendBookingRescheduled,
  sendBookingApproved,
  sendBookingRejected,
} from '../../lib/calendar/email';
import {
  getOrCreateFestivitaCalendar,
  listClosures,
  isValidTimeZone,
} from '../../lib/calendar/calendars';
import {
  CalendarFieldConflictError,
  CalendarRecurrenceConflictError,
  isCalendarUnavailable,
} from '../../lib/calendar/errors';
import {
  getEvent,
  createEvent,
  deleteEvent,
  EventValidationError,
} from '../../lib/calendar/events';
import {
  listSubscriptions,
  getSubscription,
  createSubscription,
  updateSubscription,
  deleteSubscription,
  syncSubscription,
  SubscriptionValidationError,
} from '../../lib/calendar/subscriptions';
import type {
  AvailabilityOverride,
  AvailabilitySchedule,
  AvailabilitySlot,
  EventType,
} from '../../lib/calendar/types';
import { sameOriginWrites } from '../../lib/http/same-origin-writes';
import { parseLocationInput } from '../../lib/calendar/meeting-url';
import { logger } from '../../lib/logger';

const log = logger.child({ scope: 'calendar-admin' });

export const calendarAdmin = new Hono();

// Difesa CSRF per le scritture (F4R3-06): il cookie auth_token è SameSite=Lax.
// Nessuna route di calendarAdmin riceve corpi multipart.
calendarAdmin.use('*', sameOriginWrites({ log }));

/**
 * Errori del calendario introdotti dalla F2 (contratto f2-modules §1.4): 503
 * {error, code} per l'indisponibilità (transizione, freeze, identità del
 * volume, collezione non sincronizzabile, store non disponibile), 409
 * {error, code, conflicts?} per il target di ricorrenza sparito e il CAS per
 * campo. Tutto il resto si rilancia all'handler globale di app.ts (mappatura
 * degli errori del database, 500).
 */
calendarAdmin.onError((err, c) => {
  if (isCalendarUnavailable(err)) {
    log.warn({ reason: err.reason, detail: err.detail, url: c.req.url, method: c.req.method }, 'calendario non disponibile: 503');
    return c.json({ error: err.message, code: err.code }, 503);
  }
  if (err instanceof CalendarFieldConflictError) {
    return c.json({ error: err.message, code: err.code, conflicts: err.conflicts }, 409);
  }
  if (err instanceof CalendarRecurrenceConflictError) {
    return c.json({ error: err.message, code: err.code }, 409);
  }
  throw err;
});

const isValidTime = (s: string) => /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(s);
const isValidDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const isValidEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 255;
const isValidSlug = (s: string) => /^[a-z0-9][a-z0-9-]{1,80}$/.test(s);

/**
 * Parse intero da input non fidato. Se null/undefined/NaN ritorna fallback.
 * Applica clamp opzionale [min, max].
 */
function safeInt(value: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  let n: number;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string' || typeof value === 'boolean') {
    n = parseInt(String(value), 10);
  } else {
    return Math.max(min, Math.min(max, fallback));
  }
  if (!Number.isFinite(n)) return Math.max(min, Math.min(max, fallback));
  return Math.max(min, Math.min(max, n));
}

// ============================================
// EVENT TYPES
// ============================================

calendarAdmin.get('/event-types', async (c) => {
  const rows = await sql<EventType[]>`
    SELECT * FROM calendar_event_types
    ORDER BY sort_order ASC, title ASC
  `;
  return c.json({ event_types: rows });
});

calendarAdmin.get('/event-types/:id', async (c) => {
  const rows = await sql<EventType[]>`
    SELECT * FROM calendar_event_types WHERE id = ${c.req.param('id')}::uuid LIMIT 1
  `;
  if (!rows[0]) return c.json({ error: 'Event type non trovato' }, 404);
  return c.json({ event_type: rows[0] });
});

calendarAdmin.post('/event-types', async (c) => {
  const body = await c.req.json();
  const slug = String(body.slug || '').trim().toLowerCase();
  if (!isValidSlug(slug)) return c.json({ error: 'Slug non valido (a-z, 0-9, -)' }, 400);
  if (!body.title) return c.json({ error: 'Titolo richiesto' }, 400);
  if (!body.duration_minutes || body.duration_minutes < 5) return c.json({ error: 'Durata minima 5 minuti' }, 400);
  if (!body.location_type || !['google_meet','custom_url','in_person','phone'].includes(body.location_type)) {
    return c.json({ error: 'location_type non valido' }, 400);
  }
  // Audit D-011 (parità server-side): Google Workspace dismesso — i NUOVI event
  // type non possono nascere google_meet (nessuna auto-generazione del link).
  // Gli esistenti continuano a funzionare col link incollato manualmente.
  if (body.location_type === 'google_meet') {
    return c.json({ error: 'google_meet non disponibile per nuovi event type: usa custom_url con un link Meet/Jitsi/Whereby' }, 400);
  }

  try {
    const rows = await sql<EventType[]>`
      INSERT INTO calendar_event_types ${sqlInsert({
        slug,
        title: String(body.title).slice(0, 200),
        description: body.description ? String(body.description).slice(0, 5000) : null,
        duration_minutes: safeInt(body.duration_minutes, 30, 5, 480),
        buffer_before_minutes: safeInt(body.buffer_before_minutes, 0, 0),
        buffer_after_minutes: safeInt(body.buffer_after_minutes, 0, 0),
        slot_increment_minutes: safeInt(body.slot_increment_minutes, 30, 5),
        min_notice_hours: safeInt(body.min_notice_hours, 12, 0),
        max_advance_days: safeInt(body.max_advance_days, 60, 1, 365),
        location_type: body.location_type,
        location_value: body.location_value ? String(body.location_value).slice(0, 500) : null,
        color: typeof body.color === 'string' && /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : '#7c3aed',
        is_active: body.is_active !== false,
        is_public: body.is_public !== false,
        requires_approval: !!body.requires_approval,
        custom_questions: Array.isArray(body.custom_questions) ? body.custom_questions : [],
        workflow_event_key: body.workflow_event_key ? String(body.workflow_event_key).slice(0, 100) : null,
        schedule_id: body.schedule_id || null,
        sort_order: safeInt(body.sort_order, 0),
      })}
      RETURNING *
    `;
    return c.json({ event_type: rows[0] });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      return c.json({ error: 'Slug già usato' }, 409);
    }
    throw err;
  }
});

calendarAdmin.put('/event-types/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json();

  const updates: Record<string, unknown> = {};
  const setIf = (key: string, val: unknown) => { if (val !== undefined) updates[key] = val; };

  if (body.slug !== undefined) {
    const s = String(body.slug).trim().toLowerCase();
    if (!isValidSlug(s)) return c.json({ error: 'Slug non valido' }, 400);
    updates.slug = s;
  }
  setIf('title', body.title ? String(body.title).slice(0, 200) : undefined);
  setIf('description', body.description !== undefined ? (body.description ? String(body.description).slice(0, 5000) : null) : undefined);
  if (body.duration_minutes !== undefined && body.duration_minutes !== null) updates.duration_minutes = safeInt(body.duration_minutes, 30, 5, 480);
  if (body.buffer_before_minutes !== undefined && body.buffer_before_minutes !== null) updates.buffer_before_minutes = safeInt(body.buffer_before_minutes, 0, 0);
  if (body.buffer_after_minutes !== undefined && body.buffer_after_minutes !== null) updates.buffer_after_minutes = safeInt(body.buffer_after_minutes, 0, 0);
  if (body.slot_increment_minutes !== undefined && body.slot_increment_minutes !== null) updates.slot_increment_minutes = safeInt(body.slot_increment_minutes, 30, 5);
  if (body.min_notice_hours !== undefined && body.min_notice_hours !== null) updates.min_notice_hours = safeInt(body.min_notice_hours, 12, 0);
  if (body.max_advance_days !== undefined && body.max_advance_days !== null) updates.max_advance_days = safeInt(body.max_advance_days, 60, 1, 365);
  if (body.location_type !== undefined) {
    if (!['google_meet','custom_url','in_person','phone'].includes(body.location_type)) {
      return c.json({ error: 'location_type non valido' }, 400);
    }
    updates.location_type = body.location_type;
  }
  setIf('location_value', body.location_value !== undefined ? (body.location_value ? String(body.location_value).slice(0, 500) : null) : undefined);
  if (body.color !== undefined && /^#[0-9a-f]{6}$/i.test(body.color)) updates.color = body.color;
  if (body.is_active !== undefined) updates.is_active = !!body.is_active;
  if (body.is_public !== undefined) updates.is_public = !!body.is_public;
  if (body.requires_approval !== undefined) updates.requires_approval = !!body.requires_approval;
  if (Array.isArray(body.custom_questions)) updates.custom_questions = body.custom_questions;
  setIf('workflow_event_key', body.workflow_event_key !== undefined ? (body.workflow_event_key ? String(body.workflow_event_key).slice(0, 100) : null) : undefined);
  if (body.schedule_id !== undefined) updates.schedule_id = body.schedule_id || null;
  if (body.sort_order !== undefined && body.sort_order !== null) updates.sort_order = safeInt(body.sort_order, 0);

  if (Object.keys(updates).length === 0) {
    return c.json({ error: 'Nessun campo da aggiornare' }, 400);
  }

  try {
    const rows = await sql<EventType[]>`
      UPDATE calendar_event_types SET ${sql(updates)} WHERE id = ${id}::uuid RETURNING *
    `;
    if (!rows[0]) return c.json({ error: 'Event type non trovato' }, 404);
    return c.json({ event_type: rows[0] });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      return c.json({ error: 'Slug già usato' }, 409);
    }
    throw err;
  }
});

calendarAdmin.delete('/event-types/:id', async (c) => {
  // Soft-delete: imposta is_active=false per non rompere FK su bookings storici
  const rows = await sql<EventType[]>`
    UPDATE calendar_event_types SET is_active = false, is_public = false
    WHERE id = ${c.req.param('id')}::uuid RETURNING id
  `;
  if (!rows[0]) return c.json({ error: 'Event type non trovato' }, 404);
  return c.json({ success: true });
});

// ============================================
// SCHEDULE / DISPONIBILITA
// ============================================

calendarAdmin.get('/schedule', async (c) => {
  const schedules = await sql<AvailabilitySchedule[]>`
    SELECT id, name, timezone, is_default FROM calendar_availability_schedules
    ORDER BY is_default DESC, created_at ASC
  `;
  if (!schedules[0]) {
    return c.json({ schedule: null, slots: [], overrides: [] });
  }
  const schedule = schedules[0];

  const [slots, overrides] = await Promise.all([
    sql<AvailabilitySlot[]>`
      SELECT id, schedule_id, day_of_week,
             to_char(start_time, 'HH24:MI') AS start_time,
             to_char(end_time, 'HH24:MI') AS end_time
      FROM calendar_availability_slots
      WHERE schedule_id = ${schedule.id}::uuid
      ORDER BY day_of_week, start_time
    `,
    sql<AvailabilityOverride[]>`
      SELECT id, schedule_id, override_date::text AS override_date,
             is_unavailable,
             to_char(start_time, 'HH24:MI') AS start_time,
             to_char(end_time, 'HH24:MI') AS end_time,
             note
      FROM calendar_availability_overrides
      WHERE schedule_id = ${schedule.id}::uuid
      ORDER BY override_date DESC
    `,
  ]);

  return c.json({ schedule, slots, overrides });
});

calendarAdmin.put('/schedule', async (c) => {
  const body = await c.req.json();
  if (body.timezone !== undefined && !isValidTimeZone(body.timezone)) {
    return c.json({ error: 'Timezone non valida: usa un nome IANA (es. Europe/Rome)' }, 400);
  }
  const updates: Record<string, unknown> = {};
  if (body.timezone) updates.timezone = body.timezone;
  if (body.name) updates.name = String(body.name).slice(0, 100);
  if (Object.keys(updates).length === 0) return c.json({ error: 'Nessun campo' }, 400);

  const rows = await sql<AvailabilitySchedule[]>`
    UPDATE calendar_availability_schedules SET ${sql(updates)}
    WHERE is_default = true RETURNING *
  `;
  return c.json({ schedule: rows[0] });
});

// Sostituisce TUTTI gli slot ricorrenti dello schedule default (replace-all atomico)
calendarAdmin.put('/schedule/slots', async (c) => {
  const body = await c.req.json();
  if (!Array.isArray(body.slots)) return c.json({ error: 'slots deve essere array' }, 400);

  for (const s of body.slots) {
    if (typeof s.day_of_week !== 'number' || s.day_of_week < 0 || s.day_of_week > 6) {
      return c.json({ error: 'day_of_week 0-6 richiesto per ogni slot' }, 400);
    }
    if (!isValidTime(s.start_time) || !isValidTime(s.end_time)) {
      return c.json({ error: 'Formato orario HH:MM richiesto' }, 400);
    }
    if (s.start_time >= s.end_time) {
      return c.json({ error: `Slot invalido: ${s.start_time} >= ${s.end_time}` }, 400);
    }
  }

  const [schedule] = await sql<AvailabilitySchedule[]>`
    SELECT id FROM calendar_availability_schedules WHERE is_default = true LIMIT 1
  `;
  if (!schedule) return c.json({ error: 'Schedule default non trovato' }, 404);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await sql.begin(async (tx: any) => {
    await tx`DELETE FROM calendar_availability_slots WHERE schedule_id = ${schedule.id}::uuid`;
    if (body.slots.length) {
      const rows = body.slots.map((s: { day_of_week: number; start_time: string; end_time: string }) => ({
        schedule_id: schedule.id,
        day_of_week: s.day_of_week,
        start_time: s.start_time.length === 5 ? s.start_time + ':00' : s.start_time,
        end_time: s.end_time.length === 5 ? s.end_time + ':00' : s.end_time,
      }));
      await tx`
        INSERT INTO calendar_availability_slots ${tx(rows, 'schedule_id', 'day_of_week', 'start_time', 'end_time')}
      `;
    }
  });

  return c.json({ success: true });
});

// Override: GET già esposto in /schedule. POST/DELETE separati.
calendarAdmin.post('/schedule/overrides', async (c) => {
  const body = await c.req.json();
  if (!isValidDate(body.override_date)) return c.json({ error: 'override_date YYYY-MM-DD richiesto' }, 400);
  const isUnavail = !!body.is_unavailable;
  if (!isUnavail) {
    if (!isValidTime(body.start_time) || !isValidTime(body.end_time)) {
      return c.json({ error: 'start_time e end_time richiesti se non is_unavailable' }, 400);
    }
    if (body.start_time >= body.end_time) return c.json({ error: 'start < end richiesto' }, 400);
  }

  const [schedule] = await sql<AvailabilitySchedule[]>`
    SELECT id FROM calendar_availability_schedules WHERE is_default = true LIMIT 1
  `;
  if (!schedule) return c.json({ error: 'Schedule default non trovato' }, 404);

  const rows = await sql<AvailabilityOverride[]>`
    INSERT INTO calendar_availability_overrides ${sqlInsert({
      schedule_id: schedule.id,
      override_date: body.override_date,
      is_unavailable: isUnavail,
      start_time: isUnavail ? null : (body.start_time.length === 5 ? body.start_time + ':00' : body.start_time),
      end_time: isUnavail ? null : (body.end_time.length === 5 ? body.end_time + ':00' : body.end_time),
      note: body.note ? String(body.note).slice(0, 500) : null,
    })}
    ON CONFLICT (schedule_id, override_date) DO UPDATE SET
      is_unavailable = EXCLUDED.is_unavailable,
      start_time = EXCLUDED.start_time,
      end_time = EXCLUDED.end_time,
      note = EXCLUDED.note
    RETURNING *
  `;
  return c.json({ override: rows[0] });
});

calendarAdmin.delete('/schedule/overrides/:id', async (c) => {
  const rows = await sql`
    DELETE FROM calendar_availability_overrides WHERE id = ${c.req.param('id')}::uuid RETURNING id
  `;
  if (!rows[0]) return c.json({ error: 'Override non trovato' }, 404);
  return c.json({ success: true });
});

// ============================================
// CLOSURES — chiusure dal–al (ferie, ponti) come eventi bloccanti sul
// calendario di sistema "Festività e chiusure" (migr. 148).
// Un solo evento timed 00:00→24:00 (tz del calendario) sull'intero range:
// timed perché gli all-day per design NON bloccano gli slot di prenotazione.
// Visibili nel calendario admin e nel feed ICS come qualsiasi calendar_event.
// ============================================

calendarAdmin.get('/closures', async (c) => {
  // Chiusure manuali (source != 'system', cioè non le festività del cron) con
  // fine negli ultimi 30 giorni o dopo. Lo store legacy crea il calendario
  // festività se manca, come prima; lo store Radicale legge la collezione
  // role=holidays tranne it-holiday-* senza crearla (design §7, §14).
  return c.json(await listClosures());
});

calendarAdmin.post('/closures', async (c) => {
  const body = await c.req.json();
  const fromDate = String(body.from_date || '');
  const toDate = String(body.to_date || fromDate);
  if (!isValidDate(fromDate) || !isValidDate(toDate)) {
    return c.json({ error: 'from_date e to_date richiesti (YYYY-MM-DD)' }, 400);
  }
  if (toDate < fromDate) return c.json({ error: 'to_date deve essere >= from_date' }, 400);
  const rangeDays = (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000 + 1;
  if (rangeDays > 366) return c.json({ error: 'Range massimo 366 giorni' }, 400);

  const cal = await getOrCreateFestivitaCalendar();
  const tz = cal.timezone || 'Europe/Rome';
  // Fine = mezzanotte del giorno DOPO l'ultimo giorno incluso (range inclusivo).
  const endDay = new Date(Date.parse(`${toDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const start = fromZonedTime(`${fromDate}T00:00:00`, tz);
  const end = fromZonedTime(`${endDay}T00:00:00`, tz);

  try {
    const ev = await createEvent({
      calendar_id: cal.id,
      summary: typeof body.summary === 'string' && body.summary.trim()
        ? body.summary.trim()
        : 'Chiusura',
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      all_day: false,
      source: 'admin',
      status: 'confirmed',
    });
    return c.json({ closure: ev });
  } catch (err) {
    if (err instanceof EventValidationError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

calendarAdmin.delete('/closures/:id', async (c) => {
  const cal = await getOrCreateFestivitaCalendar();
  const ev = await getEvent(c.req.param('id'));
  // Mai cancellare da qui le festività auto (source='system'): le ricreerebbe
  // comunque il cron al giro successivo.
  if (!ev || ev.calendar_id !== cal.id || ev.source === 'system') {
    return c.json({ error: 'Chiusura non trovata' }, 404);
  }
  await deleteEvent(ev.id);
  return c.json({ success: true });
});

// ============================================
// BOOKINGS
// ============================================

calendarAdmin.get('/bookings', async (c) => {
  const status = c.req.query('status');
  const search = c.req.query('search');
  const from = c.req.query('from');
  const to = c.req.query('to');
  const eventTypeId = c.req.query('event_type_id');
  const limit = Math.min(parseInt(c.req.query('limit') || '50'), 200);
  const offset = parseInt(c.req.query('offset') || '0');

  const statusFilter = status && status !== 'all' ? sql`AND b.status = ${status}` : sql``;
  const searchFilter = search
    ? sql`AND (b.attendee_name ILIKE ${'%' + search + '%'} OR b.attendee_email ILIKE ${'%' + search + '%'})`
    : sql``;
  const fromFilter = from && isValidDate(from) ? sql`AND b.start_time >= ${from + 'T00:00:00Z'}` : sql``;
  const toFilter = to && isValidDate(to) ? sql`AND b.start_time < ${to + 'T23:59:59Z'}` : sql``;
  const etFilter = eventTypeId ? sql`AND b.event_type_id = ${eventTypeId}::uuid` : sql``;

  const [bookings, allCounts] = await Promise.all([
    sql`
      SELECT b.*, et.title AS event_type_title, et.slug AS event_type_slug,
             et.color AS event_type_color, et.duration_minutes AS event_type_duration,
             COUNT(*) OVER() AS _total_count
      FROM calendar_bookings b
      JOIN calendar_event_types et ON et.id = b.event_type_id
      WHERE 1=1 ${statusFilter} ${searchFilter} ${fromFilter} ${toFilter} ${etFilter}
      ORDER BY b.start_time DESC
      LIMIT ${limit} OFFSET ${offset}
    `,
    sql`
      SELECT status, COUNT(*) AS n FROM calendar_bookings
      WHERE start_time >= NOW() - INTERVAL '90 days'
      GROUP BY status
    `,
  ]);

  const total = bookings[0]?._total_count ? parseInt(bookings[0]._total_count as string) : 0;
  const cleaned = bookings.map((b) => ({ ...b, _total_count: undefined }));

  const stats: Record<string, number> = { pending: 0, confirmed: 0, cancelled: 0, completed: 0, no_show: 0 };
  for (const r of allCounts) {
    stats[r.status as string] = parseInt(r.n as string);
  }

  return c.json({ bookings: cleaned, count: total, stats });
});

calendarAdmin.get('/bookings/:uid', async (c) => {
  const b = await getBookingByUid(c.req.param('uid'));
  if (!b) return c.json({ error: 'Prenotazione non trovata' }, 404);
  return c.json({ booking: b });
});

calendarAdmin.post('/bookings', async (c) => {
  const body = await c.req.json();
  if (!body.event_type_id && !body.event_type_slug) return c.json({ error: 'event_type_id o event_type_slug richiesto' }, 400);
  if (!body.start || isNaN(Date.parse(body.start))) return c.json({ error: 'start ISO richiesto' }, 400);
  if (!body.attendee_name || !body.attendee_email || !isValidEmail(body.attendee_email)) {
    return c.json({ error: 'Nome e email valida richiesti' }, 400);
  }

  try {
    const { booking, eventType } = await createBooking({
      event_type_id: body.event_type_id,
      event_type_slug: body.event_type_slug,
      start: body.start,
      attendee: {
        name: body.attendee_name,
        email: body.attendee_email,
        phone: body.attendee_phone || undefined,
        company: body.attendee_company || undefined,
        timezone: body.attendee_timezone || 'Europe/Rome',
        message: body.attendee_message || undefined,
      },
      source: 'admin_manual',
      source_metadata: { created_by: 'admin' },
      allow_buffer_override: body.allow_buffer_override === true,
    });

    if (body.send_emails !== false) {
      Promise.allSettled([
        sendBookingConfirmation({ booking, eventType }),
        sendBookingAdminNotification({ booking, eventType }),
      ]).catch((err) => log.error({ err }, 'email send error'));
    }

    return c.json({ booking });
  } catch (err) {
    if (err instanceof BookingConflictError) return c.json({ error: err.message, code: 'BOOKING_CONFLICT' }, 409);
    if (err instanceof BookingValidationError) return c.json({ error: err.message, code: 'BOOKING_VALIDATION' }, 400);
    throw err;
  }
});

calendarAdmin.post('/bookings/:uid/cancel', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const result = await cancelBooking(c.req.param('uid'), {
    cancelled_by: 'admin',
    reason: typeof body.reason === 'string' ? body.reason.slice(0, 500) : undefined,
  });
  if (!result) return c.json({ error: 'Prenotazione non trovata' }, 404);

  if (body.notify !== false) {
    Promise.allSettled([
      sendBookingCancelled({ ...result, recipient: 'attendee' }),
    ]).catch((err) => log.error({ err }, 'cancel email error'));
  }

  return c.json({ success: true });
});

calendarAdmin.post('/bookings/:uid/reschedule', async (c) => {
  const body = await c.req.json();
  if (!body.start || isNaN(Date.parse(body.start))) return c.json({ error: 'start ISO richiesto' }, 400);
  // Facoltativo: nuovo link (meeting_url, es. MEGA) o luogo (location_type + location_value).
  const parsedLocation = parseLocationInput(body);
  if ('error' in parsedLocation) return c.json({ error: parsedLocation.error, code: 'BOOKING_VALIDATION' }, 400);

  try {
    const previous = await getBookingByUid(c.req.param('uid'));
    if (!previous) return c.json({ error: 'Prenotazione non trovata' }, 404);
    const result = await rescheduleBooking(c.req.param('uid'), body.start, {
      by: 'admin',
      reason: body.reason || 'Riprogrammata dall\'admin',
      allow_buffer_override: body.allow_buffer_override === true,
      location: parsedLocation.location,
    });
    if (body.notify !== false) {
      Promise.allSettled([
        sendBookingRescheduled({
          booking: result.booking, eventType: result.eventType,
          previousStart: previous.start_time, recipient: 'attendee',
        }),
      ]).catch((err) => log.error({ err }, 'reschedule email error'));
    }
    return c.json({ booking: result.booking });
  } catch (err) {
    if (err instanceof BookingConflictError) return c.json({ error: err.message, code: 'BOOKING_CONFLICT' }, 409);
    if (err instanceof BookingValidationError) return c.json({ error: err.message, code: 'BOOKING_VALIDATION' }, 400);
    throw err;
  }
});

/**
 * Cambia luogo o link di videocall della prenotazione (es. da Meet a MEGA)
 * senza spostarla. Body: { meeting_url } oppure { location_type, location_value }.
 * Non invia email: per avvisare il partecipante usare resend-confirmation.
 */
calendarAdmin.patch('/bookings/:uid/location', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = parseLocationInput(body as Record<string, unknown>);
  if ('error' in parsed) return c.json({ error: parsed.error, code: 'BOOKING_VALIDATION' }, 400);
  if (!parsed.location) return c.json({ error: 'meeting_url oppure location_type richiesto', code: 'BOOKING_VALIDATION' }, 400);
  const result = await updateBookingLocation(c.req.param('uid'), parsed.location);
  if (!result) return c.json({ error: 'Prenotazione non trovata o non attiva' }, 404);
  return c.json({ booking: result.booking });
});

calendarAdmin.post('/bookings/:uid/mark', async (c) => {
  const body = await c.req.json();
  const newStatus = body.status;
  if (!['completed','no_show'].includes(newStatus)) return c.json({ error: 'status deve essere completed o no_show' }, 400);

  const rows = await sql`
    UPDATE calendar_bookings SET status = ${newStatus}
    WHERE uid = ${c.req.param('uid')} AND status = 'confirmed'
    RETURNING id
  `;
  if (!rows[0]) return c.json({ error: 'Prenotazione non trovata o già finalizzata' }, 404);
  return c.json({ success: true });
});

// ─── Approvazione (requires_approval, migr. 146) ───────────────────────────────

calendarAdmin.post('/bookings/:uid/approve', async (c) => {
  try {
    const result = await approveBooking(c.req.param('uid'));
    if (!result) return c.json({ error: 'Prenotazione non trovata' }, 404);
    Promise.allSettled([
      sendBookingApproved({ booking: result.booking, eventType: result.eventType }),
    ]).catch((err) => log.error({ err }, 'approve email error'));
    return c.json({ booking: result.booking });
  } catch (err) {
    if (err instanceof BookingValidationError) return c.json({ error: err.message, code: 'BOOKING_VALIDATION' }, 400);
    throw err;
  }
});

calendarAdmin.post('/bookings/:uid/reject', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  try {
    const result = await rejectBooking(
      c.req.param('uid'),
      typeof body.reason === 'string' ? body.reason.slice(0, 500) : undefined,
    );
    if (!result) return c.json({ error: 'Prenotazione non trovata' }, 404);
    if (body.notify !== false) {
      Promise.allSettled([
        sendBookingRejected({ booking: result.booking, eventType: result.eventType }),
      ]).catch((err) => log.error({ err }, 'reject email error'));
    }
    return c.json({ success: true });
  } catch (err) {
    if (err instanceof BookingValidationError) return c.json({ error: err.message, code: 'BOOKING_VALIDATION' }, 400);
    throw err;
  }
});

calendarAdmin.post('/bookings/:uid/resend-confirmation', async (c) => {
  const b = await getBookingByUid(c.req.param('uid'));
  if (!b) return c.json({ error: 'Prenotazione non trovata' }, 404);
  // Cancello la riga audit per permettere il re-invio
  await sql`
    DELETE FROM calendar_booking_reminders
    WHERE booking_id = ${b.id}::uuid AND reminder_type = 'confirmation'
  `;
  await sendBookingConfirmation({ booking: b, eventType: b.event_type });
  return c.json({ success: true });
});

// ============================================
// SLOTS PREVIEW (per UI admin)
// ============================================

calendarAdmin.get('/event-types/:idOrSlug/slots', async (c) => {
  const from = c.req.query('from');
  const to = c.req.query('to');
  if (!from || !isValidDate(from)) return c.json({ error: 'from YYYY-MM-DD richiesto' }, 400);
  if (!to || !isValidDate(to)) return c.json({ error: 'to YYYY-MM-DD richiesto' }, 400);

  const result = await computeAvailableSlots({
    eventTypeIdOrSlug: c.req.param('idOrSlug'),
    fromDateLocal: from,
    toDateLocal: to,
    onlyPublic: false,
  });
  if (!result) return c.json({ error: 'Event type non trovato' }, 404);

  return c.json({
    timezone: result.timezone,
    duration_minutes: result.eventType.duration_minutes,
    slots_by_date: result.slotsByDate,
    slots: result.slots,
  });
});

// Schedule per event type (riusato dalla pagina disponibilità)
calendarAdmin.get('/event-types/:idOrSlug/schedule', async (c) => {
  const et = await getEventType(c.req.param('idOrSlug'));
  if (!et) return c.json({ error: 'Event type non trovato' }, 404);
  const sched = await loadScheduleForEventType(et);
  return c.json({ event_type: et, ...sched });
});

// ============================================
// SUBSCRIPTIONS (read-only ICS pull — Google Calendar via "secret iCal" URL)
// ============================================

calendarAdmin.get('/subscriptions', async (c) => {
  const subs = await listSubscriptions();
  return c.json({ subscriptions: subs });
});

calendarAdmin.post('/subscriptions', async (c) => {
  const body = await c.req.json();
  try {
    const sub = await createSubscription({
      calendar_id: String(body.calendar_id || ''),
      name: String(body.name || ''),
      ics_url: String(body.ics_url || ''),
    });
    // Sync immediato per dare feedback all'utente (non aspetta il prossimo cron tick)
    const result = await syncSubscription(sub.id);
    const refreshed = await getSubscription(sub.id);
    return c.json({ subscription: refreshed, sync: result });
  } catch (err) {
    if (err instanceof SubscriptionValidationError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

calendarAdmin.put('/subscriptions/:id', async (c) => {
  const body = await c.req.json();
  try {
    const sub = await updateSubscription(c.req.param('id'), body);
    if (!sub) return c.json({ error: 'Subscription non trovata' }, 404);
    return c.json({ subscription: sub });
  } catch (err) {
    if (err instanceof SubscriptionValidationError) return c.json({ error: err.message }, 400);
    throw err;
  }
});

calendarAdmin.delete('/subscriptions/:id', async (c) => {
  const ok = await deleteSubscription(c.req.param('id'));
  if (!ok) return c.json({ error: 'Subscription non trovata' }, 404);
  return c.json({ success: true });
});

calendarAdmin.post('/subscriptions/:id/sync', async (c) => {
  // `force: true` bypassa la cache ETag e la protezione anti-wipe (feed vuoto):
  // serve per il recovery dopo un errore e per svuotare intenzionalmente.
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  try {
    const result = await syncSubscription(c.req.param('id'), { force: body.force === true });
    const refreshed = await getSubscription(c.req.param('id'));
    return c.json({ subscription: refreshed, sync: result });
  } catch (err) {
    if (err instanceof SubscriptionValidationError) return c.json({ error: err.message }, 404);
    throw err;
  }
});
