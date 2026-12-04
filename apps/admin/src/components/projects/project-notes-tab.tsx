import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, FileText, Loader2, Lock, Network, PenTool, Pin, Plus, StickyNote } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { SectionCard } from '@/components/money/money-ui';
import { apiFetch } from '@/lib/api';
import { formatProjectDate, projectApi } from '@/lib/projects';
import type { Board, Note } from '@/types/notes';

const BOARD_PATHS: Record<Board['type'], string> = {
  sketch: '/boards/sketch',
  mindmap: '/boards/mindmap',
};

/** Note interne del progetto (campo internal_notes): testo libero, salvato all'uscita dal campo. */
function InternalNotesField({ projectId, initial }: { projectId: string; initial: string | null }) {
  const [value, setValue] = useState(initial ?? '');
  const [saved, setSaved] = useState(initial ?? '');

  const saveMutation = useMutation({
    mutationFn: (text: string) => projectApi.update(projectId, { internal_notes: text.trim() ? text : null }),
    onSuccess: (_res, text) => setSaved(text),
    onError: (err: Error) => toast.error(err.message || 'Note non salvate'),
  });

  const dirty = value !== saved;

  return (
    <SectionCard
      icon={Lock}
      title="Note interne del progetto"
      actions={
        <span className="flex items-center gap-1 text-xs text-muted-foreground" aria-live="polite">
          {saveMutation.isPending ? (
            <><Loader2 className="h-3 w-3 animate-spin" /> Salvo…</>
          ) : dirty ? (
            'Modifiche non salvate'
          ) : (
            <><Check className="h-3 w-3" /> Salvate</>
          )}
        </span>
      }
    >
      <div className="space-y-2 p-4">
        <Textarea
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => {
            if (dirty && !saveMutation.isPending) saveMutation.mutate(value);
          }}
          placeholder="Accordi presi, accessi, cose da ricordare su questo progetto…"
          rows={8}
          aria-label="Note interne del progetto"
          className="resize-y"
        />
        <p className="text-xs text-muted-foreground">
          Solo per te, mai nel portale. Si salvano quando esci dal campo. Per un appunto con data usa Messaggi → Note interne.
        </p>
      </div>
    </SectionCard>
  );
}

/**
 * Tab Note: appunti e lavagne collegati al progetto (dal secondo cervello)
 * e le note interne del progetto.
 */
export function ProjectNotesTab({
  projectId,
  projectName,
  internalNotes,
}: {
  projectId: string;
  projectName: string;
  internalNotes: string | null;
}) {
  const navigate = useNavigate();
  const linked = `linked_type=project&linked_id=${projectId}`;

  const { data: notesData, isLoading: notesLoading } = useQuery<{ notes: Note[] }>({
    queryKey: ['notes', 'project', projectId],
    queryFn: () => apiFetch(`/api/notes?${linked}&limit=100`),
  });
  const { data: boardsData, isLoading: boardsLoading } = useQuery<{ boards: Board[] }>({
    queryKey: ['boards', 'project', projectId],
    queryFn: () => apiFetch(`/api/boards?${linked}&limit=100`),
  });
  const notes = notesData?.notes ?? [];
  const boards = boardsData?.boards ?? [];

  const createNote = useMutation({
    mutationFn: (): Promise<{ note: Note }> =>
      apiFetch('/api/notes', {
        method: 'POST',
        body: JSON.stringify({
          title: `Appunti · ${projectName}`,
          source: 'app',
          linked_type: 'project',
          linked_id: projectId,
        }),
      }),
    onSuccess: (res) => navigate(`/notes/${res.note.id}`),
    onError: (err: Error) => toast.error(err.message || 'Appunto non creato'),
  });

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="space-y-4">
        <SectionCard
          icon={StickyNote}
          title={`Appunti collegati (${notes.length})`}
          actions={
            <Button size="sm" variant="outline" onClick={() => createNote.mutate()} disabled={createNote.isPending}>
              {createNote.isPending ? <Loader2 className="animate-spin" /> : <Plus />} Nuovo appunto
            </Button>
          }
        >
          {notesLoading ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">Carico…</p>
          ) : notes.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">
              Nessun appunto collegato. Crea un appunto qui o collega a questo progetto un appunto esistente dalla sua pagina.
            </p>
          ) : (
            <ul className="divide-y">
              {notes.map((note) => (
                <li key={note.id}>
                  <button
                    type="button"
                    onClick={() => navigate(`/notes/${note.id}`)}
                    className="flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none"
                  >
                    <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        <span className="truncate">{note.title || 'Senza titolo'}</span>
                        {note.is_pinned && <Pin className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="In evidenza" />}
                      </span>
                      {note.preview && (
                        <span className="line-clamp-2 text-xs text-muted-foreground">{note.preview}</span>
                      )}
                    </span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">{formatProjectDate(note.updated_at, { day: 'numeric', month: 'short' })}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        {(boardsLoading || boards.length > 0) && (
          <SectionCard icon={PenTool} title={`Lavagne collegate (${boards.length})`}>
            {boardsLoading ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">Carico…</p>
            ) : (
              <ul className="divide-y">
                {boards.map((board) => (
                  <li key={board.id}>
                    <button
                      type="button"
                      onClick={() => navigate(`${BOARD_PATHS[board.type] ?? '/boards/sketch'}/${board.id}`)}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none"
                    >
                      {board.type === 'mindmap'
                        ? <Network className="h-4 w-4 shrink-0 text-muted-foreground" />
                        : <PenTool className="h-4 w-4 shrink-0 text-muted-foreground" />}
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{board.title || 'Senza titolo'}</span>
                      <Badge variant="outline">{board.type === 'mindmap' ? 'Mappa' : 'Sketch'}</Badge>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        )}
      </div>

      <InternalNotesField projectId={projectId} initial={internalNotes} />
    </div>
  );
}
