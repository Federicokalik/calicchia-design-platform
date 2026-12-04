import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  Sun,
  Mail,
  Kanban,
  Users,
  BookUser,
  Handshake,
  FolderKanban,
  Calendar,
  FileText,
  Image,
  MessageCircle,
  Sparkles,
  Globe,
  Receipt,
  Package,
  BarChart3,
  Settings,
  FileSignature,
  PenLine,
  Workflow,
  Brain,
  StickyNote,
  PenTool,
  GitBranch,
  Timer,
  Calculator,
  Wallet,
  Banknote,
  ReceiptText,
  Inbox,
  MailPlus,
  Megaphone,
  ShieldAlert,
  Cookie,
  HelpCircle,
  UsersRound,
  BookText,
  MapPin,
  Layers,
  Lightbulb,
  Compass,
  Briefcase,
  Filter,
  Send,
  FileCode,
  ChevronRight,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useI18n } from '@/hooks/use-i18n';
import { useLocalizedPath } from '@/hooks/use-localized-navigation';

interface NavItem {
  labelKey: string;
  icon: LucideIcon;
  path: string;
  end?: boolean;
}

interface NavGroup {
  labelKey: string | null;
  items: NavItem[];
}

/**
 * Gruppi per attività (fase 1 del refactoring): prima 12 gruppi con etichette
 * doppie ("Contatti" ×2, "Clienti" ×2, "Analytics" ×2, "Campagne" ×2) e voci
 * collocate per tecnologia (Infrastruttura, Automazioni & Analisi). Le pagine
 * sono le stesse: cambia solo dove si trovano e come si chiamano.
 */
const navigation: NavGroup[] = [
  {
    labelKey: null,
    items: [
      { labelKey: 'nav.today', icon: Sun, path: '/oggi' },
      { labelKey: 'nav.dashboard', icon: LayoutDashboard, path: '/', end: true },
    ],
  },
  {
    labelKey: 'nav.group.communications',
    items: [
      { labelKey: 'nav.mail', icon: Mail, path: '/posta' },
      { labelKey: 'nav.whatsapp', icon: MessageCircle, path: '/whatsapp' },
    ],
  },
  {
    labelKey: 'nav.group.clientsSales',
    items: [
      { labelKey: 'nav.pipeline', icon: Kanban, path: '/pipeline' },
      { labelKey: 'nav.siteRequests', icon: Inbox, path: '/contatti' },
      { labelKey: 'nav.clients', icon: Users, path: '/clienti' },
      { labelKey: 'nav.people', icon: BookUser, path: '/persone' },
      { labelKey: 'nav.collaborators', icon: Handshake, path: '/collaboratori' },
      { labelKey: 'nav.quotes', icon: FileSignature, path: '/preventivi' },
      { labelKey: 'nav.signatures', icon: PenLine, path: '/firme' },
    ],
  },
  {
    labelKey: 'nav.group.work',
    items: [
      { labelKey: 'nav.projects', icon: FolderKanban, path: '/progetti' },
      { labelKey: 'nav.clientCampaigns', icon: Megaphone, path: '/marketing/campagne' },
      { labelKey: 'nav.timeTracking', icon: Timer, path: '/time-tracking' },
      // Calendario è una singola voce: le sotto-pagine vivono come tab dentro /calendario.
      { labelKey: 'nav.calendar', icon: Calendar, path: '/calendario' },
    ],
  },
  {
    labelKey: 'nav.group.money',
    items: [
      { labelKey: 'nav.income', icon: Banknote, path: '/incassi' },
      { labelKey: 'nav.einvoices', icon: ReceiptText, path: '/fatture' },
      { labelKey: 'nav.billing', icon: Receipt, path: '/fatturazione' },
      { labelKey: 'nav.expenses', icon: Wallet, path: '/spese' },
      { labelKey: 'nav.taxes', icon: Calculator, path: '/tasse' },
      { labelKey: 'nav.domains', icon: Globe, path: '/domini' },
      { labelKey: 'nav.servicesCatalog', icon: Package, path: '/servizi' },
    ],
  },
  {
    labelKey: 'nav.group.site',
    items: [
      { labelKey: 'nav.blog', icon: FileText, path: '/blog', end: true },
      { labelKey: 'nav.aiGenerator', icon: Sparkles, path: '/blog/ai' },
      { labelKey: 'nav.portfolio', icon: Image, path: '/portfolio' },
      { labelKey: 'nav.cmsServicePages', icon: Layers, path: '/cms/services' },
      { labelKey: 'nav.cmsTeam', icon: UsersRound, path: '/cms/team' },
      { labelKey: 'nav.cmsApproachLabel', icon: Compass, path: '/cms/approach' },
      { labelKey: 'nav.cmsCuriosita', icon: Lightbulb, path: '/cms/curiosita' },
      { labelKey: 'nav.cmsFaq', icon: HelpCircle, path: '/cms/faq' },
      { labelKey: 'nav.cmsGlossario', icon: BookText, path: '/cms/glossario' },
      { labelKey: 'nav.cmsSeoCities', icon: MapPin, path: '/cms/seo-cities' },
      { labelKey: 'nav.cmsClientLogos', icon: Briefcase, path: '/cms/clients' },
    ],
  },
  {
    labelKey: 'nav.group.emailMarketing',
    items: [
      { labelKey: 'nav.emailCampaigns', icon: Send, path: '/email-marketing/campagne' },
      { labelKey: 'nav.emailAudience', icon: Users, path: '/email-marketing/audience' },
      { labelKey: 'nav.newsletterSubscribers', icon: MailPlus, path: '/marketing/newsletter' },
      { labelKey: 'nav.lists', icon: Layers, path: '/email-marketing/liste' },
      { labelKey: 'nav.segments', icon: Filter, path: '/email-marketing/segmenti' },
      { labelKey: 'nav.forms', icon: FileCode, path: '/email-marketing/form' },
      { labelKey: 'nav.emailAutomations', icon: GitBranch, path: '/email-marketing/automazioni' },
      { labelKey: 'nav.emailReport', icon: BarChart3, path: '/email-marketing/analytics' },
    ],
  },
];

const brainItems: NavItem[] = [
  { labelKey: 'nav.overview', icon: Brain, path: '/brain' },
  { labelKey: 'nav.notes', icon: StickyNote, path: '/notes' },
  { labelKey: 'nav.sketch', icon: PenTool, path: '/boards/sketch' },
  { labelKey: 'nav.mindMaps', icon: GitBranch, path: '/boards/mindmap' },
];

const bottomNavigation: NavGroup[] = [
  {
    labelKey: 'nav.group.system',
    items: [
      { labelKey: 'nav.workflow', icon: Workflow, path: '/workflows' },
      { labelKey: 'nav.siteAnalytics', icon: BarChart3, path: '/analytics' },
      { labelKey: 'nav.gdprRequests', icon: ShieldAlert, path: '/privacy/gdpr-requests' },
      { labelKey: 'nav.cookieConsent', icon: Cookie, path: '/privacy/cookie-consent' },
    ],
  },
];

const settingsItem: NavItem = {
  labelKey: 'nav.settings',
  icon: Settings,
  path: '/impostazioni',
};

function NavItemLink({ item, collapsed }: { item: NavItem; collapsed: boolean }) {
  const { t } = useI18n();
  const localizedPath = useLocalizedPath();
  const label = t(item.labelKey);
  const to = localizedPath(item.path);
  const linkContent = (
    <NavLink
      to={to}
      end={item.end}
      className={({ isActive }) =>
        cn(
          // min-h-11 guarantees 44px touch target on mobile (lg+ shrinks via
          // override below). Below lg we keep desktop density but compliant.
          // Pattern di PortalNav: voce squadrata, tick d'accento a sinistra
          // sull'attiva (.nav-item-active), hover neutro. Outline di focus
          // interno così il contenitore scrollabile non lo taglia.
          'flex items-center transition-colors duration-150 min-h-11 lg:min-h-0 focus-visible:outline-offset-[-2px]',
          collapsed
            ? 'justify-center rounded-sm p-1.5 lg:p-1.5'
            : 'gap-3 border-l-2 px-3 py-2.5 lg:py-1.5 text-sm',
          isActive
            ? collapsed ? 'bg-primary/15 text-foreground' : 'nav-item-active'
            : cn(
                'text-muted-foreground hover:bg-muted hover:text-foreground font-normal',
                !collapsed && 'border-transparent'
              )
        )
      }
    >
      <item.icon className="h-4 w-4 shrink-0" />
      {!collapsed && <span>{label}</span>}
    </NavLink>
  );

  if (collapsed) {
    return (
      <Tooltip delayDuration={0}>
        <TooltipTrigger asChild>{linkContent}</TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>
          {label}
        </TooltipContent>
      </Tooltip>
    );
  }

  return linkContent;
}

const COLLAPSED_GROUPS_KEY = 'admin.sidebar.collapsed-groups';

function readCollapsedGroups(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_GROUPS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function writeCollapsedGroups(value: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(value));
  } catch {
    /* storage non disponibile (finestra privata): la scelta vale per la sessione */
  }
}

/**
 * Prima la sidebar mostrava 47 voci in un'area scrollabile senza indicatori:
 * a 900px di altezza se ne vedevano 14 e il menu sembrava finire a
 * "Calendario" (Finanze, Contenuti, Marketing, Privacy… restavano invisibili),
 * e sulle pagine in fondo la voce attiva era fuori vista.
 *  - Gruppi comprimibili: di default è aperto solo quello della pagina
 *    corrente (più il gruppo senza titolo in cima), così tutte le sezioni sono
 *    visibili; la scelta dell'utente resta salvata in localStorage.
 *  - La voce attiva viene portata in vista a ogni cambio di pagina.
 *  - Una sfumatura in fondo segnala che c'è altro da scorrere.
 */
export function SidebarNav({ collapsed }: { collapsed: boolean }) {
  const { t } = useI18n();
  const location = useLocation();
  const localizedPath = useLocalizedPath();
  const navRef = useRef<HTMLElement>(null);
  const [userToggles, setUserToggles] = useState<Record<string, boolean>>(() => readCollapsedGroups());
  const [canScrollDown, setCanScrollDown] = useState(false);

  const groups = useMemo<NavGroup[]>(
    () => [...navigation, { labelKey: 'nav.group.notes', items: brainItems }, ...bottomNavigation],
    [],
  );

  const isItemActive = (item: NavItem) => {
    const to = localizedPath(item.path);
    if (item.end || to === '/') return location.pathname === to;
    return location.pathname === to || location.pathname.startsWith(`${to}/`);
  };
  const activeGroupKey = groups.find((g) => g.items.some(isItemActive))?.labelKey ?? null;

  const isGroupOpen = (group: NavGroup) => {
    if (!group.labelKey) return true;
    if (group.labelKey in userToggles) return !userToggles[group.labelKey];
    return group.labelKey === activeGroupKey;
  };

  const toggleGroup = (group: NavGroup) => {
    if (!group.labelKey) return;
    const next = { ...userToggles, [group.labelKey]: isGroupOpen(group) };
    setUserToggles(next);
    writeCollapsedGroups(next);
  };

  const updateScrollHint = () => {
    const el = navRef.current;
    if (!el) return;
    setCanScrollDown(el.scrollHeight - el.scrollTop - el.clientHeight > 8);
  };

  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>('.nav-item-active, [aria-current="page"]');
    active?.scrollIntoView({ block: 'nearest' });
    updateScrollHint();
  }, [location.pathname, collapsed, userToggles]);

  useEffect(() => {
    const el = navRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => updateScrollHint());
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1">
        <nav
          ref={navRef}
          onScroll={updateScrollHint}
          className={cn(
            'h-full overflow-y-auto scrollbar-auto',
            collapsed ? 'py-1.5 flex flex-col items-center space-y-0.5' : 'p-3 space-y-3'
          )}
        >
          {groups.map((group, i) => {
            const open = collapsed || isGroupOpen(group);
            const hasActive = group.labelKey !== null && group.labelKey === activeGroupKey;
            return (
              <div key={group.labelKey ?? `g${i}`} className={collapsed ? 'w-full flex flex-col items-center' : ''}>
                {group.labelKey && !collapsed && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(group)}
                    aria-expanded={open}
                    className="group/nav-heading mb-1 flex w-full items-center gap-1.5 rounded-sm px-3 py-1 text-left text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground hover:text-foreground focus-visible:outline-offset-[-2px]"
                  >
                    <ChevronRight
                      className={cn('h-3 w-3 shrink-0 transition-transform duration-150', open && 'rotate-90')}
                      aria-hidden
                    />
                    <span className="flex-1">{t(group.labelKey)}</span>
                    {!open && hasActive && <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-label="pagina corrente" />}
                  </button>
                )}
                {open && (
                  <div className={cn(collapsed ? 'space-y-0.5 flex flex-col items-center' : 'space-y-0.5')}>
                    {group.items.map((item) => (
                      <NavItemLink key={item.path} item={item} collapsed={collapsed} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        {canScrollDown && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent"
          />
        )}
      </div>

      <div className={cn('border-t border-border flex flex-col', collapsed ? 'py-1.5 items-center' : 'p-3')}>
        <NavItemLink item={settingsItem} collapsed={collapsed} />
      </div>
    </div>
  );
}
