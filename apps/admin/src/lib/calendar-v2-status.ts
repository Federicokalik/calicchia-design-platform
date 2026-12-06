/**
 * Stato del calendario v2 dalle capacità (fase 8: niente editor v1 di ripiego)
 * e testi dei motivi delle capacità ridotte. Li usano CalendarV2Notice
 * (components/calendar/v2-status.tsx) e le pagine del calendario.
 */

import type { CalV2Capabilities, CalV2CapabilityReason } from '@calicchia/shared';

/** Motivi delle capacità ridotte, in una frase. */
export const CAPABILITY_REASON_TEXT: Record<CalV2CapabilityReason, string> = {
  STORE_POSTGRES: 'il calendario usa ancora l\'archivio interno (modalità postgres)',
  WRITES_SUSPENDED: 'è in corso un cambio di modalità del calendario',
  WRITE_FREEZE: 'è attivo un blocco delle scritture di manutenzione',
  RADICALE_UNCONFIGURED: 'Radicale non è configurato',
  API_LEVEL_BLOCKED: 'il livello dell\'API non è compatibile con questa versione dell\'admin',
};

/** Motivi delle capacità ridotte, separati da punto e virgola (null se nessuno è noto). */
export function capabilityReasonsText(reasons: readonly CalV2CapabilityReason[]): string | null {
  return reasons.map((r) => CAPABILITY_REASON_TEXT[r]).filter(Boolean).join('; ') || null;
}

export type CalendarV2State = 'loading' | 'error' | 'unavailable' | 'readonly' | 'ready';

/** Stato complessivo dalle capacità (vedi l'hook useCalendarV2Capabilities). */
export function calendarV2State(caps: CalV2Capabilities | null, isLoading: boolean): CalendarV2State {
  if (!caps) return isLoading ? 'loading' : 'error';
  if (!caps.objects.read) return 'unavailable';
  return caps.objects.write ? 'ready' : 'readonly';
}
