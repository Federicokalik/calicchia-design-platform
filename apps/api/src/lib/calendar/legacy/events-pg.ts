/**
 * PgLegacyStore, eventi: CRUD su calendar_events + espansione ricorrenze.
 *
 * Codice spostato da lib/calendar/events.ts nella fase F2 del passaggio a
 * Radicale SENZA modifiche di comportamento (cambiano solo i percorsi degli
 * import: errori in ../errors, tipi in ../types, RRULE in ./rrule-legacy). Lo
 * usa solo PgLegacyStore in ../store.ts; il resto del codice passa dalla
 * facade ../events.ts. Si elimina in F7 (piano, release dopo il finalize).
 *
 * Contenuto originale:
 *
 * Pattern RRULE/override:
 *  - Master ricorrente: row con rrule != null, recurrence_master_id = null
 *  - Override singola occorrenza: row con recurrence_master_id = master.id,
 *    recurrence_id = original_start del master che sta sostituendo
 *  - Esclusioni: master.exdates JSONB array di ISO timestamps
 *
 * `expandRecurrences` produce CalendarEventOccurrence[] per il rendering
 * (frontend admin, ICS feed, slot calculator busy ranges).
 */

import { createHash } from 'node:crypto';
import { customAlphabet } from 'nanoid';
import { sql, sqlInsert } from '../../../db';
import { EventReadOnlyError, EventValidationError } from '../errors';
import { buildIcsFeed } from '../ics-feed';
import { expandRRuleOverlapping, validateRRule } from './rrule-legacy';
import type {
  BusyRange,
  Calendar,
  CalendarEvent,
  CalendarFeedOptions,
  CalendarFeedResult,
  CalendarEventOccurrence,
  CreateEventInput,
  CreateOccurrenceOverrideInput,
  ListEventsOptions,
  UpdateEventInput,
} from '../types';

const generateEventUid = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 16);

/**
 * Gli eventi importati da sottoscrizione ICS sono sola lettura: il sync
 * full-reconcile (subscriptions.ts) li cancella e reinserisce dal remoto a ogni
 * giro, quindi qualsiasi modifica locale verrebbe silenziosamente persa.
 * Il guard sta a livello lib così copre admin API, CalDAV backend e tool agent.
 */
function assertWritable(ev: CalendarEvent): void {
  if (ev.source === 'ics_pull') {
    throw new EventReadOnlyError(
      'Evento importato da sottoscrizione ICS (sola lettura): modificalo nel calendario di origine. ' +
      'Le modifiche locali verrebbero sovrascritte al prossimo sync.',
    );
  }
}

const COLUMNS = sql`
  id, calendar_id, uid, summary, description, location, url,
  start_time, end_time, all_day,
  rrule, exdates, recurrence_id, recurrence_master_id,
  source, source_id, status, created_at, updated_at
`;

// ============================================
// CRUD base
// ============================================

export async function getEvent(idOrUid: string): Promise<CalendarEvent | null> {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrUid);
  const rows = await sql<CalendarEvent[]>`
    SELECT ${COLUMNS} FROM calendar_events
    WHERE ${isUuid ? sql`id = ${idOrUid}::uuid` : sql`uid = ${idOrUid}`}
    LIMIT 1
  `;
  return rows[0] || null;
}

export async function getEventBySource(source: string, sourceId: string): Promise<CalendarEvent | null> {
  const rows = await sql<CalendarEvent[]>`
    SELECT ${COLUMNS} FROM calendar_events
    WHERE source = ${source} AND source_id = ${sourceId}
    LIMIT 1
  `;
  return rows[0] || null;
}

export async function createEvent(input: CreateEventInput): Promise<CalendarEvent> {
  if (!input.calendar_id) throw new EventValidationError('calendar_id richiesto');
  if (!input.summary?.trim()) throw new EventValidationError('Titolo richiesto');
  const start = new Date(input.start_time);
  const end = new Date(input.end_time);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) throw new EventValidationError('Date non valide');
  if (start >= end) throw new EventValidationError('end_time deve essere > start_time');

  // Valida RRULE se presente
  let rruleNormalized: string | null = null;
  if (input.rrule) {
    rruleNormalized = validateRRule(input.rrule, input.start_time);
    if (!rruleNormalized) throw new EventValidationError('RRULE non valida');
  }

  const rows = await sql<CalendarEvent[]>`
    INSERT INTO calendar_events ${sqlInsert({
      calendar_id: input.calendar_id,
      uid: input.uid?.trim().slice(0, 255) || generateEventUid(),
      summary: input.summary.trim().slice(0, 500),
      description: input.description?.trim().slice(0, 5000) || null,
      location: input.location?.trim().slice(0, 500) || null,
      url: input.url?.trim().slice(0, 1000) || null,
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      all_day: !!input.all_day,
      rrule: rruleNormalized,
      exdates: input.exdates || [],
      recurrence_id: null,
      recurrence_master_id: null,
      source: input.source || 'manual',
      source_id: input.source_id || null,
      status: input.status || 'confirmed',
    })}
    RETURNING ${COLUMNS}
  `;
  return rows[0];
}

export async function updateEvent(id: string, input: UpdateEventInput): Promise<CalendarEvent | null> {
  const existing = await getEvent(id);
  if (!existing) return null;
  assertWritable(existing);

  const updates: Record<string, unknown> = {};
  if (input.summary !== undefined) updates.summary = String(input.summary).trim().slice(0, 500);
  if (input.description !== undefined) updates.description = input.description ? String(input.description).trim().slice(0, 5000) : null;
  if (input.location !== undefined) updates.location = input.location ? String(input.location).trim().slice(0, 500) : null;
  if (input.url !== undefined) updates.url = input.url ? String(input.url).trim().slice(0, 1000) : null;
  if (input.calendar_id !== undefined) updates.calendar_id = input.calendar_id;

  let newStart = existing.start_time;
  let newEnd = existing.end_time;
  if (input.start_time !== undefined) {
    const d = new Date(input.start_time);
    if (isNaN(d.getTime())) throw new EventValidationError('start_time non valido');
    newStart = d.toISOString();
    updates.start_time = newStart;
  }
  if (input.end_time !== undefined) {
    const d = new Date(input.end_time);
    if (isNaN(d.getTime())) throw new EventValidationError('end_time non valido');
    newEnd = d.toISOString();
    updates.end_time = newEnd;
  }
  if (new Date(newStart) >= new Date(newEnd)) throw new EventValidationError('end_time deve essere > start_time');

  if (input.all_day !== undefined) updates.all_day = !!input.all_day;
  if (input.exdates !== undefined) updates.exdates = input.exdates;
  if (input.status !== undefined) updates.status = input.status;

  if (input.rrule !== undefined) {
    if (input.rrule === null || input.rrule === '') {
      updates.rrule = null;
    } else {
      const normalized = validateRRule(input.rrule, newStart);
      if (!normalized) throw new EventValidationError('RRULE non valida');
      updates.rrule = normalized;
    }
  }

  if (Object.keys(updates).length === 0) return existing;

  const rows = await sql<CalendarEvent[]>`
    UPDATE calendar_events SET ${sql(updates)}
    WHERE id = ${id}::uuid
    RETURNING ${COLUMNS}
  `;
  return rows[0] || null;
}

export async function deleteEvent(id: string): Promise<boolean> {
  const existing = await getEvent(id);
  if (!existing) return false;
  assertWritable(existing);
  // Evento proiettato da una prenotazione attiva: cancellarlo lasciava il
  // booking confermato ma invisibile in calendario, feed ICS e CalDAV (il
  // cliente si presentava comunque). Si annulla da Prenotazioni.
  if (existing.source === 'booking' && existing.source_id) {
    const [active] = await sql`
      SELECT 1 FROM calendar_bookings
      WHERE uid = ${existing.source_id} AND status IN ('pending', 'confirmed')
      LIMIT 1`;
    if (active) {
      throw new EventReadOnlyError('Evento di una prenotazione attiva: annullala da Calendario → Prenotazioni.');
    }
  }
  // Un override sostituisce un'occorrenza del master: cancellarne la riga fa
  // ricomparire l'occorrenza originale espansa dalla RRULE (l'utente elimina
  // l'evento e lo ritrova al suo posto, all'orario della serie). Lo si marca
  // invece come cancellato, così continua a sopprimere quell'occorrenza.
  if (existing.recurrence_master_id) {
    const rows = await sql`
      UPDATE calendar_events SET status = 'cancelled', updated_at = NOW()
      WHERE id = ${existing.id}::uuid
      RETURNING id
    `;
    return rows.length > 0;
  }
  const rows = await sql`DELETE FROM calendar_events WHERE id = ${existing.id}::uuid RETURNING id`;
  return rows.length > 0;
}

/**
 * Crea un override per una singola occorrenza di un master ricorrente.
 * Usato quando l'utente vuole modificare/cancellare solo "questa occorrenza".
 */
export async function createOccurrenceOverride(opts: CreateOccurrenceOverrideInput): Promise<CalendarEvent> {
  const master = await getEvent(opts.masterEventId);
  if (!master) throw new EventValidationError('Master event non trovato');
  assertWritable(master);
  if (!master.rrule) throw new EventValidationError('L\'evento non è ricorrente');

  const originalStart = new Date(opts.originalStartIso);
  const masterStart = new Date(master.start_time);
  const masterEnd = new Date(master.end_time);
  const duration = masterEnd.getTime() - masterStart.getTime();

  const newStart = opts.newStartIso ? new Date(opts.newStartIso) : originalStart;
  const newEnd = opts.newEndIso ? new Date(opts.newEndIso) : new Date(newStart.getTime() + duration);

  // Upsert: un'occorrenza ha al massimo UN override. Senza questo check, click
  // ripetuti su "cancella questa occorrenza" accumulavano righe duplicate.
  const [existing] = await sql<CalendarEvent[]>`
    SELECT ${COLUMNS} FROM calendar_events
    WHERE recurrence_master_id = ${master.id}::uuid
      AND recurrence_id = ${originalStart.toISOString()}::timestamptz
    LIMIT 1
  `;
  if (existing) {
    const rows = await sql<CalendarEvent[]>`
      UPDATE calendar_events SET ${sql({
        summary: opts.newSummary || master.summary,
        description: opts.newDescription !== undefined ? opts.newDescription : master.description,
        start_time: newStart.toISOString(),
        end_time: newEnd.toISOString(),
        status: opts.status || 'confirmed',
      })}
      WHERE id = ${existing.id}::uuid
      RETURNING ${COLUMNS}
    `;
    return rows[0];
  }

  const rows = await sql<CalendarEvent[]>`
    INSERT INTO calendar_events ${sqlInsert({
      calendar_id: master.calendar_id,
      uid: generateEventUid(),
      summary: opts.newSummary || master.summary,
      description: opts.newDescription !== undefined ? opts.newDescription : master.description,
      location: master.location,
      url: master.url,
      start_time: newStart.toISOString(),
      end_time: newEnd.toISOString(),
      all_day: master.all_day,
      rrule: null,
      exdates: [],
      recurrence_id: originalStart.toISOString(),
      recurrence_master_id: master.id,
      source: master.source,
      source_id: master.source_id,
      status: opts.status || 'confirmed',
    })}
    RETURNING ${COLUMNS}
  `;
  return rows[0];
}

// ============================================
// Espansione ricorrenze
// ============================================

/**
 * Carica eventi (master + singoli + override) e li espande in occorrenze concrete
 * nel range richiesto. Output ordinato per start_time.
 *
 * Strategia:
 * 1. Carica:
 *    a) master ricorrenti il cui start_time <= toIso (la fine può estendersi nel range)
 *    b) eventi singoli che si sovrappongono al range
 *    c) override (recurrence_master_id != null) nel range
 * 2. Per ogni master ricorrente, espandi RRULE sulle occorrenze sovrapposte al
 *    range [from, to) (anche quelle già in corso a from) escludendo:
 *    - exdates
 *    - timestamps degli override (l'override sostituisce l'occorrenza)
 * 3. Aggiungi gli override come occorrenze separate
 * 4. Aggiungi gli eventi singoli
 */
export async function listOccurrences(opts: ListEventsOptions): Promise<CalendarEventOccurrence[]> {
  const calendarFilter = opts.calendarId ? sql`AND calendar_id = ${opts.calendarId}::uuid` : sql``;
  // NB: gli override CANCELLATI vanno sempre caricati anche quando
  // includeCancelled=false — servono a sopprimere l'occorrenza del master
  // (escluderli qui faceva "risorgere" le occorrenze eliminate: la riga
  // cancellata non entrava nella overrideMap e il master la re-espandeva
  // come confermata, in UI, feed ICS e busy ranges). Vengono poi filtrati
  // in emissione, allo step 3.
  const statusFilter = opts.includeCancelled
    ? sql``
    : sql`AND (status != 'cancelled' OR recurrence_master_id IS NOT NULL)`;
  const blockingFilter = opts.blockingOnly
    ? sql`AND EXISTS (
        SELECT 1 FROM calendars c
        WHERE c.id = calendar_events.calendar_id
          AND c.blocks_availability = true
      )`
    : sql``;

  // Carica eventi master+single che possono interessare il range
  // (i master ricorrenti possono iniziare prima del range e generare occorrenze dentro)
  const events = await sql<CalendarEvent[]>`
    SELECT ${COLUMNS} FROM calendar_events
    WHERE 1=1 ${calendarFilter} ${statusFilter} ${blockingFilter}
      AND (
        recurrence_master_id IS NOT NULL
        OR rrule IS NOT NULL
        OR (start_time < ${opts.toIso}::timestamptz AND end_time > ${opts.fromIso}::timestamptz)
      )
  `;

  const overrides = events.filter((e) => e.recurrence_master_id !== null);
  const singletons = events.filter((e) => !e.recurrence_master_id && !e.rrule);
  const masters = events.filter((e) => !e.recurrence_master_id && e.rrule);

  // Mappa override per (master_id, recurrence_id).
  // recurrence_id è timestamptz → il driver `postgres` lo restituisce come Date:
  // va normalizzato a ISO canonico, altrimenti la chiave non combacia mai con
  // overrideKey (basato su startIso ISO) e l'override non sostituisce mai
  // l'occorrenza del master (cancellazione/modifica di una singola occorrenza
  // ignorate → il giorno eliminato ricompare e quello modificato si duplica).
  const overrideMap = new Map<string, CalendarEvent>();
  for (const ov of overrides) {
    if (ov.recurrence_master_id && ov.recurrence_id) {
      overrideMap.set(occurrenceKey(ov.recurrence_master_id, ov.recurrence_id), ov);
    }
  }

  const occurrences: CalendarEventOccurrence[] = [];

  // 1. Singoli che cadono nel range
  for (const ev of singletons) {
    if (new Date(ev.start_time) < new Date(opts.toIso) && new Date(ev.end_time) > new Date(opts.fromIso)) {
      occurrences.push(toOccurrence(ev, null, false));
    }
  }

  // 2. Espandi master
  for (const master of masters) {
    if (!master.rrule) continue;
    const masterDuration = new Date(master.end_time).getTime() - new Date(master.start_time).getTime();
    // Anche le occorrenze già iniziate e non finite (in corso a fromIso).
    const occStarts = expandRRuleOverlapping({
      rrule: master.rrule,
      masterStartIso: toIsoString(master.start_time),
      durationMs: masterDuration,
      fromIso: opts.fromIso,
      toIso: opts.toIso,
      exdates: master.exdates || [],
    });
    for (const startIso of occStarts) {
      const overrideKey = occurrenceKey(master.id, startIso);
      const override = overrideMap.get(overrideKey);
      if (override) {
        // L'override sostituisce questa occorrenza — la includeremo nel passo 3
        continue;
      }
      occurrences.push({
        ...toOccurrence(master, startIso, false),
        start_time: startIso,
        end_time: new Date(new Date(startIso).getTime() + masterDuration).toISOString(),
        original_start: startIso,
      });
    }
  }

  // 3. Aggiungi override (sono già "occorrenze concrete" nel range).
  //    I cancellati hanno già soppresso l'occorrenza del master allo step 2:
  //    qui vengono emessi solo se il chiamante vuole anche i cancellati.
  for (const ov of overrides) {
    if (!opts.includeCancelled && ov.status === 'cancelled') continue;
    if (new Date(ov.start_time) < new Date(opts.toIso) && new Date(ov.end_time) > new Date(opts.fromIso)) {
      occurrences.push(toOccurrence(ov, ov.recurrence_id, true));
    }
  }

  occurrences.sort((a, b) => a.start_time.localeCompare(b.start_time));
  return occurrences;
}

/**
 * Il driver `postgres` restituisce le colonne timestamptz come oggetti `Date`,
 * ma il tipo CalendarEventOccurrence (e il ramo di espansione dei master in
 * listOccurrences) usano ISO string. Senza questa normalizzazione gli eventi
 * singoli/override mantengono `Date` e il sort string-based a fine
 * listOccurrences (a.start_time.localeCompare) lancia "localeCompare is not a
 * function" — rompendo sia GET /events (calendario admin) sia il calcolo slot.
 */
function toIsoString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * Chiave canonica per abbinare un override alla sua occorrenza nel master.
 * Normalizza il timestamp (Date dal driver o stringa ISO da expandRRule) a
 * precisione di SECONDO: l'espansione RRULE tronca i millisecondi mentre
 * recurrence_id li conserva — confrontare gli ISO grezzi mancava il match per
 * master con start non allineato al secondo e l'override non sopprimeva nulla.
 */
function occurrenceKey(masterId: string, start: string | Date): string {
  const d = start instanceof Date ? start : new Date(start);
  if (isNaN(d.getTime())) return `${masterId}|${String(start)}`;
  return `${masterId}|${Math.floor(d.getTime() / 1000)}`;
}

function toOccurrence(
  event: CalendarEvent,
  originalStart: string | null,
  isOverride: boolean,
): CalendarEventOccurrence {
  const { rrule: _r, exdates: _e, recurrence_master_id: _m, ...rest } = event;
  void _r; void _e; void _m;
  return {
    ...rest,
    start_time: toIsoString(event.start_time),
    end_time: toIsoString(event.end_time),
    original_start: originalStart,
    is_override: isOverride,
  };
}

// ============================================
// Helper: query "what's busy" — usato da slot calculator
// ============================================

export async function getBusyRanges(fromIso: string, toIso: string): Promise<BusyRange[]> {
  const occ = await listOccurrences({ fromIso, toIso, blockingOnly: true });
  return occ
    .filter((o) => o.status === 'confirmed' && !o.all_day) // all-day non blocca slot di booking
    .map((o) => ({ start: o.start_time, end: o.end_time }));
}

// ============================================
// CalDAV: una risorsa = un UID (master + override). NON espande le ricorrenze:
// il client CalDAV espande la RRULE da solo.
// ============================================

/**
 * Righe "risorsa" di un calendario per CalDAV: master ricorrenti + eventi
 * singoli (NO override, che vengono inglobati nella risorsa del master).
 * Esclude i cancellati (la loro href sparisce → il client li tratta come rimossi).
 */
export async function listEventsForCollection(calendarId: string): Promise<CalendarEvent[]> {
  return await sql<CalendarEvent[]>`
    SELECT ${COLUMNS} FROM calendar_events
    WHERE calendar_id = ${calendarId}::uuid
      AND recurrence_master_id IS NULL
      AND status != 'cancelled'
    ORDER BY start_time
  `;
}

/** Override (occorrenze materializzate) di un master ricorrente. */
export async function getEventOverrides(masterId: string): Promise<CalendarEvent[]> {
  return await sql<CalendarEvent[]>`
    SELECT ${COLUMNS} FROM calendar_events
    WHERE recurrence_master_id = ${masterId}::uuid
    ORDER BY recurrence_id
  `;
}

/**
 * ETag CalDAV per una risorsa: hash di uid|updated_at|status. updated_at è
 * mantenuto dal trigger, quindi ogni modifica cambia l'ETag (serve a If-Match).
 */
export function caldavEtag(event: { uid: string; updated_at: string | Date; status: string }): string {
  const updated = event.updated_at instanceof Date ? event.updated_at.toISOString() : event.updated_at;
  const h = createHash('sha256').update(`${event.uid}|${updated}|${event.status}`).digest('hex').slice(0, 32);
  return `"${h}"`;
}

// ============================================
// Feed ICS pubblico: query e generazione spostate da routes/calendar/feed.ts
// nella fase F2 SENZA modifiche (store-aware dalla facade).
// ============================================

/**
 * Feed ICS di un calendario come oggi: master ricorrenti sempre, singoli e
 * override che si sovrappongono a [now − 90 g, now + 365 g], senza i
 * cancellati e senza gli eventi delle iscrizioni (source='ics_pull': sono già
 * sull'origine remota, ripubblicarli esporrebbe il calendario sottostante e
 * creerebbe un loop se Caldes si iscrivesse al proprio feed). Nessun ETag:
 * gli header del feed legacy restano quelli di prima.
 */
export async function buildCalendarFeed(calendar: Calendar, opts: CalendarFeedOptions): Promise<CalendarFeedResult> {
  const fromIso = new Date(opts.now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const toIso = new Date(opts.now.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString();
  const events = await sql<CalendarEvent[]>`
    SELECT id, calendar_id, uid, summary, description, location, url,
           start_time, end_time, all_day,
           rrule, exdates, recurrence_id, recurrence_master_id,
           source, source_id, status, created_at, updated_at
    FROM calendar_events
    WHERE calendar_id = ${calendar.id}::uuid
      AND status != 'cancelled'
      AND source != 'ics_pull'
      AND (
        rrule IS NOT NULL
        OR (start_time < ${toIso}::timestamptz AND end_time > ${fromIso}::timestamptz)
      )
    ORDER BY start_time ASC
  `;
  return { body: buildIcsFeed({ calendar, events, uidDomain: opts.uidDomain }), etag: null };
}
