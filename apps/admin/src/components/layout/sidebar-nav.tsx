import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useI18n } from '@/hooks/use-i18n';
import { NAVIGATION, activeDestination, type NavEntry, type NavLinkItem } from '@/lib/navigation';

/**
 * Sidebar a 13 voci (§4 del piano, fase 8), dalla stessa fonte della command
 * palette (lib/navigation.ts).
 *  - Le voci con sottovoci si aprono e chiudono; di default è aperta solo
 *    quella della pagina corrente, la scelta dell'utente resta salvata.
 *  - La voce attiva è la più specifica che contiene il percorso (una sola) e
 *    viene portata in vista a ogni cambio di pagina.
 *  - Una sfumatura in fondo segnala che c'è altro da scorrere.
 *  - Compressa (solo icone): le voci con sottovoci aprono un menu.
 */

/** Chiave nuova: le voci sono cambiate (prima 12 gruppi per etichetta). */
const EXPANDED_KEY = 'admin.sidebar.expanded.v2';
const LEGACY_KEYS = ['admin.sidebar.collapsed-groups'];

function readExpanded(): Record<string, boolean> {
  try {
    for (const key of LEGACY_KEYS) window.localStorage.removeItem(key);
    const raw = window.localStorage.getItem(EXPANDED_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function writeExpanded(value: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(EXPANDED_KEY, JSON.stringify(value));
  } catch {
    /* storage non disponibile (finestra privata): la scelta vale per la sessione */
  }
}

const rowClass = (active: boolean) =>
  cn(
    // min-h-11: 44px di area di tocco sotto lg; da lg torna compatta.
    // Voce squadrata con tick d'accento a sinistra sull'attiva (.nav-item-active).
    'flex min-w-0 flex-1 items-center gap-3 border-l-2 px-3 py-2.5 lg:py-1.5 text-sm min-h-11 lg:min-h-0 transition-colors duration-150 focus-visible:outline-offset-[-2px]',
    active ? 'nav-item-active' : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
  );

function ChildLink({ item, active }: { item: NavLinkItem; active: boolean }) {
  const { t } = useI18n();
  return (
    <Link
      to={item.path}
      aria-current={active ? 'page' : undefined}
      className={cn(rowClass(active), 'pl-9 lg:py-1 text-[13px]')}
    >
      <item.icon className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{t(item.labelKey)}</span>
    </Link>
  );
}

function EntryRow({
  entry,
  open,
  activePath,
  onToggle,
}: {
  entry: NavEntry;
  open: boolean;
  activePath: string | null;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const label = t(entry.labelKey);
  const hasChildren = !!entry.children?.length;
  const selfActive = !!entry.path && activePath === entry.path;
  const childActive = !!entry.children?.some((c) => c.path === activePath);

  const chevron = hasChildren && (
    <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
  );
  const marker = !open && childActive && (
    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label={t('nav.current')} />
  );

  return (
    <div>
      {entry.path ? (
        <div className="flex items-stretch">
          <Link to={entry.path} aria-current={selfActive ? 'page' : undefined} className={rowClass(selfActive)}>
            <entry.icon className="h-4 w-4 shrink-0" />
            <span className="flex-1 truncate">{label}</span>
            {marker}
          </Link>
          {hasChildren && (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={open}
              aria-label={t(open ? 'nav.collapse' : 'nav.expand', { label })}
              className="flex w-9 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-offset-[-2px]"
            >
              {chevron}
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className={cn(rowClass(false), 'w-full text-left')}
        >
          <entry.icon className="h-4 w-4 shrink-0" />
          <span className="flex-1 truncate">{label}</span>
          {marker}
          {chevron}
        </button>
      )}

      {hasChildren && open && (
        <div className="mt-0.5 space-y-0.5">
          {entry.children!.map((child) => (
            <Fragment key={child.path}>
              {child.sectionKey && (
                <p className="pl-9 pr-3 pt-2 pb-0.5 text-[10px] font-medium uppercase tracking-[0.16em] text-muted-foreground/80">
                  {t(child.sectionKey)}
                </p>
              )}
              <ChildLink item={child} active={child.path === activePath} />
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

/** Sidebar compressa: solo icone, le sottovoci in un menu. */
function CollapsedEntry({ entry, activePath, active }: { entry: NavEntry; activePath: string | null; active: boolean }) {
  const { t } = useI18n();
  const label = t(entry.labelKey);
  const iconClass = cn(
    'flex items-center justify-center rounded-sm p-1.5 transition-colors duration-150 focus-visible:outline-offset-[-2px]',
    active ? 'bg-primary/15 text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
  );

  if (!entry.children?.length && entry.path) {
    return (
      <Tooltip delayDuration={0}>
        <TooltipTrigger asChild>
          <Link to={entry.path} aria-label={label} aria-current={active ? 'page' : undefined} className={iconClass}>
            <entry.icon className="h-4 w-4 shrink-0" />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>{label}</TooltipContent>
      </Tooltip>
    );
  }

  const links: NavLinkItem[] = [
    ...(entry.path ? [{ labelKey: entry.labelKey, icon: entry.icon, path: entry.path }] : []),
    ...(entry.children ?? []),
  ];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={label} className={iconClass}>
          <entry.icon className="h-4 w-4 shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="start" sideOffset={8} className="w-56">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {links.map((item) => (
          <DropdownMenuItem key={item.path} asChild>
            <Link to={item.path} className={cn('gap-2', item.path === activePath && 'font-medium text-foreground')}>
              <item.icon className="h-3.5 w-3.5 shrink-0" />
              {t(item.labelKey)}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SidebarNav({ collapsed }: { collapsed: boolean }) {
  const location = useLocation();
  const navRef = useRef<HTMLElement>(null);
  const [userToggles, setUserToggles] = useState<Record<string, boolean>>(() => readExpanded());
  const [canScrollDown, setCanScrollDown] = useState(false);

  const active = useMemo(() => activeDestination(location.pathname), [location.pathname]);
  const activePath = active?.path ?? null;
  const activeEntryId = active?.entry.id ?? null;

  const isOpen = (entry: NavEntry) => {
    if (!entry.children?.length) return false;
    if (entry.id in userToggles) return userToggles[entry.id];
    return entry.id === activeEntryId;
  };

  const toggle = (entry: NavEntry) => {
    const next = { ...userToggles, [entry.id]: !isOpen(entry) };
    setUserToggles(next);
    writeExpanded(next);
  };

  const updateScrollHint = () => {
    const el = navRef.current;
    if (!el) return;
    setCanScrollDown(el.scrollHeight - el.scrollTop - el.clientHeight > 8);
  };

  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    el.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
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
    <div className="relative h-full min-h-0">
      <nav
        ref={navRef}
        onScroll={updateScrollHint}
        aria-label="Sezioni dell'admin"
        className={cn(
          'h-full overflow-y-auto scrollbar-auto',
          collapsed ? 'py-1.5 flex flex-col items-center gap-0.5' : 'p-3 space-y-0.5',
        )}
      >
        {NAVIGATION.map((entry) =>
          collapsed ? (
            <CollapsedEntry key={entry.id} entry={entry} activePath={activePath} active={entry.id === activeEntryId} />
          ) : (
            <EntryRow key={entry.id} entry={entry} open={isOpen(entry)} activePath={activePath} onToggle={() => toggle(entry)} />
          ),
        )}
      </nav>
      {canScrollDown && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent"
        />
      )}
    </div>
  );
}
