import { cn } from '@/lib/utils';
import {
  Loader2,
  CheckCircle2,
  XCircle,
  Clock,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { STATUS_TONE, statusLabel, statusTone } from '@/lib/status';

export interface ExecutionStep {
  node_id: string;
  node_type: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  duration_ms?: number;
  error?: string;
}

interface ExecutionPanelProps {
  steps: ExecutionStep[];
  executionStatus: string;
}

/** Icona per stato del passo: etichetta e colore dalla mappa unica (lib/status.ts). */
const STEP_ICON = {
  pending: Clock,
  running: Loader2,
  completed: CheckCircle2,
  failed: XCircle,
} as const;

const nodeTypeLabels: Record<string, string> = {
  trigger_manual: 'Trigger manuale',
  trigger_schedule: 'Trigger schedulato',
  trigger_webhook: 'Webhook',
  trigger_email: 'Email ricevuta',
  llm_chat: 'Chat LLM',
  llm_summarize: 'Riassumi',
  llm_classify: 'Classifica',
  tool_send_telegram: 'Invio Telegram',
  tool_send_email: 'Invio Email',
  tool_http_request: 'HTTP Request',
  tool_db_query: 'Query DB',
  tool_create_event: 'Crea Evento',
  logic_condition: 'Condizione',
  logic_delay: 'Ritardo',
  logic_loop: 'Loop',
  output_response: 'Risposta',
  output_notification: 'Notifica',
  output_log: 'Log',
};

function formatDuration(ms?: number) {
  if (ms == null) return '--';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function ExecutionPanel({ steps, executionStatus }: ExecutionPanelProps) {
  const [expanded, setExpanded] = useState(true);
  const { t } = useI18n();

  const completedCount = steps.filter((s) => s.status === 'completed').length;
  const failedCount = steps.filter((s) => s.status === 'failed').length;

  return (
    <div className="border-t bg-background">
      {/* Header */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center justify-between px-4 py-2 hover:bg-muted"
      >
        <div className="flex items-center gap-3">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t('workflow.executionPanel.title')}
          </h4>
          <span
            className={cn(
              'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium',
              executionStatus === 'idle' ? STATUS_TONE.neutral.badge : statusTone('workflow', executionStatus).badge
            )}
          >
            {t(`workflow.executionStatus.${executionStatus}`)}
          </span>
          {steps.length > 0 && (
            <span className="text-[11px] text-muted-foreground">
              {t('workflow.executionPanel.progress', { completed: completedCount, total: steps.length })}
              {failedCount > 0 && ` - ${t('workflow.executionPanel.errors', { count: failedCount })}`}
            </span>
          )}
        </div>
        {expanded ? (
          <ChevronDown className="h-4 w-4 text-muted-foreground" />
        ) : (
          <ChevronUp className="h-4 w-4 text-muted-foreground" />
        )}
      </button>

      {/* Steps */}
      {expanded && (
        <div className="max-h-48 overflow-y-auto border-t">
          {steps.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">
              {t('workflow.executionPanel.empty')}
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-1.5 font-medium">{t('common.status')}</th>
                  <th className="px-4 py-1.5 font-medium">{t('workflow.executionPanel.node')}</th>
                  <th className="px-4 py-1.5 font-medium">{t('workflow.executionPanel.type')}</th>
                  <th className="px-4 py-1.5 font-medium text-right">{t('workflow.executionPanel.duration')}</th>
                </tr>
              </thead>
              <tbody>
                {steps.map((step, i) => {
                  const StatusIcon = STEP_ICON[step.status] ?? Clock;
                  const tone = statusTone('workflow', step.status);

                  return (
                    <tr
                      key={`${step.node_id}-${i}`}
                      className={cn(
                        'border-b last:border-0',
                        step.status === 'failed' && 'bg-status-danger-soft/40'
                      )}
                    >
                      <td className="px-4 py-1.5">
                        <div className="flex items-center gap-1.5">
                          <StatusIcon
                            className={cn(
                              'h-4 w-4',
                              tone.text,
                              step.status === 'running' && 'animate-spin'
                            )}
                          />
                          <span
                            className={cn('text-xs font-medium', tone.text)}
                          >
                            {statusLabel('workflow', step.status)}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-1.5">
                        <span className="font-mono text-xs text-muted-foreground">
                          {step.node_id}
                        </span>
                      </td>
                      <td className="px-4 py-1.5">
                        <span className="text-xs text-foreground">
                          {nodeTypeLabels[step.node_type] ?? step.node_type}
                        </span>
                      </td>
                      <td className="px-4 py-1.5 text-right">
                        <span className="font-mono text-xs text-muted-foreground">
                          {formatDuration(step.duration_ms)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {/* Error details */}
          {steps
            .filter((s) => s.error)
            .map((step, i) => (
              <div
                key={`err-${step.node_id}-${i}`}
                className="border-t border-red-100 bg-red-50/50 px-4 py-2 dark:border-red-900/40 dark:bg-red-950/20"
              >
                <p className="text-xs font-medium text-red-600 dark:text-red-400">
                  {t('workflow.executionPanel.errorIn', { node: nodeTypeLabels[step.node_type] ?? step.node_type, id: step.node_id })}
                </p>
                <p className="mt-0.5 font-mono text-xs text-red-500 dark:text-red-400">
                  {step.error}
                </p>
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
