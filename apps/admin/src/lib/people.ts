import { apiFetch } from './api';
import { formatCents, type BadgeVariant } from './money';
import type { DocumentType, EInvoiceStatus } from './einvoices';
import type { LeadStatus } from '@/types/lead';

/**
 * Persone e ruoli (fase 5): ogni persona esiste una volta sola e un cliente
 * ha le sue persone con i ruoli, un referente principale e un accesso al
 * portale per persona. Tipi e chiamate di /api/customers/:id/people,
 * /api/customers/:id/overview (scheda 360°) e /api/people (rubrica).
 */

export const PERSON_ROLES = ['owner', 'billing', 'project', 'marketing'] as const;
export type PersonRole = (typeof PERSON_ROLES)[number];

export const ROLE_LABELS: Record<PersonRole, string> = {
  owner: 'Titolare',
  billing: 'Amministrazione / fatture',
  project: 'Progetto',
  marketing: 'Marketing',
};

export const ROLE_HINTS: Record<PersonRole, string> = {
  owner: 'Decide e firma',
  billing: 'Riceve fatture, rinnovi e solleciti (serve l\'email)',
  project: 'Segue il lavoro giorno per giorno',
  marketing: 'Campagne, contenuti, social',
};

export interface Person {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  email_norm?: string | null;
  phone_e164?: string | null;
  notes?: string | null;
  source?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PersonPortal {
  identity_id: string;
  has_code: boolean;
  revoked: boolean;
  last_login_at: string | null;
  rotated_at: string | null;
}

export interface CustomerPerson extends Person {
  customer_id: string;
  roles: PersonRole[];
  is_primary: boolean;
  portal: PersonPortal | null;
}

export interface PersonInput {
  full_name?: string;
  email?: string | null;
  phone?: string | null;
  roles?: PersonRole[];
  is_primary?: boolean;
}

export interface OverviewLead {
  id: string;
  name: string;
  status: LeadStatus;
  source: string | null;
  estimated_value: number | string | null;
  person_id: string;
  created_at: string;
  updated_at?: string;
  /** true: trattativa del cliente; false: di una sua persona, non collegata a lui. */
  of_customer: boolean;
}

export type ConversationStatus = 'open' | 'waiting' | 'resolved';

export interface OverviewConversation {
  id: string;
  phone: string;
  contact_name: string | null;
  person_id: string | null;
  last_message_at: string | null;
  last_message_preview: string | null;
  unread_count: number;
  status: ConversationStatus | string | null;
}

export interface OverviewEmail {
  id: string;
  subject: string | null;
  from_addr: string | null;
  from_name: string | null;
  received_at: string | null;
  snippet: string | null;
}

export interface OverviewQuote {
  id: string;
  title: string | null;
  status: string;
  /** Euro (non centesimi), come quotes_v2.total. */
  total: number | null;
  currency?: string | null;
  sent_at: string | null;
  signed_at: string | null;
  valid_until: string | null;
  project_id: string | null;
  created_at: string;
}

export type ProformaStatus = 'draft' | 'issued' | 'sent' | 'converted' | 'cancelled';

export interface OverviewProforma {
  id: string;
  number: string | null;
  status: ProformaStatus | string;
  total_cents: number;
  issue_date: string | null;
  due_date: string | null;
  paid_at: string | null;
}

export interface OverviewEInvoice {
  id: string;
  document_type: DocumentType;
  status: EInvoiceStatus;
  number: string | null;
  issue_date: string | null;
  total_cents: number;
  sdi_state: string | null;
}

export interface OverviewNote {
  id: string;
  title: string | null;
  raw_markdown: string | null;
  source: string | null;
  tags: string[] | null;
  is_pinned: boolean;
  created_at: string;
  updated_at?: string;
}

export interface CustomerOverview {
  people: CustomerPerson[];
  leads: OverviewLead[];
  conversations: OverviewConversation[];
  emails: OverviewEmail[];
  emails_total: number;
  quotes: OverviewQuote[];
  proformas: OverviewProforma[];
  einvoices: OverviewEInvoice[];
  notes: OverviewNote[];
}

export interface PersonCustomerLink {
  id: string;
  name: string | null;
  status: string;
  roles: PersonRole[];
  is_primary: boolean;
}

export interface PersonLead {
  id: string;
  name: string;
  status: LeadStatus;
  source: string | null;
  customer_id: string | null;
  estimated_value: number | string | null;
  created_at: string;
  updated_at: string;
}

export interface PersonConversation {
  id: string;
  phone: string;
  contact_name: string | null;
  last_message_at: string | null;
  last_message_preview: string | null;
  unread_count: number;
  customer_id: string | null;
  lead_id: string | null;
}

export interface PersonOverview {
  person: Person;
  customers: PersonCustomerLink[];
  leads: PersonLead[];
  conversations: PersonConversation[];
  emails: OverviewEmail[];
}

export interface PortalCodeResult {
  portal_access_code: string;
  link: string;
}

export interface SendPortalAccessResult extends PortalCodeResult {
  channel: 'email' | 'whatsapp';
  to: string;
  person_id: string;
}

const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) });

export const peopleApi = {
  listForCustomer: (customerId: string): Promise<{ people: CustomerPerson[] }> =>
    apiFetch(`/api/customers/${customerId}/people`),
  add: (customerId: string, input: PersonInput & { person_id?: string }): Promise<{ person: CustomerPerson }> =>
    apiFetch(`/api/customers/${customerId}/people`, { method: 'POST', ...json(input) }),
  update: (customerId: string, personId: string, input: PersonInput): Promise<{ person: CustomerPerson }> =>
    apiFetch(`/api/customers/${customerId}/people/${personId}`, { method: 'PATCH', ...json(input) }),
  remove: (customerId: string, personId: string): Promise<{ removed: true }> =>
    apiFetch(`/api/customers/${customerId}/people/${personId}`, { method: 'DELETE' }),
  portalCode: (customerId: string, personId: string): Promise<PortalCodeResult> =>
    apiFetch(`/api/customers/${customerId}/people/${personId}/portal-code`, { method: 'POST' }),
  revokePortal: (customerId: string, personId: string): Promise<{ revoked: true }> =>
    apiFetch(`/api/customers/${customerId}/people/${personId}/portal-access`, { method: 'DELETE' }),
  sendPortalAccess: (customerId: string, personId: string): Promise<SendPortalAccessResult> =>
    apiFetch(`/api/customers/${customerId}/send-portal-access`, { method: 'POST', ...json({ person_id: personId }) }),
  revokeAllSessions: (customerId: string): Promise<unknown> =>
    apiFetch(`/api/customers/${customerId}/revoke-portal-sessions`, { method: 'POST' }),
  overview: (customerId: string): Promise<CustomerOverview> => apiFetch(`/api/customers/${customerId}/overview`),
  search: (q: string, limit = 30): Promise<{ people: Person[] }> =>
    apiFetch(`/api/people?q=${encodeURIComponent(q)}&limit=${limit}`),
  get: (personId: string): Promise<PersonOverview> => apiFetch(`/api/people/${personId}`),
  patch: (personId: string, input: { full_name?: string; email?: string | null; phone?: string | null; notes?: string | null }): Promise<{ person: Person }> =>
    apiFetch(`/api/people/${personId}`, { method: 'PATCH', ...json(input) }),
};

export const peopleKeys = {
  customer: (customerId: string) => ['customer-people', customerId] as const,
  overview: (customerId: string) => ['customer-overview', customerId] as const,
  search: (q: string) => ['people', 'search', q] as const,
  person: (personId: string) => ['people', 'detail', personId] as const,
};

/** Stato dell'accesso al portale di una persona, in parole. */
export function portalState(person: Pick<CustomerPerson, 'portal' | 'is_primary'>): { label: string; variant: BadgeVariant; hint: string } {
  const p = person.portal;
  if (!p) {
    return person.is_primary
      ? { label: 'Nessun codice', variant: 'neutral', hint: 'Come referente principale può chiedere il link d\'accesso via email dal portale.' }
      : { label: 'Nessun accesso', variant: 'neutral', hint: 'Genera un codice o manda l\'accesso per farla entrare nel portale.' };
  }
  if (p.revoked) return { label: 'Accesso revocato', variant: 'danger', hint: 'Non può entrare finché non le dai un nuovo codice.' };
  if (p.has_code) return { label: 'Accesso attivo', variant: 'success', hint: 'Entra con il suo codice o con il link via email.' };
  return { label: 'Solo link via email', variant: 'info', hint: 'Entra con il link che riceve via email; non ha un codice.' };
}

/** Persona che può entrare nel portale adesso (codice o link via email). */
export function hasActivePortal(person: Pick<CustomerPerson, 'portal'>): boolean {
  return !!person.portal && !person.portal.revoked;
}

/** Referente principale prima, poi chi riceve le fatture, poi per nome (come l'API). */
export function sortPeople<T extends Pick<CustomerPerson, 'is_primary' | 'roles' | 'full_name'>>(people: T[]): T[] {
  return [...people].sort((a, b) =>
    Number(b.is_primary) - Number(a.is_primary)
    || Number(b.roles.includes('billing')) - Number(a.roles.includes('billing'))
    || a.full_name.localeCompare(b.full_name, 'it'),
  );
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('it-IT', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`) : new Date(iso);
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Importo in euro (non centesimi) → "1.234,00 €"; null → "—". */
export function formatEuro(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return formatCents(Math.round(n * 100));
}
