import { apiFetch } from '@/lib/api';

export type NotificationSeverity = 'info' | 'success' | 'warning' | 'critical';
export type NotificationGroup = 'clienti' | 'vendita' | 'portale' | 'soldi' | 'sistema';

export interface AdminNotification {
  id: string;
  event_key: string;
  event_label: string | null;
  severity: NotificationSeverity;
  title: string;
  message: string | null;
  action_url: string | null;
  entity_type: string | null;
  entity_id: string | null;
  read_at: string | null;
  archived_at: string | null;
  created_at: string;
  time_ago: string;
}

export interface NotificationsPage {
  notifications: AdminNotification[];
  count: number;
  has_more: boolean;
}

export const NOTIFICATIONS_QUERY_KEY = 'notifications';
export const NOTIFICATIONS_UNREAD_KEY = [NOTIFICATIONS_QUERY_KEY, 'unread-count'] as const;

export const NOTIFICATION_GROUPS: Array<{ value: NotificationGroup | 'all'; label: string }> = [
  { value: 'all', label: 'Tutte' },
  { value: 'portale', label: 'Portale clienti' },
  { value: 'vendita', label: 'Vendita' },
  { value: 'soldi', label: 'Soldi' },
  { value: 'clienti', label: 'Clienti e lead' },
  { value: 'sistema', label: 'Sistema' },
];

export function fetchNotifications(params: {
  limit?: number;
  offset?: number;
  group?: NotificationGroup | 'all';
  unreadOnly?: boolean;
  archived?: boolean;
}): Promise<NotificationsPage> {
  const q = new URLSearchParams();
  q.set('limit', String(params.limit ?? 20));
  if (params.offset) q.set('offset', String(params.offset));
  if (params.group && params.group !== 'all') q.set('group', params.group);
  if (params.unreadOnly) q.set('unread_only', 'true');
  if (params.archived) q.set('archived', 'true');
  return apiFetch(`/api/notifications?${q.toString()}`);
}

export const markNotificationRead = (id: string) =>
  apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
export const archiveNotification = (id: string) =>
  apiFetch(`/api/notifications/${id}/archive`, { method: 'PATCH' });
export const markAllNotificationsRead = () =>
  apiFetch('/api/notifications/read-all', { method: 'POST' });

/** Colore del puntino di gravità (token di stato del brand). */
export const SEVERITY_DOT: Record<NotificationSeverity, string> = {
  info: 'bg-status-info',
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  critical: 'bg-status-danger',
};
