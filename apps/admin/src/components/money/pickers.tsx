import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronsUpDown, Loader2, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { apiFetch } from '@/lib/api';
import { customerDisplayName } from '@/lib/money';
import { cn } from '@/lib/utils';
import { useDebouncedValue } from '@/hooks/use-debounced-value';

export interface PickedCustomer {
  id: string;
  name: string;
}

interface CustomerRow {
  id: string;
  contact_name: string | null;
  company_name: string | null;
  email: string | null;
}

/**
 * Scelta del cliente con ricerca sul server (nome, azienda, email). Popover
 * con un campo e un elenco di bottoni: frecce su/giù e Invio per sceglierlo
 * da tastiera.
 */
export function CustomerPicker({
  value,
  onChange,
  allowClear = false,
  disabled = false,
  placeholder = 'Scegli il cliente',
  id,
}: {
  value: PickedCustomer | null;
  onChange: (c: PickedCustomer | null) => void;
  allowClear?: boolean;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  const term = useDebouncedValue(search.trim(), 250);

  const { data, isFetching } = useQuery<{ customers: CustomerRow[] }>({
    queryKey: ['money', 'customer-search', term],
    queryFn: () => apiFetch(`/api/customers?${new URLSearchParams({ search: term, limit: '20' })}`),
    enabled: open,
    staleTime: 60_000,
  });
  const customers = useMemo(() => data?.customers ?? [], [data]);

  useEffect(() => setActive(0), [term]);

  const pick = (c: CustomerRow) => {
    onChange({ id: c.id, name: customerDisplayName(c) || c.email || 'Cliente' });
    setOpen(false);
    setSearch('');
  };

  return (
    <div className="flex items-center gap-1">
      <Popover open={open} onOpenChange={setOpen} modal>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            disabled={disabled}
            className="w-full min-w-0 justify-between font-normal"
          >
            <span className={cn('truncate', !value && 'text-muted-foreground')}>{value?.name || placeholder}</span>
            <ChevronsUpDown className="opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-[260px] p-0">
          <div className="relative border-b p-2">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cerca nome, azienda o email"
              className="h-9 pl-8"
              aria-label="Cerca cliente"
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActive((i) => Math.min(i + 1, customers.length - 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActive((i) => Math.max(i - 1, 0));
                } else if (e.key === 'Enter' && customers[active]) {
                  e.preventDefault();
                  pick(customers[active]);
                }
              }}
            />
          </div>
          <div role="listbox" className="max-h-64 overflow-y-auto p-1">
            {isFetching && customers.length === 0 ? (
              <p className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Ricerca…
              </p>
            ) : customers.length === 0 ? (
              <p className="px-3 py-4 text-xs text-muted-foreground">Nessun cliente trovato</p>
            ) : (
              customers.map((c, i) => {
                const name = customerDisplayName(c) || c.email || 'Cliente';
                const sub = c.company_name && c.contact_name ? c.contact_name : c.email;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="option"
                    aria-selected={value?.id === c.id}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(c)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm',
                      i === active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                    )}
                  >
                    <Check className={cn('h-3.5 w-3.5 shrink-0', value?.id === c.id ? 'opacity-100' : 'opacity-0')} />
                    <span className="min-w-0">
                      <span className="block truncate">{name}</span>
                      {sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </PopoverContent>
      </Popover>
      {allowClear && value && !disabled && (
        <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label="Togli il cliente" onClick={() => onChange(null)}>
          <X />
        </Button>
      )}
    </div>
  );
}

const NO_PROJECT = '__none__';

interface ProjectRow {
  id: string;
  name: string | null;
  status?: string | null;
}

/** Progetto (facoltativo) fra quelli del cliente scelto. */
export function ProjectSelect({
  customerId,
  value,
  onChange,
  disabled = false,
  id,
}: {
  customerId: string | null;
  value: string | null;
  onChange: (projectId: string | null) => void;
  disabled?: boolean;
  id?: string;
}) {
  const { data, isLoading } = useQuery<{ projects: ProjectRow[] }>({
    queryKey: ['customer-projects', customerId],
    queryFn: () => apiFetch(`/api/client-projects?customer_id=${customerId}`),
    enabled: !!customerId,
  });
  const projects = data?.projects ?? [];
  const known = !value || projects.some((p) => p.id === value);

  return (
    <Select
      value={value ?? NO_PROJECT}
      onValueChange={(v) => onChange(v === NO_PROJECT ? null : v)}
      disabled={disabled || !customerId}
    >
      <SelectTrigger id={id}>
        <SelectValue placeholder={customerId ? (isLoading ? 'Carico i progetti…' : 'Nessun progetto') : 'Prima il cliente'} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_PROJECT}>Nessun progetto</SelectItem>
        {!known && value && <SelectItem value={value}>Progetto collegato</SelectItem>}
        {projects.map((p) => (
          <SelectItem key={p.id} value={p.id}>{p.name || 'Progetto senza nome'}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
