import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Lock, MessageSquare, Pencil, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { MessageText } from '@/components/shared/message-text';
import { PortalMessageThread } from '@/components/projects/portal-message-thread';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { apiFetch } from '@/lib/api';
import { projectKeys } from '@/lib/projects';
import type { ProjectComment } from '@/types/projects';
import { formatDateTime } from '@/lib/format';

const MAX_NOTE = 5000;

function formatWhen(iso: string): string {
  return formatDateTime(iso, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/**
 * Note interne del progetto (canale 'internal' di project_comments): il
 * cliente non le vede mai. I commenti ai singoli task restano nei task.
 */
function ProjectInternalNotes({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { user } = useAuth();
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: string; content: string } | null>(null);
  const queryKey = projectKeys.internalNotes(projectId);

  const { data, isLoading } = useQuery<{ comments: ProjectComment[] }>({
    queryKey,
    queryFn: () => apiFetch(`/api/project-comments?project_id=${projectId}&channel=internal`),
  });
  const notes = data?.comments ?? [];

  const invalidate = () => queryClient.invalidateQueries({ queryKey });

  const addMutation = useMutation({
    mutationFn: (content: string) =>
      apiFetch('/api/project-comments', {
        method: 'POST',
        body: JSON.stringify({ project_id: projectId, user_id: user?.id, content }),
      }),
    onSuccess: () => {
      setDraft('');
      void invalidate();
      toast.success('Nota interna salvata');
    },
    onError: (err: Error) => toast.error(err.message || 'Nota non salvata'),
  });

  const editMutation = useMutation({
    mutationFn: ({ id, content }: { id: string; content: string }) =>
      apiFetch(`/api/project-comments/${id}`, { method: 'PUT', body: JSON.stringify({ content }) }),
    onSuccess: () => {
      setEditing(null);
      void invalidate();
      toast.success('Nota aggiornata');
    },
    onError: (err: Error) => toast.error(err.message || 'Nota non aggiornata'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/project-comments/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void invalidate();
      toast.success('Nota eliminata');
    },
    onError: (err: Error) => toast.error(err.message || 'Nota non eliminata'),
  });

  const submit = () => {
    const content = draft.trim();
    if (!content || !user?.id || addMutation.isPending) return;
    addMutation.mutate(content);
  };

  if (isLoading) return <LoadingState />;

  return (
    <div className="flex flex-col gap-4">
      <div className="space-y-3">
        {notes.length === 0 ? (
          <EmptyState
            title="Nessuna nota interna"
            description="Appunti di lavoro sul progetto, visibili solo a te: decisioni, accessi da chiedere, cose da ricordare."
            icon={Lock}
          />
        ) : (
          notes.map((note) => {
            const mine = !!user?.id && note.user_id === user.id;
            const isEditing = editing?.id === note.id;
            return (
              <article key={note.id} className="rounded-md border border-status-warning/30 bg-status-warning-soft/40 px-3 py-2.5">
                <header className="flex items-center gap-2">
                  <Lock className="h-3 w-3 text-status-warning-foreground" />
                  <span className="text-xs font-medium">{note.user_email || 'Admin'}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {formatWhen(note.created_at)}
                    {note.updated_at && note.updated_at !== note.created_at && ' · modificata'}
                  </span>
                  {mine && !isEditing && (
                    <div className="ml-auto flex items-center">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        aria-label="Modifica la nota"
                        onClick={() => setEditing({ id: note.id, content: note.content })}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground hover:text-status-danger-foreground"
                        aria-label="Elimina la nota"
                        disabled={deleteMutation.isPending}
                        onClick={async () => {
                          if (await confirm({ title: 'Eliminare la nota interna?', confirmText: 'Elimina', variant: 'destructive' })) {
                            deleteMutation.mutate(note.id);
                          }
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </header>
                {isEditing ? (
                  <div className="mt-2 space-y-2">
                    <Textarea
                      value={editing.content}
                      onChange={(e) => setEditing({ id: note.id, content: e.target.value })}
                      rows={3}
                      maxLength={MAX_NOTE}
                      aria-label="Testo della nota"
                    />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Annulla</Button>
                      <Button
                        size="sm"
                        disabled={!editing.content.trim() || editMutation.isPending}
                        onClick={() => editMutation.mutate({ id: note.id, content: editing.content.trim() })}
                      >
                        {editMutation.isPending && <Loader2 className="animate-spin" />}
                        Salva
                      </Button>
                    </div>
                  </div>
                ) : (
                  <MessageText text={note.content} className="mt-1.5 text-sm" />
                )}
              </article>
            );
          })
        )}
      </div>

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="Scrivi una nota interna… (Ctrl/Cmd + Enter per salvare)"
          rows={3}
          maxLength={MAX_NOTE}
          disabled={addMutation.isPending}
          aria-label="Nuova nota interna"
        />
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock className="h-3 w-3" /> Solo per te: il cliente non la vede.
          </p>
          <Button type="submit" size="sm" disabled={!draft.trim() || !user?.id || addMutation.isPending}>
            {addMutation.isPending ? <Loader2 className="animate-spin" /> : <Send />}
            Salva nota
          </Button>
        </div>
      </form>
    </div>
  );
}

/**
 * Tab Messaggi: conversazione con il cliente (scrive via portale-admin e lo
 * avvisa per email) e note interne, con un selettore tra i due canali.
 */
export function ProjectMessagesTab({ projectId, customerEmail }: { projectId: string; customerEmail: string | null }) {
  const [channel, setChannel] = useState<'cliente' | 'interne'>('cliente');

  return (
    <Tabs value={channel} onValueChange={(v) => setChannel(v as 'cliente' | 'interne')} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList aria-label="Canale dei messaggi">
          <TabsTrigger value="cliente" className="gap-1.5">
            <MessageSquare className="h-3.5 w-3.5" /> Con il cliente
          </TabsTrigger>
          <TabsTrigger value="interne" className="gap-1.5">
            <Lock className="h-3.5 w-3.5" /> Note interne
          </TabsTrigger>
        </TabsList>
        <p className="text-xs text-muted-foreground">
          {channel === 'cliente'
            ? customerEmail
              ? `Il cliente vede questi messaggi nel portale e riceve un avviso a ${customerEmail}.`
              : 'Il cliente vede questi messaggi nel portale (nessuna email in anagrafica: niente avviso).'
            : 'Solo per te: non arrivano mai al cliente.'}
        </p>
      </div>
      <TabsContent value="cliente" className="mt-0">
        <PortalMessageThread projectId={projectId} />
      </TabsContent>
      <TabsContent value="interne" className="mt-0">
        <ProjectInternalNotes projectId={projectId} />
      </TabsContent>
    </Tabs>
  );
}
