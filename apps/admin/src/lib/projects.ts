/**
 * Progetti lato admin (fase 7): chiamate a /api/client-projects, chiavi di
 * cache e tab della scheda progetto.
 *
 * Dopo ogni mutation riuscita il MutationCache di main.tsx rinfresca tutte le
 * query a schermo: le chiavi qui servono a leggere e a invalidare in modo
 * mirato quando una scrittura non passa da useMutation.
 */

import { apiFetch } from '@/lib/api';
import type {
  ClientProjectsResponse,
  PhaseInput,
  PhaseProposal,
  PhaseStatus,
  ProjectDetail,
  ProjectDetailResponse,
  ProjectFilesResponse,
  ProjectMoneyResponse,
  ProjectPhase,
  ProjectProfitability,
  ProjectStatus,
  TrashedProject,
} from '@/types/projects';

// ─── Tab della scheda progetto ───────────────────────────────

export const PROJECT_TABS = ['lavoro', 'messaggi', 'file', 'soldi', 'note', 'portale'] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];
export const DEFAULT_PROJECT_TAB: ProjectTab = 'lavoro';

/**
 * Tab di prima (12) → tab di adesso (6). Le notifiche già salvate nel database
 * portano ancora questi valori in `?tab=`: vanno accettati per sempre.
 */
const LEGACY_PROJECT_TABS: Record<string, ProjectTab> = {
  tasks: 'lavoro',
  milestones: 'lavoro',
  consegne: 'file',
  'file-cliente': 'file',
  incassi: 'soldi',
  spese: 'soldi',
  profittabilita: 'soldi',
  notes: 'note',
  portal: 'portale',
  translations: 'portale',
  timeline: 'portale',
};

/** Tab da aprire per un valore di `?tab=` (nuovo, vecchio o assente). */
export function resolveProjectTab(raw: string | null | undefined): ProjectTab {
  if (!raw) return DEFAULT_PROJECT_TAB;
  if ((PROJECT_TABS as readonly string[]).includes(raw)) return raw as ProjectTab;
  return LEGACY_PROJECT_TABS[raw] ?? DEFAULT_PROJECT_TAB;
}

// ─── Chiavi di cache ───────────────────────────────

export const projectKeys = {
  list: ['client-projects'] as const,
  trash: ['client-projects', 'trash'] as const,
  detail: (id: string) => ['project-detail', id] as const,
  proposal: (id: string) => ['project-phase-proposal', id] as const,
  files: (id: string) => ['project-files', id] as const,
  money: (id: string) => ['money', 'project', id] as const,
  profitability: (id: string) => ['project-profitability', id] as const,
  internalNotes: (id: string) => ['project-comments', 'internal', id] as const,
  clientMessages: (id: string) => ['portal-admin-messages', id] as const,
};

// ─── Letture ───────────────────────────────

export const fetchProjects = (params: URLSearchParams): Promise<ClientProjectsResponse> =>
  apiFetch(`/api/client-projects?${params.toString()}`);

export const fetchProject = (id: string): Promise<ProjectDetailResponse> =>
  apiFetch(`/api/client-projects/${id}`);

export const fetchTrash = (): Promise<{ projects: TrashedProject[] }> =>
  apiFetch('/api/client-projects/trash');

export const fetchPhaseProposal = (id: string): Promise<{ proposal: PhaseProposal | null }> =>
  apiFetch(`/api/client-projects/${id}/phases/proposal`);

export const fetchProjectFiles = (id: string): Promise<ProjectFilesResponse> =>
  apiFetch(`/api/client-projects/${id}/files`);

export const fetchProjectMoney = (id: string): Promise<ProjectMoneyResponse> =>
  apiFetch(`/api/client-projects/${id}/money`);

export const fetchProfitability = (id: string): Promise<ProjectProfitability> =>
  apiFetch(`/api/client-projects/${id}/profitability`);

// ─── Scritture ───────────────────────────────

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export interface ApplyProposalInput {
  phases: Array<{ name: string; status: PhaseStatus; task_ids: string[] }>;
  strip_prefixes: boolean;
}

export const projectApi = {
  /** Cambia stato: solo lungo `allowed_transitions` (409 altrimenti). */
  changeStatus: (id: string, status: ProjectStatus): Promise<{ change: { from: ProjectStatus; to: ProjectStatus }; project: ProjectDetail }> =>
    apiFetch(`/api/client-projects/${id}/status`, json('POST', { status })),

  update: (id: string, fields: Record<string, unknown>): Promise<{ project: ProjectDetail }> =>
    apiFetch(`/api/client-projects/${id}`, json('PUT', fields)),

  /** "Elimina": nel cestino, ripristinabile per 30 giorni. */
  trash: (id: string): Promise<{ success: boolean; id: string; deleted_at: string }> =>
    apiFetch(`/api/client-projects/${id}`, json('DELETE')),

  restore: (id: string): Promise<{ project: ProjectDetail }> =>
    apiFetch(`/api/client-projects/${id}/restore`, json('POST')),

  /** Eliminazione definitiva (solo dal cestino). */
  purge: (id: string): Promise<{ purged: { id: string; name: string; files_deleted: number; files_failed: number } }> =>
    apiFetch(`/api/client-projects/${id}/purge`, json('DELETE')),

  createPhase: (id: string, input: PhaseInput & { name: string }): Promise<{ phase: ProjectPhase; phases: ProjectPhase[] }> =>
    apiFetch(`/api/client-projects/${id}/phases`, json('POST', input)),

  updatePhase: (id: string, phaseId: string, patch: PhaseInput): Promise<{ phases: ProjectPhase[] }> =>
    apiFetch(`/api/client-projects/${id}/phases/${phaseId}`, json('PATCH', patch)),

  deletePhase: (id: string, phaseId: string): Promise<{ phases: ProjectPhase[] }> =>
    apiFetch(`/api/client-projects/${id}/phases/${phaseId}`, json('DELETE')),

  reorderPhases: (id: string, ids: string[]): Promise<{ phases: ProjectPhase[] }> =>
    apiFetch(`/api/client-projects/${id}/phases/order`, json('PUT', { ids })),

  applyProposal: (id: string, input: ApplyProposalInput): Promise<{ phases: ProjectPhase[] }> =>
    apiFetch(`/api/client-projects/${id}/phases/proposal/apply`, json('POST', input)),

  dismissProposal: (id: string): Promise<{ success: boolean }> =>
    apiFetch(`/api/client-projects/${id}/phases/proposal/dismiss`, json('POST')),

  /** Associa al progetto un file del cliente caricato senza progetto. */
  linkUpload: (uploadId: string, projectId: string | null): Promise<unknown> =>
    apiFetch(`/api/portal-admin/uploads/${uploadId}`, json('PATCH', { project_id: projectId })),
};

// ─── Formattazione ───────────────────────────────

/** 'AAAA-MM-GG' (o timestamp) → "12 mar 2026"; vuoto → "—". */
export function formatProjectDate(value: string | null | undefined, options?: Intl.DateTimeFormatOptions): string {
  if (!value) return '—';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  if (Number.isNaN(day.getTime())) return '—';
  return day.toLocaleDateString('it-IT', options ?? { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Giorni interi da oggi a una data (negativi: nel passato). */
export function daysUntil(value: string | null | undefined): number | null {
  if (!value) return null;
  const target = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}
