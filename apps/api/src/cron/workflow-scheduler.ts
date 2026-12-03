/**
 * Workflow Scheduler — runs active cron-triggered workflows
 */

import { sql } from '../db';
import { executeWorkflow, WORKFLOW_SCHEDULER_JOB } from '../lib/workflow/engine';
import { captureException } from '../lib/bugsink';
import { reportJobProblem } from '../lib/jobs/report';
import { logger } from '../lib/logger';

const log = logger.child({ scope: 'workflow-scheduler' });

export async function runWorkflowScheduler() {
  const workflows = await sql`
    SELECT id, name, trigger_config, last_executed_at
    FROM workflows
    WHERE status = 'active' AND trigger_type = 'cron'
  `;

  for (const wf of workflows) {
    const config = typeof wf.trigger_config === 'string' ? JSON.parse(wf.trigger_config) : wf.trigger_config;
    const intervalHours = config.interval_hours || 24;
    const intervalMs = intervalHours * 60 * 60 * 1000;

    // Check if enough time has passed since last execution
    const lastRun = wf.last_executed_at ? new Date(wf.last_executed_at).getTime() : 0;
    const now = Date.now();

    if (now - lastRun >= intervalMs) {
      log.info(`Executing: ${wf.name} (${wf.id})`);
      // Non atteso: un workflow lungo non blocca gli altri. Il fallimento
      // (reportJobProblem qui o nell'engine) arriva anche a run già chiuso e
      // marca il run dello scheduler che lo ha lanciato (lib/jobs/report.ts).
      executeWorkflow(wf.id, { scheduled: true, triggered_at: new Date().toISOString() })
        .catch((err) => {
          log.error({ err }, `Error executing ${wf.name}`);
          captureException(err instanceof Error ? err : new Error(String(err)), {
            source: 'workflow-scheduler', workflow_id: wf.id, workflow_name: wf.name,
          });
          reportJobProblem(WORKFLOW_SCHEDULER_JOB, `Workflow "${wf.name}" non avviato: ${err instanceof Error ? err.message : String(err)}`, {
            workflow_id: wf.id,
          });
        });
    }
  }
}
