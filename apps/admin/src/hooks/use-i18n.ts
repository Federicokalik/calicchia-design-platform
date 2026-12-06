import { messages } from '@/lib/i18n-dictionary';
import { formatDate, formatDateTime, formatEuro, formatNumber, formatRelative } from '@/lib/format';
import { STATUS, statusLabel, type StatusDomain } from '@/lib/status';

/**
 * Testi e formati dell'admin, solo in italiano (fase 8: niente più inglese,
 * né lingua scelta dall'utente né traduttore del DOM). `t()` legge il
 * dizionario italiano; le chiavi mancanti restano visibili com'erano.
 *
 * I formatter restano qui con la stessa firma ma delegano al modulo unico
 * dei formati (lib/format.ts) e alla mappa unica degli stati (lib/status.ts).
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
  /** Etichetta di uno stato: `scope` è un dominio di lib/status.ts. */
  formatStatus: (scope: string, status: string) => string;
}

function interpolate(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? `{${key}}`));
}

/** Testo del dizionario italiano, con i parametri `{nome}` sostituiti. */
export function t(key: string, params?: Params): string {
  return interpolate(messages[key] || key, params);
}

const value: I18nValue = {
  locale: 'it',
  intlLocale: INTL_LOCALE,
  t,
  formatDate: (raw, options) => formatDate(raw, options),
  formatDateTime: (raw, options) => formatDateTime(raw, options),
  formatRelativeTime: (raw, options) => formatRelative(raw, options),
  formatNumber: (raw, options) => formatNumber(raw, options),
  formatCurrency: (raw, currency = 'EUR') => formatEuro(raw, { currency }),
  formatLeadSource: (source) => messages[`lead.source.${source}`] || source,
  formatStatus: (scope, status) =>
    scope in STATUS ? statusLabel(scope as StatusDomain, status) : messages[`${scope}.status.${status}`] || 'Sconosciuto',
};

/** Hook storico: restituisce sempre lo stesso oggetto (niente stato né contesto). */
export function useI18n(): I18nValue {
  return value;
}
