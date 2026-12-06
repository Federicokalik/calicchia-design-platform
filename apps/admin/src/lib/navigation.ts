import {
  Banknote,
  BarChart3,
  Bell,
  BookText,
  BookUser,
  Brain,
  Briefcase,
  Calculator,
  Calendar,
  Compass,
  Cookie,
  FileCode,
  FileSignature,
  FileText,
  Filter,
  FolderKanban,
  GitBranch,
  Globe,
  Handshake,
  HelpCircle,
  Home,
  Image,
  Inbox,
  Kanban,
  Layers,
  Lightbulb,
  Mail,
  MapPin,
  Megaphone,
  MessageCircle,
  MessagesSquare,
  Newspaper,
  Package,
  PenLine,
  PenTool,
  Receipt,
  ReceiptText,
  Send,
  Settings,
  ShieldAlert,
  Sparkles,
  StickyNote,
  Timer,
  Users,
  UsersRound,
  Wallet,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { ChiliPepper } from '@/components/icons/chili-pepper';

/**
 * Navigazione dell'admin (§4 del piano): una sola fonte per la sidebar e per
 * la command palette. Tredici voci nell'ordine del lavoro; le voci con una
 * pagina principale (Clienti, Trattative…) la aprono e mostrano sotto le
 * pagine collegate, i gruppi senza pagina propria (Comunicazioni, Contenuti,
 * Marketing) si aprono e chiudono e basta.
 */

export interface NavLinkItem {
  labelKey: string;
  icon: LucideIcon;
  path: string;
  /** Intestazione piccola prima di questa voce, dentro il gruppo (es. "Pagine del sito"). */
  sectionKey?: string;
  /** Parole in più per la ricerca della command palette. */
  keywords?: string;
}

export interface NavEntry {
  id: string;
  labelKey: string;
  icon: LucideIcon;
  /** Pagina principale; assente nei gruppi che si aprono e basta. */
  path?: string;
  keywords?: string;
  children?: NavLinkItem[];
}

export const NAVIGATION: readonly NavEntry[] = [
  { id: 'home', labelKey: 'nav.home', icon: Home, path: '/', keywords: 'oggi dashboard scadenze da fare' },
  { id: 'notifiche', labelKey: 'nav.notifications', icon: Bell, path: '/notifiche', keywords: 'avvisi campanella' },
  {
    id: 'clienti',
    labelKey: 'nav.clients',
    icon: Users,
    path: '/clienti',
    keywords: 'anagrafica aziende',
    children: [
      { labelKey: 'nav.people', icon: BookUser, path: '/persone', keywords: 'referenti contatti persone' },
      { labelKey: 'nav.collaborators', icon: Handshake, path: '/collaboratori', keywords: 'fornitori freelance' },
    ],
  },
  {
    id: 'trattative',
    labelKey: 'nav.deals',
    icon: Kanban,
    path: '/pipeline',
    keywords: 'pipeline lead opportunità',
    children: [
      { labelKey: 'nav.siteRequests', icon: Inbox, path: '/contatti', keywords: 'contatti form sito' },
    ],
  },
  {
    id: 'preventivi',
    labelKey: 'nav.quotesSignatures',
    icon: FileSignature,
    path: '/preventivi',
    keywords: 'offerte preventivi',
    children: [
      { labelKey: 'nav.signatures', icon: PenLine, path: '/firme', keywords: 'nda contratti firma elettronica' },
    ],
  },
  {
    id: 'progetti',
    labelKey: 'nav.projects',
    icon: FolderKanban,
    path: '/progetti',
    keywords: 'lavori task fasi',
    children: [
      { labelKey: 'nav.clientCampaigns', icon: Megaphone, path: '/marketing/campagne', keywords: 'campagne social clienti' },
      { labelKey: 'nav.timeTracking', icon: Timer, path: '/time-tracking', keywords: 'ore timer' },
    ],
  },
  {
    id: 'incassi',
    labelKey: 'nav.income',
    icon: Banknote,
    path: '/incassi',
    keywords: 'pagamenti crediti registro soldi',
    children: [
      { labelKey: 'nav.einvoices', icon: ReceiptText, path: '/fatture', keywords: 'fatture elettroniche sdi' },
      { labelKey: 'nav.billing', icon: Receipt, path: '/fatturazione', keywords: 'rate link proforma abbonamenti' },
      { labelKey: 'nav.expenses', icon: Wallet, path: '/spese' },
      { labelKey: 'nav.peperoni', icon: ChiliPepper, path: '/peperoni', keywords: 'accordi gratuiti permuta favori fatturati da terzi percentuale pepperoni' },
      { labelKey: 'nav.taxes', icon: Calculator, path: '/tasse', keywords: 'f24 inps forfettario' },
      { labelKey: 'nav.domains', icon: Globe, path: '/domini', keywords: 'rinnovi hosting' },
      { labelKey: 'nav.servicesCatalog', icon: Package, path: '/servizi', keywords: 'prodotti prezzi' },
    ],
  },
  {
    id: 'comunicazioni',
    labelKey: 'nav.group.communications',
    icon: MessagesSquare,
    children: [
      { labelKey: 'nav.mail', icon: Mail, path: '/posta', keywords: 'email' },
      { labelKey: 'nav.whatsapp', icon: MessageCircle, path: '/whatsapp', keywords: 'chat messaggi' },
    ],
  },
  { id: 'calendario', labelKey: 'nav.calendar', icon: Calendar, path: '/calendario', keywords: 'agenda appuntamenti prenotazioni' },
  {
    id: 'contenuti',
    labelKey: 'nav.group.content',
    icon: Newspaper,
    children: [
      { labelKey: 'nav.blog', icon: FileText, path: '/blog', keywords: 'articoli' },
      { labelKey: 'nav.aiGenerator', icon: Sparkles, path: '/blog/ai', keywords: 'genera articoli' },
      { labelKey: 'nav.caseStudies', icon: Image, path: '/portfolio', keywords: 'portfolio lavori' },
      { labelKey: 'nav.cmsServicePages', icon: Layers, path: '/cms/services', sectionKey: 'nav.section.sitePages', keywords: 'cms' },
      { labelKey: 'nav.cmsTeam', icon: UsersRound, path: '/cms/team', keywords: 'cms' },
      { labelKey: 'nav.cmsApproachLabel', icon: Compass, path: '/cms/approach', keywords: 'cms metodo' },
      { labelKey: 'nav.cmsCuriosita', icon: Lightbulb, path: '/cms/curiosita', keywords: 'cms' },
      { labelKey: 'nav.cmsFaq', icon: HelpCircle, path: '/cms/faq', keywords: 'cms domande' },
      { labelKey: 'nav.cmsGlossario', icon: BookText, path: '/cms/glossario', keywords: 'cms termini' },
      { labelKey: 'nav.cmsSeoCities', icon: MapPin, path: '/cms/seo-cities', keywords: 'cms città seo' },
      { labelKey: 'nav.cmsClientLogos', icon: Briefcase, path: '/cms/clients', keywords: 'cms loghi' },
    ],
  },
  {
    id: 'marketing',
    labelKey: 'nav.group.marketing',
    icon: Megaphone,
    children: [
      { labelKey: 'nav.emailAudience', icon: Users, path: '/email-marketing/audience', keywords: 'contatti iscritti newsletter' },
      { labelKey: 'nav.emailCampaigns', icon: Send, path: '/email-marketing/campagne', keywords: 'newsletter invii' },
      { labelKey: 'nav.forms', icon: FileCode, path: '/email-marketing/form', keywords: 'iscrizione' },
      { labelKey: 'nav.emailAutomations', icon: GitBranch, path: '/email-marketing/automazioni', keywords: 'sequenze' },
      { labelKey: 'nav.lists', icon: Layers, path: '/email-marketing/liste' },
      { labelKey: 'nav.segments', icon: Filter, path: '/email-marketing/segmenti' },
      { labelKey: 'nav.emailReport', icon: BarChart3, path: '/email-marketing/analytics', keywords: 'statistiche aperture clic' },
    ],
  },
  {
    id: 'appunti',
    labelKey: 'nav.group.notes',
    icon: Brain,
    path: '/brain',
    keywords: 'second brain memoria',
    children: [
      { labelKey: 'nav.notes', icon: StickyNote, path: '/notes' },
      { labelKey: 'nav.sketch', icon: PenTool, path: '/boards/sketch', keywords: 'lavagna disegno' },
      { labelKey: 'nav.mindMaps', icon: GitBranch, path: '/boards/mindmap', keywords: 'mappe mentali' },
    ],
  },
  {
    id: 'impostazioni',
    labelKey: 'nav.settings',
    icon: Settings,
    path: '/impostazioni',
    keywords: 'profilo sicurezza integrazioni sistema',
    children: [
      { labelKey: 'nav.workflow', icon: Workflow, path: '/workflows', keywords: 'automazioni' },
      { labelKey: 'nav.siteAnalytics', icon: BarChart3, path: '/analytics', keywords: 'traffico visite' },
      { labelKey: 'nav.gdprRequests', icon: ShieldAlert, path: '/privacy/gdpr-requests', keywords: 'privacy cancellazione' },
      { labelKey: 'nav.cookieConsent', icon: Cookie, path: '/privacy/cookie-consent', keywords: 'privacy' },
    ],
  },
];

/** Tutte le pagine raggiungibili dal menu, con la voce che le contiene. */
export interface NavDestination {
  labelKey: string;
  icon: LucideIcon;
  path: string;
  entry: NavEntry;
  keywords?: string;
}

export const NAV_DESTINATIONS: readonly NavDestination[] = NAVIGATION.flatMap((entry) => [
  ...(entry.path ? [{ labelKey: entry.labelKey, icon: entry.icon, path: entry.path, entry, keywords: entry.keywords }] : []),
  ...(entry.children ?? []).map((child) => ({ ...child, entry })),
]);

function matches(path: string, pathname: string): boolean {
  if (path === '/') return pathname === '/';
  return pathname === path || pathname.startsWith(`${path}/`);
}

/**
 * Voce attiva per un percorso: la più specifica che lo contiene
 * (/blog/ai → "AI Generator", /blog/123 → "Blog", /clienti/:id → "Clienti").
 */
export function activeDestination(pathname: string): NavDestination | null {
  let best: NavDestination | null = null;
  for (const dest of NAV_DESTINATIONS) {
    if (matches(dest.path, pathname) && (!best || dest.path.length > best.path.length)) best = dest;
  }
  return best;
}
