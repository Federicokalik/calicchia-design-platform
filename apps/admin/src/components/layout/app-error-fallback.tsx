import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { isChunkLoadError } from '@/lib/chunk-reload';

/**
 * Schermata d'errore dei boundary (app intera e singola pagina). Un chunk che
 * non si carica vuol dire quasi sempre che nel frattempo è uscita una versione
 * nuova: lo si dice in chiaro e si offre di ricaricare.
 */
export function AppErrorFallback({ error, compact = false }: { error: unknown; compact?: boolean }) {
  const newVersion = isChunkLoadError(error);
  return (
    <div
      role="alert"
      className={compact ? 'flex min-h-[40vh] items-center justify-center p-6' : 'flex min-h-screen items-center justify-center p-6'}
    >
      <div className="max-w-sm space-y-3 text-center">
        <p className="font-display text-base font-medium text-foreground">
          {newVersion ? 'È disponibile una versione nuova dell’admin' : 'Qualcosa non ha funzionato'}
        </p>
        <p className="text-sm text-muted-foreground">
          {newVersion
            ? 'Questa pagina fa parte della versione nuova: ricarica per aprirla.'
            : 'L’errore è stato registrato. Ricarica la pagina per riprovare.'}
        </p>
        <Button size="sm" onClick={() => window.location.reload()}>
          <RotateCw className="mr-1.5 h-3.5 w-3.5" />
          Ricarica
        </Button>
      </div>
    </div>
  );
}
