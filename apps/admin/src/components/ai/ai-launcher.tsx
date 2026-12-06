import { Suspense, useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { useAiPanel } from '@/hooks/use-ai-panel';
import { useI18n } from '@/hooks/use-i18n';
import { lazyWithReload } from '@/lib/chunk-reload';

const AiBar = lazyWithReload(() => import('./ai-bar'));

/**
 * Punto d'ingresso dell'assistente AI, montato su ogni pagina. Finché non lo
 * si apre (pulsante su mobile, ⌘J, voce della sidebar) resta solo il pulsante:
 * la chat (react-markdown compreso) si scarica alla prima apertura e poi resta
 * montata, così la conversazione sopravvive alla chiusura del pannello.
 */
export function AiLauncher() {
  const { t } = useI18n();
  const { open, setOpen } = useAiPanel();
  const [loaded, setLoaded] = useState(open);
  const [expandOnLoad, setExpandOnLoad] = useState(false);

  // Aperto da fuori (voce della sidebar, stato salvato): si carica la chat.
  if (open && !loaded) setLoaded(true);

  const openChat = () => {
    setExpandOnLoad(true);
    setLoaded(true);
    setOpen(true);
  };

  // ⌘J prima del caricamento; dopo lo gestisce la chat stessa.
  useEffect(() => {
    if (loaded) return;
    const handleKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'j') {
        e.preventDefault();
        setExpandOnLoad(true);
        setLoaded(true);
        setOpen(true);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [loaded, setOpen]);

  const fab = (
    <button
      type="button"
      onClick={openChat}
      className="lg:hidden fixed bottom-4 left-4 h-14 w-14 rounded-full bg-primary text-primary-foreground shadow-lg hover:shadow-xl active:scale-95 transition-all flex items-center justify-center z-[var(--z-ai-bubble)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      aria-label={t('ai.openAssistant')}
    >
      <Sparkles className="h-5 w-5" />
    </button>
  );

  if (!loaded) return fab;
  return (
    <Suspense fallback={fab}>
      <AiBar initialExpanded={expandOnLoad} />
    </Suspense>
  );
}
