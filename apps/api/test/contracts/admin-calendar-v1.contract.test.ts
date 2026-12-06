/**
 * Contratto admin v1 del calendario (F0, design §12 e §15): le route
 * /api/admin/calendar/* della v1 che l'admin usa ancora, eseguite in-process
 * contro l'app reale con un JWT admin e congelate come baseline su PgLegacyStore.
 *
 * Copre chiusure, schedule di default e override, tipi di prenotazione con
 * anteprima degli slot, prenotazioni (elenco, dettaglio, creazione manuale,
 * approvazione, rifiuto, annullamento, marcatura, riprogrammazione) e
 * iscrizioni ICS (CRUD e sync con un server remoto simulato: `fetch` è
 * sostituito, nessuna richiesta esce in rete). Le route v1 di calendari ed
 * eventi non esistono più dalla fase 8 ("calendario solo v2"): calendari,
 * eventi e feed passano dall'API v2 (contratti e test della F6).
 *
 * Ogni risposta finisce in __snapshots__/admin-calendar-v1.contract.json come
 * voce `"<gruppo>/<caso>"` (richiesta, status, header del contratto, corpo
 * normalizzato ed eventuali effetti sul database), con le regole di
 * _http-contract.ts. In F2 gli stessi casi girano su entrambi gli store; le
 * sole differenze ammesse sono quelle motivate in allowed-diffs.json.
 *
 * Isolamento: ogni test crea i propri dati con le fixture e, dopo, la
 * pulizia riporta il dominio calendario alla baseline (afterEach), così un
 * caso dipende solo dal proprio test anche nei run filtrati. Le date sono
 * fisse nel 2030 e "adesso" è fermato con freezeTime(); i filtri che usano
 * NOW() di Postgres (chiusure degli ultimi 30 giorni, statistiche delle
 * prenotazioni degli ultimi 90) restano quindi stabili fino al 2030.
 *
 * Aggiornamento dello snapshot (dopo aver verificato che il cambiamento è voluto):
 *   UPDATE_SNAPSHOTS=1 pnpm --filter @calicchia/api test test/contracts/admin-calendar-v1.contract.test.ts
 *
 * Comportamenti attuali congelati qui e da correggere solo dopo F0 (design
 * §14), ciascuno commentato nel caso relativo:
 *  - GET /closures crea il calendario "Festività e chiusure" se non esiste;
 *  - approvazione e riprogrammazione proiettano l'evento con url null;
 *  - parseIcs scarta tutti i VEVENT di un VCALENDAR valido: il sync importa
 *    zero eventi e, con eventi già presenti, scatta la protezione anti-wipe;
 *  - fetchIcs tratta il 304 come un redirect senza Location: ogni sync
 *    condizionale (ETag salvato) fallisce con un errore invece di notModified.
 */

import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import {
  cleanupCalendarAudit,
  databaseNow,
  onBeforeDatabaseClose,
  onDatabaseReady,
  sql,
} from '../helpers/db';
import { request, signTestToken, type TestResponse } from '../helpers/http';
import { romeIso, useFixtures } from '../helpers/fixtures';
import { isRadicaleBackend, useCalendarBackend } from '../helpers/calendar-backend';
import { freezeTime, restoreTime } from '../helpers/clock';
import type { ParsedEvent } from '../../src/lib/calendar/ics-import';
import type { Calendar } from '../../src/lib/calendar/types';
import { contractCoverageTest, httpContractStore, responseEntry, romeHoursByDate } from './_http-contract';
import {
  AdminAliases,
  bookingRows,
  calendarEventRows,
  eventRows,
  icsCalendar,
  projectionRows,
  registerSeedAliases,
  RemoteIcsServer,
  restoreDefaultSchedule,
  saveDefaultSchedule,
  subscriptionEventRows,
  subscriptionRow,
  type SeedRows,
} from './_admin-v1';

const fx = useFixtures('admin-v1', { resetBaseline: true });
useCalendarBackend();

const CONTRACT = 'admin-calendar-v1';
const TEST_FILE = 'admin-calendar-v1.contract.test.ts';
const store = httpContractStore(
  CONTRACT,
  TEST_FILE,
  "Route /api/admin/calendar/* della v1 usate dall'admin (chiusure, schedule, tipi di prenotazione, " +
    'prenotazioni, iscrizioni ICS con server remoto simulato), normalizzate (id, uid, token, timestamp di sistema), ' +
    'con gli effetti sul database delle scritture. Baseline F0 su PgLegacyStore.',
);

/** Lunedì 7 gennaio 2030, 08:00 a Roma: "adesso" per tutto il file. */
const NOW = '2030-01-07T07:00:00.000Z';
const BASE = '/api/admin/calendar';
/** UUID valido che non esiste in nessuna tabella. */
const MISSING_UUID = '00000000-0000-4000-8000-00000000dead';
/** Host del server ICS simulato: IP letterale pubblico (TEST-NET-3), nessun lookup DNS. */
const REMOTE = 'https://203.0.113.10';

const aliases = new AdminAliases();
aliases.add(MISSING_UUID, 'uuid:inesistente');

/** Id dei calendari creati dai test o seminati: servono a ripulire audit_logs. */
const auditIds = new Set<string>();
let since = '';
let seed: SeedRows;

// ─── Ciclo di vita ───────────────────────────────

async function cleanupAll(): Promise<void> {
  await fx.cleanup();
  if (since) await cleanupCalendarAudit({ since, prefixes: [fx.prefix], ids: auditIds });
}

// Dentro il `before` di useTestDatabase (dopo migrazioni, baseline e
// pre-pulizia del gruppo), non con un `before` proprio: vedi la nota in
// mcp-calendar-tools.contract.test.ts sui `before` registrati tardi.
onDatabaseReady(async () => {
  since = await databaseNow();
  seed = await registerSeedAliases(aliases);
  for (const c of Object.values(seed.calendars)) auditIds.add(c.id);
  freezeTime(NOW);
});
onBeforeDatabaseClose(cleanupAll);
afterEach(cleanupAll);
after(() => {
  restoreTime();
  store.flush();
});

// ─── Esecuzione dei casi ───────────────────────────────

type AuthKind = 'admin' | 'nessuna' | 'client';

interface ContractRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Percorso relativo a /api/admin/calendar. */
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Default 'admin'. */
  auth?: AuthKind;
}

interface ContractOptions {
  /** Status atteso: verificato prima del confronto con lo snapshot, per un errore leggibile. */
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- corpo JSON arbitrario della risposta
  select?: (json: any) => unknown;
  /** Effetti sul database da registrare, letti dopo la risposta. */
  effects?: (res: TestResponse) => unknown | Promise<unknown>;
}

/** Esegue la richiesta, verifica lo status e confronta la voce con lo snapshot del contratto. */
async function contract(caseId: string, req: ContractRequest, opts: ContractOptions): Promise<TestResponse> {
  const authKind = req.auth ?? 'admin';
  const auth = authKind === 'admin'
    ? 'admin' as const
    : authKind === 'client' ? { bearer: await signTestToken({ role: 'client' }) } : undefined;
  const path = `${BASE}${req.path}`;
  const res = await request(req.method, path, { query: req.query, body: req.body, headers: req.headers, auth });
  assert.equal(res.status, opts.status, `${caseId}: status ${res.status} inatteso (${res.text.slice(0, 300)})`);
  const effects = opts.effects ? await opts.effects(res) : undefined;
  store.check(caseId, responseEntry(res, aliases.normalizer(), {
    request: { method: req.method, path, query: req.query, body: req.body, auth: authKind },
    select: opts.select,
    effects,
  }));
  return res;
}

// ─── Scenario ───────────────────────────────

/** Calendario del test con slug e nome prefissati; registrato per alias e pulizia dell'audit. */
async function calendar(key: string, input: Parameters<typeof fx.calendar>[0] = {}): Promise<Calendar> {
  const cal = await fx.calendar({ key, ...input });
  auditIds.add(cal.id);
  aliases.add(cal.id, `cal:${key}`);
  aliases.add(cal.ics_feed_token, `token:${key}`);
  return cal;
}

/** Evento remoto già "parsato" (forma di parseIcs), con titolo prefissato. */
function parsedEvent(remoteUid: string, summary: string, start: string, end: string, allDay = false): ParsedEvent {
  return {
    remote_uid: remoteUid,
    summary: fx.name(summary),
    description: null,
    location: null,
    url: null,
    start_time: start,
    end_time: end,
    all_day: allDay,
    rrule: null,
    exdates: [],
    recurrence_id: null,
    status: 'confirmed',
  };
}

/** Stato delle prenotazioni e delle loro proiezioni, per gli effetti delle route di prenotazione. */
async function bookingLifecycle(uids: string[]): Promise<unknown> {
  return { prenotazioni: await bookingRows(uids), proiezioni: await projectionRows(uids) };
}

// ─── Autenticazione ───────────────────────────────

test('auth: le route admin del calendario richiedono un JWT con ruolo admin', async () => {
  await contract('auth/senza-token', { method: 'GET', path: '/event-types', auth: 'nessuna' }, { status: 401 });
  await contract('auth/ruolo-client', { method: 'GET', path: '/event-types', auth: 'client' }, { status: 403 });
  await contract('auth/scrittura-senza-token', {
    method: 'POST',
    path: '/closures',
    auth: 'nessuna',
    body: { from_date: '2030-01-08', to_date: '2030-01-08', summary: fx.name('Non autorizzato') },
  }, { status: 401, effects: async () => sql`SELECT count(*)::int AS n FROM calendar_events` });
});

test('route v1 di calendari ed eventi rimosse (fase 8): 404, nessuna scrittura', async () => {
  const removed: Array<{ method: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; body?: unknown }> = [
    { method: 'GET', path: '/calendars' },
    { method: 'GET', path: `/calendars/${seed.calendars.lavoro.id}` },
    { method: 'POST', path: '/calendars', body: { slug: fx.slug('rimossa'), name: fx.name('Rimossa') } },
    { method: 'PUT', path: `/calendars/${seed.calendars.lavoro.id}`, body: { ics_feed_enabled: false } },
    { method: 'DELETE', path: `/calendars/${MISSING_UUID}` },
    { method: 'POST', path: `/calendars/${seed.calendars.lavoro.id}/rotate-token`, body: {} },
    { method: 'GET', path: '/events' },
    { method: 'POST', path: '/events', body: { calendar_id: seed.calendars.lavoro.id, summary: fx.name('Rimossa'), start_time: romeIso('2030-01-08', '10:00'), end_time: romeIso('2030-01-08', '11:00') } },
    { method: 'GET', path: `/events/${MISSING_UUID}` },
    { method: 'PUT', path: `/events/${MISSING_UUID}`, body: { summary: fx.name('Rimossa') } },
    { method: 'DELETE', path: `/events/${MISSING_UUID}` },
    { method: 'POST', path: `/events/${MISSING_UUID}/duplicate`, body: {} },
    { method: 'POST', path: `/events/${MISSING_UUID}/exception`, body: { original_start: romeIso('2030-01-08', '10:00') } },
    { method: 'POST', path: `/events/${MISSING_UUID}/split`, body: { original_start: romeIso('2030-01-08', '10:00') } },
  ];
  const [before] = await sql<Array<{ events: number; calendars: number; token: string }>>`
    SELECT (SELECT count(*)::int FROM calendar_events) AS events, (SELECT count(*)::int FROM calendars) AS calendars,
           (SELECT ics_feed_token FROM calendars WHERE id = ${seed.calendars.lavoro.id}::uuid) AS token
  `;
  for (const r of removed) {
    const res = await request(r.method, `${BASE}${r.path}`, { body: r.body, auth: 'admin' });
    assert.equal(res.status, 404, `${r.method} ${r.path}: ${res.status} ${res.text.slice(0, 200)}`);
  }
  const [after] = await sql<Array<{ events: number; calendars: number; token: string }>>`
    SELECT (SELECT count(*)::int FROM calendar_events) AS events, (SELECT count(*)::int FROM calendars) AS calendars,
           (SELECT ics_feed_token FROM calendars WHERE id = ${seed.calendars.lavoro.id}::uuid) AS token
  `;
  assert.deepEqual(after, before);
});

// ─── Chiusure ───────────────────────────────

test('closures: GET crea il calendario "Festività e chiusure" quando non esiste', async () => {
  const before = await sql`SELECT count(*)::int AS n FROM calendars WHERE slug IN ('festivita', 'f')`;
  assert.equal(before[0].n, 0, 'la baseline non deve avere un calendario festività');
  if (isRadicaleBackend()) {
    // Store Radicale (design §7 "/closures", §14 "GET /closures crea il
    // calendario → Rimosso"; invariante 7): nessuna creazione come effetto
    // collaterale di una lettura. Senza collezione festività la lettura
    // risponde 503 esplicito e non nasce nessun calendario.
    const res = await contract('closures/get-crea-calendario', { method: 'GET', path: '/closures' }, {
      status: 503,
      effects: () => sql`SELECT slug FROM calendars WHERE slug IN ('festivita', 'f') OR role = 'holidays'`,
    });
    assert.equal(res.json.code, 'CALENDAR_UNAVAILABLE');
    return;
  }
  // Bug noto (design §14, "GET /closures crea il calendario"): una lettura
  // crea il calendario di sistema con lo slug 'festivita'.
  const res = await contract('closures/get-crea-calendario', { method: 'GET', path: '/closures' }, {
    status: 200,
    effects: () => sql`
      SELECT slug, name, description, color, icon, timezone, is_default, is_system, blocks_availability, ics_feed_enabled, sort_order
      FROM calendars WHERE slug = 'festivita'
    `,
  });
  auditIds.add(res.json.calendar.id);
  fx.track('calendarIds', res.json.calendar.id);
});

test('closures: elenco, creazione ed eliminazione sul calendario di produzione "f"', async () => {
  const f = await fx.holidayCalendar();
  auditIds.add(f.id);
  aliases.add(f.id, 'cal:f');
  aliases.add(f.ics_feed_token, 'token:f');
  const [liberation] = await fx.holidays(f, { year: 2030, only: ['2030-04-25'] });
  aliases.event('festa-liberazione', liberation);
  // Chiusura del 2024: oltre i 30 giorni dall'orologio reale di Postgres, fuori dall'elenco.
  aliases.event('ferie-2024', await fx.closure(f, { from: '2024-08-12', to: '2024-08-16', summary: 'Ferie 2024' }));
  const summer = await fx.closure(f, { from: '2030-08-12', to: '2030-08-16', summary: 'Ferie estive' });
  aliases.event('ferie-estive', summer);
  const elsewhere = await calendar('non-festivita');
  const foreign = await fx.event({
    calendar: elsewhere, summary: 'Evento normale', start_time: romeIso('2030-02-01', '10:00'), end_time: romeIso('2030-02-01', '11:00'),
  });
  aliases.event('evento-normale', foreign);

  // Solo le chiusure manuali (source != 'system') e non concluse da più di 30 giorni.
  await contract('closures/list', { method: 'GET', path: '/closures' }, { status: 200 });

  const post = (caseId: string, body: unknown, status: number): Promise<TestResponse> =>
    contract(caseId, { method: 'POST', path: '/closures', body }, {
      status,
      effects: status === 200 ? (res) => eventRows([res.json.closure.id]) : undefined,
    });
  // Un giorno: evento timed 00:00→24:00 di Roma, titolo di default "Chiusura", source 'admin'.
  await post('closures/create-un-giorno', { from_date: '2030-02-15' }, 200);
  // A cavallo del cambio dell'ora: inizio 23:00Z (CET), fine 22:00Z (CEST); titolo ripulito dagli spazi.
  await post('closures/create-cambio-ora', { from_date: '2030-03-29', to_date: '2030-04-01', summary: `  ${fx.name('Ponte')}  ` }, 200);
  await post('closures/create-data-non-valida', { from_date: '15/02/2030' }, 400);
  await post('closures/create-intervallo-invertito', { from_date: '2030-02-15', to_date: '2030-02-14' }, 400);
  await post('closures/create-oltre-366-giorni', { from_date: '2030-01-01', to_date: '2031-01-02' }, 400);
  await contract('closures/list-dopo-creazione', { method: 'GET', path: '/closures' }, { status: 200 });

  const del = (caseId: string, id: string, status: number, effects?: ContractOptions['effects']): Promise<TestResponse> =>
    contract(caseId, { method: 'DELETE', path: `/closures/${id}` }, { status, effects });
  await del('closures/delete', summer.id, 200, () => eventRows([summer.id]));
  // Le festività del cron (source 'system') non si cancellano da qui.
  await del('closures/delete-festivita', liberation.id, 404, () => eventRows([liberation.id]));
  await del('closures/delete-altro-calendario', foreign.id, 404, () => eventRows([foreign.id]));
  await del('closures/delete-inesistente', MISSING_UUID, 404);
});

// ─── Schedule di default ───────────────────────────────

test('schedule: lettura e modifica dello schedule di default, slot settimanali e override di data', async () => {
  const saved = await saveDefaultSchedule();
  try {
    await contract('schedule/get', { method: 'GET', path: '/schedule' }, { status: 200 });

    const put = (caseId: string, body: unknown, status: number): Promise<TestResponse> =>
      contract(caseId, { method: 'PUT', path: '/schedule', body }, { status });
    await put('schedule/update-timezone-non-valida', { timezone: 'Mars/Olympus' }, 400);
    await put('schedule/update-vuoto', {}, 400);
    await put('schedule/update', { name: fx.name('Orario studio'), timezone: 'Europe/Rome' }, 200);

    const slots = (caseId: string, body: unknown, status: number): Promise<TestResponse> =>
      contract(caseId, { method: 'PUT', path: '/schedule/slots', body }, {
        status,
        effects: status === 200
          ? () => sql`
              SELECT day_of_week, start_time::text AS start_time, end_time::text AS end_time
              FROM calendar_availability_slots WHERE schedule_id = ${saved.id}::uuid
              ORDER BY day_of_week, start_time
            `
          : undefined,
      });
    await slots('schedule/slots-non-array', { slots: 'lunedì' }, 400);
    await slots('schedule/slots-giorno-non-valido', { slots: [{ day_of_week: 7, start_time: '09:00', end_time: '12:00' }] }, 400);
    await slots('schedule/slots-orario-non-valido', { slots: [{ day_of_week: 1, start_time: '9:00', end_time: '12:00' }] }, 400);
    await slots('schedule/slots-inizio-dopo-fine', { slots: [{ day_of_week: 1, start_time: '14:00', end_time: '13:00' }] }, 400);
    await slots('schedule/slots-vuoti', { slots: [] }, 200);
    await slots('schedule/slots-sostituisci', {
      slots: [
        { day_of_week: 1, start_time: '10:00', end_time: '12:00' },
        { day_of_week: 3, start_time: '15:00', end_time: '18:30' },
        { day_of_week: 5, start_time: '09:00:00', end_time: '13:00:00' },
      ],
    }, 200);

    const override = (caseId: string, body: unknown, status: number): Promise<TestResponse> =>
      contract(caseId, { method: 'POST', path: '/schedule/overrides', body }, { status });
    // Chiuso: gli orari passati vengono ignorati.
    await override('schedule/overrides-chiuso', {
      override_date: '2030-01-09', is_unavailable: true, start_time: '10:00', note: fx.name('Inventario'),
    }, 200);
    const reduced = await override('schedule/overrides-orario-ridotto', {
      override_date: '2030-01-10', start_time: '10:00', end_time: '12:00', note: fx.name('Mezza giornata'),
    }, 200);
    // Stessa data: upsert sulla stessa riga (ON CONFLICT).
    const replaced = await override('schedule/overrides-aggiorna', { override_date: '2030-01-10', is_unavailable: true }, 200);
    assert.equal(replaced.json.override.id, reduced.json.override.id);
    await override('schedule/overrides-data-non-valida', { override_date: '10/01/2030', is_unavailable: true }, 400);
    await override('schedule/overrides-orari-mancanti', { override_date: '2030-01-11' }, 400);
    await override('schedule/overrides-inizio-dopo-fine', { override_date: '2030-01-11', start_time: '12:00', end_time: '10:00' }, 400);

    // Override in ordine di data decrescente.
    await contract('schedule/get-dopo-modifiche', { method: 'GET', path: '/schedule' }, { status: 200 });

    await contract('schedule/overrides-elimina', { method: 'DELETE', path: `/schedule/overrides/${reduced.json.override.id}` }, {
      status: 200,
      effects: () => sql`
        SELECT override_date::text AS override_date, is_unavailable FROM calendar_availability_overrides
        WHERE schedule_id = ${saved.id}::uuid ORDER BY override_date
      `,
    });
    await contract('schedule/overrides-elimina-inesistente', { method: 'DELETE', path: `/schedule/overrides/${MISSING_UUID}` }, { status: 404 });
  } finally {
    await restoreDefaultSchedule(saved);
  }
});

// ─── Tipi di prenotazione ───────────────────────────────

test('event-types: creazione con i default della route, elenco, modifica, disattivazione e validazione', async () => {
  const sched = await fx.schedule({ name: 'Schedule dedicato', slots: [{ day: 2, start: '09:00', end: '12:00' }] });
  aliases.add(sched.schedule.id, 'schedule:dedicato');
  const own = (json: { event_types: Array<{ slug: string }> }): unknown => ({
    event_types: json.event_types.filter((et) => et.slug.startsWith(fx.prefix)),
  });

  // Default della route admin: min_notice 12 ore, max_advance 60 giorni, colore viola, pubblico e attivo.
  const created = await contract('event-types/create', {
    method: 'POST',
    path: '/event-types',
    body: {
      slug: fx.slug('consulenza'),
      title: fx.name('Consulenza'),
      duration_minutes: 45,
      location_type: 'custom_url',
      location_value: 'https://meet.caldes.test/consulenza',
    },
  }, { status: 200 });
  const id = created.json.event_type.id as string;
  aliases.add(id, 'et:consulenza');
  // Valori fuori scala ridotti nei limiti (max_advance 365, durata 480).
  const full = await contract('event-types/create-completo', {
    method: 'POST',
    path: '/event-types',
    body: {
      slug: fx.slug('sopralluogo'),
      title: fx.name('Sopralluogo'),
      description: 'Visita in sede',
      duration_minutes: 600,
      buffer_before_minutes: 15,
      buffer_after_minutes: 30,
      slot_increment_minutes: 15,
      min_notice_hours: 0,
      max_advance_days: 400,
      location_type: 'in_person',
      location_value: 'Via Roma 1, Frosinone',
      color: '#16A34A',
      is_public: false,
      requires_approval: true,
      custom_questions: [{ key: 'indirizzo', label: 'Indirizzo', type: 'text', required: true }],
      workflow_event_key: 'booking_sopralluogo',
      schedule_id: sched.schedule.id,
      sort_order: 3,
    },
  }, { status: 200 });
  aliases.add(full.json.event_type.id, 'et:sopralluogo');

  const invalid = (caseId: string, body: Record<string, unknown>, status: number): Promise<TestResponse> =>
    contract(caseId, { method: 'POST', path: '/event-types', body }, { status });
  const valid = { slug: fx.slug('altro'), title: fx.name('Altro'), duration_minutes: 30, location_type: 'phone' };
  await invalid('event-types/create-slug-non-valido', { ...valid, slug: 'A' }, 400);
  await invalid('event-types/create-titolo-mancante', { ...valid, title: '' }, 400);
  await invalid('event-types/create-durata-minima', { ...valid, duration_minutes: 4 }, 400);
  await invalid('event-types/create-location-non-valida', { ...valid, location_type: 'skype' }, 400);
  // Google Workspace dismesso: i nuovi tipi non possono nascere google_meet.
  await invalid('event-types/create-google-meet', { ...valid, location_type: 'google_meet' }, 400);
  await invalid('event-types/create-slug-duplicato', { ...valid, slug: fx.slug('consulenza') }, 409);

  await contract('event-types/list', { method: 'GET', path: '/event-types' }, { status: 200, select: own });
  await contract('event-types/get', { method: 'GET', path: `/event-types/${id}` }, { status: 200 });
  await contract('event-types/get-inesistente', { method: 'GET', path: `/event-types/${MISSING_UUID}` }, { status: 404 });
  // Il dettaglio accetta solo l'id: con lo slug il cast a uuid fallisce (400 generico).
  await contract('event-types/get-per-slug', { method: 'GET', path: `/event-types/${fx.slug('consulenza')}` }, { status: 400 });

  const put = (caseId: string, target: string, body: unknown, status: number): Promise<TestResponse> =>
    contract(caseId, { method: 'PUT', path: `/event-types/${target}`, body }, { status });
  // Colore non valido ignorato; null sui numerici ignorato; description vuota → null.
  await put('event-types/update', id, {
    title: fx.name('Consulenza estesa'), duration_minutes: 60, is_public: false, color: 'blu', buffer_before_minutes: null, description: '',
  }, 200);
  await put('event-types/update-vuoto', id, {}, 400);
  await put('event-types/update-slug-non-valido', id, { slug: 'Non Valido' }, 400);
  await put('event-types/update-location-non-valida', id, { location_type: 'skype' }, 400);
  await put('event-types/update-slug-duplicato', id, { slug: fx.slug('sopralluogo') }, 409);
  await put('event-types/update-inesistente', MISSING_UUID, { title: fx.name('Fantasma') }, 404);

  // Disattivazione "soft": is_active e is_public a false, la riga resta per le prenotazioni storiche.
  await contract('event-types/delete', { method: 'DELETE', path: `/event-types/${id}` }, {
    status: 200,
    effects: () => sql`SELECT slug, is_active, is_public FROM calendar_event_types WHERE id = ${id}::uuid`,
  });
  await contract('event-types/delete-inesistente', { method: 'DELETE', path: `/event-types/${MISSING_UUID}` }, { status: 404 });
  await contract('event-types/list-dopo-disattivazione', { method: 'GET', path: '/event-types' }, { status: 200, select: own });
});

test('event-types: schedule del tipo e anteprima degli slot con eventi bloccanti, informativi e prenotazioni', async () => {
  const sched = await fx.schedule({
    name: 'Solo lunedì mattina',
    slots: [{ day: 1, start: '09:00', end: '12:00' }],
    overrides: [{ date: '2030-01-14', unavailable: true, note: 'Chiuso' }],
  });
  aliases.add(sched.schedule.id, 'schedule:lunedi');
  // Tipo non pubblico: l'anteprima admin usa onlyPublic=false.
  const et = await fx.eventType({ key: 'anteprima', durationMinutes: 60, slotIncrementMinutes: 60, isPublic: false, schedule: sched });
  aliases.add(et.id, 'et:anteprima');
  const fallback = await fx.eventType({ key: 'senza-schedule' });
  aliases.add(fallback.id, 'et:senza-schedule');

  const blocking = await calendar('blocca');
  const informative = await calendar('non-blocca', { blocks_availability: false });
  await fx.event({ calendar: blocking, summary: 'Occupato', start_time: romeIso('2030-01-07', '10:00'), end_time: romeIso('2030-01-07', '11:00') });
  await fx.event({ calendar: blocking, summary: 'Annullato', status: 'cancelled', start_time: romeIso('2030-01-07', '11:00'), end_time: romeIso('2030-01-07', '12:00') });
  await fx.event({ calendar: informative, summary: 'Informativo', start_time: romeIso('2030-01-07', '09:00'), end_time: romeIso('2030-01-07', '10:00') });
  // Gli all-day non bloccano gli slot (getBusyRanges li esclude).
  await fx.allDayEvent({ calendar: blocking, summary: 'Giornata intera', date: '2030-01-07' });

  await contract('event-types/schedule', { method: 'GET', path: `/event-types/${et.slug}/schedule` }, { status: 200 });
  await contract('event-types/schedule-default', { method: 'GET', path: `/event-types/${fallback.id}/schedule` }, { status: 200 });
  await contract('event-types/schedule-inesistente', { method: 'GET', path: `/event-types/${fx.slug('nessuno')}/schedule` }, { status: 404 });

  const slots = (caseId: string, target: string, query: Record<string, string>, status: number): Promise<TestResponse> =>
    contract(caseId, { method: 'GET', path: `/event-types/${target}/slots`, query }, { status });
  const range = { from: '2030-01-07', to: '2030-01-14' };
  const preview = await slots('event-types/slots', et.id, range, 200);
  // 10:00 occupato dal calendario bloccante; informativo, annullato e all-day non bloccano; il 14 è chiuso.
  assert.deepEqual(romeHoursByDate(preview.json.slots_by_date)['2030-01-07'], ['09:00', '11:00']);
  assert.deepEqual(romeHoursByDate(preview.json.slots_by_date)['2030-01-14'], []);

  aliases.booking('lunedi', await fx.booking({ eventType: et, start: romeIso('2030-01-07', '09:00') }));
  const booked = await slots('event-types/slots-con-prenotazione', et.slug, range, 200);
  assert.deepEqual(romeHoursByDate(booked.json.slots_by_date)['2030-01-07'], ['11:00']);

  await slots('event-types/slots-from-mancante', et.id, { to: range.to }, 400);
  await slots('event-types/slots-to-non-valido', et.id, { from: range.from, to: '14/01/2030' }, 400);
  await slots('event-types/slots-inesistente', fx.slug('nessuno'), range, 404);
});

// ─── Prenotazioni ───────────────────────────────

test('bookings: elenco con filtri, paginazione e statistiche, dettaglio', async () => {
  const consult = await fx.eventType({ key: 'consulenza', title: 'Consulenza' });
  aliases.add(consult.id, 'et:consulenza');
  const visit = await fx.eventType({
    key: 'sopralluogo', title: 'Sopralluogo', requiresApproval: true, locationType: 'in_person', locationValue: 'Via Roma 1, Frosinone',
  });
  aliases.add(visit.id, 'et:sopralluogo');

  const confirmed = await fx.booking({
    eventType: consult,
    start: romeIso('2030-01-08', '10:00'),
    attendee: { name: 'Mario Rossi', email: fx.email('mario'), phone: '+39 333 0000001', company: 'Rossi Srl', message: 'Vorrei un preventivo' },
    customResponses: { budget: '1-5k' },
  });
  aliases.booking('confermata', confirmed);
  aliases.booking('in-attesa', await fx.booking({
    eventType: visit, start: romeIso('2030-01-09', '11:00'), status: 'pending',
    attendee: { name: 'Giulia Bianchi', email: fx.email('giulia') },
  }));
  aliases.booking('annullata', await fx.booking({
    eventType: consult, start: romeIso('2030-01-10', '14:00'), status: 'cancelled', cancelledBy: 'attendee', cancellationReason: 'Imprevisto',
    attendee: { name: 'Luca Verdi', email: fx.email('luca') },
  }));
  aliases.booking('completata', await fx.booking({
    eventType: consult, start: romeIso('2030-01-11', '09:00'), status: 'completed', source: 'admin_manual',
    attendee: { name: 'Anna Neri', email: fx.email('anna') },
  }));
  // Prenotazione del 2024: nell'elenco, ma fuori dalle statistiche (NOW() di Postgres - 90 giorni).
  aliases.booking('storica', await fx.booking({
    eventType: consult, start: romeIso('2024-06-03', '10:00'),
    attendee: { name: 'Paolo Gialli', email: fx.email('paolo') },
  }));

  const list = (caseId: string, query?: Record<string, string>): Promise<TestResponse> =>
    contract(caseId, { method: 'GET', path: '/bookings', query }, { status: 200 });
  const all = await list('bookings/list');
  assert.equal(all.json.count, 5);
  assert.deepEqual(all.json.stats, { pending: 1, confirmed: 1, cancelled: 1, completed: 1, no_show: 0 });
  await list('bookings/list-status', { status: 'pending' });
  await list('bookings/list-status-all', { status: 'all' });
  await list('bookings/list-ricerca-nome', { search: 'ROSSI' });
  await list('bookings/list-ricerca-email', { search: fx.slug('giulia') });
  await list('bookings/list-intervallo', { from: '2030-01-09', to: '2030-01-10' });
  // Date non nel formato YYYY-MM-DD: filtro ignorato in silenzio.
  await list('bookings/list-data-non-valida', { from: '09/01/2030' });
  await list('bookings/list-tipo', { event_type_id: visit.id });
  await list('bookings/list-paginazione', { limit: '2', offset: '1' });

  await contract('bookings/get', { method: 'GET', path: `/bookings/${confirmed.booking.uid}` }, { status: 200 });
  await contract('bookings/get-inesistente', { method: 'GET', path: '/bookings/nonesiste000' }, { status: 404 });
});

test('bookings: approvazione e rifiuto delle richieste in attesa', async () => {
  const et = await fx.eventType({ key: 'approvazione', title: 'Consulenza su richiesta', requiresApproval: true });
  aliases.add(et.id, 'et:approvazione');
  const pending = await fx.booking({ eventType: et, start: romeIso('2030-01-08', '10:00'), status: 'pending' });
  aliases.booking('da-approvare', pending);
  const toReject = await fx.booking({ eventType: et, start: romeIso('2030-01-08', '11:00'), status: 'pending' });
  aliases.booking('da-rifiutare', toReject);
  const toRejectSilently = await fx.booking({ eventType: et, start: romeIso('2030-01-08', '12:00'), status: 'pending' });
  aliases.booking('da-rifiutare-senza-motivo', toRejectSilently);
  const confirmed = await fx.booking({ eventType: et, start: romeIso('2030-01-08', '15:00') });
  aliases.booking('confermata', confirmed);
  const effects = (uid: string) => (): Promise<unknown> => bookingLifecycle([uid]);

  // La proiezione nasce all'approvazione. Bug noto (design §14, "meetingUrl
  // null in approvazione"): url null anche con location custom_url.
  await contract('bookings/approve', { method: 'POST', path: `/bookings/${pending.booking.uid}/approve` }, {
    status: 200, effects: effects(pending.booking.uid),
  });
  await contract('bookings/approve-non-in-attesa', { method: 'POST', path: `/bookings/${confirmed.booking.uid}/approve` }, { status: 400 });
  await contract('bookings/approve-gia-approvata', { method: 'POST', path: `/bookings/${pending.booking.uid}/approve` }, { status: 400 });
  await contract('bookings/approve-inesistente', { method: 'POST', path: '/bookings/nonesiste000/approve' }, { status: 404 });

  await contract('bookings/reject', {
    method: 'POST', path: `/bookings/${toReject.booking.uid}/reject`, body: { reason: 'Zona non coperta', notify: false },
  }, { status: 200, effects: effects(toReject.booking.uid) });
  await contract('bookings/reject-senza-motivo', { method: 'POST', path: `/bookings/${toRejectSilently.booking.uid}/reject` }, {
    status: 200, effects: effects(toRejectSilently.booking.uid),
  });
  await contract('bookings/reject-non-in-attesa', {
    method: 'POST', path: `/bookings/${confirmed.booking.uid}/reject`, body: { notify: false },
  }, { status: 400 });
  await contract('bookings/reject-inesistente', { method: 'POST', path: '/bookings/nonesiste000/reject', body: { notify: false } }, { status: 404 });
});

test('bookings: annullamento (anche idempotente) e marcatura completata o no-show', async () => {
  const et = await fx.eventType({ key: 'gestione', title: 'Consulenza' });
  aliases.add(et.id, 'et:gestione');
  const make = async (key: string, time: string, status?: 'cancelled' | 'pending'): Promise<string> => {
    const created = await fx.booking({ eventType: et, start: romeIso('2030-01-09', time), status });
    aliases.booking(key, created);
    return created.booking.uid;
  };
  const toCancel = await make('da-annullare', '09:00');
  const toCancelNoBody = await make('da-annullare-senza-corpo', '10:00');
  const alreadyCancelled = await make('gia-annullata', '11:00', 'cancelled');
  const toComplete = await make('da-completare', '12:00');
  const toNoShow = await make('assente', '14:00');
  const pending = await make('in-attesa', '15:00', 'pending');
  const effects = (uid: string) => (): Promise<unknown> => bookingLifecycle([uid]);

  // Annullamento: prenotazione cancellata e proiezione marcata 'cancelled' (non eliminata).
  await contract('bookings/cancel', {
    method: 'POST', path: `/bookings/${toCancel}/cancel`, body: { reason: 'Richiesta del cliente', notify: false },
  }, { status: 200, effects: effects(toCancel) });
  await contract('bookings/cancel-senza-corpo', { method: 'POST', path: `/bookings/${toCancelNoBody}/cancel` }, {
    status: 200, effects: effects(toCancelNoBody),
  });
  // Già annullata: 200 senza modifiche (motivo e autore restano quelli originali).
  await contract('bookings/cancel-gia-annullata', {
    method: 'POST', path: `/bookings/${alreadyCancelled}/cancel`, body: { reason: 'Di nuovo', notify: false },
  }, { status: 200, effects: effects(alreadyCancelled) });
  await contract('bookings/cancel-inesistente', { method: 'POST', path: '/bookings/nonesiste000/cancel', body: { notify: false } }, { status: 404 });

  // La marcatura cambia solo lo stato della prenotazione: la proiezione resta 'confirmed'.
  await contract('bookings/mark-completata', {
    method: 'POST', path: `/bookings/${toComplete}/mark`, body: { status: 'completed' },
  }, { status: 200, effects: effects(toComplete) });
  await contract('bookings/mark-no-show', {
    method: 'POST', path: `/bookings/${toNoShow}/mark`, body: { status: 'no_show' },
  }, { status: 200, effects: effects(toNoShow) });
  await contract('bookings/mark-status-non-valido', {
    method: 'POST', path: `/bookings/${toComplete}/mark`, body: { status: 'cancelled' },
  }, { status: 400 });
  await contract('bookings/mark-non-confermata', {
    method: 'POST', path: `/bookings/${pending}/mark`, body: { status: 'completed' },
  }, { status: 404, effects: effects(pending) });
  await contract('bookings/mark-inesistente', { method: 'POST', path: '/bookings/nonesiste000/mark', body: { status: 'no_show' } }, { status: 404 });
});

test("bookings: creazione manuale dall'admin, riprogrammazione e reinvio della conferma", async () => {
  const et = await fx.eventType({ key: 'manuale', title: 'Consulenza', durationMinutes: 60, bufferBeforeMinutes: 15 });
  aliases.add(et.id, 'et:manuale');
  const approval = await fx.eventType({ key: 'manuale-approvazione', title: 'Sopralluogo', requiresApproval: true });
  aliases.add(approval.id, 'et:manuale-approvazione');
  const notice = await fx.eventType({ key: 'preavviso', title: 'Con preavviso', minNoticeHours: 48 });
  aliases.add(notice.id, 'et:preavviso');
  const attendee = (key: string): Record<string, string> => ({
    attendee_name: `Cliente ${key}`,
    attendee_email: fx.email(key),
  });
  const post = (caseId: string, body: Record<string, unknown>, status: number, withEffects = false): Promise<TestResponse> =>
    contract(caseId, { method: 'POST', path: '/bookings', body: { send_emails: false, ...body } }, {
      status,
      effects: withEffects ? (res) => bookingLifecycle([res.json.booking.uid]) : undefined,
    });

  // Creazione manuale: confermata, source 'admin_manual', proiezione con l'url del meeting.
  const created = await post('bookings/create', {
    event_type_id: et.id,
    start: romeIso('2030-01-08', '10:00'),
    attendee_name: 'Sara Blu',
    attendee_email: fx.email('sara'),
    attendee_phone: '+39 333 0000002',
    attendee_company: 'Blu Snc',
    attendee_message: 'Nota interna',
  }, 200, true);
  const uid = created.json.booking.uid as string;
  aliases.add(uid, 'bk:manuale');
  // Su un tipo con requires_approval l'admin crea comunque una prenotazione confermata.
  const other = await post('bookings/create-per-slug-con-approvazione', {
    event_type_slug: approval.slug, start: romeIso('2030-01-08', '15:00'), ...attendee('approvazione'),
  }, 200, true);
  const otherUid = other.json.booking.uid as string;
  aliases.add(otherUid, 'bk:approvazione');
  // Stesso orario: con allow_buffer_override si salta il controllo dei buffer
  // e interviene la EXCLUDE constraint (23P01 → BookingConflictError).
  await post('bookings/create-conflitto', {
    event_type_id: et.id, start: romeIso('2030-01-08', '10:00'), allow_buffer_override: true, ...attendee('conflitto'),
  }, 409);
  // 11:00 sta dentro il buffer di 15 minuti dopo la prenotazione delle 10:00
  // (controllo dei buffer per le prenotazioni non pubbliche, prima dell'INSERT).
  await post('bookings/create-buffer', { event_type_id: et.id, start: romeIso('2030-01-08', '11:00'), ...attendee('buffer') }, 409);
  const forced = await post('bookings/create-buffer-forzato', {
    event_type_id: et.id, start: romeIso('2030-01-08', '11:00'), allow_buffer_override: true, ...attendee('forzato'),
  }, 200);
  aliases.add(forced.json.booking.uid, 'bk:forzato');
  await post('bookings/create-preavviso', { event_type_id: notice.id, start: romeIso('2030-01-08', '09:00'), ...attendee('preavviso') }, 400);
  await post('bookings/create-tipo-mancante', { start: romeIso('2030-01-08', '16:00'), ...attendee('senza-tipo') }, 400);
  await post('bookings/create-start-non-valido', { event_type_id: et.id, start: 'domani', ...attendee('start') }, 400);
  await post('bookings/create-email-non-valida', { event_type_id: et.id, start: romeIso('2030-01-08', '16:00'), attendee_name: 'Cliente', attendee_email: 'non-una-email' }, 400);
  await post('bookings/create-tipo-inesistente', { event_type_slug: fx.slug('nessuno'), start: romeIso('2030-01-08', '16:00'), ...attendee('tipo') }, 400);

  // Riprogrammazione: la vecchia diventa 'cancelled' ("Rescheduled: ..."), la
  // nuova porta rescheduled_from_uid. Bug noto (design §14): la nuova
  // proiezione ha url null.
  const moved = await contract('bookings/reschedule', {
    method: 'POST', path: `/bookings/${uid}/reschedule`, body: { start: romeIso('2030-01-09', '10:00'), notify: false },
  }, { status: 200, effects: (res) => bookingLifecycle([uid, res.json.booking.uid]) });
  const newUid = moved.json.booking.uid as string;
  const [oldRow, newRow] = await bookingRows([uid, newUid]);
  assert.equal(oldRow.status, 'cancelled');
  assert.equal(newRow.rescheduled_from_uid, uid);
  aliases.add(newUid, 'bk:riprogrammata');

  // Conflitto: rollback, l'originale resta confermata.
  await contract('bookings/reschedule-conflitto', {
    method: 'POST', path: `/bookings/${otherUid}/reschedule`, body: { start: romeIso('2030-01-09', '10:00'), notify: false },
  }, { status: 409, effects: () => bookingLifecycle([otherUid]) });
  await contract('bookings/reschedule-start-mancante', { method: 'POST', path: `/bookings/${otherUid}/reschedule`, body: {} }, { status: 400 });
  await contract('bookings/reschedule-inesistente', {
    method: 'POST', path: '/bookings/nonesiste000/reschedule', body: { start: romeIso('2030-01-10', '10:00') },
  }, { status: 404 });
  await contract('bookings/reschedule-gia-annullata', {
    method: 'POST', path: `/bookings/${uid}/reschedule`, body: { start: romeIso('2030-01-10', '10:00'), notify: false },
  }, { status: 400 });

  // Reinvio: cancella la riga di audit 'confirmation' e ritenta l'invio (senza
  // RESEND_API_KEY l'errore resta registrato sulla riga, la route risponde 200).
  await contract('bookings/resend-confirmation', { method: 'POST', path: `/bookings/${newUid}/resend-confirmation` }, {
    status: 200,
    effects: () => sql`
      SELECT r.reminder_type, r.sent_to, r.error_message
      FROM calendar_booking_reminders r JOIN calendar_bookings b ON b.id = r.booking_id
      WHERE b.uid = ${newUid}
      ORDER BY r.reminder_type
    `,
  });
  await contract('bookings/resend-confirmation-inesistente', { method: 'POST', path: '/bookings/nonesiste000/resend-confirmation' }, { status: 404 });
});

// ─── Iscrizioni ICS ───────────────────────────────

test('subscriptions: creazione con sync immediato, cache ETag, errori remoti e SSRF, modifica ed eliminazione', async () => {
  const cal = await calendar('google', { blocks_availability: false });
  const remote = new RemoteIcsServer();
  const url = (name: string): string => `${REMOTE}/${fx.prefix}/${name}.ics`;
  const feed = icsCalendar([
    ['UID:remoto-1@feed.test', 'DTSTAMP:20300101T000000Z', 'DTSTART:20300108T090000Z', 'DTEND:20300108T100000Z', 'SUMMARY:Riunione remota'],
    ['UID:remoto-2@feed.test', 'DTSTAMP:20300101T000000Z', 'DTSTART;VALUE=DATE:20300110', 'DTEND;VALUE=DATE:20300111', 'SUMMARY:Giornata remota'],
  ]);
  remote
    .route(url('valido'), (req) => req.if_none_match === '"v1"'
      ? { status: 304 }
      : {
          status: 200,
          body: feed,
          headers: { 'content-type': 'text/calendar', etag: '"v1"', 'last-modified': 'Mon, 07 Jan 2030 06:00:00 GMT' },
        })
    .route(url('errore'), { status: 500, statusText: 'Internal Server Error', body: 'errore' })
    .route(url('html'), { status: 200, body: '<html><body>Accedi</body></html>', headers: { 'content-type': 'text/html' } })
    .route(url('redirect'), { status: 302, headers: { location: 'http://10.0.0.5/feed.ics' } })
    .install();

  try {
    // Effetti di un sync: richieste ricevute dal remoto, riga dell'iscrizione ed eventi importati.
    const syncEffects = async (subscriptionId: string): Promise<unknown> => ({
      richieste_remote: remote.takeRequests(),
      iscrizione: await subscriptionRow(subscriptionId),
      eventi_importati: await subscriptionEventRows(subscriptionId),
    });
    const create = (caseId: string, name: string, icsUrl: string): Promise<TestResponse> =>
      contract(caseId, {
        method: 'POST', path: '/subscriptions', body: { calendar_id: cal.id, name: fx.name(name), ics_url: icsUrl },
      }, { status: 200, effects: (res) => syncEffects(res.json.subscription.id) });

    // Bug noto (parseIcs, design §14): il feed valido con due VEVENT importa
    // zero eventi. La prima richiesta è senza If-None-Match; ETag e
    // Last-Modified vengono salvati per la successiva.
    const created = await create('subscriptions/create', 'Google lavoro', url('valido'));
    const subId = created.json.subscription.id as string;
    aliases.add(subId, 'sub:google');
    // Store Radicale: il pull verso l'indice (ics-split) importa i due eventi
    // (design §12, differenza ammessa 3; §14 "parseIcs rotto").
    assert.deepEqual(created.json.sync, { notModified: false, inserted: isRadicaleBackend() ? 2 : 0, removed: 0, error: null });

    const sync = (caseId: string, id: string, body: unknown, status = 200): Promise<TestResponse> =>
      contract(caseId, { method: 'POST', path: `/subscriptions/${id}/sync`, body }, {
        status,
        effects: status === 200 ? () => syncEffects(id) : undefined,
      });
    // Richiesta condizionale con ETag e Last-Modified salvati, il remoto
    // risponde 304. Bug noto (design §14, "trappola del 304"): fetchIcs
    // tratta ogni 3xx come redirect prima di guardare il 304, quindi il sync
    // fallisce con "Redirect 304 senza Location" e registra last_error invece
    // di risultare notModified. La cache ETag oggi non funziona mai.
    const conditional = await sync('subscriptions/sync-condizionale-304', subId, undefined);
    // Store Radicale: validatori propri del pull (design §6.6, §14 "trappola
    // del 304"): il 304 risulta notModified.
    assert.deepEqual(conditional.json.sync, isRadicaleBackend()
      ? { notModified: true, inserted: 0, removed: 0, error: null }
      : { notModified: false, inserted: 0, removed: 0, error: 'Redirect 304 senza Location' });
    // force: niente header condizionali, scarica di nuovo.
    await sync('subscriptions/sync-force', subId, { force: true });
    await sync('subscriptions/sync-inesistente', MISSING_UUID, {}, 404);

    // Errori remoti: l'iscrizione viene creata comunque, con last_error e sync.error.
    await create('subscriptions/create-errore-http', 'Feed in errore', url('errore'));
    await create('subscriptions/create-non-calendario', 'Pagina HTML', url('html'));
    await create('subscriptions/create-redirect-privato', 'Redirect interno', url('redirect'));
    await create('subscriptions/create-ip-privato', 'IP privato', 'http://127.0.0.1/feed.ics');
    await create('subscriptions/create-host-locale', 'Host locale', 'http://localhost/feed.ics');

    const invalid = (caseId: string, body: Record<string, unknown>, status: number): Promise<TestResponse> =>
      contract(caseId, { method: 'POST', path: '/subscriptions', body }, { status });
    await invalid('subscriptions/create-calendar-id-mancante', { name: fx.name('Senza calendario'), ics_url: url('valido') }, 400);
    await invalid('subscriptions/create-nome-mancante', { calendar_id: cal.id, name: ' ', ics_url: url('valido') }, 400);
    await invalid('subscriptions/create-url-non-http', { calendar_id: cal.id, name: fx.name('FTP'), ics_url: 'ftp://203.0.113.10/feed.ics' }, 400);
    await invalid('subscriptions/create-calendario-inesistente', { calendar_id: MISSING_UUID, name: fx.name('Fantasma'), ics_url: url('valido') }, 409);

    await contract('subscriptions/list', { method: 'GET', path: '/subscriptions' }, {
      status: 200,
      select: (json) => ({ subscriptions: json.subscriptions.filter((s: { calendar_id: string }) => s.calendar_id === cal.id) }),
    });

    const put = (caseId: string, id: string, body: unknown, status: number): Promise<TestResponse> =>
      contract(caseId, { method: 'PUT', path: `/subscriptions/${id}`, body }, {
        status,
        effects: status === 200 ? () => subscriptionRow(id) : undefined,
      });
    await put('subscriptions/update', subId, { name: fx.name('Google rinominato'), sync_enabled: false }, 200);
    // Cambio di URL: azzera ETag e Last-Modified.
    await put('subscriptions/update-url', subId, { ics_url: `${url('valido')}?v=2` }, 200);
    await put('subscriptions/update-vuoto', subId, {}, 200);
    await put('subscriptions/update-url-non-valido', subId, { ics_url: 'feed.ics' }, 400);
    await put('subscriptions/update-inesistente', MISSING_UUID, { name: fx.name('Fantasma') }, 404);

    await contract('subscriptions/delete', { method: 'DELETE', path: `/subscriptions/${subId}` }, {
      status: 200, effects: () => subscriptionRow(subId),
    });
    await contract('subscriptions/delete-inesistente', { method: 'DELETE', path: `/subscriptions/${MISSING_UUID}` }, { status: 404 });
  } finally {
    remote.restore();
  }
});

test('subscriptions: anti-wipe al sync con eventi già importati', async () => {
  const cal = await calendar('iscrizione');
  const remoteUrl = `${REMOTE}/${fx.prefix}/anti-wipe.ics`;
  const { subscription, events } = await fx.subscription({
    calendar: cal,
    name: 'Google personale',
    url: remoteUrl,
    events: [
      parsedEvent('remoto-a@feed.test', 'Riunione importata', '2030-01-08T09:00:00.000Z', '2030-01-08T10:00:00.000Z'),
      parsedEvent('remoto-b@feed.test', 'Giornata importata', '2030-01-10T00:00:00.000Z', '2030-01-11T00:00:00.000Z', true),
    ],
  });
  aliases.add(subscription.id, 'sub:personale');
  const [timed] = events;
  aliases.event('importato', timed);

  // Il remoto risponde con gli stessi due eventi in un VCALENDAR valido.
  const remote = new RemoteIcsServer().route(remoteUrl, {
    status: 200,
    headers: { etag: '"w1"' },
    body: icsCalendar([
      ['UID:remoto-a@feed.test', 'DTSTART:20300108T090000Z', 'DTEND:20300108T100000Z', 'SUMMARY:Riunione importata'],
      ['UID:remoto-b@feed.test', 'DTSTART;VALUE=DATE:20300110', 'DTEND;VALUE=DATE:20300111', 'SUMMARY:Giornata importata'],
    ]),
  }).install();

  try {
    const syncEffects = async (): Promise<Record<string, unknown>> => ({
      richieste_remote: remote.takeRequests(),
      iscrizione: await subscriptionRow(subscription.id),
      eventi_importati: await subscriptionEventRows(subscription.id),
    });
    // Bug noto (parseIcs, design §14) combinato con la protezione anti-wipe:
    // il feed valido viene letto come vuoto e, con due eventi già importati,
    // il sync si annulla con un errore. Gli eventi locali restano.
    const guarded = await contract('subscriptions/sync-anti-wipe', {
      method: 'POST', path: `/subscriptions/${subscription.id}/sync`,
    }, { status: 200, effects: syncEffects });
    if (isRadicaleBackend()) {
      // Store Radicale (design §12, differenza ammessa 3; §14 "parseIcs
      // rotto"): il pull legge il feed per intero, quindi niente anti-wipe;
      // i due eventi prendono i titoli del remoto.
      assert.deepEqual(guarded.json.sync, { notModified: false, inserted: 2, removed: 0, error: null });
    } else {
      assert.match(guarded.json.sync.error, /protezione anti-wipe/);
    }
    assert.equal((await subscriptionEventRows(subscription.id)).length, 2);
    // Con force il feed "vuoto" svuota davvero l'iscrizione. Con lo store
    // Radicale il feed non è vuoto: nessuna modifica.
    const forced = await contract('subscriptions/sync-force-svuota', {
      method: 'POST', path: `/subscriptions/${subscription.id}/sync`, body: { force: true },
    }, {
      status: 200,
      effects: async () => ({ ...await syncEffects(), eventi_del_calendario: await calendarEventRows(cal.id) }),
    });
    assert.deepEqual(forced.json.sync, isRadicaleBackend()
      ? { notModified: false, inserted: 0, removed: 0, error: null }
      : { notModified: false, inserted: 0, removed: 2, error: null });
  } finally {
    remote.restore();
  }
});

// ─── Copertura ───────────────────────────────

contractCoverageTest(store, TEST_FILE);
