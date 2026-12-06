import { messages } from '@/lib/i18n-dictionary';

/**
 * Testi e formati dell'admin, solo in italiano (fase 8: niente più inglese,
 * né lingua scelta dall'utente né traduttore del DOM). `t()` legge il
 * dizionario italiano; le chiavi mancanti restano visibili com'erano.
 *
 * I formatter restano qui con la stessa firma: li unificherà il modulo unico
 * dei formati (valute, date, plurali), senza toccare i chiamanti due volte.
 */

type Params = Record<string, string | number>;

const INTL_LOCALE = 'it-IT';

interface I18nValue {
  /**
   * @deprecated L'admin è solo in italiano: vale sempre 'it'. Resta per il
   * calendario v1 (pages/calendario.tsx), che lo passa a FullCalendar.
   */
  locale: string;
  /** @deprecated Sempre 'it-IT': usare i formatter. */
  intlLocale: string;
  t: (key: string, params?: Params) => string;
  formatDate: (value: string | number | Date, options?: Intl.DateTimeFormatOptions) => string;
  formatDateTime: (value: string | number | Date, options?: Intl.DateTimeFormatOptions) => string;
  formatRelativeTime: (value: string | number | Date, options?: { compact?: boolean }) => string;
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
  formatCurrency: (value: number, currency?: string) => string;
  formatLeadSource: (source: string) => string;
  formatStatus: (scope: string, status: string) => string;
}

function interpolate(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? `{${key}}`));
}

function toDate(value: string | number | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

function relativeUnit(diffMs: number) {
  const absSeconds = Math.max(0, Math.floor(Math.abs(diffMs) / 1000));
  if (absSeconds < 60) return { value: 0, unit: 'second' as Intl.RelativeTimeFormatUnit };
  const minutes = Math.floor(absSeconds / 60);
  if (minutes < 60) return { value: -minutes, unit: 'minute' as Intl.RelativeTimeFormatUnit };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { value: -hours, unit: 'hour' as Intl.RelativeTimeFormatUnit };
  const days = Math.floor(hours / 24);
  if (days < 30) return { value: -days, unit: 'day' as Intl.RelativeTimeFormatUnit };
  const months = Math.floor(days / 30);
  if (months < 12) return { value: -months, unit: 'month' as Intl.RelativeTimeFormatUnit };
  return { value: -Math.floor(months / 12), unit: 'year' as Intl.RelativeTimeFormatUnit };
}

/** Testo del dizionario italiano, con i parametri `{nome}` sostituiti. */
export function t(key: string, params?: Params): string {
  return interpolate(messages[key] || key, params);
}

const value: I18nValue = {
  locale: 'it',
  intlLocale: INTL_LOCALE,
  t,
  formatDate: (raw, options) => new Date(raw).toLocaleDateString(INTL_LOCALE, options),
  formatDateTime: (raw, options) => toDate(raw).toLocaleString(INTL_LOCALE, options),
  formatRelativeTime: (raw, options) => {
    const { value: amount, unit } = relativeUnit(toDate(raw).getTime() - Date.now());
    if (amount === 0) return messages['time.now'];
    return new Intl.RelativeTimeFormat(INTL_LOCALE, {
      numeric: 'auto',
      style: options?.compact ? 'narrow' : 'long',
    }).format(amount, unit);
  },
  formatNumber: (raw, options) => raw.toLocaleString(INTL_LOCALE, options),
  formatCurrency: (raw, currency = 'EUR') => raw.toLocaleString(INTL_LOCALE, { style: 'currency', currency }),
  formatLeadSource: (source) => messages[`lead.source.${source}`] || source,
  formatStatus: (scope, status) => messages[`${scope}.status.${status}`] || status,
};

/** Hook storico: restituisce sempre lo stesso oggetto (niente stato né contesto). */
export function useI18n(): I18nValue {
  return value;
}
