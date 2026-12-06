/**
 * Scritture e letture dell'admin con l'API v2 del calendario
 * (/api/admin/calendar/v2, routes/calendar/admin-v2.ts), per i test che
 * prima usavano le route v1 degli eventi, tolte nella fase 8 ("calendario
 * solo v2"). La v2 lavora solo sullo store Radicale: in mode postgres e
 * cutover risponde 409 STORE_MODE_UNSUPPORTED.
 *
 * Gli orari si passano come istanti ISO e diventano campi della v2 con
 * l'ora locale del fuso indicato (default Europe/Rome, come il calendario):
 * una serie settimanale resta così alla stessa ora locale anche oltre il
 * cambio dell'ora, come facevano le route v1 sullo store Radicale.
 */

import assert from 'node:assert/strict';
import { formatInTimeZone } from 'date-fns-tz';
import {
  CAL_V2_ABSENT_TOKEN,
  type CalV2DateTime,
  type CalV2FieldValues,
  type CalV2Occurrence,
  type CalV2Op,
  type CalV2Scope,
} from '@calicchia/shared';
import { api, type TestResponse } from './http';

export const ADMIN_V2 = '/api/admin/calendar/v2';

const ROME_TZ = 'Europe/Rome';

/** Istante ISO → data-ora della v2 nell'ora locale di `tzid` (con TZID). */
export function wallTime(iso: string, tzid: string = ROME_TZ): CalV2DateTime {
  const [date, time] = formatInTimeZone(new Date(iso), tzid, "yyyy-MM-dd'T'HH:mm:ss").split('T');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute, second] = time.split(':').map(Number);
  return { type: 'date-time', year, month, day, hour, minute, second, zone: { kind: 'tzid', tzid } };
}

export interface V2EventInput {
  calendarId: string;
  summary: string;
  /** Istanti ISO. */
  start: string;
  end: string;
  description?: string;
  location?: string;
  rrule?: string;
  /** Istanti ISO delle occorrenze escluse (stesso fuso del DTSTART). */
  exdates?: string[];
  tzid?: string;
}

/** POST /objects: la risposta grezza (201 se creato). */
export function v2CreateEvent(input: V2EventInput): Promise<TestResponse> {
  const tzid = input.tzid ?? ROME_TZ;
  const fields: Partial<CalV2FieldValues> & { start: CalV2DateTime } = {
    summary: input.summary,
    start: wallTime(input.start, tzid),
    end: wallTime(input.end, tzid),
  };
  if (input.description !== undefined) fields.description = input.description;
  if (input.location !== undefined) fields.location = input.location;
  if (input.rrule) fields.rrule = input.rrule;
  if (input.exdates?.length) fields.exdates = input.exdates.map((d) => wallTime(d, tzid));
  return api.post(`${ADMIN_V2}/objects`, { auth: 'admin', body: { calendar_id: input.calendarId, fields } });
}

/** Evento creato con la v2 (status 201 verificato): id, UID ed ETag. */
export async function v2CreatedEvent(input: V2EventInput): Promise<{ id: string; uid: string; etag: string }> {
  const res = await v2CreateEvent(input);
  assert.equal(res.status, 201, res.text);
  return { id: res.json.object.id, uid: res.json.object.uid, etag: res.json.etag };
}

/** Vista di un oggetto (target = occorrenza indicata, '' = master o evento singolo). */
export async function v2Object(id: string, recurrenceKey = ''): Promise<Record<string, any>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await api.get(`${ADMIN_V2}/objects/${encodeURIComponent(id)}`, { auth: 'admin', query: { recurrence_key: recurrenceKey } });
  assert.equal(res.status, 200, res.text);
  return res.json;
}

/** Valori dei campi da scrivere: istanti ISO per start/end, il resto come nella v2. */
export type V2FieldChanges = Partial<Omit<CalV2FieldValues, 'start' | 'end'>> & { start?: string; end?: string };

/**
 * PATCH /objects/:id con i token della versione letta e il suo ETag, come fa
 * l'editor: `set` dei campi indicati sull'occorrenza (`recurrenceKey`) con lo
 * scope dato (default 'all'). Restituisce la risposta grezza.
 */
export async function v2PatchEvent(
  id: string,
  changes: V2FieldChanges,
  opts: { recurrenceKey?: string; scope?: CalV2Scope; tzid?: string } = {},
): Promise<TestResponse> {
  const key = opts.recurrenceKey ?? '';
  const view = await v2Object(id, key);
  assert.ok(view.target && view.etag, `oggetto ${id} senza target o ETag`);
  const tokens = view.target.tokens as Record<string, string>;
  const tzid = opts.tzid ?? view.calendar_tz ?? ROME_TZ;
  const ops: CalV2Op[] = [];
  const base: Record<string, string> = {};
  for (const [field, value] of Object.entries(changes)) {
    const wire = (field === 'start' || field === 'end') && typeof value === 'string' ? wallTime(value, tzid) : value;
    ops.push({ op: 'set', field, value: wire } as CalV2Op);
    base[field] = tokens[field] ?? CAL_V2_ABSENT_TOKEN;
  }
  return api.patch(`${ADMIN_V2}/objects/${encodeURIComponent(view.id)}`, {
    auth: 'admin',
    headers: { 'If-Match': view.etag },
    body: { target: { recurrence_key: key }, scope: opts.scope ?? 'all', ops, base },
  });
}

/** DELETE /objects/:id con lo scope dato sull'occorrenza indicata (ETag della versione letta). */
export async function v2DeleteEvent(id: string, opts: { recurrenceKey?: string; scope: CalV2Scope }): Promise<TestResponse> {
  const key = opts.recurrenceKey ?? '';
  const view = await v2Object(id, key);
  assert.ok(view.etag, `oggetto ${id} senza ETag`);
  return api.delete(`${ADMIN_V2}/objects/${encodeURIComponent(view.id)}`, {
    auth: 'admin',
    headers: { 'If-Match': view.etag },
    query: { scope: opts.scope, recurrence_key: key },
  });
}

/** GET /occurrences di un calendario nella finestra [from, to) (al più 100 giorni). */
export async function v2Occurrences(calendarId: string, from: string, to: string): Promise<CalV2Occurrence[]> {
  const res = await api.get(`${ADMIN_V2}/occurrences`, { auth: 'admin', query: { from, to, calendar_id: calendarId } });
  assert.equal(res.status, 200, res.text);
  return res.json.occurrences as CalV2Occurrence[];
}
