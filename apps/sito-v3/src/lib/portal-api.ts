import { cookies } from 'next/headers';

const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL ??
  process.env.PORTAL_API_URL ??
  'http://localhost:3001'
).replace(/\/$/, '');
const PORTAL_PREFIX = `${API_BASE}/api/portal`;

export class PortalUnauthorizedError extends Error {
  constructor(public path: string) {
    super('Portal session unauthorized');
    this.name = 'PortalUnauthorizedError';
  }
}

/**
 * Sollevato quando la sessione e' valida ma il role non ha accesso all'endpoint
 * (es. un collaboratore che hitta una route `portalClientAuth`). Audit
 * B-003 + B-020: prima diventava `Error` generico e le pagine catch lo
 * trattavano come 500 — ora le pagine possono riconoscerlo e redirect a
 * `/clienti/progetti`.
 */
export class PortalForbiddenError extends Error {
  constructor(public path: string) {
    super('Portal access forbidden for this role');
    this.name = 'PortalForbiddenError';
  }
}

/**
 * Sollevato da `requirePortalAccess()` quando il customer e` autenticato ma
 * non ha ancora accettato T&C+DPA per le versioni correnti (vedi
 * `apps/api/src/lib/legal-versions.ts`). Le page.tsx del portale catturano
 * questo errore e fanno `redirect('/clienti/accettazione-legale')`.
 */
export class LegalAcceptanceRequiredError extends Error {
  constructor(public missing: string[]) {
    super(`Legal acceptance required for: ${missing.join(', ')}`);
    this.name = 'LegalAcceptanceRequiredError';
  }
}

export interface LegalDocumentInfo {
  slug: 'termini-e-condizioni' | 'dpa-clienti';
  version: string;
  title: string;
  url: string;
}

export interface LegalStatusResponse {
  requires_acceptance: boolean;
  missing: string[];
  reason: 'never_accepted' | 'version_changed' | null;
  quote_bypass: boolean;
  documents: LegalDocumentInfo[];
}

export interface PortalCustomer {
  id: string;
  role?: 'client' | 'collaborator';
  email: string | null;
  contact_name: string | null;
  company_name: string | null;
  portal_logo: string | null;
}

export interface PortalDashboardStats {
  active_projects: number;
  total_pending: number;
  open_invoices: number;
}

export interface PortalTimelineEvent {
  id: string;
  type: string;
  title: string;
  description: string | null;
  action_required?: boolean;
  action_type?: string | null;
  action_target_id?: string | null;
  is_read?: boolean;
  actor_type?: string | null;
  created_at: string;
  project_id?: string | null;
  project_name?: string | null;
}

export interface PortalDashboard {
  stats: PortalDashboardStats;
  pending_actions: PortalTimelineEvent[];
  recent_activity: PortalTimelineEvent[];
}

/** Fase del progetto visibile al cliente (fase 7: sostituisce passi e milestone). */
export interface PortalPhase {
  id: string;
  position: number;
  name: string;
  status: 'pending' | 'active' | 'completed';
  starts_on: string | null;
  due_on: string | null;
  completed_at: string | null;
  total_tasks: number;
  done_tasks: number;
}

export interface PortalDeliverableVersion {
  id: string;
  file_url: string | null;
  file_name: string | null;
  preview_url: string | null;
  version_number: number;
  is_current: boolean;
  notes: string | null;
  uploaded_at: string | null;
}

export interface PortalDeliverable {
  id: string;
  title: string;
  description: string | null;
  deliverable_type: string | null;
  status: string;
  revision_count: number;
  revision_limit: number | null;
  due_date: string | null;
  delivered_at: string | null;
  approved_at: string | null;
  versions: PortalDeliverableVersion[];
}

export interface PortalProjectPreview {
  id: string;
  project_id: string;
  title: string;
  url: string;
  provider: 'netlify' | 'vercel' | 'wordpress' | 'custom';
  status: 'draft' | 'review' | 'approved' | 'archived';
  visible_to_client: boolean;
  sort_order: number;
  notes: string | null;
  created_at: string | null;
  updated_at: string | null;
  is_legacy?: boolean;
}

export interface PortalProject {
  id: string;
  name: string;
  description?: string | null;
  status: string;
  progress_percentage: number | null;
  client_notes: string | null;
  project_type: string | null;
  staging_url: string | null;
  production_url?: string | null;
  /** Elenco: fasi visibili (totali e concluse) e nome della fase corrente. */
  total_phases?: number | null;
  completed_phases?: number | null;
  current_phase?: string | null;
  start_date: string | null;
  target_end_date: string | null;
  actual_end_date?: string | null;
  company_name: string | null;
  contact_name: string | null;
  pending_deliverables?: number;
  unread_messages?: number;
  phases?: PortalPhase[];
  deliverables?: PortalDeliverable[];
  previews?: PortalProjectPreview[];
}

export interface PortalReport {
  id: string;
  title: string;
  month: number;
  year: number;
  summary: string | null;
  data?: PortalReportData | null;
  pdf_url: string | null;
  published_at: string | null;
  project_id: string | null;
  project_name: string | null;
}

export interface PortalReportMetric {
  label: string;
  value: string | number;
  previous?: string | number | null;
  delta?: string | number | null;
}

export interface PortalReportSection {
  title: string;
  body?: string;
  rows?: Array<Record<string, string | number | null>>;
}

export interface PortalReportData {
  metrics?: PortalReportMetric[];
  sections?: PortalReportSection[];
  rows?: Array<Record<string, string | number | null>>;
  [key: string]: unknown;
}

export interface PortalFile {
  id: string;
  key: string;
  original_name: string;
  content_type: string;
  size: number;
  status: string;
  project_id: string | null;
  uploaded_at: string;
  project_name: string | null;
}

export function getMediaUrl(key: string): string {
  return `${API_BASE}/media/${key}`;
}

export interface PortalInvoice {
  id: string;
  invoice_number: string;
  status: string;
  subtotal: number;
  tax_amount: number;
  total: number;
  amount_paid?: number;
  amount_due?: number;
  currency?: string;
  issue_date: string | null;
  due_date: string | null;
  paid_at?: string | null;
  payment_status: string | null;
  line_items: unknown;
  notes?: string | null;
  stripe_hosted_invoice_url: string | null;
  stripe_invoice_pdf: string | null;
  /** Fase 8: 'einvoice' = fattura elettronica (PDF di cortesia), 'legacy' = storico. */
  source?: 'einvoice' | 'legacy';
  /** TD01 fattura, TD04 nota di credito. */
  document_type?: string;
  pdf_url?: string | null;
  stamp_duty?: number;
}

export interface PortalQuote {
  id: string;
  quote_number: string | null;
  title: string;
  status: 'sent' | 'viewed' | 'signed' | string;
  total: number;
  currency: string;
  valid_until: string | null;
  sent_at: string | null;
  viewed_at: string | null;
  signed_at: string | null;
  signer_name: string | null;
  created_at: string;
  /** Tokenized OTP sign/view page (admin-hosted) — same link sent via email/WhatsApp. */
  sign_url: string;
}

export interface PortalInvoiceLineItem {
  description: string;
  quantity?: number;
  unit_price?: number;
  total?: number;
  [key: string]: unknown;
}

// Audit B-016: payment_links rows in DB can carry any of 4 providers
// (mig 030 CHECK). The PORTAL pay endpoint
// (apps/api/src/routes/portal/invoices.ts:111) only accepts 'stripe' |
// 'paypal' on /pay — the UI was rendering revolut / bank_transfer buttons
// that the server then rejected. Two distinct types:
//   - PortalPaymentProvider: the action surface (POST /pay)
//   - PortalPaymentLinkProvider: the read surface (existing payment_links)
export type PortalPaymentProvider = 'stripe' | 'paypal';
export type PortalPaymentLinkProvider = 'stripe' | 'paypal' | 'revolut' | 'bank_transfer';

export interface PortalPaymentLink {
  id: string;
  provider: PortalPaymentLinkProvider;
  checkout_url: string | null;
  status: 'pending' | 'active' | 'paid' | 'expired' | 'cancelled' | 'refunded' | 'partially_refunded';
  amount: number;
  currency: string;
}

export interface PortalPaymentSchedule {
  id: string;
  title: string;
  schedule_type: 'deposit' | 'milestone' | 'balance' | 'installment';
  amount: number;
  currency: string;
  due_date: string | null;
  status: 'pending' | 'due' | 'paid' | 'partial' | 'overdue' | 'cancelled';
  paid_amount: number;
  paid_at: string | null;
  project: { id: string | null; name: string | null } | null;
  quote: { id: string | null; quote_number: string | null; title: string | null } | null;
  payment_links: PortalPaymentLink[];
}

export interface PortalSubscription {
  id: string;
  provider: 'stripe' | 'paypal';
  name: string;
  amount: number;
  currency: string;
  billing_interval: 'month' | 'year' | string;
  status: string;
  start_date: string | null;
  current_period_end: string | null;
  next_billing_date: string | null;
  canceled_at: string | null;
  auto_renew: boolean;
}

export interface PortalInvoiceTotals {
  total_paid: number;
  total_pending: number;
}

export interface PortalRenewal {
  id: string;
  name: string;
  description: string | null;
  amount: number | null;
  currency: string | null;
  billing_interval: string;
  status: string;
  auto_renew: boolean;
  next_billing_date: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  renewal_type: 'subscription' | 'domain';
  ssl_status?: string | null;
  ssl_expiration?: string | null;
  registrar?: string | null;
}

export interface PortalMessage {
  id: string;
  project_id?: string;
  content: string;
  sender_name: string;
  sender_type: 'client' | 'admin' | 'collaborator';
  attachments?: unknown;
  created_at: string;
  updated_at?: string | null;
}

interface PortalListResponse<T, K extends string> {
  [key: string]: T[] | unknown;
}

async function authedFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const cookieStore = await cookies();
  const cookieHeader = cookieStore.toString();
  const headers = new Headers(init.headers);

  if (!headers.has('Content-Type') && init.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  if (cookieHeader) headers.set('Cookie', cookieHeader);

  const res = await fetch(`${PORTAL_PREFIX}${path}`, {
    ...init,
    headers,
    cache: 'no-store',
  });

  if (res.status === 401) throw new PortalUnauthorizedError(path);
  if (res.status === 403) throw new PortalForbiddenError(path);
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Portal API ${path} returned ${res.status}: ${txt.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

async function authedFetchNullable<T>(path: string, init: RequestInit = {}): Promise<T | null> {
  try {
    return await authedFetch<T>(path, init);
  } catch (error) {
    if (error instanceof Error && error.message.includes(' returned 404:')) return null;
    throw error;
  }
}

export async function getCustomer(): Promise<PortalCustomer | null> {
  const data = await authedFetchNullable<{ customer: PortalCustomer }>('/me');
  return data?.customer ?? null;
}

export async function getLegalStatus(): Promise<LegalStatusResponse> {
  return authedFetch<LegalStatusResponse>('/legal/status');
}

/**
 * Variante di getCustomer() che enforce anche l'accettazione T&C+DPA per le
 * versioni correnti. Da usare nelle page.tsx del portale al posto di
 * getCustomer() per fare gating dell'accesso in un colpo solo.
 *
 * Errori sollevati:
 *  - PortalUnauthorizedError: cookie mancante/scaduto → redirect a /clienti/login.
 *  - LegalAcceptanceRequiredError: loggato ma deve accettare → redirect a
 *    /clienti/accettazione-legale.
 */
export async function requirePortalAccess(): Promise<PortalCustomer> {
  const customer = await getCustomer();
  if (!customer) throw new PortalUnauthorizedError('/me');

  if (customer.role === 'collaborator') return customer;

  const status = await getLegalStatus();
  if (status.requires_acceptance) {
    throw new LegalAcceptanceRequiredError(status.missing);
  }
  return customer;
}

export async function getDashboard(): Promise<PortalDashboard> {
  return authedFetch<PortalDashboard>('/dashboard');
}

export async function getProjects(): Promise<PortalProject[]> {
  const data = await authedFetch<PortalListResponse<PortalProject, 'projects'>>('/projects');
  return (data.projects as PortalProject[]) ?? [];
}

export async function getProject(id: string): Promise<PortalProject | null> {
  const data = await authedFetchNullable<{
    project: PortalProject;
    phases: PortalPhase[];
    deliverables: PortalDeliverable[];
    previews?: PortalProjectPreview[];
  }>(`/projects/${encodeURIComponent(id)}`);
  if (!data) return null;
  return {
    ...data.project,
    phases: data.phases ?? [],
    deliverables: data.deliverables,
    previews: data.previews ?? [],
  };
}

export async function getReports(): Promise<PortalReport[]> {
  const data = await authedFetch<PortalListResponse<PortalReport, 'reports'>>('/reports');
  return (data.reports as PortalReport[]) ?? [];
}

export async function getReport(id: string): Promise<PortalReport | null> {
  const data = await authedFetchNullable<{ report: PortalReport }>(
    `/reports/${encodeURIComponent(id)}`
  );
  return data?.report ?? null;
}

export async function getFiles(): Promise<PortalFile[]> {
  const data = await authedFetch<PortalListResponse<PortalFile, 'files'>>('/files');
  return (data.files as PortalFile[]) ?? [];
}

/**
 * Upload del portale a parti. Il browser taglia il file in parti grandi
 * `chunkSize` (10 MB, decisi dall'API) e manda una Server Action per parte:
 * un'unica Server Action col file intero superava il limite del body (prima
 * 1 MB: "Body exceeded 1 MB limit") e, oltre i 100 MB, quello di Cloudflare.
 * Il PUT verso S4 resta lato server (il bucket non ha CORS per il sito).
 * Ogni chiamata all'API verifica che upload e chiave siano del cliente.
 */
export interface PortalUploadSession {
  uploadId: string;
  key: string;
  totalParts: number;
  chunkSize: number;
}

export async function initPortalUpload(input: {
  fileName: string;
  fileSize: number;
  contentType: string;
  projectId?: string | null;
}): Promise<PortalUploadSession> {
  const fileName = String(input.fileName ?? '').trim();
  const fileSize = Number(input.fileSize);
  if (!fileName || !Number.isFinite(fileSize) || fileSize <= 0) {
    throw new Error('Seleziona un file da caricare.');
  }
  const rawProjectId = String(input.projectId ?? '').trim();
  // "Nessun progetto specifico" è una scelta esplicita del cliente (UploadZone).
  const projectId = rawProjectId === '__general' ? '' : rawProjectId;

  const init = await authedFetch<{
    uploadId: string;
    key: string;
    totalParts: number;
    chunkSize: number;
    dbId: string;
  }>('/upload/init', {
    method: 'POST',
    body: JSON.stringify({
      fileName,
      fileSize,
      contentType: input.contentType || 'application/octet-stream',
      projectId: projectId || undefined,
    }),
  });
  return { uploadId: init.uploadId, key: init.key, totalParts: init.totalParts, chunkSize: init.chunkSize };
}

/** Carica una parte su S4 (URL firmato chiesto all'API) e restituisce l'ETag. */
export async function uploadPortalPart(input: {
  uploadId: string;
  key: string;
  partNumber: number;
  chunk: Blob;
}): Promise<{ PartNumber: number; ETag: string }> {
  const partNumber = Number(input.partNumber);
  if (!Number.isInteger(partNumber) || partNumber < 1) throw new Error('Parte non valida');
  const { url } = await authedFetch<{ url: string; partNumber: number; expiresIn: number }>('/upload/url', {
    method: 'POST',
    body: JSON.stringify({ uploadId: input.uploadId, key: input.key, partNumber }),
  });

  const uploadRes = await fetch(url, { method: 'PUT', body: input.chunk, cache: 'no-store' });
  if (!uploadRes.ok) {
    throw new Error(`Upload part ${partNumber} failed with ${uploadRes.status}`);
  }
  const etag = uploadRes.headers.get('ETag') ?? uploadRes.headers.get('etag');
  if (!etag) throw new Error(`Upload part ${partNumber} did not return an ETag`);
  return { PartNumber: partNumber, ETag: etag };
}

export async function completePortalUpload(input: {
  uploadId: string;
  key: string;
  parts: Array<{ PartNumber: number; ETag: string }>;
}): Promise<{ id: string; key: string; url: string }> {
  const done = await authedFetch<{ ok: true; id: string; key: string }>('/upload/done', {
    method: 'POST',
    body: JSON.stringify({ uploadId: input.uploadId, key: input.key, parts: input.parts }),
  });
  return { id: done.id, key: done.key, url: getMediaUrl(done.key) };
}

export async function abortPortalUpload(input: { uploadId: string; key: string }): Promise<void> {
  await authedFetch('/upload/abort', {
    method: 'POST',
    body: JSON.stringify({ uploadId: input.uploadId, key: input.key }),
  }).catch(() => undefined);
}

export async function getQuotes(): Promise<PortalQuote[]> {
  const data = await authedFetch<{ quotes: PortalQuote[] }>('/quotes');
  return data.quotes ?? [];
}

export async function getInvoices(): Promise<PortalInvoice[]> {
  const data = await authedFetch<{
    invoices: PortalInvoice[];
    totals: PortalInvoiceTotals;
  }>('/invoices');
  return data.invoices;
}

export async function getInvoiceTotals(): Promise<PortalInvoiceTotals> {
  const data = await authedFetch<{
    invoices: PortalInvoice[];
    totals: PortalInvoiceTotals;
  }>('/invoices');
  return data.totals;
}

export async function getInvoice(id: string): Promise<PortalInvoice | null> {
  const data = await authedFetchNullable<{ invoice: PortalInvoice }>(
    `/invoices/${encodeURIComponent(id)}`,
  );
  return data?.invoice ?? null;
}

export async function getPaymentSchedules(
  opts?: { projectId?: string; invoiceId?: string },
): Promise<PortalPaymentSchedule[]> {
  // Audit B-022: invoice detail used to list ALL schedules — now scope by
  // invoice_id when provided so only schedules actually linked to that fattura
  // appear. project filter kept for the project detail flow.
  const params = new URLSearchParams();
  if (opts?.projectId) params.set('project_id', opts.projectId);
  if (opts?.invoiceId) params.set('invoice_id', opts.invoiceId);
  const qs = params.toString();
  const path = qs ? `/invoices/payments?${qs}` : '/invoices/payments';
  const data = await authedFetch<{ schedules: PortalPaymentSchedule[] }>(path);
  return data.schedules ?? [];
}

export async function getSubscriptions(): Promise<PortalSubscription[]> {
  // Mounted under /invoices in apps/api/src/routes/portal/index.ts
  const data = await authedFetch<{ subscriptions: PortalSubscription[] }>('/invoices/subscriptions');
  return data.subscriptions ?? [];
}

/**
 * Create a payment link for the given schedule. Returns the checkout_url to redirect to.
 * The portal route handler validates that the schedule belongs to the current customer.
 */
export async function startPayment(
  scheduleId: string,
  provider: 'stripe' | 'paypal',
): Promise<{ checkout_url: string; link_id: string }> {
  const data = await authedFetch<{ checkout_url: string; link_id: string }>(
    '/invoices/pay',
    {
      method: 'POST',
      body: JSON.stringify({ schedule_id: scheduleId, provider }),
    },
  );
  return data;
}

/**
 * Capture PayPal order after the user returns from the approve URL.
 * Idempotent — safe to retry.
 */
export async function capturePaypalReturn(linkId: string): Promise<{
  captured: boolean;
  alreadyProcessed?: boolean;
}> {
  return authedFetch(`/invoices/paypal-capture/${encodeURIComponent(linkId)}`, {
    method: 'POST',
  });
}

export async function getRenewals(): Promise<PortalRenewal[]> {
  const data = await authedFetch<PortalListResponse<PortalRenewal, 'renewals'>>('/renewals');
  return (data.renewals as PortalRenewal[]) ?? [];
}

export async function getMessages(projectId: string): Promise<PortalMessage[]> {
  const data = await authedFetch<PortalListResponse<PortalMessage, 'messages'>>(
    `/projects/${encodeURIComponent(projectId)}/messages`
  );
  return (data.messages as PortalMessage[]) ?? [];
}

export async function postMessage(projectId: string, body: string): Promise<PortalMessage> {
  const data = await authedFetch<{ message: PortalMessage }>(
    `/projects/${encodeURIComponent(projectId)}/messages`,
    {
      method: 'POST',
      body: JSON.stringify({ content: body }),
    }
  );
  return { ...data.message, project_id: projectId };
}

export async function approveDeliverable(deliverableId: string): Promise<void> {
  await authedFetch(`/deliverables/${encodeURIComponent(deliverableId)}/approve`, {
    method: 'POST',
    body: JSON.stringify({ comment: '' }),
  });
}

export async function requestRevisions(deliverableId: string, notes: string): Promise<void> {
  await authedFetch(`/deliverables/${encodeURIComponent(deliverableId)}/reject`, {
    method: 'POST',
    body: JSON.stringify({ comment: notes }),
  });
}

// ── Marketing campaigns (asset review/approval) ──────────
export interface PortalCampaignAssetFeedback {
  id: string;
  author_type: 'client' | 'freelancer';
  author_name: string | null;
  feedback_text: string;
  feedback_type: 'revision' | 'approval' | 'comment';
  created_at: string;
}

export interface PortalCampaignAsset {
  id: string;
  asset_type: string;
  asset_name: string;
  file_url: string | null;
  status: string;
  approval_status: 'pending' | 'approved' | 'rejected' | 'revision_requested';
  version: number;
  notes: string | null;
  created_at: string;
  feedback: PortalCampaignAssetFeedback[] | null;
}

export interface PortalCampaignSummary {
  id: string;
  campaign_name: string;
  campaign_type: string;
  channel: string;
  status: string;
  start_date: string | null;
  end_date: string | null;
  objective: string | null;
  project_name: string | null;
  asset_count: number;
  pending_count: number;
}

export interface PortalCampaignDetail {
  id: string;
  campaign_name: string;
  campaign_type: string;
  channel: string;
  status: string;
  start_date: string | null;
  end_date: string | null;
  objective: string | null;
  project_name: string | null;
}

export async function getPortalCampaigns(): Promise<PortalCampaignSummary[]> {
  const data = await authedFetch<{ campaigns: PortalCampaignSummary[] }>('/campaigns');
  return data.campaigns ?? [];
}

export async function getPortalCampaign(
  id: string,
): Promise<{ campaign: PortalCampaignDetail; assets: PortalCampaignAsset[] } | null> {
  return authedFetchNullable<{ campaign: PortalCampaignDetail; assets: PortalCampaignAsset[] }>(
    `/campaigns/${encodeURIComponent(id)}`,
  );
}

export async function approveCampaignAsset(assetId: string, comment = ''): Promise<void> {
  await authedFetch(`/campaigns/assets/${encodeURIComponent(assetId)}/approve`, {
    method: 'POST',
    body: JSON.stringify({ comment }),
  });
}

export async function requestCampaignAssetRevision(assetId: string, notes: string): Promise<void> {
  await authedFetch(`/campaigns/assets/${encodeURIComponent(assetId)}/reject`, {
    method: 'POST',
    body: JSON.stringify({ comment: notes }),
  });
}

// Communication preferences (opt-in/opt-out per canale e categoria)
export interface PortalPreferences {
  id: string;
  whatsapp_transactional: boolean;
  whatsapp_operational: boolean;
  whatsapp_marketing: boolean;
  email_operational: boolean;
  email_marketing: boolean;
  sms_transactional: boolean;
  preferences_token: string;
}

export async function getPortalPreferences(): Promise<PortalPreferences> {
  const data = await authedFetch<{ preferences: PortalPreferences }>('/preferences');
  return data.preferences;
}

export async function updatePortalPreferences(
  patch: Partial<Pick<
    PortalPreferences,
    'whatsapp_operational' | 'whatsapp_marketing' | 'email_operational' | 'email_marketing'
  >>
): Promise<PortalPreferences> {
  const data = await authedFetch<{ preferences: PortalPreferences }>('/preferences', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.preferences;
}
