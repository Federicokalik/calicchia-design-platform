/**
 * Stati del preventivo (CHECK della migrazione 182) e scadenza.
 *
 * Un preventivo è scaduto quando lo stato è 'expired' oppure quando la
 * validità è passata (giorno civile di Roma) e il job notturno non l'ha
 * ancora marcato: stessa regola di EXPIRED_SQL e del job quote-expiry
 * dell'API, che scade bozze, inviati e visti.
 */

import { romeToday } from './money';

export const QUOTE_STATUSES = ['draft', 'sent', 'viewed', 'signed', 'expired', 'rejected', 'cancelled'] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export type QuoteStatusVariant = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export const QUOTE_STATUS_META: Record<QuoteStatus, { label: string; variant: QuoteStatusVariant; color: string }> = {
  draft: { label: 'Bozza', variant: 'neutral', color: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400' },
  sent: { label: 'Inviato', variant: 'info', color: 'bg-blue-100 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400' },
  viewed: { label: 'Visto', variant: 'info', color: 'bg-cyan-100 text-cyan-600 dark:bg-cyan-900/30 dark:text-cyan-400' },
  signed: { label: 'Firmato', variant: 'success', color: 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400' },
  expired: { label: 'Scaduto', variant: 'warning', color: 'bg-amber-100 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400' },
  rejected: { label: 'Rifiutato', variant: 'danger', color: 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400' },
  cancelled: { label: 'Annullato', variant: 'neutral', color: 'bg-zinc-200 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-500' },
};

export interface QuoteStatusInput {
  status?: string | null;
  valid_until?: string | null;
  /** Dal dettaglio (GET /api/quotes-v2/:id): validità passata, giorno di Roma. */
  is_expired?: boolean | null;
}

/** Oggi a Roma, 'AAAA-MM-GG' (le validità sono date civili italiane). */
export const todayRome = romeToday;

/** 'AAAA-MM-GG' di oggi a Roma più `days` giorni. */
export function addDaysRome(days: number): string {
  const [y, m, d] = romeToday().split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** valid_until (data o timestamp ISO della colonna date) → 'AAAA-MM-GG'. */
export function validUntilDate(v: string | null | undefined): string | null {
  if (!v) return null;
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/** Stati in cui la validità conta: oltre la data il preventivo è scaduto. */
const LIVE: ReadonlyArray<string> = ['draft', 'sent', 'viewed'];

export function isQuoteExpired(q: QuoteStatusInput, today: string = todayRome()): boolean {
  if (q.status === 'expired') return true;
  if (!LIVE.includes(String(q.status))) return false;
  if (q.is_expired === true) return true;
  const until = validUntilDate(q.valid_until);
  return !!until && until < today;
}

/** Lo stato da mostrare: 'expired' anche se il job notturno non è ancora passato. */
export function effectiveQuoteStatus(q: QuoteStatusInput, today: string = todayRome()): QuoteStatus {
  if (isQuoteExpired(q, today)) return 'expired';
  return (QUOTE_STATUSES as readonly string[]).includes(String(q.status)) ? (q.status as QuoteStatus) : 'draft';
}

export function quoteStatusLabel(q: QuoteStatusInput): string {
  return QUOTE_STATUS_META[effectiveQuoteStatus(q)].label;
}

/** Si può inviare (o reinviare): non firmato, annullato, rifiutato o scaduto. */
export function canSendQuote(q: QuoteStatusInput): boolean {
  return LIVE.includes(String(q.status)) && !isQuoteExpired(q);
}

/** Si può annullare: tutto tranne firmati e già annullati. */
export function canCancelQuote(q: QuoteStatusInput): boolean {
  return q.status !== 'signed' && q.status !== 'cancelled';
}
