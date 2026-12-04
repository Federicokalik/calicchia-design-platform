/**
 * Fasi del progetto (fase 7, project_phases).
 *
 * Sostituiscono tre cose: pipeline_steps/current_step, le milestone e i
 * prefissi "M1:" nei titoli dei task. I task hanno una phase_id facoltativa.
 *
 * Progetti di prima: pipeline_steps e prefissi non diventano fasi da soli (i
 * nomi non combaciano: 6 passi contro prefissi M0…M8). buildPhaseProposal()
 * propone le fasi, l'admin le corregge e le conferma con applyPhaseProposal().
 *
 * Una fase conclusa attiva la successiva se non ce n'è già una attiva.
 */

import { z } from 'zod';
import { sql } from '../../db';
import type { Tx } from '../money/ledger';

export const PHASE_STATUSES = ['pending', 'active', 'completed'] as const;
export type PhaseStatus = (typeof PHASE_STATUSES)[number];

export class PhaseError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message);
    this.name = 'PhaseError';
  }
}

export interface Phase {
  id: string;
  project_id: string;
  position: number;
  name: string;
  status: PhaseStatus;
  starts_on: string | null;
  due_on: string | null;
  completed_at: string | null;
  visible_to_client: boolean;
  total_tasks: number;
  done_tasks: number;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const phaseInputSchema = z.object({
  name: z.string().trim().min(1, 'Nome della fase richiesto').max(200),
  status: z.enum(PHASE_STATUSES).optional(),
  starts_on: z.string().regex(DATE).nullable().optional(),
  due_on: z.string().regex(DATE).nullable().optional(),
  visible_to_client: z.boolean().optional(),
}).strict();

export const phasePatchSchema = phaseInputSchema.partial().strict();

export async function listPhases(projectId: string, tx: Tx = sql): Promise<Phase[]> {
  const rows = await tx`
    SELECT ph.id, ph.project_id, ph.position, ph.name, ph.status,
           ph.starts_on::text AS starts_on, ph.due_on::text AS due_on, ph.completed_at, ph.visible_to_client,
           (SELECT count(*)::int FROM project_tasks t WHERE t.phase_id = ph.id) AS total_tasks,
           (SELECT count(*)::int FROM project_tasks t WHERE t.phase_id = ph.id AND t.status = 'done') AS done_tasks
    FROM project_phases ph WHERE ph.project_id = ${projectId}
    ORDER BY ph.position
  `;
  return rows as unknown as Phase[];
}

async function projectExists(tx: Tx, projectId: string): Promise<void> {
  const [p] = await tx`SELECT id FROM client_projects WHERE id = ${projectId} AND deleted_at IS NULL FOR UPDATE`;
  if (!p) throw new PhaseError('Progetto non trovato', 404);
}

function checkDates(starts: string | null | undefined, due: string | null | undefined): void {
  if (starts && due && due < starts) throw new PhaseError('La fine della fase è prima dell\'inizio');
}

export async function createPhase(tx: Tx, projectId: string, input: z.infer<typeof phaseInputSchema>): Promise<Phase> {
  await projectExists(tx, projectId);
  checkDates(input.starts_on, input.due_on);
  const [{ next }] = await tx`SELECT COALESCE(max(position) + 1, 0)::int AS next FROM project_phases WHERE project_id = ${projectId}`;
  const status = input.status ?? 'pending';
  const [row] = await tx`
    INSERT INTO project_phases (project_id, position, name, status, starts_on, due_on, visible_to_client, completed_at)
    VALUES (${projectId}, ${next}, ${input.name}, ${status}, ${input.starts_on ?? null}, ${input.due_on ?? null},
            ${input.visible_to_client ?? true}, ${status === 'completed' ? sql`now()` : null})
    RETURNING id
  `;
  return (await listPhases(projectId, tx)).find((p) => p.id === row.id)!;
}

export async function updatePhase(tx: Tx, projectId: string, phaseId: string, patch: z.infer<typeof phasePatchSchema>): Promise<Phase[]> {
  await projectExists(tx, projectId);
  const [current] = await tx`SELECT * FROM project_phases WHERE id = ${phaseId} AND project_id = ${projectId} FOR UPDATE`;
  if (!current) throw new PhaseError('Fase non trovata', 404);
  const starts = patch.starts_on !== undefined ? patch.starts_on : current.starts_on?.toISOString?.().slice(0, 10) ?? current.starts_on;
  const due = patch.due_on !== undefined ? patch.due_on : current.due_on?.toISOString?.().slice(0, 10) ?? current.due_on;
  checkDates(starts, due);
  const status = patch.status ?? current.status;
  await tx`
    UPDATE project_phases SET
      name = ${patch.name ?? current.name},
      status = ${status},
      starts_on = ${patch.starts_on !== undefined ? patch.starts_on : sql`starts_on`},
      due_on = ${patch.due_on !== undefined ? patch.due_on : sql`due_on`},
      visible_to_client = ${patch.visible_to_client ?? current.visible_to_client},
      completed_at = CASE WHEN ${status}::text = 'completed' THEN COALESCE(completed_at, now()) ELSE NULL END,
      updated_at = now()
    WHERE id = ${phaseId}
  `;
  // Fase conclusa: parte la successiva, se nessuna è già attiva.
  if (status === 'completed' && current.status !== 'completed') {
    await tx`
      UPDATE project_phases SET status = 'active', updated_at = now()
      WHERE id = (
        SELECT id FROM project_phases
        WHERE project_id = ${projectId} AND status = 'pending' AND position > ${current.position}
        ORDER BY position LIMIT 1
      )
      AND NOT EXISTS (SELECT 1 FROM project_phases WHERE project_id = ${projectId} AND status = 'active')
    `;
  }
  return listPhases(projectId, tx);
}

export async function reorderPhases(tx: Tx, projectId: string, orderedIds: string[]): Promise<Phase[]> {
  await projectExists(tx, projectId);
  const current = await tx`SELECT id FROM project_phases WHERE project_id = ${projectId}`;
  const ids = new Set(current.map((r: { id: string }) => String(r.id)));
  if (orderedIds.length !== ids.size || !orderedIds.every((id) => ids.has(id))) {
    throw new PhaseError('L\'ordine deve contenere tutte e sole le fasi del progetto');
  }
  for (const [i, id] of orderedIds.entries()) {
    await tx`UPDATE project_phases SET position = ${i}, updated_at = now() WHERE id = ${id}`;
  }
  return listPhases(projectId, tx);
}

export async function deletePhase(tx: Tx, projectId: string, phaseId: string): Promise<Phase[]> {
  await projectExists(tx, projectId);
  const [row] = await tx`DELETE FROM project_phases WHERE id = ${phaseId} AND project_id = ${projectId} RETURNING position`;
  if (!row) throw new PhaseError('Fase non trovata', 404);
  // Posizioni contigue (il vincolo unico è differito: si rinumera in una passata).
  await tx`
    UPDATE project_phases p SET position = s.pos
    FROM (SELECT id, (row_number() OVER (ORDER BY position) - 1)::int AS pos FROM project_phases WHERE project_id = ${projectId}) s
    WHERE p.id = s.id AND p.position <> s.pos
  `;
  return listPhases(projectId, tx);
}

// ─── Proposta per i progetti di prima ───────────────────────────────

/** "M1: titolo", "F2 - titolo", "M 3. titolo" → prefisso e numero. */
const PREFIX_RE = /^\s*([A-Za-z]{1,3})\s?(\d{1,2})\s*[:.\-–—]\s*/;

export interface ProposedPhase {
  name: string;
  status: PhaseStatus;
  /** Prefisso d'origine (es. "M2"), se la fase nasce dai titoli dei task. */
  prefix: string | null;
  task_ids: string[];
  /** Titoli dei task (per l'anteprima). */
  tasks: Array<{ id: string; title: string; status: string }>;
}

export interface PhaseProposal {
  source: 'prefixes' | 'pipeline_steps';
  phases: ProposedPhase[];
  /** Passi di prima (pipeline_steps), mostrati come suggerimento di nomi. */
  steps: string[];
  unassigned_tasks: number;
}

function phaseStatusFromTasks(statuses: string[]): PhaseStatus {
  if (statuses.length && statuses.every((s) => s === 'done')) return 'completed';
  if (statuses.some((s) => s !== 'todo')) return 'active';
  return 'pending';
}

/**
 * Proposta di fasi per un progetto di prima (null se già organizzato o se
 * non c'è nulla da cui partire). Dai prefissi dei task quando ci sono (nomi
 * dai passi se sono tanti quanti i prefissi, altrimenti il prefisso stesso),
 * altrimenti dai passi.
 */
export async function buildPhaseProposal(projectId: string, tx: Tx = sql): Promise<PhaseProposal | null> {
  const [imp] = await tx`
    SELECT i.pipeline_steps, i.current_step,
           EXISTS (SELECT 1 FROM project_phases ph WHERE ph.project_id = i.project_id) AS has_phases
    FROM project_phase_import i
    WHERE i.project_id = ${projectId} AND i.applied_at IS NULL AND i.dismissed_at IS NULL
  `;
  if (!imp || imp.has_phases) return null;
  const steps = (Array.isArray(imp.pipeline_steps) ? imp.pipeline_steps : [])
    .map((s: unknown) => String(s ?? '').trim()).filter(Boolean) as string[];
  const tasks = await tx`
    SELECT id, title, status::text AS status FROM project_tasks
    WHERE project_id = ${projectId} AND parent_task_id IS NULL
    ORDER BY sort_order, created_at
  ` as Array<{ id: string; title: string; status: string }>;

  const groups = new Map<number, { letter: string; tasks: Array<{ id: string; title: string; status: string }> }>();
  let unassigned = 0;
  for (const t of tasks) {
    const m = PREFIX_RE.exec(t.title);
    if (!m) { unassigned++; continue; }
    const n = Number(m[2]);
    const g = groups.get(n) ?? { letter: m[1].toUpperCase(), tasks: [] };
    g.tasks.push(t);
    groups.set(n, g);
  }

  if (groups.size) {
    const ordered = [...groups.entries()].sort((a, b) => a[0] - b[0]);
    const useSteps = steps.length === ordered.length;
    return {
      source: 'prefixes',
      steps,
      unassigned_tasks: unassigned,
      phases: ordered.map(([n, g], i) => ({
        name: useSteps ? steps[i] : `${g.letter}${n}`,
        status: phaseStatusFromTasks(g.tasks.map((t) => t.status)),
        prefix: `${g.letter}${n}`,
        task_ids: g.tasks.map((t) => t.id),
        tasks: g.tasks,
      })),
    };
  }
  if (!steps.length) return null;
  const current = Number(imp.current_step) || 0;
  return {
    source: 'pipeline_steps',
    steps,
    unassigned_tasks: unassigned,
    phases: steps.map((name, i) => ({
      name,
      status: i < current ? 'completed' : i === current ? 'active' : 'pending',
      prefix: null,
      task_ids: [],
      tasks: [],
    })),
  };
}

export const applyProposalSchema = z.object({
  phases: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    status: z.enum(PHASE_STATUSES),
    task_ids: z.array(z.string().uuid()).max(500).default([]),
  }).strict()).min(1).max(30),
  /** Toglie "M1: " dai titoli dei task assegnati (default sì). */
  strip_prefixes: z.boolean().default(true),
}).strict();

/** Crea le fasi confermate, assegna i task, toglie i prefissi. */
export async function applyPhaseProposal(tx: Tx, projectId: string, input: z.infer<typeof applyProposalSchema>): Promise<Phase[]> {
  await projectExists(tx, projectId);
  const [existing] = await tx`SELECT 1 FROM project_phases WHERE project_id = ${projectId} LIMIT 1`;
  if (existing) throw new PhaseError('Il progetto ha già delle fasi', 409);
  const taskIds = input.phases.flatMap((p) => p.task_ids);
  if (new Set(taskIds).size !== taskIds.length) throw new PhaseError('Un task è assegnato a due fasi');
  if (taskIds.length) {
    const [{ n }] = await tx`SELECT count(*)::int AS n FROM project_tasks WHERE project_id = ${projectId} AND id IN ${tx(taskIds)}`;
    if (n !== taskIds.length) throw new PhaseError('Alcuni task non sono di questo progetto');
  }
  for (const [i, phase] of input.phases.entries()) {
    const [row] = await tx`
      INSERT INTO project_phases (project_id, position, name, status, completed_at)
      VALUES (${projectId}, ${i}, ${phase.name}, ${phase.status}, ${phase.status === 'completed' ? sql`now()` : null})
      RETURNING id
    `;
    if (phase.task_ids.length) {
      await tx`
        UPDATE project_tasks SET
          phase_id = ${row.id},
          title = CASE WHEN ${input.strip_prefixes} THEN regexp_replace(title, ${PREFIX_RE.source}, '') ELSE title END,
          updated_at = now()
        WHERE id IN ${tx(phase.task_ids)}
      `;
    }
  }
  await tx`UPDATE project_phase_import SET applied_at = now() WHERE project_id = ${projectId}`;
  return listPhases(projectId, tx);
}

export async function dismissPhaseProposal(projectId: string): Promise<void> {
  await sql`UPDATE project_phase_import SET dismissed_at = now() WHERE project_id = ${projectId} AND applied_at IS NULL`;
}
