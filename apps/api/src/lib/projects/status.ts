/**
 * Stati del progetto (fase 7, migrazione 184).
 *
 *   draft ──► active ──► review ──► completed
 *     │         │  ▲        │          │
 *     │         ▼  │        ▼          ▼ (riapri)
 *     │       on_hold ◄─────┘        active
 *     ▼
 *   cancelled (da qualunque stato non concluso; si riapre in draft)
 *
 * Il sistema PROPONE i passaggi (suggestTransition) e non cambia mai lo
 * stato da solo: lo fa l'admin, e solo lungo le frecce sopra.
 * Il portale mostra soltanto active, review e completed.
 */

import { sql } from '../../db';
import type { Tx } from '../money/ledger';

export const PROJECT_STATUSES = ['draft', 'active', 'review', 'completed', 'on_hold', 'cancelled'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Stati che il cliente vede nel portale. */
export const PORTAL_STATUSES: readonly ProjectStatus[] = ['active', 'review', 'completed'];
/** Stati "in lavorazione" (KPI, Oggi, scadenze). */
export const WORKING_STATUSES: readonly ProjectStatus[] = ['active', 'review'];

export const STATUS_LABELS: Record<ProjectStatus, string> = {
  draft: 'Bozza',
  active: 'In corso',
  review: 'In revisione',
  completed: 'Concluso',
  on_hold: 'In pausa',
  cancelled: 'Annullato',
};

const TRANSITIONS: Record<ProjectStatus, readonly ProjectStatus[]> = {
  draft: ['active', 'cancelled'],
  active: ['review', 'on_hold', 'completed', 'cancelled'],
  review: ['active', 'completed', 'on_hold', 'cancelled'],
  on_hold: ['active', 'cancelled'],
  completed: ['active'],
  cancelled: ['draft'],
};

export class ProjectStatusError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 409) {
    super(message);
    this.name = 'ProjectStatusError';
  }
}

export function isProjectStatus(v: unknown): v is ProjectStatus {
  return typeof v === 'string' && (PROJECT_STATUSES as readonly string[]).includes(v);
}

export function allowedTransitions(from: ProjectStatus): readonly ProjectStatus[] {
  return TRANSITIONS[from] ?? [];
}

export function canTransition(from: ProjectStatus, to: ProjectStatus): boolean {
  return from === to || allowedTransitions(from).includes(to);
}

/**
 * Cambia lo stato (riga bloccata). Concluso: data di fine reale se mancava;
 * riaperto: la data di fine reale si azzera.
 */
export async function changeProjectStatus(tx: Tx, projectId: string, to: ProjectStatus): Promise<{ from: ProjectStatus; to: ProjectStatus }> {
  const [row] = await tx`SELECT status FROM client_projects WHERE id = ${projectId} AND deleted_at IS NULL FOR UPDATE`;
  if (!row) throw new ProjectStatusError('Progetto non trovato', 404);
  const from = row.status as ProjectStatus;
  if (from === to) return { from, to };
  if (!canTransition(from, to)) {
    throw new ProjectStatusError(`Da "${STATUS_LABELS[from]}" non si passa a "${STATUS_LABELS[to]}"`);
  }
  await tx`
    UPDATE client_projects SET
      status = ${to},
      status_changed_at = now(),
      actual_end_date = CASE
        WHEN ${to}::text = 'completed' THEN COALESCE(actual_end_date, (now() AT TIME ZONE 'Europe/Rome')::date)
        WHEN ${from}::text = 'completed' THEN NULL
        ELSE actual_end_date END,
      start_date = CASE WHEN ${to}::text = 'active' THEN COALESCE(start_date, (now() AT TIME ZONE 'Europe/Rome')::date) ELSE start_date END,
      updated_at = now()
    WHERE id = ${projectId}
  `;
  return { from, to };
}

export interface StatusSuggestion {
  to: ProjectStatus;
  reason: string;
}

/** Passaggio che conviene proporre all'admin (mai applicato da solo). */
export async function suggestTransition(projectId: string, tx: Tx = sql): Promise<StatusSuggestion | null> {
  const [p] = await tx`
    SELECT cp.status,
      (SELECT count(*)::int FROM project_tasks t WHERE t.project_id = cp.id) AS tasks,
      (SELECT count(*)::int FROM project_tasks t WHERE t.project_id = cp.id AND t.status = 'done') AS done,
      (SELECT count(*)::int FROM project_phases ph WHERE ph.project_id = cp.id) AS phases,
      (SELECT count(*)::int FROM project_phases ph WHERE ph.project_id = cp.id AND ph.status = 'completed') AS phases_done,
      EXISTS (SELECT 1 FROM quotes q WHERE q.project_id = cp.id AND q.status = 'signed') AS signed
    FROM client_projects cp WHERE cp.id = ${projectId} AND cp.deleted_at IS NULL
  `;
  if (!p) return null;
  const allTasksDone = p.tasks > 0 && p.done === p.tasks;
  const allPhasesDone = p.phases > 0 && p.phases_done === p.phases;
  switch (p.status as ProjectStatus) {
    case 'draft':
      return p.signed ? { to: 'active', reason: 'Il preventivo è firmato: si può avviare il lavoro' } : null;
    case 'active':
      if (allPhasesDone || allTasksDone) return { to: 'review', reason: allPhasesDone ? 'Tutte le fasi sono concluse: mandare in revisione?' : 'Tutti i task sono chiusi: mandare in revisione?' };
      return null;
    case 'review':
      return allTasksDone || allPhasesDone ? { to: 'completed', reason: 'Lavoro chiuso: concludere il progetto?' } : null;
    default:
      return null;
  }
}
