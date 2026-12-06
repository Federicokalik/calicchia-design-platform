import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';

interface TopbarState {
  title: string;
  subtitle: string;
  actions: ReactNode | null;
}

type SetTopbar = React.Dispatch<React.SetStateAction<TopbarState>>;

const DEFAULT_STATE: TopbarState = { title: 'Dashboard', subtitle: '', actions: null };

// Due contesti: le pagine usano solo il setter (stabile), quindi non si
// ri-renderizzano quando la topbar cambia. Così le azioni si possono
// aggiornare a ogni cambio senza cicli, anche se sono JSX inline.
const TopbarStateContext = createContext<TopbarState>(DEFAULT_STATE);
const TopbarSetterContext = createContext<SetTopbar>(() => {});

export function TopbarProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<TopbarState>(DEFAULT_STATE);

  return (
    <TopbarSetterContext.Provider value={setState}>
      <TopbarStateContext.Provider value={state}>
        {children}
      </TopbarStateContext.Provider>
    </TopbarSetterContext.Provider>
  );
}

/**
 * Titolo, sottotitolo e azioni della topbar per la pagina corrente.
 * Le azioni si aggiornano quando cambiano (es. un pulsante che si abilita
 * dopo il caricamento dei dati); si azzera tutto allo smontaggio.
 */
export function useTopbar(config: { title: string; subtitle?: string; actions?: ReactNode }) {
  const setState = useContext(TopbarSetterContext);
  const actions = config.actions ?? null;

  useEffect(() => {
    setState({ title: config.title, subtitle: config.subtitle || '', actions });
  }, [config.title, config.subtitle, actions, setState]);

  // Reset to defaults only when the consuming page unmounts.
  useEffect(() => {
    return () => setState(DEFAULT_STATE);
  }, [setState]);
}

export function useTopbarState() {
  return useContext(TopbarStateContext);
}
