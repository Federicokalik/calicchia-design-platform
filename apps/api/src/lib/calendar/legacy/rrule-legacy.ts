/**
 * PgLegacyStore, ricorrenze: wrapper sulla libreria `rrule` usato
 * dall'espansione legacy di calendar_events.
 *
 * Codice spostato da lib/calendar/rrule.ts nella fase F2 del passaggio a
 * Radicale SENZA modifiche di comportamento (cambia solo il percorso del
 * logger). ../rrule.ts lo riesporta per gli script che lo importano
 * (fix-dst-exceptions.ts). RadicaleStore espande con @calicchia/calendar-core,
 * mai con questo modulo. Si elimina in F7.
 *
 * Contenuto originale:
 *
 * Esponiamo solo le frequenze base (DAILY/WEEKLY/MONTHLY/YEARLY) + COUNT/UNTIL
 * + EXDATE, sufficienti per uso quotidiano (standup, weekly meeting, mensili).
 *
 * Per RRULE complessi (BYSETPOS, BYWEEKNO, ecc.) la libreria li gestisce ma
 * l'UI admin non li espone — l'utente avanzato può inserire la stringa raw.
 */

// rrule è CommonJS — Node 24 ESM non vede i named exports, serve default import + destructure
import rrulePkg from 'rrule';
import { fromZonedTime, toZonedTime } from 'date-fns-tz';
import { logger } from '../../logger';

const log = logger.child({ scope: 'rrule' });

const { rrulestr } = rrulePkg as unknown as { rrulestr: (input: string) => { between: (a: Date, b: Date, inc: boolean) => Date[]; toString: () => string } };

/** Espande un master ricorrente in una lista di ISO timestamps di occorrenze. */
export function expandRRule(opts: {
  /** RRULE string senza prefisso 'RRULE:' (es. 'FREQ=DAILY;COUNT=5') */
  rrule: string;
  /** Start ISO UTC del master event */
  masterStartIso: string;
  /** Range di espansione (UTC) — limita output per performance */
  fromIso: string;
  toIso: string;
  /** Date escluse (ISO UTC) */
  exdates?: string[];
  /** Cap massimo di occorrenze per evitare loop infiniti */
  limit?: number;
  /** Fuso in cui la serie si ripete (ora e giorno "da muro"). Default Europe/Rome. */
  timezone?: string;
}): string[] {
  const limit = opts.limit ?? 500;
  const tz = opts.timezone || 'Europe/Rome';
  const masterStart = new Date(opts.masterStartIso);
  const from = new Date(opts.fromIso);
  const to = new Date(opts.toIso);

  if (isNaN(masterStart.getTime()) || isNaN(from.getTime()) || isNaN(to.getTime())) {
    return [];
  }

  // Espansione in ora "flottante" (wall-clock del fuso rappresentato come UTC):
  // con DTSTART in UTC la libreria ripeteva l'ora UTC, quindi dopo il cambio
  // d'ora la serie slittava di un'ora, BYDAY cadeva sul giorno UTC (eventi
  // serali/notturni e all-day nel giorno sbagliato). Le occorrenze vengono
  // poi riconvertite nell'istante reale del fuso.
  const floating = !opts.rrule.startsWith('DTSTART:');

  let rule;
  try {
    // rrulestr accetta sia 'RRULE:FREQ=...' che 'FREQ=...' (con DTSTART opzionale)
    const fullStr = floating
      ? `DTSTART:${formatUtcCompact(toFloating(masterStart, tz))}\nRRULE:${floatUntil(opts.rrule.replace(/^RRULE:/, ''), tz)}`
      : opts.rrule;
    rule = rrulestr(fullStr);
  } catch (err) {
    log.error({ err, input: opts.rrule }, 'Parse error');
    return [];
  }

  // between() ritorna le occorrenze nel range
  const occurrences = floating
    ? rule.between(toFloating(from, tz), toFloating(to, tz), true).map((d) => fromFloating(d, tz))
    : rule.between(from, to, true);

  // Filtra exdates
  const exdateSet = new Set((opts.exdates || []).map((d) => normalizeIso(d)));
  const filtered = occurrences
    .map((d) => d.toISOString())
    .filter((iso) => !exdateSet.has(normalizeIso(iso)))
    .slice(0, limit);

  return filtered;
}

/**
 * Inizi delle occorrenze di un master che si SOVRAPPONGONO a [from, to):
 * comprese quelle iniziate prima di `from` e non ancora finite (in corso).
 *
 * expandRRule da solo parte da `from` (rule.between) e perde l'occorrenza in
 * corso: con from = adesso, un meeting ricorrente 09:00–10:00 alle 09:30 non
 * compariva né nel busy legacy (slot liberi sopra un impegno in corso) né
 * nell'anteprima del rollback, mentre l'indice Radicale (span && [from, to))
 * lo conta. Qui si espande da `from − durata` e si tiene ciò che finisce dopo
 * `from` (o, a durata nulla, inizia in `from`), con fine finestra esclusiva
 * come singoli e override. Il tetto `limit` vale dopo il filtro.
 */
export function expandRRuleOverlapping(opts: {
  rrule: string;
  masterStartIso: string;
  /** Durata del master in ms (end − start); negativa o non finita vale 0. */
  durationMs: number;
  fromIso: string;
  toIso: string;
  exdates?: string[];
  limit?: number;
  timezone?: string;
}): string[] {
  const limit = opts.limit ?? 500;
  const fromMs = new Date(opts.fromIso).getTime();
  const toMs = new Date(opts.toIso).getTime();
  if (isNaN(fromMs) || isNaN(toMs)) return [];
  const duration = Number.isFinite(opts.durationMs) && opts.durationMs > 0 ? opts.durationMs : 0;
  const starts = expandRRule({
    rrule: opts.rrule,
    masterStartIso: opts.masterStartIso,
    fromIso: new Date(fromMs - duration).toISOString(),
    toIso: opts.toIso,
    exdates: opts.exdates,
    limit: Number.MAX_SAFE_INTEGER,
    timezone: opts.timezone,
  });
  const out: string[] = [];
  for (const iso of starts) {
    const s = new Date(iso).getTime();
    if (!(s < toMs)) continue;
    if (s >= fromMs || s + duration > fromMs) out.push(iso);
    if (out.length >= limit) break;
  }
  return out;
}

/** Normalizza un ISO timestamp a una forma comparabile (rimuove ms e timezone shift) */
function normalizeIso(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Istante reale → wall-clock nel fuso, rappresentato come Date UTC ("flottante"). */
function toFloating(date: Date, tz: string): Date {
  const z = toZonedTime(date, tz);
  return new Date(Date.UTC(z.getFullYear(), z.getMonth(), z.getDate(), z.getHours(), z.getMinutes(), z.getSeconds()));
}

/** Data flottante → istante reale (l'ora "da muro" interpretata nel fuso). */
function fromFloating(date: Date, tz: string): Date {
  return fromZonedTime(date.toISOString().slice(0, 19), tz);
}

/** UNTIL salvato come istante UTC (…Z) → stesso istante in ora flottante. */
function floatUntil(rrule: string, tz: string): string {
  return rrule.replace(/UNTIL=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/, (_m, y, mo, d, h, mi, se) =>
    `UNTIL=${formatUtcCompact(toFloating(new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +se)), tz))}`);
}

/** Formato compatto RFC 5545 senza puntuazione: 20260426T090000Z */
function formatUtcCompact(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/**
 * Valida una RRULE string. Ritorna stringa pulita se valida, altrimenti null.
 * Usata in input validation prima di salvare in DB.
 */
export function validateRRule(rrule: string, masterStartIso: string): string | null {
  try {
    const masterStart = new Date(masterStartIso);
    if (isNaN(masterStart.getTime())) return null;
    const fullStr = rrule.startsWith('DTSTART:') || rrule.startsWith('RRULE:')
      ? rrule
      : `DTSTART:${formatUtcCompact(masterStart)}\nRRULE:${rrule}`;
    const rule = rrulestr(fullStr);
    // Estrai solo la parte RRULE per storage uniforme
    const ruleStr = rule.toString();
    const match = ruleStr.match(/RRULE:(.+)/);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

/**
 * Helper per costruire RRULE da componenti UI (admin form).
 * Esempio: { freq: 'WEEKLY', byDay: ['MO','WE','FR'], until: '2026-12-31' }
 */
export function buildRRule(opts: {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval?: number;
  byDay?: ('MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU')[];
  count?: number;
  until?: string; // ISO date
}): string {
  const parts: string[] = [`FREQ=${opts.freq}`];
  if (opts.interval && opts.interval > 1) parts.push(`INTERVAL=${opts.interval}`);
  if (opts.byDay && opts.byDay.length) parts.push(`BYDAY=${opts.byDay.join(',')}`);
  if (opts.count && opts.count > 0) parts.push(`COUNT=${opts.count}`);
  if (opts.until) {
    const d = new Date(opts.until);
    if (!isNaN(d.getTime())) parts.push(`UNTIL=${formatUtcCompact(d)}`);
  }
  return parts.join(';');
}
