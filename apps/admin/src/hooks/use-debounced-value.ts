import { useEffect, useState } from 'react';

/** Valore che si aggiorna solo dopo `delay` ms senza cambiamenti (ricerche, importi digitati). */
export function useDebouncedValue<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}
