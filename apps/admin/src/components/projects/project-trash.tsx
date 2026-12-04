import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Loader2, RotateCcw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ResponsiveTable, type ResponsiveTableColumn } from '@/components/ui/responsive-table';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { ProjectStatusBadge } from '@/components/projects/project-status';
import { TRASH_DAYS } from '@/hooks/use-project-trash';
import { daysUntil, fetchTrash, formatProjectDate, projectApi, projectKeys } from '@/lib/projects';
import { cn } from '@/lib/utils';
import type { TrashedProject } from '@/types/projects';

/**
 * Eliminazione definitiva con conferma forte: elenca cosa sparisce e cosa
 * resta, e chiede di scrivere il nome del progetto.
 */
function PurgeDialog({ project, onClose }: { project: TrashedProject; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState('');
  const purge = useMutation({
    mutationFn: () => projectApi.purge(project.id),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: projectKeys.trash });
      const { files_deleted, files_failed } = res.purged;
      if (files_failed > 0) {
        toast.warning(`"${res.purged.name}" eliminato definitivamente`, {
          description: `${files_failed} file del cliente non si sono potuti cancellare dallo storage: sono nel log del server.`,
        });
      } else {
        toast.success(`"${res.purged.name}" eliminato definitivamente`, {
          description: files_deleted > 0 ? `Cancellati ${files_deleted} file del cliente dallo storage.` : undefined,
        });
      }
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Eliminazione definitiva non riuscita'),
  });
  const matches = typed.trim() === project.name.trim();

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !purge.isPending) onClose(); }}>
      <AlertDialogContent className="sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-status-danger-foreground" />
            Eliminare definitivamente "{project.name}"?
          </AlertDialogTitle>
          <AlertDialogDescription>Non si può annullare: dopo non c'è più modo di recuperarlo.</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-3 text-sm">
          <div className="rounded-md border border-status-danger/40 bg-status-danger-soft px-3 py-2">
            <p className="font-medium text-status-danger-foreground">Sparisce per sempre</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-foreground">
              <li>task (con i loro commenti), fasi e ore registrate;</li>
              <li>messaggi con il cliente, note interne e timeline del portale;</li>
              <li>file caricati dal cliente per questo progetto, cancellati anche dallo storage;</li>
              <li>consegne (con versioni e feedback) e anteprime del sito.</li>
            </ul>
          </div>
          <div className="rounded-md border px-3 py-2">
            <p className="font-medium">Resta, scollegato dal progetto</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
              <li>incassi, crediti, fatture e proforma (i registri fiscali non si toccano);</li>
              <li>spese e preventivi;</li>
              <li>appunti e lavagne collegati.</li>
            </ul>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="purge-confirm">
              Per confermare scrivi il nome del progetto: <strong className="font-semibold">{project.name}</strong>
            </Label>
            <Input
              id="purge-confirm"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              autoFocus
              placeholder={project.name}
            />
          </div>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={purge.isPending}>Annulla</AlertDialogCancel>
          <Button variant="destructive" disabled={!matches || purge.isPending} onClick={() => purge.mutate()}>
            {purge.isPending ? <Loader2 className="animate-spin" /> : <Trash2 />}
            Elimina definitivamente
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Cestino dei progetti: ripristino ed eliminazione definitiva (automatica dopo 30 giorni). */
export function ProjectTrashView() {
  const queryClient = useQueryClient();
  const [purging, setPurging] = useState<TrashedProject | null>(null);
  const { data, isLoading } = useQuery({ queryKey: projectKeys.trash, queryFn: fetchTrash });
  const projects = data?.projects ?? [];

  const restore = useMutation({
    mutationFn: (id: string) => projectApi.restore(id),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: projectKeys.list });
      toast.success(`"${res.project?.name ?? 'Progetto'}" ripristinato`);
    },
    onError: (err: Error) => toast.error(err.message || 'Ripristino non riuscito'),
  });

  if (isLoading) return <LoadingState />;

  const columns: ResponsiveTableColumn<TrashedProject>[] = [
    {
      key: 'name',
      header: 'Progetto',
      primary: true,
      cell: (p) => (
        <div className="min-w-0">
          <p className="truncate font-medium">{p.name}</p>
          <p className="truncate text-xs text-muted-foreground">{p.customer_name || 'Cliente'}</p>
        </div>
      ),
    },
    { key: 'status', header: 'Stato', hideOnMobile: true, cell: (p) => <ProjectStatusBadge status={p.status} /> },
    {
      key: 'deleted',
      header: 'Nel cestino dal',
      cell: (p) => <span className="whitespace-nowrap tabular-nums">{formatProjectDate(p.deleted_at)}</span>,
    },
    {
      key: 'purge',
      header: 'Eliminazione definitiva',
      cell: (p) => {
        const days = daysUntil(p.purge_on);
        return (
          <span className={cn('whitespace-nowrap tabular-nums', days !== null && days <= 3 && 'font-medium text-status-danger-foreground')}>
            {formatProjectDate(p.purge_on)}
            {days !== null && (
              <span className="ml-1 text-xs text-muted-foreground">
                ({days <= 0 ? 'oggi' : days === 1 ? 'domani' : `tra ${days} giorni`})
              </span>
            )}
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: <span className="sr-only">Azioni</span>,
      align: 'right',
      cell: (p) => (
        <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate(p.id)}>
            {restore.isPending && restore.variables === p.id ? <Loader2 className="animate-spin" /> : <RotateCcw />}
            Ripristina
          </Button>
          <Button size="sm" variant="ghost" className="text-status-danger-foreground hover:text-status-danger-foreground" onClick={() => setPurging(p)}>
            <Trash2 /> Elimina definitivamente
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        I progetti eliminati restano qui {TRASH_DAYS} giorni, poi spariscono da soli. Ripristinati tornano esattamente com'erano.
      </p>
      <ResponsiveTable
        columns={columns}
        rows={projects}
        rowKey={(p) => p.id}
        emptyState={<EmptyState title="Il cestino è vuoto" description="I progetti eliminati compaiono qui per 30 giorni." icon={Trash2} />}
      />
      {purging && <PurgeDialog key={purging.id} project={purging} onClose={() => setPurging(null)} />}
    </div>
  );
}
