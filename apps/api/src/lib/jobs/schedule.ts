/**
 * Pianificazione dei job in background, sempre nel fuso Europe/Rome.
 *
 * Prima `runAtHour` usava l'ora locale del container, che in produzione è UTC
 * (nessun TZ impostato): il "9:00 italiana" del dunning partiva alle 10 o alle
 * 11. Qui gli orari giornalieri e settimanali sono ore di Roma, con i cambi
 * d'ora gestiti da date-fns-tz:
 *  - ora legale (ultima domenica di marzo): le 02:00 non esistono e lo slot
 *    cade alle 01:00 CET (un'ora prima, una volta sola);
 *  - ora solare (ultima domenica di ottobre): le 02:00 esistono due volte e lo
 *    slot è la seconda (CET); il successivo si calcola dallo slot appena
 *    eseguito, quindi non si ripete.
 *
 * Il recupero all'avvio (decideCatchUp) è puro: la storia dei run dallo slot
 * la fornisce chi chiama (job_runs in produzione, uno stub nei test).
 */

import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';

export const JOB_TIMEZONE = 'Europe/Rome';

/**
 * Quando gira un job:
 *  - interval: ogni `everyMs` dalla fine del run precedente (primo run 30 s dopo l'avvio);
 *  - daily: ogni giorno a hour:minute di Roma;
 *  - weekly: ogni settimana nel giorno ISO `weekday` (1 lunedì … 7 domenica) a hour:minute di Roma;
 *  - event: non pianificato, gira su evento (es. workflow avviati da eventi e webhook).
 */
export interface IntervalSchedule { kind: 'interval'; everyMs: number }
export interface DailySchedule { kind: 'daily'; hour: number; minute: number }
export interface WeeklySchedule { kind: 'weekly'; weekday: number; hour: number; minute: number }
export interface EventSchedule { kind: 'event' }

export type JobSchedule = IntervalSchedule | DailySchedule | WeeklySchedule | EventSchedule;

/** Pianificazioni a orario fisso (quelle con slot e recupero all'avvio). */
export type CalendarSchedule = DailySchedule | WeeklySchedule;

function assertHourMinute(hour: number, minute: number): void {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new RangeError(`Ora non valida: ${hour}`);
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) throw new RangeError(`Minuto non valido: ${minute}`);
}

export function every(ms: number): IntervalSchedule {
  if (!Number.isFinite(ms) || ms < 1_000) throw new RangeError(`Intervallo non valido: ${ms}`);
  return { kind: 'interval', everyMs: ms };
}

export function dailyAt(hour: number, minute = 0): DailySchedule {
  assertHourMinute(hour, minute);
  return { kind: 'daily', hour, minute };
}

/** `weekday` ISO: 1 lunedì … 7 domenica. */
export function weeklyAt(weekday: number, hour: number, minute = 0): WeeklySchedule {
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw new RangeError(`Giorno non valido: ${weekday}`);
  assertHourMinute(hour, minute);
  return { kind: 'weekly', weekday, hour, minute };
}

export function onEvent(): EventSchedule {
  return { kind: 'event' };
}

export function isCalendarSchedule(schedule: JobSchedule): schedule is CalendarSchedule {
  return schedule.kind === 'daily' || schedule.kind === 'weekly';
}

// ─── Date di Roma ───────────────────────────────

const pad = (n: number): string => String(n).padStart(2, '0');

/** Data di Roma (YYYY-MM-DD) dell'istante. */
export function romeDate(at: Date): string {
  return formatInTimeZone(at, JOB_TIMEZONE, 'yyyy-MM-dd');
}

/** Istante delle hour:minute di Roma nella data indicata. */
export function romeInstant(date: string, hour: number, minute = 0): Date {
  return fromZonedTime(`${date}T${pad(hour)}:${pad(minute)}:00`, JOB_TIMEZONE);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Giorno ISO (1 lunedì … 7 domenica) di una data di calendario. */
function isoWeekday(date: string): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** Slot della pianificazione nella data di Roma, o null se quel giorno non ne ha. */
function slotOn(schedule: CalendarSchedule, date: string): Date | null {
  if (schedule.kind === 'weekly' && isoWeekday(date) !== schedule.weekday) return null;
  return romeInstant(date, schedule.hour, schedule.minute);
}

/** Primo slot strettamente successivo a `after`. */
export function nextSlotAfter(schedule: CalendarSchedule, after: Date): Date {
  const start = romeDate(after);
  for (let i = 0; i <= 8; i++) {
    const slot = slotOn(schedule, addDays(start, i));
    if (slot && slot.getTime() > after.getTime()) return slot;
  }
  throw new Error('Nessuno slot nei prossimi 8 giorni');
}

/** Ultimo slot non successivo a `at` (quello che il job avrebbe dovuto eseguire per ultimo). */
export function previousSlot(schedule: CalendarSchedule, at: Date): Date {
  const start = romeDate(at);
  for (let i = 0; i <= 8; i++) {
    const slot = slotOn(schedule, addDays(start, -i));
    if (slot && slot.getTime() <= at.getTime()) return slot;
  }
  throw new Error('Nessuno slot negli ultimi 8 giorni');
}

// ─── Descrizione ───────────────────────────────

const WEEKDAYS = ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'];

function describeInterval(ms: number): string {
  const units: Array<[number, string, string]> = [
    [24 * 3_600_000, 'giorno', 'giorni'],
    [3_600_000, 'ora', 'ore'],
    [60_000, 'minuto', 'minuti'],
    [1_000, 'secondo', 'secondi'],
  ];
  for (const [size, one, many] of units) {
    if (ms >= size && ms % size === 0) {
      const n = ms / size;
      return n === 1 ? `Ogni ${one}` : `Ogni ${n} ${many}`;
    }
  }
  return `Ogni ${Math.round(ms / 1_000)} secondi`;
}

/** Descrizione in italiano per il pannello Sistema. */
export function describeSchedule(schedule: JobSchedule): string {
  switch (schedule.kind) {
    case 'interval':
      return describeInterval(schedule.everyMs);
    case 'daily':
      return `Ogni giorno alle ${pad(schedule.hour)}:${pad(schedule.minute)}`;
    case 'weekly':
      return `Ogni ${WEEKDAYS[schedule.weekday - 1]} alle ${pad(schedule.hour)}:${pad(schedule.minute)}`;
    case 'event':
      return 'Su evento';
  }
}

// ─── Recupero all'avvio ───────────────────────────────

/**
 * Se e come recuperare all'avvio lo slot di oggi perso per un riavvio:
 *  - if-no-success: lo rifà se dallo slot non c'è un run riuscito (job idempotenti);
 *  - if-not-run: lo rifà solo se dallo slot non è partito nessun run, nemmeno
 *    fallito o interrotto (job che inviano email o messaggi: un run fallito a
 *    metà può aver già inviato qualcosa), e solo se il registro ha run del job
 *    prima dello slot (al primo deploy non si sa se lo scheduler di prima l'ha
 *    già eseguito);
 *  - never: mai, lo slot di domani basta o un run fuori orario non serve.
 * `withinHours` limita il recupero alle ore dopo lo slot (es. niente
 * riepilogo del mattino alle 23). `note` documenta la scelta (pannello Sistema).
 */
export type CatchUpPolicy =
  | { mode: 'if-no-success' | 'if-not-run'; withinHours?: number; note: string }
  | { mode: 'never'; note: string };

/** Run del job letti dal registro (job_runs), rispetto all'inizio dello slot. */
export interface SlotHistory {
  /** Almeno un run partito dallo slot in poi (anche fallito o interrotto). */
  ran: boolean;
  /** Almeno un run riuscito dallo slot in poi. */
  succeeded: boolean;
  /**
   * Il registro ha run del job prima dello slot: era già attivo, quindi
   * "nessun run dallo slot" è un'informazione affidabile. Al primo deploy del
   * registro è false: lo scheduler di prima potrebbe aver già girato.
   */
  recordedBefore: boolean;
}

export type CatchUpReason =
  | 'not-calendar'
  | 'no-policy'
  | 'policy-never'
  | 'slot-not-today'
  | 'too-late'
  | 'already-succeeded'
  | 'already-ran'
  | 'no-history'
  | 'missed';

export interface CatchUpDecision {
  run: boolean;
  reason: CatchUpReason;
  /** Slot considerato (null se la pianificazione non ne ha o la policy esclude il recupero). */
  slot: Date | null;
}

/** Margine per i run partiti un attimo prima dello slot (timer, orologio). */
export const SLOT_MARGIN_MS = 60_000;

/**
 * Decide il recupero di un job all'avvio. Per i giornalieri vale solo lo slot
 * di oggi (data di Roma): riavviando prima dell'ora del job, ci pensa la
 * pianificazione normale. Per i settimanali vale l'ultimo slot.
 */
export async function decideCatchUp(args: {
  schedule: JobSchedule;
  policy: CatchUpPolicy | undefined;
  now: Date;
  history: (since: Date) => Promise<SlotHistory>;
}): Promise<CatchUpDecision> {
  const { schedule, policy, now } = args;
  if (!isCalendarSchedule(schedule)) return { run: false, reason: 'not-calendar', slot: null };
  if (!policy) return { run: false, reason: 'no-policy', slot: null };
  if (policy.mode === 'never') return { run: false, reason: 'policy-never', slot: null };

  const slot = previousSlot(schedule, now);
  if (schedule.kind === 'daily' && romeDate(slot) !== romeDate(now)) {
    return { run: false, reason: 'slot-not-today', slot };
  }
  if (policy.withinHours !== undefined && now.getTime() - slot.getTime() > policy.withinHours * 3_600_000) {
    return { run: false, reason: 'too-late', slot };
  }

  const history = await args.history(new Date(slot.getTime() - SLOT_MARGIN_MS));
  if (policy.mode === 'if-no-success' && history.succeeded) return { run: false, reason: 'already-succeeded', slot };
  if (policy.mode === 'if-not-run' && history.ran) return { run: false, reason: 'already-ran', slot };
  if (policy.mode === 'if-not-run' && !history.recordedBefore) return { run: false, reason: 'no-history', slot };
  return { run: true, reason: 'missed', slot };
}
