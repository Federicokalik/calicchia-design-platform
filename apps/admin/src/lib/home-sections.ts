import {
  AlertCircle,
  Calendar,
  CalendarClock,
  FileUp,
  Inbox,
  MessageSquare,
  PackageX,
  Receipt,
  Timer,
  UserRoundCheck,
  type LucideIcon,
} from 'lucide-react';
import { t } from '@/hooks/use-i18n';
import { formatCents, formatDay, plural } from '@/lib/money';
import { uploadHref, type HomePayload } from '@/lib/home';

/**
 * Sezioni "Da guardare" e "Da fare", costruite una volta sola dai dati della
 * Home: la pagina Home e il menu della topbar mostrano gli stessi gruppi, con
 * le stesse etichette, gli stessi conteggi e gli stessi link.
 */

export type SectionTone = 'danger' | 'warning' | 'info';

export interface HomeItem {
  id: string;
  primary: string;
  secondary?: string;
  href: string;
  /** Notifiche da segnare lette all'apertura (messaggi e file del cliente). */
  seenIds?: string[];
}

export interface HomeSection {
  key: string;
  label: string;
  icon: LucideIcon;
  /** Conteggio vero (gli elementi sono al massimo 20). */
  count: number;
  tone: SectionTone;
  /** Riepilogo accanto al titolo (es. il totale scaduto). */
  summary?: string;
  /** Pagina con l'elenco completo. */
  href?: string;
  items: HomeItem[];
}

const shortDay = (day: string) => formatDay(day, { day: 'numeric', month: 'short' });
const expiredSince = (n: number) => (n <= 1 ? 'scaduto ieri' : `scaduto da ${n} giorni`);
const join = (...parts: Array<string | null | undefined | false>) => parts.filter(Boolean).join(' · ');

/** "Da guardare" (§9.3 del piano), nell'ordine in cui conviene guardarle. */
export function attentionSections(data: HomePayload): HomeSection[] {
  const a = data.attention;
  const sections: HomeSection[] = [
    {
      key: 'receivables_overdue',
      label: 'Crediti scaduti',
      icon: Receipt,
      count: a.receivables_overdue.count,
      tone: 'danger',
      summary: a.receivables_overdue.count ? formatCents(a.receivables_overdue.total_cents) : undefined,
      href: '/incassi?tab=crediti&stato=scaduti',
      items: a.receivables_overdue.items.map((r) => ({
        id: r.id,
        primary: join(r.customer_name ?? 'Senza cliente', formatCents(r.outstanding_cents)),
        secondary: join(r.description, expiredSince(r.days_overdue)),
        href: '/incassi?tab=crediti&stato=scaduti',
      })),
    },
    {
      key: 'client_messages',
      label: 'Messaggi del cliente da leggere',
      icon: MessageSquare,
      count: a.client_messages.count,
      tone: 'info',
      items: a.client_messages.items.map((m) => ({
        id: m.project_id,
        primary: m.project_name,
        secondary: join(m.customer_name, plural(m.count, 'messaggio', 'messaggi')),
        href: `/progetti/${m.project_id}?tab=messaggi`,
        seenIds: m.notification_ids,
      })),
    },
    {
      key: 'client_uploads',
      label: 'File caricati dal cliente',
      icon: FileUp,
      count: a.client_uploads.count,
      tone: 'info',
      items: a.client_uploads.items.map((u) => ({
        id: u.upload_id,
        primary: u.original_name,
        secondary: join(u.customer_name, u.project_name ?? 'senza progetto'),
        href: uploadHref(u),
        seenIds: [u.notification_id],
      })),
    },
    {
      key: 'site_requests',
      label: 'Richieste dal sito da leggere',
      icon: Inbox,
      count: a.site_requests.count,
      tone: 'info',
      href: '/contatti',
      items: a.site_requests.items.map((r) => ({
        id: r.id,
        primary: join(r.name, r.company),
        secondary: r.subject || r.email,
        href: r.lead_id ? `/pipeline?lead=${r.lead_id}` : '/contatti',
      })),
    },
    {
      key: 'deliverables_overdue',
      label: 'Consegne scadute',
      icon: PackageX,
      count: a.deliverables_overdue.count,
      tone: 'danger',
      items: a.deliverables_overdue.items.map((d) => ({
        id: d.id,
        primary: d.title,
        secondary: join(d.project_name, `prevista il ${shortDay(d.due_date)}`, `in ritardo di ${plural(d.days_overdue, 'giorno', 'giorni')}`),
        href: `/progetti/${d.project_id}?tab=file`,
      })),
    },
    {
      key: 'projects_past_end',
      label: 'Progetti oltre la data di fine',
      icon: CalendarClock,
      count: a.projects_past_end.count,
      tone: 'warning',
      href: '/progetti',
      items: a.projects_past_end.items.map((p) => ({
        id: p.id,
        primary: p.name,
        secondary: join(p.customer_name, `fine prevista il ${shortDay(p.target_end_date)}`),
        href: `/progetti/${p.id}`,
      })),
    },
    {
      key: 'quotes_expiring',
      label: 'Preventivi visti in scadenza',
      icon: Timer,
      count: a.quotes_expiring.count,
      tone: 'warning',
      href: '/preventivi',
      items: a.quotes_expiring.items.map((q) => ({
        id: q.id,
        primary: q.title,
        secondary: join(
          q.customer_name,
          formatCents(Math.round(q.total * 100)),
          q.days_left === 0 ? 'scade oggi' : q.days_left === 1 ? 'scade domani' : `scade tra ${q.days_left} giorni`,
        ),
        href: `/preventivi/${q.id}`,
      })),
    },
  ];
  return sections.filter((s) => s.count > 0);
}

const taskHref = (task: { id: string; project_id: string | null }) =>
  task.project_id ? `/progetti/${task.project_id}?task=${task.id}` : '/progetti';

/**
 * Menu "Da fare" della topbar: i task di oggi e in ritardo, le trattative da
 * ricontattare e "Da guardare". Il totale è `counts.todo` della Home.
 */
export function todoSections(data: HomePayload): HomeSection[] {
  const sections: HomeSection[] = [
    {
      key: 'tasks_overdue',
      label: 'Task in ritardo',
      icon: AlertCircle,
      count: data.counts.tasks_overdue,
      tone: 'danger',
      href: '/',
      items: data.tasks.overdue.map((task) => ({
        id: task.id,
        primary: task.title,
        secondary: join(task.project_name ?? 'Senza progetto', `scaduto il ${shortDay(task.due_date)}`),
        href: taskHref(task),
      })),
    },
    {
      key: 'tasks_today',
      label: 'Task di oggi',
      icon: Calendar,
      count: data.counts.tasks_today,
      tone: 'info',
      href: '/',
      items: data.tasks.today.map((task) => ({
        id: task.id,
        primary: task.title,
        secondary: task.project_name ?? 'Senza progetto',
        href: taskHref(task),
      })),
    },
    {
      key: 'leads_recontact',
      label: 'Trattative da ricontattare',
      icon: UserRoundCheck,
      count: data.counts.leads_recontact,
      tone: 'warning',
      href: '/pipeline',
      items: data.leads_recontact.map((lead) => ({
        id: lead.id,
        primary: join(lead.name, lead.company),
        secondary: join(t(`lead.status.${lead.status}`), plural(lead.days_since_contact, 'giorno dal contatto', 'giorni dal contatto')),
        href: `/pipeline?lead=${lead.id}`,
      })),
    },
  ];
  return [...sections.filter((s) => s.count > 0), ...attentionSections(data)];
}
