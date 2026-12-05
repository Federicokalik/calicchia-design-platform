// Tipi dei progetti dei clienti (scheda progetto, elenco, kanban dei task).
// Base: database/migrations/009_client_projects.sql; stati, fasi, canali dei
// messaggi e cestino dalla 184 (fase 7).

export type ProjectType = 'website' | 'landing_page' | 'ecommerce' | 'maintenance' | 'website_template' | 'consulting' | 'other';
export type ProjectCategory = 'grafica' | 'web' | 'ecommerce' | 'webapp' | 'marketing' | 'consulenza';

/**
 * Stati del progetto (macchina a stati di apps/api/src/lib/projects/status.ts).
 * I passaggi ammessi li dà l'API (`allowed_transitions`): l'admin non li
 * ricalcola. Da non confondere con gli stati dei task (TaskStatus).
 */
export const PROJECT_STATUSES = ['draft', 'active', 'review', 'completed', 'on_hold', 'cancelled'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
/** Stati "in lavorazione": KPI, scadenze, progetti attivi. */
export const WORKING_PROJECT_STATUSES: readonly string[] = ['active', 'review'];
/** Stati in cui il cliente vede il progetto nel portale (se visible_to_client). */
export const PORTAL_PROJECT_STATUSES: readonly string[] = ['active', 'review', 'completed'];

export type TaskStatus = 'todo' | 'in_progress' | 'review' | 'done' | 'blocked';

export const PHASE_STATUSES = ['pending', 'active', 'completed'] as const;
export type PhaseStatus = (typeof PHASE_STATUSES)[number];

export interface ClientProject {
  id: string;
  customer_id: string;
  collaborator_id: string | null;
  assigned_to: string | null;
  subscription_id: string | null;
  name: string;
  description: string | null;
  project_type: ProjectType;
  project_category: ProjectCategory | null;
  status: ProjectStatus;
  priority: number;
  start_date: string | null;
  target_end_date: string | null;
  actual_end_date: string | null;
  budget_amount: number | null;
  estimated_hours: number | null;
  actual_hours: number;
  hourly_rate: number | null;
  currency: string;
  staging_url: string | null;
  production_url: string | null;
  repo_url: string | null;
  figma_url: string | null;
  progress_percentage: number;
  visible_to_client: boolean;
  client_notes: string | null;
  internal_notes?: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

// View with computed stats
export interface ClientProjectView extends ClientProject {
  customer_name: string | null;
  customer_company: string | null;
  customer_email: string | null;
  assignee_email: string | null;
  collaborator_name: string | null;
  collaborator_company: string | null;
  collaborator_email: string | null;
  status_changed_at: string | null;
  total_tasks: number;
  completed_tasks: number;
  total_phases: number;
  completed_phases: number;
  /** Nome della prima fase attiva. */
  current_phase: string | null;
  is_overdue: boolean;
}

export interface StatusSuggestion {
  to: ProjectStatus;
  reason: string;
}

/** Progetto di GET /api/client-projects/:id: la vista più lo stato "vivo". */
export interface ProjectDetail extends ClientProjectView {
  /** Almeno un preventivo collegato (senza: lavoro "esterno"). */
  has_quote: boolean;
  /** Progetto di prima con passi o prefissi "M1:" da organizzare in fasi. */
  has_phase_proposal: boolean;
  /** Stati raggiungibili da quello attuale. */
  allowed_transitions: ProjectStatus[];
  /** Passaggio che il sistema propone (mai applicato da solo). */
  status_suggestion: StatusSuggestion | null;
}

export interface ProjectPhase {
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

export interface PhaseInput {
  name?: string;
  status?: PhaseStatus;
  starts_on?: string | null;
  due_on?: string | null;
  visible_to_client?: boolean;
}

export interface ProposedPhase {
  name: string;
  status: PhaseStatus;
  /** Prefisso d'origine (es. "M2") se la fase nasce dai titoli dei task. */
  prefix: string | null;
  task_ids: string[];
  tasks: Array<{ id: string; title: string; status: TaskStatus }>;
}

export interface PhaseProposal {
  source: 'prefixes' | 'pipeline_steps';
  phases: ProposedPhase[];
  /** Passi di prima (pipeline_steps): suggerimenti per i nomi. */
  steps: string[];
  unassigned_tasks: number;
}

/** Progetto nel cestino (GET /api/client-projects/trash). */
export interface TrashedProject {
  id: string;
  name: string;
  status: ProjectStatus;
  customer_id: string;
  customer_name: string | null;
  deleted_at: string;
  /** Data dell'eliminazione definitiva automatica (30 giorni dopo). */
  purge_on: string;
}

export const PAYMENT_METHODS = [
  'bank_transfer', 'cash', 'check', 'paypal', 'stripe', 'revolut', 'other',
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  bank_transfer: 'Bonifico',
  cash: 'Contanti',
  check: 'Assegno',
  paypal: 'PayPal',
  stripe: 'Stripe',
  revolut: 'Revolut',
  other: 'Altro',
};

export const PAYMENT_METHOD_COLORS: Record<PaymentMethod, string> = {
  bank_transfer: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  cash: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
  check: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
  paypal: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300',
  stripe: 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300',
  revolut: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  other: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
};

export type ProjectPreviewProvider = 'netlify' | 'vercel' | 'wordpress' | 'custom';
export type ProjectPreviewStatus = 'draft' | 'review' | 'approved' | 'archived';

export const PREVIEW_PROVIDER_LABELS: Record<ProjectPreviewProvider, string> = {
  netlify: 'Netlify',
  vercel: 'Vercel',
  wordpress: 'WordPress',
  custom: 'Altro',
};

export const PREVIEW_STATUS_LABELS: Record<ProjectPreviewStatus, string> = {
  draft: 'Bozza',
  review: 'Da rivedere',
  approved: 'Approvata',
  archived: 'Archiviata',
};

export interface ProjectPreview {
  id: string;
  project_id: string;
  title: string;
  url: string;
  provider: ProjectPreviewProvider;
  status: ProjectPreviewStatus;
  visible_to_client: boolean;
  sort_order: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectTask {
  id: string;
  project_id: string;
  phase_id: string | null;
  parent_task_id: string | null;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: number;
  assigned_to: string | null;
  due_date: string | null;
  estimated_hours: number | null;
  actual_hours: number;
  checklist: ChecklistItem[];
  visible_to_client: boolean;
  sort_order: number;
  tags: string[];
  source: 'admin' | 'client';
  request_category: 'bug' | 'feature' | 'change' | 'support' | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  // Joined fields (optional, from API)
  assignee_email?: string;
  phase_name?: string | null;
  project_name?: string;
  customer_name?: string;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface TimeEntry {
  id: string;
  project_id: string;
  task_id: string | null;
  user_id: string;
  start_time: string;
  end_time: string | null;
  duration_minutes: number | null;
  description: string | null;
  is_billable: boolean;
  is_billed: boolean;
  invoice_id: string | null;
  created_at: string;
  updated_at: string;
  // Joined fields
  project_name?: string;
  task_title?: string;
  user_email?: string;
  customer_name?: string;
}

/** 'client': conversazione col cliente (portale); 'internal': note interne. */
export type CommentChannel = 'client' | 'internal';

export interface ProjectComment {
  id: string;
  project_id: string;
  task_id: string | null;
  user_id: string | null;
  content: string;
  channel: CommentChannel;
  attachments: CommentAttachment[] | null;
  created_at: string;
  updated_at: string;
  // Joined
  user_email?: string | null;
}

export interface CommentAttachment {
  url: string;
  name: string;
  type?: string;
  size?: number;
}

// API response types
export interface ClientProjectsStats {
  total: number;
  /** In corso + in revisione. */
  active: number;
  draft: number;
  review: number;
  on_hold: number;
  completed: number;
  cancelled: number;
  overdue: number;
}

export interface ClientProjectsResponse {
  projects: ClientProjectView[];
  count: number;
  stats: ClientProjectsStats;
}

export interface ProjectDetailResponse {
  project: ProjectDetail;
  tasks: ProjectTask[];
  phases: ProjectPhase[];
}

// ─── File del progetto (GET /api/client-projects/:id/files) ───────────────

export interface ProjectUploadFile {
  id: string;
  original_name: string;
  content_type: string;
  size: number | string;
  status: 'completed';
  uploaded_at: string;
}

export interface ProjectDeliverableFile {
  id: string;
  title: string;
  status: string;
  quote_id: string | null;
  created_at: string;
  version_id: string | null;
  version_number: number | null;
  file_url: string | null;
  file_name: string | null;
  file_size: number | string | null;
  mime_type: string | null;
  preview_url: string | null;
  version_created_at: string | null;
  versions: number;
}

export interface ProjectPreviewFile {
  id: string;
  title: string;
  url: string;
  provider: ProjectPreviewProvider;
  status: ProjectPreviewStatus;
  visible_to_client: boolean;
  created_at: string;
}

export interface ProjectReportFile {
  id: string;
  title: string;
  month: number;
  year: number;
  pdf_url: string | null;
  published_at: string | null;
}

export interface ProjectFilesResponse {
  uploads: ProjectUploadFile[];
  deliverables: ProjectDeliverableFile[];
  previews: ProjectPreviewFile[];
  reports: ProjectReportFile[];
  /** File dello stesso cliente senza progetto, da associare. */
  unlinked_uploads: ProjectUploadFile[];
}

// ─── Soldi del progetto (GET /api/client-projects/:id/money) ──────────────
// Importi in centesimi, tranne expenses.amount e quotes.total (in euro).

export interface ProjectMoneySummary {
  budget_cents: number | null;
  currency: string;
  collected_cents: number;
  outstanding_cents: number;
  overdue_cents: number;
  invoiced_cents: number;
  expenses_cents: number;
}

export interface ProjectMoneyReceivable {
  id: string;
  description: string;
  amount_cents: number;
  due_on: string | null;
  kind: string;
  quote_id: string | null;
  proforma_id: string | null;
  allocated_cents: number;
  outstanding_cents: number;
  status: 'open' | 'partial' | 'paid' | 'overdue' | 'cancelled';
}

export interface ProjectMoneyPayment {
  id: string;
  amount_cents: number;
  refunded_cents: number | null;
  net_cents: number;
  received_on: string;
  method: string;
  source: string;
  description: string | null;
}

export interface ProjectMoneyInvoice {
  id: string;
  document_type: 'TD01' | 'TD04';
  status: string;
  number: string | null;
  issue_date: string | null;
  total_cents: number;
  sdi_state: string | null;
}

export interface ProjectMoneyExpense {
  id: string;
  occurred_on: string;
  vendor: string | null;
  amount: number | string;
  category: string;
  description: string | null;
}

export interface ProjectMoneyQuote {
  id: string;
  title: string;
  status: string;
  total: number | string | null;
  signed_at: string | null;
  created_at: string;
}

export interface ProjectMoneyResponse {
  summary: ProjectMoneySummary;
  receivables: ProjectMoneyReceivable[];
  payments: ProjectMoneyPayment[];
  invoices: ProjectMoneyInvoice[];
  expenses: ProjectMoneyExpense[];
  quotes: ProjectMoneyQuote[];
}

/** GET /api/client-projects/:id/profitability (importi in euro). */
export interface ProjectProfitability {
  project_id: string;
  currency: string;
  hourly_rate_eur: number;
  hourly_rate_source: 'project' | 'freelancer_default' | 'hardcoded_fallback';
  quoted_eur: number;
  time_cost_eur: number;
  expenses_eur: number;
  net_eur: number;
  hours_billable: number;
  hours_non_billable: number;
  hours_total: number;
  running_timers: number;
}

// Kanban board types
export interface KanbanColumn {
  id: TaskStatus;
  title: string;
  color: string;
  tasks: ProjectTask[];
}

export const TASK_STATUS_CONFIG: Record<TaskStatus, { label: string; color: string; bgColor: string }> = {
  todo: { label: 'Da fare', color: 'text-slate-600', bgColor: 'bg-slate-100 dark:bg-slate-800' },
  in_progress: { label: 'In corso', color: 'text-blue-600', bgColor: 'bg-blue-100 dark:bg-blue-900/30' },
  review: { label: 'In revisione', color: 'text-amber-600', bgColor: 'bg-amber-100 dark:bg-amber-900/30' },
  done: { label: 'Completato', color: 'text-green-600', bgColor: 'bg-green-100 dark:bg-green-900/30' },
  blocked: { label: 'Bloccato', color: 'text-red-600', bgColor: 'bg-red-100 dark:bg-red-900/30' },
};

type StatusVariant = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

/**
 * Etichette e colori degli stati del progetto: le stesse dell'API
 * (STATUS_LABELS) e del portale. `variant` per il Badge (token --status-*),
 * `color` per le superfici con colori Tailwind (colonne del kanban,
 * StatusBadge), `bar` per le barre del Gantt.
 */
export const PROJECT_STATUS_CONFIG: Record<ProjectStatus, { label: string; variant: StatusVariant; color: string; bar: string; hint: string }> = {
  draft: {
    label: 'Bozza',
    variant: 'neutral',
    color: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    bar: 'bg-slate-400',
    hint: 'Non ancora avviato: il cliente non lo vede nel portale.',
  },
  active: {
    label: 'In corso',
    variant: 'info',
    color: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
    bar: 'bg-blue-500',
    hint: 'Si lavora: il cliente lo segue nel portale.',
  },
  review: {
    label: 'In revisione',
    variant: 'warning',
    color: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
    bar: 'bg-amber-500',
    hint: 'Lavoro consegnato, in attesa del riscontro del cliente.',
  },
  completed: {
    label: 'Concluso',
    variant: 'success',
    color: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
    bar: 'bg-emerald-500',
    hint: 'Chiuso: resta visibile al cliente nel portale.',
  },
  on_hold: {
    label: 'In pausa',
    variant: 'neutral',
    color: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
    bar: 'bg-zinc-400',
    hint: 'Fermo: sparisce dal portale finché non riparte.',
  },
  cancelled: {
    label: 'Annullato',
    variant: 'danger',
    color: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300',
    bar: 'bg-red-400',
    hint: 'Non si fa più: si può riaprire come bozza.',
  },
};

/** Etichetta di uno stato del progetto (uno sconosciuto si mostra com'è). */
export function projectStatusLabel(status: string | null | undefined): string {
  if (!status) return '—';
  return PROJECT_STATUS_CONFIG[status as ProjectStatus]?.label ?? status;
}

/** Il passaggio verso uno stato, come azione (menu dello stato, proposte). */
export const PROJECT_TRANSITION_LABELS: Record<ProjectStatus, string> = {
  draft: 'Riporta in bozza',
  active: 'Metti in corso',
  review: 'Manda in revisione',
  completed: 'Concludi',
  on_hold: 'Metti in pausa',
  cancelled: 'Annulla il progetto',
};

export const PHASE_STATUS_CONFIG: Record<PhaseStatus, { label: string; variant: StatusVariant }> = {
  pending: { label: 'Da iniziare', variant: 'neutral' },
  active: { label: 'In corso', variant: 'info' },
  completed: { label: 'Conclusa', variant: 'success' },
};

export const PROJECT_TYPE_LABELS: Record<ProjectType, string> = {
  website: 'Sito Web',
  landing_page: 'Landing Page',
  ecommerce: 'E-Commerce',
  maintenance: 'Manutenzione',
  website_template: 'Template sito',
  consulting: 'Consulenza',
  other: 'Altro',
};

export const PROJECT_CATEGORY_LABELS: Record<ProjectCategory, string> = {
  grafica: 'Grafica & Design',
  web: 'Siti Web',
  ecommerce: 'E-Commerce',
  webapp: 'Web App',
  marketing: 'Marketing & Campagne',
  consulenza: 'Consulenza & Strategia',
};

export const PROJECT_CATEGORY_COLORS: Record<ProjectCategory, string> = {
  grafica: 'bg-pink-100 text-pink-700 dark:bg-pink-900/30 dark:text-pink-300',
  web: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  ecommerce: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
  webapp: 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300',
  marketing: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300',
  consulenza: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300',
};

export type RequestCategory = 'bug' | 'feature' | 'change' | 'support';
export type TaskSource = 'admin' | 'client';

export const REQUEST_CATEGORY_CONFIG: Record<RequestCategory, { label: string; color: string; bgColor: string }> = {
  bug: { label: 'Bug', color: 'text-red-600', bgColor: 'bg-red-100 dark:bg-red-900/30' },
  feature: { label: 'Funzionalità', color: 'text-emerald-600', bgColor: 'bg-emerald-100 dark:bg-emerald-900/30' },
  change: { label: 'Modifica', color: 'text-blue-600', bgColor: 'bg-blue-100 dark:bg-blue-900/30' },
  support: { label: 'Supporto', color: 'text-violet-600', bgColor: 'bg-violet-100 dark:bg-violet-900/30' },
};

export const SOURCE_CONFIG: Record<TaskSource, { label: string; color: string; bgColor: string }> = {
  admin: { label: 'Admin', color: 'text-slate-600', bgColor: 'bg-slate-100 dark:bg-slate-800' },
  client: { label: 'Cliente', color: 'text-amber-600', bgColor: 'bg-amber-100 dark:bg-amber-900/30' },
};
