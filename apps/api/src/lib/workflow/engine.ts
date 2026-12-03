/**
 * Workflow Execution Engine
 * Executes a workflow graph: trigger → nodes → edges → output
 */

import { sql, jsonb } from '../../db';
import { reportJobProblem } from '../jobs/report';
import { NODE_TYPES } from './nodes';

/** Job (job_runs) dei workflow lanciati dallo scheduler cron (cron/workflow-scheduler.ts). */
export const WORKFLOW_SCHEDULER_JOB = 'workflow-scheduler';
/** Job (job_runs) dei workflow avviati da eventi e webhook (triggers.ts, app.ts). */
export const WORKFLOW_EVENT_JOB = 'workflow-eventi';

/**
 * Job a cui attribuire il fallimento di un'esecuzione. Null per le esecuzioni
 * manuali dall'admin: l'esito torna già nella risposta.
 */
function workflowJobFor(triggerData: unknown): string | null {
  if (!triggerData || typeof triggerData !== 'object') return null;
  const t = triggerData as Record<string, unknown>;
  if (t.scheduled === true) return WORKFLOW_SCHEDULER_JOB;
  if (t.webhook === true || typeof t.event_type === 'string') return WORKFLOW_EVENT_JOB;
  return null;
}

interface WorkflowNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Record<string, any>;
}

interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
}

interface ExecutionContext {
  executionId: string;
  workflowId: string;
  variables: Record<string, any>;
  /** Dati dell'evento/trigger, ripassati a ogni nodo (vedi carryInput). */
  trigger: Record<string, any>;
}

/**
 * Input del nodo successivo: i dati del trigger più l'output del nodo appena
 * eseguito (che ha la precedenza). Passando solo l'output, dopo il primo nodo
 * che restituisce un oggetto proprio (es. Telegram → { sent }) i dati
 * dell'evento si perdevano e {{quote_id}}, {{title}}… diventavano vuoti.
 */
function carryInput(output: any, context: ExecutionContext): any {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return output;
  return { ...context.trigger, ...output };
}

export async function executeWorkflow(
  workflowId: string,
  triggerData: any = {}
): Promise<{ executionId: string; status: string; result: any }> {
  // Load workflow
  const [workflow] = await sql`SELECT * FROM workflows WHERE id = ${workflowId}`;
  if (!workflow) throw new Error('Workflow non trovato');

  const rawNodes = typeof workflow.nodes === 'string' ? JSON.parse(workflow.nodes || '[]') : (workflow.nodes || []);
  const rawEdges = typeof workflow.edges === 'string' ? JSON.parse(workflow.edges || '[]') : (workflow.edges || []);
  const nodes: WorkflowNode[] = rawNodes;
  const edges: WorkflowEdge[] = rawEdges;

  // Create execution record
  const [execution] = await sql`
    INSERT INTO workflow_executions (workflow_id, trigger_data)
    VALUES (${workflowId}, ${jsonb(triggerData)})
    RETURNING id, started_at
  `;
  const executionId = execution.id;

  const context: ExecutionContext = {
    executionId,
    workflowId,
    variables: { ...(workflow.variables || {}), ...triggerData },
    trigger: triggerData && typeof triggerData === 'object' && !Array.isArray(triggerData) ? triggerData : {},
  };

  try {
    // Find trigger node (entry point)
    const triggerNode = nodes.find((n) => n.type.startsWith('trigger_'));
    if (!triggerNode) throw new Error('Nessun nodo trigger trovato');

    // Execute starting from trigger
    const result = await executeFromNode(triggerNode, nodes, edges, triggerData, context);

    // Mark execution complete
    const duration = Date.now() - new Date(execution.started_at || Date.now()).getTime();
    await sql`
      UPDATE workflow_executions SET
        status = 'completed', result = ${jsonb(result)},
        completed_at = now(), duration_ms = ${duration}
      WHERE id = ${executionId}
    `;

    // Update workflow stats
    await sql`
      UPDATE workflows SET
        execution_count = execution_count + 1,
        last_executed_at = now(), last_error = NULL, updated_at = now()
      WHERE id = ${workflowId}
    `;

    return { executionId, status: 'completed', result };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Errore sconosciuto';
    await sql`
      UPDATE workflow_executions SET
        status = 'failed', error = ${errorMsg}, completed_at = now()
      WHERE id = ${executionId}
    `;
    // last_executed_at anche sul fallimento: lo scheduler cron lo usa come
    // ultimo avvio e, se restava NULL, rieseguiva il workflow ogni 5 minuti
    // ripetendo gli effetti dei nodi già eseguiti (email, Telegram…).
    await sql`
      UPDATE workflows SET last_error = ${errorMsg}, last_executed_at = now(), updated_at = now()
      WHERE id = ${workflowId}
    `;
    // Prima il fallimento restava solo in workflow_executions: ora marca il
    // run del job che ha lanciato il workflow (pannello Sistema, onJobFailure).
    const job = workflowJobFor(triggerData);
    if (job) {
      reportJobProblem(job, `Workflow "${workflow.name ?? workflowId}" fallito: ${errorMsg}`, {
        workflow_id: workflowId,
        execution_id: executionId,
      });
    }
    return { executionId, status: 'failed', result: { error: errorMsg } };
  }
}

async function executeFromNode(
  node: WorkflowNode,
  allNodes: WorkflowNode[],
  allEdges: WorkflowEdge[],
  input: any,
  context: ExecutionContext
): Promise<any> {
  // Log step start
  const startTime = Date.now();
  await sql`
    INSERT INTO workflow_step_logs (execution_id, node_id, node_type, status, input)
    VALUES (${context.executionId}, ${node.id}, ${node.type}, 'running', ${jsonb(input)})
  `;

  // Execute node
  const nodeDef = NODE_TYPES[node.type];
  if (!nodeDef) {
    await logStepError(context.executionId, node, startTime, `Tipo nodo sconosciuto: ${node.type}`);
    throw new Error(`Tipo nodo sconosciuto: ${node.type}`);
  }

  let output: any;
  try {
    output = await nodeDef.execute(node.data || {}, input);
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Errore esecuzione nodo';
    await logStepError(context.executionId, node, startTime, errorMsg);
    throw err;
  }

  // Log step complete
  const duration = Date.now() - startTime;
  await sql`
    UPDATE workflow_step_logs SET
      status = 'completed', output = ${jsonb(output)},
      duration_ms = ${duration}, completed_at = now()
    WHERE execution_id = ${context.executionId} AND node_id = ${node.id} AND status = 'running'
  `;

  // Store output in context variables
  context.variables[`node_${node.id}`] = output;

  // Find next nodes via edges
  const outgoingEdges = allEdges.filter((e) => e.source === node.id);

  if (outgoingEdges.length === 0) {
    // End of workflow
    return output;
  }

  // Handle branching (condition node): si segue solo l'arco del ramo scelto.
  // Prima, con un solo arco collegato (es. solo "vero") il ramo veniva seguito
  // anche quando la condizione era falsa. Archi senza sourceHandle = workflow
  // creati quando il nodo aveva un'unica uscita: si mantiene il vecchio comportamento.
  if (output?._branch) {
    const branchEdge = outgoingEdges.find((e) =>
      e.sourceHandle === output._branch || e.sourceHandle === `handle-${output._branch}`
    ) ?? (outgoingEdges.every((e) => !e.sourceHandle) ? outgoingEdges[0] : undefined);
    if (!branchEdge) return output;

    const nextNode = allNodes.find((n) => n.id === branchEdge.target);
    if (nextNode) {
      return executeFromNode(nextNode, allNodes, allEdges, carryInput(output, context), context);
    }
    return output;
  }

  // Handle loop node
  if (output?._loop && output.items) {
    const results: any[] = [];
    for (const item of output.items) {
      // For each item, continue down the first edge
      const nextNode = allNodes.find((n) => n.id === outgoingEdges[0].target);
      if (nextNode) {
        const itemResult = await executeFromNode(nextNode, allNodes, allEdges, item, context);
        results.push(itemResult);
      }
    }
    return { loop_results: results, count: results.length };
  }

  // Normal flow: execute all outgoing edges (parallel for multiple)
  let lastResult = output;
  for (const edge of outgoingEdges) {
    const nextNode = allNodes.find((n) => n.id === edge.target);
    if (nextNode) {
      lastResult = await executeFromNode(nextNode, allNodes, allEdges, carryInput(output, context), context);
    }
  }

  return lastResult;
}

async function logStepError(executionId: string, node: WorkflowNode, startTime: number, error: string) {
  const duration = Date.now() - startTime;
  await sql`
    UPDATE workflow_step_logs SET
      status = 'failed', error = ${error},
      duration_ms = ${duration}, completed_at = now()
    WHERE execution_id = ${executionId} AND node_id = ${node.id} AND status = 'running'
  `;
}
