import { MonoLabel } from '@/components/ui/MonoLabel';
import type { PortalPhase } from '@/lib/portal-api';

interface ProjectPhasesProps {
  phases: PortalPhase[];
  /** Etichette già tradotte: stato della fase, task completati, scadenza. */
  labels: {
    status: Record<PortalPhase['status'], string>;
    tasks: (done: number, total: number) => string;
    due: (date: string) => string;
  };
  formatDate: (value: string) => string;
}

/**
 * Fasi del progetto (fase 7): l'avanzamento lo dice lo stato di ogni fase,
 * non un indice da confrontare con i nomi dei passi.
 */
export function ProjectPhases({ phases, labels, formatDate }: ProjectPhasesProps) {
  if (!phases.length) return null;

  return (
    <ol className="flex flex-col" style={{ borderTop: '1px solid var(--color-border)' }}>
      {phases.map((phase, index) => {
        const active = phase.status === 'active';
        const done = phase.status === 'completed';
        const total = Number(phase.total_tasks ?? 0);

        return (
          <li
            key={phase.id}
            className="grid grid-cols-[56px_1fr] gap-5 py-5"
            style={{ borderBottom: '1px solid var(--color-border)', opacity: done ? 0.6 : 1 }}
            aria-current={active ? 'step' : undefined}
          >
            <MonoLabel tone={active ? 'accent' : 'muted'}>
              {String(index + 1).padStart(2, '0')}
            </MonoLabel>
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-3">
                <span
                  aria-hidden
                  className="block size-2"
                  style={{
                    background: active ? 'var(--color-link-hover)' : done ? 'var(--color-text-primary)' : 'var(--color-border-strong)',
                  }}
                />
                <span style={{ color: 'var(--color-text-primary)' }}>{phase.name}</span>
                <MonoLabel tone={active ? 'accent' : 'muted'}>{labels.status[phase.status]}</MonoLabel>
              </div>
              {(total > 0 || phase.due_on) && (
                <span className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
                  {[
                    total > 0 ? labels.tasks(Number(phase.done_tasks ?? 0), total) : null,
                    phase.due_on && !done ? labels.due(formatDate(phase.due_on)) : null,
                  ].filter(Boolean).join(' · ')}
                </span>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
