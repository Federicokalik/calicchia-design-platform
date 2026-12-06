import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';

/**
 * Dati della Home (GET /api/home): una sola richiesta, con la stessa chiave,
 * per la pagina Home, il menu "Da fare" della topbar e i widget che prima
 * leggevano /api/leads e /api/domains ognuno per conto suo.
 */

export interface HomeTask {
  id: string;
  title: string;
  status: 'todo' | 'in_progress' | 'review' | 'done' | 'blocked';
  priority: number | null;
  due_date: string;
  project_id: string | null;
  project_name: string | null;
  days_overdue?: number;
}

export interface HomeLead {
  id: string;
  name: string;
  email: string | null;
  company: string | null;
  status: string;
  estimated_value: number | null;
  updated_at: string;
  days_since_contact: number;
}

interface Group<T> {
  count: number;
  items: T[];
}

export interface HomeAttention {
  receivables_overdue: Group<{
    id: string;
    description: string;
    customer_id: string | null;
    customer_name: string | null;
    project_id: string | null;
    due_on: string;
    outstanding_cents: number;
    days_overdue: number;
  }> & { total_cents: number };
  client_messages: Group<{
    project_id: string;
    project_name: string;
    customer_name: string | null;
    count: number;
    last_at: string;
    notification_ids: string[];
  }>;
  client_uploads: Group<{
    notification_id: string;
    upload_id: string;
    original_name: string;
    customer_id: string;
    customer_name: string | null;
    project_id: string | null;
    project_name: string | null;
    uploaded_at: string;
  }>;
  site_requests: Group<{
    id: string;
    name: string;
    email: string;
    company: string | null;
    subject: string | null;
    lead_id: string | null;
    created_at: string;
  }>;
  deliverables_overdue: Group<{
    id: string;
    title: string;
    status: string;
    due_date: string;
    days_overdue: number;
    project_id: string;
    project_name: string;
    customer_name: string | null;
  }>;
  projects_past_end: Group<{
    id: string;
    name: string;
    status: string;
    target_end_date: string;
    days_overdue: number;
    customer_name: string | null;
  }>;
  quotes_expiring: Group<{
    id: string;
    title: string;
    total: number;
    valid_until: string;
    days_left: number;
    viewed_at: string | null;
    customer_name: string | null;
  }>;
}

export type OpenLeadStatus = 'new' | 'contacted' | 'proposal' | 'negotiation';

export interface HomeDeadline {
  kind: 'domain' | 'deliverable' | 'project';
  id: string;
  label: string;
  detail: string | null;
  date: string;
  days_left: number;
  href: string;
}

export interface HomePayload {
  today: string;
  greeting_name: string | null;
  counts: {
    tasks_today: number;
    tasks_overdue: number;
    tasks_week: number;
    leads_recontact: number;
    attention: number;
    todo: number;
  };
  tasks: { today: HomeTask[]; overdue: HomeTask[]; week: HomeTask[] };
  leads_recontact: HomeLead[];
  attention: HomeAttention;
  pipeline: {
    open_count: number;
    open_value: number;
    by_status: Record<OpenLeadStatus, { count: number; value: number }>;
  };
  projects: { active_count: number };
  deadlines: { domains_expiring_30: number; items: HomeDeadline[] };
}

export const HOME_QUERY_KEY = ['home'] as const;

/** Dati della Home, aggiornati ogni minuto (e al ritorno sulla scheda). */
export function useHome() {
  return useQuery<HomePayload>({
    queryKey: HOME_QUERY_KEY,
    queryFn: () => apiFetch('/api/home'),
    refetchInterval: 60_000,
  });
}

/** Segna lette le notifiche di messaggi e file del cliente aperti dalla Home o da "Da fare". */
export function markHomeSeen(notificationIds: string[]): Promise<{ marked: number }> {
  return apiFetch('/api/home/seen', {
    method: 'POST',
    body: JSON.stringify({ notification_ids: notificationIds }),
  });
}

/** Link della pagina che risolve un file caricato dal cliente. */
export function uploadHref(u: HomeAttention['client_uploads']['items'][number]): string {
  return u.project_id ? `/progetti/${u.project_id}?tab=file` : `/clienti/${u.customer_id}?tab=files`;
}
