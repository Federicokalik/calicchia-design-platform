import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Link } from 'react-router-dom';
import { GripVertical, Mail, Building2, Repeat, UserCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import { RowContextMenu, type RowAction } from '@/components/ui/row-context-menu';
import type { Lead } from '@/types/lead';
import { getLeadSourceConfig, leadCustomerLink } from '@/types/lead';
import { useI18n } from '@/hooks/use-i18n';

interface LeadCardProps {
  lead: Lead;
  onClick: (lead: Lead) => void;
  /** Azioni del right-click context menu. Se assenti o vuote, nessun menu. */
  actions?: RowAction[];
}

export function LeadCard({ lead, onClick, actions }: LeadCardProps) {
  const { t, formatCurrency, formatRelativeTime } = useI18n();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: lead.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition: transition || 'transform 280ms cubic-bezier(0.34, 1.56, 0.64, 1)',
  };

  const sourceConfig = getLeadSourceConfig(lead.source);
  const customerLink = leadCustomerLink(lead);
  const body = (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'group rounded-lg border bg-card p-3 shadow-sm transition-[box-shadow,border-color,transform] duration-300 hover:shadow-md cursor-pointer',
        isDragging && 'z-50 shadow-2xl shadow-primary/15 ring-2 ring-primary/30 scale-[1.04] rotate-[1deg] border-primary/40 opacity-95',
      )}
      onClick={() => onClick(lead)}
    >
      <div className="flex items-start gap-2">
        <button
          className="mt-0.5 cursor-grab opacity-0 group-hover:opacity-100 transition-opacity touch-none"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-4 w-4 text-muted-foreground" />
        </button>
        <div className="flex-1 min-w-0">
          {/* Name */}
          <p className="text-sm font-medium leading-tight">{lead.name}</p>

          {/* Company */}
          {lead.company && (
            <div className="flex items-center gap-1 mt-1">
              <Building2 className="h-3 w-3 text-muted-foreground" />
              <span className="text-xs text-muted-foreground truncate">{lead.company}</span>
            </div>
          )}

          {/* Tags row */}
          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            {/* Fase 5: chi scrive è già cliente → link alla sua scheda */}
            {customerLink && (
              <Link
                to={`/clienti/${customerLink.customerId}`}
                onClick={(e) => e.stopPropagation()}
                title="Apri la scheda cliente"
                className={cn(
                  'inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[10px] font-medium underline-offset-2 hover:underline',
                  customerLink.returning
                    ? 'bg-status-info-soft text-status-info-foreground'
                    : 'bg-status-success-soft text-status-success-foreground',
                )}
              >
                {customerLink.returning ? <Repeat className="h-3 w-3" /> : <UserCheck className="h-3 w-3" />}
                {customerLink.returning ? 'Cliente che torna' : 'Diventata cliente'}
              </Link>
            )}

            {/* Source */}
            <span className={cn('rounded-full px-1.5 py-0.5 text-[10px] font-medium bg-muted', sourceConfig.color)}>
              {t(sourceConfig.labelKey)}
            </span>

            {/* Value */}
            {lead.estimated_value && (
              <span className="rounded-full px-1.5 py-0.5 text-[10px] font-medium bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400">
                {formatCurrency(lead.estimated_value)}
              </span>
            )}

            {/* Tags */}
            {lead.tags?.slice(0, 2).map((tag) => (
              <span
                key={tag}
                className="rounded-full px-1.5 py-0.5 text-[10px] font-medium bg-muted text-muted-foreground"
              >
                {tag}
              </span>
            ))}
          </div>

          {/* Meta row */}
          <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
            {lead.email && (
              <span className="flex items-center gap-1 truncate">
                <Mail className="h-3 w-3 shrink-0" />
                <span className="truncate">{lead.email}</span>
              </span>
            )}
            <span className="ml-auto shrink-0">
              {formatRelativeTime(lead.created_at)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  if (actions && actions.length > 0) {
    return <RowContextMenu actions={actions}>{body}</RowContextMenu>;
  }
  return body;
}
