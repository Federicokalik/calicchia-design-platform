import { useCallback } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useConfirm } from '@/hooks/use-confirm';
import { projectApi, projectKeys } from '@/lib/projects';

/** Giorni di permanenza nel cestino prima dell'eliminazione definitiva (API: TRASH_DAYS). */
export const TRASH_DAYS = 30;

/**
 * "Elimina" un progetto: conferma, poi lo sposta nel cestino (DELETE
 * /api/client-projects/:id). Il toast offre "Ripristina" subito.
 * Restituisce true se il progetto è finito nel cestino.
 */
export function useTrashProject(): (project: { id: string; name: string }) => Promise<boolean> {
  const queryClient = useQueryClient();
  const confirm = useConfirm();

  const restore = useMutation({
    mutationFn: (id: string) => projectApi.restore(id),
    onSuccess: (_res, id) => {
      void queryClient.invalidateQueries({ queryKey: projectKeys.list });
      void queryClient.invalidateQueries({ queryKey: projectKeys.detail(id) });
      toast.success('Progetto ripristinato');
    },
    onError: (err: Error) => toast.error(err.message || 'Ripristino non riuscito'),
  });

  const trash = useMutation({
    mutationFn: (id: string) => projectApi.trash(id),
    onError: (err: Error) => toast.error(err.message || 'Il progetto non è stato spostato nel cestino'),
  });

  return useCallback(
    async (project) => {
      const ok = await confirm({
        title: `Spostare "${project.name}" nel cestino?`,
        description:
          `Sparisce dall'elenco, dal portale del cliente e dai conteggi. Per ${TRASH_DAYS} giorni lo ripristini dal cestino ` +
          `(Progetti → Cestino) esattamente com'era; dopo viene eliminato definitivamente.`,
        confirmText: 'Sposta nel cestino',
        variant: 'destructive',
      });
      if (!ok) return false;
      try {
        await trash.mutateAsync(project.id);
      } catch {
        return false;
      }
      queryClient.removeQueries({ queryKey: projectKeys.detail(project.id) });
      void queryClient.invalidateQueries({ queryKey: projectKeys.list });
      toast.success(`"${project.name}" è nel cestino`, {
        description: `Si ripristina entro ${TRASH_DAYS} giorni.`,
        action: { label: 'Ripristina', onClick: () => restore.mutate(project.id) },
      });
      return true;
    },
    [confirm, queryClient, restore, trash],
  );
}
