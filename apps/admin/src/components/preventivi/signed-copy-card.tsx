import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, Copy, FileDown, Mail, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';

export interface SignedCopyStatus {
  pdf_url: string | null;
  sha256: string | null;
  evidence_sha256: string | null;
  last_sent_at: string | null;
  last_sent_to: string | null;
  last_error: { at: string; stage: string; error: string } | null;
  attempts: number;
}

interface Props {
  quoteId: string;
  signerName: string | null;
  signerEmail: string | null;
  signedAt: string;
  signatureIp: string | null;
  chosenPaymentLabel: string | null;
  signedCopy: SignedCopyStatus | null;
}

function fmt(iso: string): string {
  return new Date(iso).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' });
}

function HashRow({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div className="flex items-center gap-2 min-w-0">
      <span className="text-xs text-emerald-700/80 dark:text-emerald-300/80 shrink-0">{label}</span>
      <code className="text-[11px] font-mono truncate" title={value}>{value}</code>
      <button
        type="button"
        className="shrink-0 rounded p-1 hover:bg-emerald-100 dark:hover:bg-emerald-900"
        aria-label={`Copia ${label}`}
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => toast.success('Hash copiato'));
        }}
      >
        <Copy className="h-3 w-3" />
      </button>
    </div>
  );
}

/**
 * Riquadro "Firmato": chi e quando, la modalità di pagamento scelta, la copia
 * firmata (PDF con il suo SHA-256, hash probatorio del contenuto) e l'invio al
 * firmatario, con "Rigenera e reinvia" quando l'invio non è partito.
 */
export function SignedCopyCard({ quoteId, signerName, signerEmail, signedAt, signatureIp, chosenPaymentLabel, signedCopy }: Props) {
  const queryClient = useQueryClient();
  const resend = useMutation({
    mutationFn: () => apiFetch(`/api/quotes-v2/${quoteId}/signed-copy`, { method: 'POST', body: JSON.stringify({ regenerate: true }) }),
    onSuccess: () => {
      toast.success('PDF firmato rigenerato e reinviato');
      queryClient.invalidateQueries({ queryKey: ['quote-v2', quoteId] });
    },
    onError: (err: Error) => {
      toast.error(err.message || 'Invio non riuscito');
      queryClient.invalidateQueries({ queryKey: ['quote-v2', quoteId] });
    },
  });

  const copy = signedCopy;
  const pending = copy && !copy.last_sent_at && !copy.last_error;

  return (
    <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950 p-4 space-y-3">
      <div className="flex items-center gap-2">
        <CheckCircle2 className="h-5 w-5 text-emerald-600" />
        <span className="font-semibold text-emerald-800 dark:text-emerald-200">Firmato</span>
      </div>
      <div className="text-sm text-emerald-700 dark:text-emerald-300 space-y-0.5">
        <p>Firmato da: {signerName || signerEmail || '—'}</p>
        <p>Data: {fmt(signedAt)}</p>
        {signatureIp && <p>IP: {signatureIp}</p>}
        {chosenPaymentLabel && <p>Pagamento scelto: <b>{chosenPaymentLabel}</b></p>}
      </div>

      <div className="border-t border-emerald-200 dark:border-emerald-900 pt-3 space-y-2 text-emerald-800 dark:text-emerald-200">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">Copia firmata</span>
          {copy?.pdf_url ? (
            <Button variant="outline" size="sm" className="h-7" onClick={() => window.open(copy.pdf_url!, '_blank', 'noopener')}>
              <FileDown className="h-3.5 w-3.5 mr-1" /> Apri PDF firmato
            </Button>
          ) : (
            <span className="text-xs">PDF non ancora generato</span>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-7"
            disabled={resend.isPending}
            onClick={() => resend.mutate()}
          >
            <RefreshCw className={`h-3.5 w-3.5 mr-1 ${resend.isPending ? 'animate-spin' : ''}`} /> Rigenera e reinvia
          </Button>
        </div>

        <HashRow label="SHA-256 del PDF" value={copy?.sha256 ?? null} />
        <HashRow label="Hash della firma" value={copy?.evidence_sha256 ?? null} />

        {copy?.last_sent_at && (
          <p className="flex items-center gap-1.5 text-xs">
            <Mail className="h-3.5 w-3.5" />
            Inviata a {copy.last_sent_to || signerEmail || 'firmatario'} il {fmt(copy.last_sent_at)}
          </p>
        )}
        {copy?.last_error && (
          <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5 mt-px shrink-0" />
            <span>
              Ultimo tentativo non riuscito ({copy.last_error.stage === 'pdf' ? 'generazione PDF' : 'invio email'}, {fmt(copy.last_error.at)})
              {copy.last_error.error ? `: ${copy.last_error.error}` : ''}
              {!copy.last_sent_at && copy.attempts < 3 ? ' — riprovo in automatico.' : ''}
            </span>
          </p>
        )}
        {pending && <p className="text-xs">Invio della copia firmata in corso…</p>}
      </div>
    </div>
  );
}
