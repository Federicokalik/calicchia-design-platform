import { Outlet, useLocation } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useSidebar } from '@/hooks/use-sidebar';
import { useCommandPalette } from '@/hooks/use-command-palette';
import { useSessionWarning } from '@/hooks/use-session-warning';
import { TopbarProvider } from '@/hooks/use-topbar';
import { AiEntityContextProvider } from '@/hooks/use-ai-entity-context';
import { AiPanelProvider } from '@/hooks/use-ai-panel';
import { Sidebar } from './sidebar';
import { Topbar } from './topbar';
import { CommandPalette } from './command-palette';
import { KbWarningBanner } from './kb-warning-banner';
import { KbMissingDialog } from './kb-missing-dialog';
import { AiBar } from '@/components/ai/ai-bar';

export function AppLayout() {
  const sidebar = useSidebar();
  const commandPalette = useCommandPalette();
  const location = useLocation();
  useSessionWarning();
  const hideAiBar = /^\/boards\/(sketch|mindmap|mind-maps)\//.test(location.pathname);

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
            <Outlet />
          </main>
        </div>

        {/* AI Chatbot bubble — hidden on canvas pages */}
        {!hideAiBar && <AiBar />}

        <KbMissingDialog />

        <CommandPalette
          open={commandPalette.open}
          onOpenChange={commandPalette.setOpen}
        />
      </div>
    </TooltipProvider>
    </AiPanelProvider>
    </AiEntityContextProvider>
    </TopbarProvider>
  );
}
