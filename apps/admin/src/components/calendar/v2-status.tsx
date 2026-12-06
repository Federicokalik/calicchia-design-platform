import { Link } from 'react-router-dom';
import { AlertTriangle, Lock, RefreshCw } from 'lucide-react';
import type { CalV2Capabilities } from '@calicchia/shared';
import { Button } from '@/components/ui/button';
import { calV2ErrorMessage } from '@/lib/calendar-v2-api';
import { calendarV2State, capabilityReasonsText } from '@/lib/calendar-v2-status';

/**
 * Stato del calendario v2 per le pagine che mostrano o modificano eventi e
 * calendari (fase 8: non c'è più un editor v1 di ripiego). Tre casi:
 *  - capacità non lette (rete, timeout di 5 s, 5xx): errore con "Riprova";
 *  - lettura non disponibile (mode postgres o cutover, Radicale non
 *    configurato, livello dell'API): il motivo, con il rimando alla migrazione;
 *  - lettura sì ma scrittura no (rollback, write_freeze): sola lettura.
 * Con lettura e scrittura disponibili non mostra nulla.
 */
export function CalendarV2Notice({ caps, isLoading, error, onRetry, subject = 'Eventi e calendari' }: {
  caps: CalV2Capabilities | null;
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  /** Cosa manca alla pagina quando il calendario non è leggibile. */
  subject?: string;
}) {
  const state = calendarV2State(caps, isLoading);
  if (state === 'loading' || state === 'ready') return null;

  if (state === 'error') {
    return (
      <div
        role="alert"
        data-testid="cal-v2-status"
        data-state="error"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive"
      >
        <span className="flex items-center gap-2">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Il calendario non risponde ({calV2ErrorMessage(error)}). {subject} non sono disponibili finché il server non risponde.
        </span>
        <Button size="sm" variant="outline" className="shrink-0 text-xs" onClick={onRetry}>
          <RefreshCw className="mr-1.5 h-3 w-3" /> Riprova
        </Button>
      </div>
    );
  }

  const reasons = capabilityReasonsText(caps!.reasons);
  if (state === 'unavailable') {
    return (
      <div
        role="status"
        data-testid="cal-v2-status"
        data-state="unavailable"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
      >
        <span className="flex items-center gap-2">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {subject} non sono disponibili{reasons ? `: ${reasons}` : ''}. Si vedono e si modificano solo con il calendario su Radicale.
        </span>
        <Link to="/calendario/migrazione" className="shrink-0 font-medium underline underline-offset-2">
          Vai alla migrazione
        </Link>
      </div>
    );
  }

  return (
    <div
      role="status"
      data-testid="cal-v2-status"
      data-state="readonly"
      className="flex items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
    >
      <Lock className="h-3.5 w-3.5 shrink-0" />
      {caps!.mode === 'rollback'
        ? 'Rollback in corso: il calendario è in sola lettura finché il rollback non si conclude.'
        : `Calendario in sola lettura${reasons ? `: ${reasons}` : ''}.`}
    </div>
  );
}
