import { Suspense, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { lazyWithReload } from '@/lib/chunk-reload';
import { useSidebar } from '@/hooks/use-sidebar';
import { useCommandPalette } from '@/hooks/use-command-palette';
import { TopbarProvider } from '@/hooks/use-topbar';
import { AiEntityContextProvider } from '@/hooks/use-ai-entity-context';
import { AiPanelProvider } from '@/hooks/use-ai-panel';
import { AiLauncher } from '@/components/ai/ai-launcher';
import { Sidebar } from './sidebar';
import { Topbar } from './topbar';
import { KbWarningBanner } from './kb-warning-banner';
import { KbMissingDialog } from './kb-missing-dialog';
import { AppErrorFallback } from './app-error-fallback';

// cmdk e il dialogo si scaricano al primo ⌘K.
const CommandPalette = lazyWithReload(() => import('./command-palette'));

/**
 * Errore di una pagina (o chunk che non arriva): sidebar e topbar restano in
 * piedi e, cambiando pagina, il boundary riparte da solo.
 */
function PageErrorFallback({ error, resetError }: { error: unknown; resetError: () => void }) {
  const { pathname } = useLocation();
  const [failedAt] = useState(pathname);
  useEffect(() => {
    if (pathname !== failedAt) resetError();
  }, [pathname, failedAt, resetError]);
  return <AppErrorFallback error={error} compact />;
}

/** Segnaposto leggero mentre arriva il chunk della pagina. */
function PageFallback() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center" role="status" aria-label="Caricamento della pagina">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted border-t-primary" />
    </div>
  );
}

export function AppLayout() {
  const sidebar = useSidebar();
  const commandPalette = useCommandPalette();
  const location = useLocation();
  const hideAiBar = /^\/boards\/(sketch|mindmap)\//.test(location.pathname);
  const [paletteLoaded, setPaletteLoaded] = useState(false);
  if (commandPalette.open && !paletteLoaded) setPaletteLoaded(true);

  return (
    <TopbarProvider>
    <AiEntityContextProvider>
    <AiPanelProvider>
    <TooltipProvider>
      <div className="min-h-screen bg-background">
        <Sidebar
          collapsed={sidebar.collapsed}
          onToggle={sidebar.toggle}
          mobileOpen={sidebar.mobileOpen}
          onCloseMobile={sidebar.closeMobile}
        />

        <Topbar
          onMenuClick={sidebar.toggleMobile}
          onSearchClick={commandPalette.toggle}
          sidebarCollapsed={sidebar.collapsed}
        />

        <div
          className={cn(
            'transition-all duration-200 ease-in-out',
            sidebar.collapsed ? 'lg:ml-[60px]' : 'lg:ml-[264px]'
          )}
        >
          {/*
            pt-14 mobile = 56px topbar; pt-16 lg = 64px topbar (matches topbar.tsx).
            pb-24 mobile riserva spazio per l'AI bubble bottom-left (~56+16),
            evita che copra l'ultimo contenuto della pagina. lg torna a pb-4
            perche' a desktop il bubble e' al margine ma scrollabile via.
          */}
          <main className="px-4 lg:px-5 pb-24 lg:pb-4 pt-14 lg:pt-16">
            <KbWarningBanner />
            <Sentry.ErrorBoundary fallback={({ error, resetError }) => <PageErrorFallback error={error} resetError={resetError} />}>
              <Suspense fallback={<PageFallback />}>
                <Outlet />
              </Suspense>
            </Sentry.ErrorBoundary>
          </main>
        </div>

        {/* Assistente AI: nascosto sulle lavagne */}
        {!hideAiBar && (
          <Sentry.ErrorBoundary fallback={<></>}>
            <AiLauncher />
          </Sentry.ErrorBoundary>
        )}

        <KbMissingDialog />

        {paletteLoaded && (
          <Sentry.ErrorBoundary fallback={<></>}>
            <Suspense fallback={null}>
              <CommandPalette open={commandPalette.open} onOpenChange={commandPalette.setOpen} />
            </Suspense>
          </Sentry.ErrorBoundary>
        )}
      </div>
    </TooltipProvider>
    </AiPanelProvider>
    </AiEntityContextProvider>
    </TopbarProvider>
  );
}
