import { useEffect } from 'react';
import {
  ChevronsLeft,
  LogOut,
  ExternalLink,
  X,
  Sparkles,
} from 'lucide-react';
import { Logo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { useAiPanel } from '@/hooks/use-ai-panel';
import { cn } from '@/lib/utils';
import { SidebarNav } from './sidebar-nav';
import { SITE_URL } from '@/lib/public-urls';

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({ collapsed, onToggle, mobileOpen, onCloseMobile }: SidebarProps) {
  const { user, signOut } = useAuth();
  const { t } = useI18n();
  const aiPanel = useAiPanel();

  const handleSignOut = async () => {
    await signOut();
    // Full reload (non SPA navigate) per resettare lo stato globale: il widget
    // Cloudflare Turnstile mantiene singleton del loader script + container
    // ref interno, e un re-render via router lascia istanze stale che fanno
    // fallire il successivo render con "Verifica anti-bot non disponibile".
    // Anche React Query cache, hook state e contesti vari beneficiano dello
    // hard reset.
    window.location.assign('/login');
  };

  // Mobile drawer: close on Escape key (a11y convention for modal-like overlays).
  useEffect(() => {
    if (!mobileOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [mobileOpen, onCloseMobile]);

  return (
    <>
      {/* Mobile backdrop — sits between content (no z) and sidebar (z-50). */}
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-[var(--scrim)] lg:hidden z-[var(--z-sidebar-backdrop)]"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        className={cn(
          'fixed left-0 top-0 flex flex-col sidebar-island transition-transform duration-200 ease-in-out overflow-hidden lg:z-[var(--z-topbar)] z-[var(--z-sidebar-mobile)]',
          collapsed ? 'w-[44px]' : 'w-[248px]',
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        )}
        role={mobileOpen ? 'dialog' : undefined}
        aria-modal={mobileOpen ? 'true' : undefined}
        aria-label="Menu di navigazione"
      >
        {/* Header */}
        <div className={cn(
          'flex items-center border-b border-border',
          collapsed ? 'h-12 justify-center px-1' : 'h-16 justify-between pl-4 pr-2'
        )}>
          {!collapsed && (
            <>
              {/* Logo sopra l'eyebrow, come nell'header di PortalShell */}
              <div className="flex flex-col items-start gap-1.5">
                <Logo className="h-7 w-auto text-foreground" />
                <span className="text-[11px] font-medium uppercase leading-none tracking-[0.18em] text-muted-foreground">
                  Admin
                </span>
              </div>
              <Button variant="ghost" size="icon" className="hidden lg:flex h-7 w-7" onClick={onToggle} aria-label="Comprimi menu">
                <ChevronsLeft className="h-4 w-4" />
              </Button>
              {/* Mobile close: full 44px target for the drawer dismiss. */}
              <Button
                variant="ghost"
                size="icon"
                className="lg:hidden h-11 w-11"
                onClick={onCloseMobile}
                aria-label="Chiudi menu"
              >
                <X className="h-5 w-5" />
              </Button>
            </>
          )}
          {collapsed && (
            <button
              onClick={onToggle}
              aria-label="Espandi menu"
              className="flex h-8 w-8 items-center justify-center rounded-sm hover:bg-muted transition-colors"
            >
              <Logo collapsed className="h-5" />
            </button>
          )}
        </div>

        {/* Navigation */}
        <div className="flex-1 overflow-hidden">
          <SidebarNav collapsed={collapsed} />
        </div>

        {/* User section */}
        <div className={cn('border-t border-border', collapsed ? 'py-1.5 flex flex-col items-center' : 'p-3')}>
          {!collapsed ? (
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm bg-primary/15 text-foreground text-xs font-medium">
                  {user?.email?.[0].toUpperCase() || 'A'}
                </div>
                <div className="flex-1 truncate">
                  <p className="text-sm font-medium truncate">{user?.email}</p>
                </div>
              </div>
              <button
                onClick={aiPanel.toggle}
                aria-pressed={aiPanel.open}
                className={cn(
                  'flex w-full items-center justify-center gap-1.5 rounded-sm px-2 py-1.5 text-xs transition-colors',
                  aiPanel.open
                    ? 'bg-primary/15 text-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <Sparkles className="h-3 w-3" />
                {t('ai.assistant')}
              </button>
              <div className="flex gap-1">
                <a
                  href={SITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-sm px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                >
                  <ExternalLink className="h-3 w-3" />
                  {t('app.site')}
                </a>
                <button
                  onClick={handleSignOut}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-sm px-2 py-1.5 text-xs text-destructive hover:bg-destructive/10 transition-colors"
                >
                  <LogOut className="h-3 w-3" />
                  {t('app.signOut')}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-0.5">
              <Tooltip delayDuration={0}>
                <TooltipTrigger asChild>
                  <button
                    onClick={aiPanel.toggle}
                    aria-pressed={aiPanel.open}
                    aria-label={t('ai.assistant')}
                    className={cn(
                      'flex h-6 w-6 items-center justify-center rounded-sm transition-colors',
                      aiPanel.open ? 'bg-primary/15 text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    )}
                  >
                    <Sparkles className="h-3 w-3" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">{t('ai.assistant')}</TooltipContent>
              </Tooltip>
              <Tooltip delayDuration={0}>
                <TooltipTrigger asChild>
                  <div className="flex h-6 w-6 items-center justify-center rounded-sm bg-primary/15 text-foreground text-[10px] font-medium cursor-default">
                    {user?.email?.[0].toUpperCase() || 'A'}
                  </div>
                </TooltipTrigger>
                <TooltipContent side="right">{user?.email}</TooltipContent>
              </Tooltip>
              <Tooltip delayDuration={0}>
                <TooltipTrigger asChild>
                  <button
                    onClick={handleSignOut}
                    aria-label={t('app.signOut')}
                    className="flex h-5 w-5 items-center justify-center rounded-sm text-destructive hover:bg-destructive/10 transition-colors"
                  >
                    <LogOut className="h-2.5 w-2.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">{t('app.signOut')}</TooltipContent>
              </Tooltip>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
