import { Inbox } from 'lucide-react';
import { useI18n } from '@/hooks/use-i18n';

interface EmptyStateProps {
  title?: string;
  description?: string;
  icon?: React.ComponentType<{ className?: string }>;
  children?: React.ReactNode;
}

/**
 * Stato vuoto — stesso pattern di PortalEmptyState del sito: bordo
 * tratteggiato squadrato ("segnaposto, si riempirà"), allineato a sinistra,
 * titolo in Funnel Display, descrizione in ink-muted. Nessun accento: in
 * pagina c'è già la CTA.
 */
export function EmptyState({
  title,
  description,
  icon: Icon = Inbox,
  children,
}: EmptyStateProps) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-start gap-3 rounded-sm border border-dashed border-border-strong bg-card/40 px-6 py-8 text-left">
      <Icon className="h-5 w-5 text-muted-foreground" />
      <div className="space-y-1">
        <h3 className="font-display text-base font-medium tracking-tight">{title || t('common.noResults')}</h3>
        {description && (
          <p className="text-sm text-muted-foreground max-w-[55ch]">{description}</p>
        )}
      </div>
      {children && <div className="mt-1">{children}</div>}
    </div>
  );
}
