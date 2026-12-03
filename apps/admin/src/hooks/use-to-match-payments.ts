import { useQuery } from '@tanstack/react-query';
import { fetchPayments } from '@/lib/money';

/**
 * Le due code di "Da abbinare" (senza cliente; con cliente ma con una parte
 * non abbinata), condivise fra la tab e il contatore in testa a Incassi.
 */
export function useToMatchPayments() {
  const unmatched = useQuery({
    queryKey: ['money', 'payments', 'unmatched'],
    queryFn: () => fetchPayments({ view: 'unmatched', limit: 500 }),
  });
  const unallocated = useQuery({
    queryKey: ['money', 'payments', 'unallocated'],
    queryFn: () => fetchPayments({ view: 'unallocated', limit: 500 }),
  });
  const withoutCustomer = unmatched.data?.payments ?? [];
  const ids = new Set(withoutCustomer.map((p) => p.id));
  // Quelli senza cliente stanno già nella prima coda.
  const partial = (unallocated.data?.payments ?? []).filter((p) => !ids.has(p.id));
  return {
    isLoading: unmatched.isLoading || unallocated.isLoading,
    withoutCustomer,
    partial,
    count: withoutCustomer.length + partial.length,
  };
}
