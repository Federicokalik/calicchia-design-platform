/**
 * Workflow Trigger Manager
 * Fires workflows based on events, cron, webhooks, etc.
 */

import { sql } from '../../db';
import { executeWorkflow, WORKFLOW_EVENT_JOB } from './engine';
import { recordJobRun } from '../jobs/report';
import { logger } from '../logger';

const log = logger.child({ scope: 'workflow-triggers' });

/**
 * Fire all active workflows that match a specific event type
 */
export async function fireEvent(eventType: string, eventData: any = {}) {
  try {
    const workflows = await sql`
      SELECT id FROM workflows
      WHERE status = 'active'
        AND trigger_type = 'event'
        AND trigger_config->>'event_type' = ${eventType}
    `;

    for (const wf of workflows) {
      log.info(`Firing event "${eventType}" → workflow ${wf.id}`);
      // Execute asynchronously (don't block the event). Ogni esecuzione è un
      // run del job workflow-eventi (job_runs): l'engine ne segnala il fallimento.
      void recordJobRun(WORKFLOW_EVENT_JOB, () => executeWorkflow(wf.id, { event_type: eventType, ...eventData }), { trigger: 'event' })
        .then((outcome) => {
          if (outcome.thrown) log.error({ err: outcome.error }, `Error executing ${wf.id}`);
        });
    }

    return workflows.length;
  } catch (err) {
    log.error({ err }, `Error firing event "${eventType}"`);
    return 0;
  }
}

/**
 * Available event types that the system emits
 */
export const WORKFLOW_EVENTS = {
  NUOVO_LEAD: 'nuovo_lead',
  LEAD_CONVERTITO: 'lead_convertito',
  PREVENTIVO_FIRMATO: 'preventivo_firmato',
  PREVENTIVO_INVIATO: 'preventivo_inviato',
  PROGETTO_CREATO: 'progetto_creato',
  TASK_COMPLETATO: 'task_completato',
  PAGAMENTO_RICEVUTO: 'pagamento_ricevuto',
  DOMINIO_SCADENZA: 'dominio_scadenza',
  CONTATTO_RICEVUTO: 'contatto_ricevuto',
  BOOKING_CREATO: 'booking_creato',
  BOOKING_CANCELLATO: 'booking_cancellato',
  BOOKING_RIPROGRAMMATO: 'booking_riprogrammato',
  BOOKING_APPROVATO: 'booking_approvato',
} as const;
