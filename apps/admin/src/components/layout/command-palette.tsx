import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Plus, StickyNote, User, type LucideIcon } from 'lucide-react';
import {
  CommandDialog, CommandEmpty, CommandGroup, CommandInput,
  CommandItem, CommandList, CommandSeparator,
} from '@/components/ui/command';
import { useI18n } from '@/hooks/use-i18n';
import { apiFetch } from '@/lib/api';
import { NAVIGATION, NAV_DESTINATIONS } from '@/lib/navigation';

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface CommandLink {
  labelKey: string;
  icon: LucideIcon;
  path: string;
}

const quickActions: CommandLink[] = [
  { labelKey: 'command.newQuote', icon: Plus, path: '/preventivi/new' },
  { labelKey: 'command.newBlogPost', icon: Plus, path: '/blog/new' },
  { labelKey: 'command.newPortfolioProject', icon: Plus, path: '/portfolio/new' },
  { labelKey: 'command.newNote', icon: Plus, path: '/notes' },
  { labelKey: 'command.newSketch', icon: Plus, path: '/boards/sketch' },
  { labelKey: 'command.newMindMap', icon: Plus, path: '/boards/mindmap' },
];

/**
 * Command palette (⌘K). Le pagine sono le stesse voci della sidebar
 * (lib/navigation.ts), raggruppate come lì; la ricerca trova anche clienti e
 * note. Caricata su richiesta al primo ⌘K (cmdk resta fuori dal bundle di avvio).
 */
export default function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const navigate = useNavigate();
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const searching = open && search.trim().length >= 2;

  const { data: customerResults } = useQuery({
    queryKey: ['cmd-customers', search],
    queryFn: () => apiFetch(`/api/customers?search=${encodeURIComponent(search)}&limit=5`),
    enabled: searching,
  });

  const { data: noteResults } = useQuery({
    queryKey: ['cmd-notes', search],
    queryFn: () => apiFetch(`/api/notes?search=${encodeURIComponent(search)}&limit=5`),
    enabled: searching,
  });

  const customers = customerResults?.customers || [];
  const searchedNotes = noteResults?.notes || [];

  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);

  const runAction = (path: string) => {
    navigate(path);
    onOpenChange(false);
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput
        placeholder={t('command.placeholder')}
        value={search}
        onValueChange={setSearch}
      />
      <CommandList>
        <CommandEmpty>{t('command.empty')}</CommandEmpty>

        {customers.length > 0 && (
          <>
            <CommandGroup heading={t('command.customers')}>
              {customers.map((c: any) => (
                <CommandItem key={c.id} value={`cliente ${c.contact_name} ${c.company_name || ''}`} onSelect={() => runAction(`/clienti/${c.id}`)}>
                  <User className="mr-2 h-4 w-4" />
                  <span>{c.contact_name}</span>
                  {c.company_name && <span className="ml-2 text-muted-foreground text-xs">{c.company_name}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {searchedNotes.length > 0 && (
          <>
            <CommandGroup heading={t('command.notes')}>
              {searchedNotes.map((n: any) => (
                <CommandItem key={n.id} value={`nota ${n.title}`} onSelect={() => runAction(`/notes/${n.id}`)}>
                  <StickyNote className="mr-2 h-4 w-4" />
                  <span>{n.title}</span>
                  {n.tags?.length > 0 && <span className="ml-2 text-muted-foreground text-[10px]">{n.tags.slice(0, 2).join(', ')}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {NAVIGATION.map((entry) => {
          const destinations = NAV_DESTINATIONS.filter((d) => d.entry === entry);
          const groupLabel = t(entry.labelKey);
          return (
            <CommandGroup key={entry.id} heading={groupLabel}>
              {destinations.map((dest) => {
                const label = t(dest.labelKey);
                return (
                  <CommandItem
                    key={dest.path}
                    value={`${label} ${groupLabel} ${dest.keywords ?? ''} ${dest.path}`}
                    onSelect={() => runAction(dest.path)}
                  >
                    <dest.icon className="mr-2 h-4 w-4" />
                    {label}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          );
        })}

        <CommandSeparator />

        <CommandGroup heading={t('command.quickActions')}>
          {quickActions.map((action) => {
            const label = t(action.labelKey);
            return (
              <CommandItem key={action.labelKey} value={label} onSelect={() => runAction(action.path)}>
                <action.icon className="mr-2 h-4 w-4" />
                {label}
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
