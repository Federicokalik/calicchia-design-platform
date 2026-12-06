/**
 * Formati unici dell'admin (piano §9.5, F8): valute, date, numeri e plurali.
 * Tutto in italiano (it-IT) e, per le date, nel fuso di Roma: una pagina non
 * scrive più `toFixed(2)`, `toLocaleDateString` o "€" a mano.
 *
 * Funzioni pure (niente React, niente dizionario), chiamabili da componenti,
 * reducer e moduli `lib/*` senza tirarsi dietro altre dipendenze.
 */

const LOCALE = 'it-IT';
export const TIME_ZONE = 'Europe/Rome';

// ─── Numeri e valute ───────────────────────────────

// useGrouping 'always': in italiano il CLDR raggruppa solo da 5 cifre ("2379,00 €"),
// qui si vuole "2.379,00 €" come nei documenti. L'opzione è ES2023: il lib di
// TypeScript (ES2020) la tipizza ancora come booleano.
const ALWAYS_GROUP = 'always' as unknown as boolean;

const currencyFormatters = new Map<string, Intl.NumberFormat>();

function currencyFormatter(currency: string, decimals: number): Intl.NumberFormat {
  const key = `${currency}|${decimals}`;
  const cached = currencyFormatters.get(key);
  if (cached) return cached;
  let f: Intl.NumberFormat;
  try {
    f = new Intl.NumberFormat(LOCALE, {
      style: 'currency',
      currency,
      useGrouping: ALWAYS_GROUP,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  } catch {
    // Codice valuta non valido arrivato dal database: si mostra in euro.
    return currencyFormatter('EUR', decimals);
  }
  currencyFormatters.set(key, f);
  return f;
}

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export interface MoneyOptions {
  /**
   * Cifre decimali: 2 (predefinito), 0 per gli importi tondi (budget, totali),
   * di più solo per i costi unitari minuscoli (es. una chiamata all'AI).
   */
  decimals?: number;
  /** Codice ISO della valuta, EUR se assente. */
  currency?: string | null;
}

/**
 * Importo in euro (non centesimi) → "1.234,56 €". Accetta anche le stringhe
 * dei NUMERIC di Postgres ("1234.50"). Vuoto o non numerico → "—".
 */
export function formatEuro(value: number | string | null | undefined, options: MoneyOptions = {}): string {
  const n = toNumber(value);
  if (n === null) return '—';
  return currencyFormatter((options.currency || 'EUR').toUpperCase(), options.decimals ?? 2).format(n);
}

/** Centesimi interi → "1.234,56 €" (null vale 0: i totali del registro). */
export function formatCents(cents: number | null | undefined, options: MoneyOptions = {}): string {
  return formatEuro(Math.round(Number(cents ?? 0)) / 100, options);
}

/**
 * Euro in forma breve per gli assi dei grafici: "0 €", "360 €", "1,2k €".
 * (Prima una regex toglieva il primo "0" e "0,36 €k" diventava ",36 €k".)
 */
export function formatEuroCompact(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) < 1000) return `${Math.round(value)} €`;
  return `${(value / 1000).toLocaleString(LOCALE, { maximumFractionDigits: 1 })}k €`;
}

/** Numero con le migliaia sempre separate: 12345.6 → "12.345,6", 1234 → "1.234". */
export function formatNumber(value: number | string | null | undefined, options?: Intl.NumberFormatOptions): string {
  const n = toNumber(value);
  if (n === null) return '—';
  return n.toLocaleString(LOCALE, { useGrouping: ALWAYS_GROUP, ...options });
}

/** Percentuale da un numero già in percento: 26.07 → "26,07%". */
export function formatPercent(value: number | null | undefined, maximumFractionDigits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toLocaleString(LOCALE, { maximumFractionDigits })}%`;
}

// ─── Plurali ───────────────────────────────

const pluralRules = new Intl.PluralRules('it');

/** Solo la parola: pluralWord(1, 'progetto', 'progetti') → "progetto". */
export function pluralWord(n: number, one: string, many: string): string {
  return pluralRules.select(n) === 'one' ? one : many;
}

/** Numero e parola concordati: "1 progetto", "3 progetti", "1.200 progetti". */
export function plural(n: number, one: string, many: string): string {
  return `${formatNumber(n)} ${pluralWord(n, one, many)}`;
}

// ─── Date ───────────────────────────────

export type DateValue = string | number | Date | null | undefined;

/** Stili delle date: uno per uso, così le pagine non inventano formati. */
export type DateStyle = 'medium' | 'long' | 'short' | 'dayMonth' | 'monthYear' | 'weekday';

const DATE_STYLES: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  /** "3 dic 2026": il formato di tabelle e schede. */
  medium: { day: 'numeric', month: 'short', year: 'numeric' },
  /** "3 dicembre 2026": testi e documenti. */
  long: { day: 'numeric', month: 'long', year: 'numeric' },
  /** "03/12/2026": colonne strette. */
  short: { day: '2-digit', month: '2-digit', year: 'numeric' },
  /** "3 dic": elenchi dell'anno in corso. */
  dayMonth: { day: 'numeric', month: 'short' },
  /** "dicembre 2026". */
  monthYear: { month: 'long', year: 'numeric' },
  /** "gio 3 dic 2026". */
  weekday: { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' },
};

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Valore → Date. Un giorno "AAAA-MM-GG" (colonne date) diventa il mezzogiorno
 * UTC di quel giorno: a Roma è sempre lo stesso giorno, nessuno slittamento.
 */
export function toDate(value: DateValue): Date | null {
  if (value === null || value === undefined || value === '') return null;
  let d: Date;
  if (value instanceof Date) d = value;
  else if (typeof value === 'string' && DAY_ONLY.test(value)) d = new Date(`${value}T12:00:00Z`);
  else d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Data nel fuso di Roma: "3 dic 2026" (o uno stile). Vuoto o non valido → "—". */
export function formatDate(value: DateValue, style?: DateStyle | Intl.DateTimeFormatOptions): string {
  const d = toDate(value);
  if (!d) return '—';
  const options = !style ? DATE_STYLES.medium : typeof style === 'string' ? DATE_STYLES[style] : style;
  return d.toLocaleDateString(LOCALE, { timeZone: TIME_ZONE, ...options });
}

/** Data e ora nel fuso di Roma: "3 dic 2026, 14:05". */
export function formatDateTime(value: DateValue, options?: Intl.DateTimeFormatOptions): string {
  const d = toDate(value);
  if (!d) return '—';
  return d.toLocaleString(LOCALE, {
    timeZone: TIME_ZONE,
    ...(options ?? { ...DATE_STYLES.medium, hour: '2-digit', minute: '2-digit' }),
  });
}

/** Solo l'ora nel fuso di Roma: "14:05". */
export function formatTime(value: DateValue): string {
  const d = toDate(value);
  if (!d) return '—';
  return d.toLocaleTimeString(LOCALE, { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' });
}

function relativeUnit(diffMs: number): { value: number; unit: Intl.RelativeTimeFormatUnit } {
  const sign = diffMs < 0 ? -1 : 1;
  const seconds = Math.floor(Math.abs(diffMs) / 1000);
  if (seconds < 60) return { value: 0, unit: 'second' };
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return { value: sign * minutes, unit: 'minute' };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { value: sign * hours, unit: 'hour' };
  const days = Math.floor(hours / 24);
  if (days < 30) return { value: sign * days, unit: 'day' };
  const months = Math.floor(days / 30);
  if (months < 12) return { value: sign * months, unit: 'month' };
  return { value: sign * Math.floor(months / 12), unit: 'year' };
}

/**
 * Tempo relativo: "ora", "5 minuti fa", "ieri", "tra 3 giorni"
 * (compact: "5 min fa"). Vuoto o non valido → "—".
 */
export function formatRelative(value: DateValue, options: { compact?: boolean; now?: number } = {}): string {
  const d = toDate(value);
  if (!d) return '—';
  const { value: amount, unit } = relativeUnit(d.getTime() - (options.now ?? Date.now()));
  if (amount === 0) return 'ora';
  return new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto', style: options.compact ? 'narrow' : 'long' }).format(amount, unit);
}

// ─── Persone e contatti ───────────────────────────────

/**
 * Format a phone number stored in E.164-without-plus form (the shape used by
 * `whatsapp_conversations.phone`, e.g. "393517773467") into a human-readable
 * "+39 351 777 3467" string.
 *
 * Italian numbers (39 country code, 12 digits total) are grouped XXX XXX XXXX
 * which matches how Italian mobile numbers are read aloud. Other countries
 * fall back to a generic "+CC XXX XXX XXXX" grouping by three. Strings that
 * are not numeric are returned unchanged so we don't mangle anything weird
 * that ends up in the DB.
 */
export function formatPhoneE164(raw: string | null | undefined): string {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  if (!digits) return String(raw);

  // Italian mobile: +39 + 10 digits → +39 XXX XXX XXXX
  if (digits.length === 12 && digits.startsWith('39')) {
    return `+39 ${digits.slice(2, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`;
  }

  // Italian variable-length (landline, older mobile shapes) — group remainder by 3
  if (digits.startsWith('39') && digits.length >= 10 && digits.length <= 13) {
    const rest = digits.slice(2);
    const groups = rest.match(/.{1,3}/g) ?? [rest];
    return `+39 ${groups.join(' ')}`;
  }

  // Generic international fallback: assume 2-digit country code, group rest by 3
  const cc = digits.slice(0, 2);
  const rest = digits.slice(2);
  const groups = rest.match(/.{1,3}/g) ?? [rest];
  return `+${cc} ${groups.join(' ')}`;
}

/**
 * Initials extracted from a person/contact display name. Used by chat avatars.
 * Falls back to "?" for empty input so the avatar circle is never blank.
 */
export function initialsOf(name: string | null | undefined): string {
  if (!name) return '?';
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Deterministic color for an avatar background derived from an arbitrary key
 * (phone number, chat id, name). The output is an HSL string with fixed
 * saturation/lightness so it always reads well against white text.
 */
export function avatarColorFor(key: string | null | undefined): string {
  const seed = String(key ?? '');
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) % 360;
  }
  return `hsl(${h}, 55%, 50%)`;
}
