import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { statusMeta, type StatusDomain, type StatusVariant } from '@/lib/status';
import { cn } from '@/lib/utils';

type StatusBadgeProps = {
  className?: string;
  /** Icona prima dell'etichetta. */
  icon?: ReactNode;
} & (
  | {
      /** Dominio della mappa unica degli stati (lib/status.ts). */
      domain: StatusDomain;
      status: string | null | undefined;
      /** Etichetta diversa da quella della mappa (es. "Scaduto" calcolato dalla data). */
      label?: string;
    }
  | {
      domain?: undefined;
      label: string;
      variant: StatusVariant;
      /** Spiegazione nel tooltip. */
      hint?: string;
    }
);

/**
 * Badge di uno stato con etichetta italiana e variante sui token del brand.
 * Si usa col dominio (`<StatusBadge domain="project" status={p.status} />`)
 * o con etichetta e variante già calcolate.
 */
export function StatusBadge(props: StatusBadgeProps) {
  const meta = props.domain ? statusMeta(props.domain, props.status) : { label: props.label, variant: props.variant, hint: props.hint };
  const label = (props.domain && props.label) || meta.label;
  return (
    <Badge variant={meta.variant} className={cn('shrink-0', props.className)} title={meta.hint}>
      {props.icon}
      {label}
    </Badge>
  );
}
