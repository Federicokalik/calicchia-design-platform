import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, FlaskConical, Info, Lightbulb, UploadCloud } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
  DOCUMENT_TYPE_LABELS,
  STATUS_INFO,
  type EInvoice,
  type MissingData,
  type ProviderInfo,
  type SdiError,
} from '@/lib/einvoices';

/** Stato della fattura; "nel cassetto fiscale" torna tranquillo dopo la copia di cortesia. */
export function InvoiceStatusBadge({ invoice }: { invoice: Pick<EInvoice, 'status' | 'courtesy_sent_at'> }) {
  const info = STATUS_INFO[invoice.status] ?? { label: invoice.status, variant: 'neutral' as const };
  const variant = invoice.status === 'not_delivered' && invoice.courtesy_sent_at ? 'success' : info.variant;
  return <Badge variant={variant}>{info.label}</Badge>;
}

export function DocTypeBadge({ type }: { type: EInvoice['document_type'] }) {
  if (type !== 'TD04') return null;
  return <Badge variant="outline">{DOCUMENT_TYPE_LABELS.TD04}</Badge>;
}

/** Riquadro di avviso con il tono dei token di stato. */
export function Notice({
  tone = 'info',
  icon: Icon,
  title,
  children,
  actions,
  className,
}: {
  tone?: 'info' | 'warning' | 'danger' | 'neutral';
  icon?: React.ComponentType<{ className?: string }>;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const Glyph = Icon ?? (tone === 'danger' || tone === 'warning' ? AlertTriangle : Info);
  return (
    <div
      className={cn(
        'flex flex-col gap-3 rounded-sm border px-4 py-3 text-sm sm:flex-row sm:items-start sm:justify-between',
        tone === 'warning' && 'border-status-warning/40 bg-status-warning-soft text-status-warning-foreground',
        tone === 'danger' && 'border-status-danger/30 bg-status-danger-soft text-status-danger-foreground',
        tone === 'info' && 'border-status-info/30 bg-status-info-soft text-status-info-foreground',
        tone === 'neutral' && 'bg-muted/30 text-foreground',
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <Glyph className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="min-w-0 space-y-1">
          {title && <p className="font-medium">{title}</p>}
          {children && <div className="space-y-1 [&_p]:leading-relaxed">{children}</div>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/**
 * Stato del provider SDI in testa alla pagina: senza intermediario l'XML si
 * carica a mano sul portale dell'Agenzia, in sandbox niente arriva allo SDI.
 */
export function ProviderNotice({ provider }: { provider: ProviderInfo | undefined }) {
  if (!provider) return null;
  if (!provider.transmits) {
    return (
      <Notice tone="warning" icon={UploadCloud} title="Nessun provider collegato: le fatture non partono da qui">
        <p>
          Scarica l'XML e caricalo sul portale Fatture e Corrispettivi dell'Agenzia delle Entrate, poi torna qui e segna l'esito
          (consegnata, impossibilità di recapito o scartata).
        </p>
      </Notice>
    );
  }
  if (provider.sandbox) {
    return (
      <Notice tone="warning" icon={FlaskConical} title="Provider in modalità di prova (sandbox)">
        <p>Le fatture inviate non arrivano davvero allo SDI né ai clienti: gli esiti sono simulati.</p>
      </Notice>
    );
  }
  return null;
}

/** Dati che mancano per emettere: profilo (Impostazioni) e cliente, con i link per completarli. */
export function MissingDataNotice({ missing, customerId }: { missing: MissingData; customerId?: string | null }) {
  return (
    <Notice tone="danger" title="Mancano dati per la fattura elettronica">
      {missing.profile.length > 0 && (
        <p>
          Nel tuo profilo: {missing.profile.join(', ')}.{' '}
          <Link to="/impostazioni?tab=profilo" className="font-medium underline underline-offset-2">
            Apri Impostazioni → Profilo
          </Link>
        </p>
      )}
      {missing.customer.length > 0 && (
        <p>
          Nei dati del cliente: {missing.customer.join(', ')}.{' '}
          {customerId && (
            <Link to={`/clienti/${customerId}`} className="font-medium underline underline-offset-2">
              Apri la scheda del cliente
            </Link>
          )}
        </p>
      )}
      {missing.other.length > 0 && <p>Altro: {missing.other.join(', ')}.</p>}
    </Notice>
  );
}

/** Errori dello SDI o del provider, con il suggerimento per correggere. */
export function SdiErrorList({ errors, className }: { errors: SdiError[]; className?: string }) {
  if (!errors.length) return null;
  return (
    <ul className={cn('space-y-2', className)}>
      {errors.map((e, i) => (
        <li key={`${e.code}-${i}`} className="rounded-sm border border-status-danger/30 bg-card px-3 py-2">
          <p className="text-sm">
            {e.code && <span className="mr-1.5 font-mono text-xs text-status-danger-foreground">{e.code}</span>}
            {e.description}
          </p>
          {e.hint && (
            <p className="mt-1 flex items-start gap-1.5 text-xs text-muted-foreground">
              <Lightbulb className="mt-0.5 h-3 w-3 shrink-0" /> <span>{e.hint}</span>
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Coppia etichetta/valore nei riquadri del dettaglio. */
export function InfoField({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm">{children}</dd>
    </div>
  );
}
