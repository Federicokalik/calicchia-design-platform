/**
 * Job in background non riusciti → notifica all'admin.
 *
 * Il registro dei job (lib/jobs/report.ts) emette un evento per ogni run non
 * riuscito; qui diventa una notifica (campanella + Telegram) con link al
 * pannello Impostazioni → Sistema. Per non inondare la campanella quando un
 * job resta giù (il watchdog WhatsApp gira ogni 2 minuti, mail-sync ogni 5),
 * si avvisa al primo fallimento e poi solo a soglie crescenti di fallimenti
 * consecutivi. I problemi arrivati dopo la chiusura del run non riavvisano.
 */

import { onJobFailure, type JobFailureEvent } from '../jobs/report';
import { notify } from './index';

const ALERT_AT_CONSECUTIVE = new Set([1, 5, 20, 100]);

export function shouldNotifyJobFailure(event: Pick<JobFailureEvent, 'late' | 'consecutiveFailures'>): boolean {
  if (event.late) return false;
  return event.consecutiveFailures === null || ALERT_AT_CONSECUTIVE.has(event.consecutiveFailures);
}

export function registerJobFailureNotifications(labelOf: (jobName: string) => string | undefined): () => void {
  return onJobFailure(async (event) => {
    if (!shouldNotifyJobFailure(event)) return;
    const label = labelOf(event.jobName) ?? event.jobName;
    const times = event.consecutiveFailures && event.consecutiveFailures > 1 ? ` (${event.consecutiveFailures} volte di fila)` : '';
    await notify(event.jobName.startsWith('workflow') ? 'workflow.failed' : 'job.failed', {
      title: `${label}: non riuscito${times}`,
      body: event.error.slice(0, 500),
      url: '/impostazioni?tab=sistema',
      dedupeKey: `job:${event.jobName}:${event.runId ?? event.startedAt.toISOString()}`,
      metadata: { job: event.jobName, run_id: event.runId, consecutive_failures: event.consecutiveFailures },
    });
  });
}
