import { useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity, AlertTriangle, Check, Eye, Inbox, Languages, Loader2, MessageSquareText, Send,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { SectionCard } from '@/components/money/money-ui';
import { ProjectPreviewsPanel } from '@/components/projects/project-previews-panel';
import { apiFetch } from '@/lib/api';
import { projectApi, projectKeys } from '@/lib/projects';
import { cn } from '@/lib/utils';
import {
  PORTAL_PROJECT_STATUSES,
  projectStatusLabel,
  type ProjectDetail,
  type ProjectDetailResponse,
  type ProjectPhase,
} from '@/types/projects';
import { formatDateTime } from '@/lib/format';

const EVENT_TYPE_LABELS: Record<string, string> = {
  note: 'Nota',
  status_change: 'Avanzamento',
  deliverable_added: 'Consegna',
  deliverable_approved: 'Consegna approvata',
  deliverable_rejected: 'Consegna da rivedere',
  file_uploaded: 'File caricato',
  file_requested: 'Materiale richiesto',
  message: 'Messaggio',
  invoice_sent: 'Fattura inviata',
  invoice_paid: 'Fattura pagata',
};

/** Tipi che l'admin scrive a mano nella timeline (la richiesta di materiale ha il suo dialogo). */
const MANUAL_EVENT_TYPES = ['note', 'status_change', 'deliverable_added', 'invoice_sent', 'invoice_paid'] as const;

interface TimelineEvent {
  id: string;
  type: string;
  title: string;
  description: string | null;
  action_required: boolean;
  action_type: string | null;
  is_read: boolean;
  actor_type: string;
  created_at: string;
}

type Translations = { it?: Record<string, string>; en?: Record<string, string> };

/** Aggiorna il progetto nella cache della scheda con la risposta di PUT /:id. */
function useProjectUpdate(projectId: string, okMessage: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: Record<string, unknown>) => projectApi.update(projectId, fields),
    onSuccess: (res) => {
      queryClient.setQueryData<ProjectDetailResponse>(projectKeys.detail(projectId), (prev) =>
        prev ? { ...prev, project: res.project } : prev,
      );
      toast.success(okMessage);
    },
    onError: (err: Error) => toast.error(err.message || 'Salvataggio non riuscito'),
  });
}

function VisibilitySection({ project }: { project: ProjectDetail }) {
  const update = useProjectUpdate(project.id, 'Visibilità aggiornata');
  const [clientNotes, setClientNotes] = useState(project.client_notes ?? '');
  const notes = useProjectUpdate(project.id, 'Nota per il cliente salvata');
  const statusShown = PORTAL_PROJECT_STATUSES.includes(project.status);
  const visible = project.visible_to_client !== false;

  return (
    <SectionCard icon={Eye} title="Cosa vede il cliente">
      <div className="space-y-4 p-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="portal-visible" className="text-sm font-medium">Visibile al cliente nel portale</Label>
            <p className="text-xs text-muted-foreground">
              Spento, il progetto non compare nell'area clienti in nessuno stato.
            </p>
          </div>
          <Switch
            id="portal-visible"
            checked={visible}
            disabled={update.isPending}
            onCheckedChange={(checked) => update.mutate({ visible_to_client: checked })}
          />
        </div>
        {visible && !statusShown && (
          <p className="flex items-start gap-2 rounded-md bg-status-warning-soft px-3 py-2 text-xs text-status-warning-foreground">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Con lo stato «{projectStatusLabel(project.status)}» il cliente non lo vede comunque: il portale mostra i progetti
            In corso, In revisione e Conclusi.
          </p>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="portal-client-notes">Nota per il cliente</Label>
          <Textarea
            id="portal-client-notes"
            value={clientNotes}
            onChange={(e) => setClientNotes(e.target.value)}
            onBlur={() => {
              if (clientNotes !== (project.client_notes ?? '') && !notes.isPending) {
                notes.mutate({ client_notes: clientNotes.trim() ? clientNotes : null });
              }
            }}
            rows={4}
            placeholder="Testo mostrato al cliente nella scheda del progetto (es. come procediamo, cosa aspettarsi)…"
          />
          <p className="text-xs text-muted-foreground">Visibile nel portale. Si salva quando esci dal campo.</p>
        </div>
      </div>
    </SectionCard>
  );
}

/** Traduzioni EN del contenuto del portale: progetto e nomi delle fasi. */
function TranslationsSection({ project, phases }: { project: ProjectDetail; phases: ProjectPhase[] }) {
  const queryClient = useQueryClient();
  const projectQuery = useQuery<Translations>({
    queryKey: ['project-translations', project.id],
    queryFn: () => apiFetch(`/api/portal-admin/translations/client_projects/${project.id}`),
  });
  const phaseQueries = useQueries({
    queries: phases.map((phase) => ({
      queryKey: ['phase-translations', phase.id],
      queryFn: (): Promise<Translations> => apiFetch(`/api/portal-admin/translations/project_phases/${phase.id}`),
    })),
  });

  const saveMutation = useMutation({
    mutationFn: async (form: FormData) => {
      await apiFetch(`/api/portal-admin/translations/client_projects/${project.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          locale: 'en',
          fields: {
            name: String(form.get('name') ?? ''),
            description: String(form.get('description') ?? ''),
            client_notes: String(form.get('client_notes') ?? ''),
          },
        }),
      });
      for (const [i, phase] of phases.entries()) {
        const next = String(form.get(`phase-${phase.id}`) ?? '');
        const current = phaseQueries[i]?.data?.en?.name ?? '';
        if (next.trim() === current.trim()) continue;
        await apiFetch(`/api/portal-admin/translations/project_phases/${phase.id}`, {
          method: 'PUT',
          body: JSON.stringify({ locale: 'en', fields: { name: next.trim() } }),
        });
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-translations', project.id] });
      void queryClient.invalidateQueries({ queryKey: ['phase-translations'] });
      toast.success('Traduzioni EN salvate');
    },
    onError: (err: Error) => toast.error(err.message || 'Traduzioni non salvate'),
  });

  const loading = projectQuery.isLoading || phaseQueries.some((q) => q.isLoading);
  const en = projectQuery.data?.en ?? {};
  const fieldClass = 'text-xs font-medium uppercase tracking-wider text-muted-foreground';

  return (
    <SectionCard
      icon={Languages}
      title={
        <span className="flex items-center gap-2">
          Traduzioni (EN)
          {Object.keys(en).length > 0 && <Badge variant="outline">EN</Badge>}
        </span>
      }
    >
      {loading ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">Carico…</p>
      ) : (
        <form
          // Il form si rimonta quando arrivano le traduzioni (valori iniziali dei campi).
          key={`${projectQuery.dataUpdatedAt}-${phaseQueries.map((q) => q.dataUpdatedAt).join('-')}`}
          className="space-y-4 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            saveMutation.mutate(new FormData(e.currentTarget));
          }}
        >
          <p className="text-xs text-muted-foreground">
            Per i clienti che usano il portale in inglese. Un campo vuoto mostra il testo italiano.
          </p>
          <div className="space-y-1.5">
            <label htmlFor="t-name" className={fieldClass}>Nome del progetto</label>
            <Input id="t-name" name="name" defaultValue={en.name ?? ''} placeholder={project.name || 'Project name'} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="t-desc" className={fieldClass}>Descrizione</label>
            <Textarea id="t-desc" name="description" rows={3} defaultValue={en.description ?? ''} placeholder={project.description || 'Project description'} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="t-notes" className={fieldClass}>Nota per il cliente</label>
            <Textarea id="t-notes" name="client_notes" rows={3} defaultValue={en.client_notes ?? ''} placeholder={project.client_notes || 'Notes visible to the client'} />
          </div>
          {phases.length > 0 && (
            <fieldset className="space-y-2">
              <legend className={cn(fieldClass, 'mb-1')}>Nomi delle fasi</legend>
              {phases.map((phase, i) => (
                <div key={phase.id} className="grid items-center gap-1.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:gap-3">
                  <label htmlFor={`t-phase-${phase.id}`} className="truncate text-sm text-muted-foreground">
                    {i + 1}. {phase.name}
                  </label>
                  <Input
                    id={`t-phase-${phase.id}`}
                    name={`phase-${phase.id}`}
                    defaultValue={phaseQueries[i]?.data?.en?.name ?? ''}
                    placeholder={phase.name}
                  />
                </div>
              ))}
            </fieldset>
          )}
          <Button type="submit" size="sm" disabled={saveMutation.isPending}>
            {saveMutation.isPending && <Loader2 className="animate-spin" />}
            Salva traduzioni
          </Button>
        </form>
      )}
    </SectionCard>
  );
}

function RequestMaterialDialog({
  projectId,
  open,
  onOpenChange,
  customerEmail,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerEmail: string | null;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const mutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/portal-admin/request-material/${projectId}`, {
        method: 'POST',
        body: JSON.stringify({ title: title.trim(), description: description.trim() || null }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-timeline', projectId] });
      setTitle('');
      setDescription('');
      onOpenChange(false);
      toast.success(customerEmail ? 'Richiesta inviata: il cliente riceve un\'email con il link per caricare' : 'Richiesta aggiunta alla timeline');
    },
    onError: (err: Error) => toast.error(err.message || 'Richiesta non inviata'),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Richiedi materiale al cliente</DialogTitle>
          <DialogDescription>
            Compare nella timeline del portale come cosa da fare
            {customerEmail ? ` e arriva per email a ${customerEmail}, con il link per caricare i file su questo progetto.` : '. Il cliente non ha un\'email in anagrafica: niente avviso.'}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim() && !mutation.isPending) mutation.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="material-title">Cosa serve</Label>
            <Input id="material-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Es. Testi della pagina Chi siamo e foto del team" autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="material-desc">Dettagli (facoltativi)</Label>
            <Textarea id="material-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Formati, scadenza, esempi…" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Annulla</Button>
            <Button type="submit" disabled={!title.trim() || mutation.isPending}>
              {mutation.isPending && <Loader2 className="animate-spin" />}
              Invia richiesta
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TimelineSection({ project }: { project: ProjectDetail }) {
  const queryClient = useQueryClient();
  const [type, setType] = useState<string>('note');
  const [title, setTitle] = useState('');
  const [requestOpen, setRequestOpen] = useState(false);

  const { data, isLoading } = useQuery<{ events: TimelineEvent[] }>({
    queryKey: ['project-timeline', project.id],
    queryFn: () => apiFetch(`/api/portal-admin/timeline/${project.id}`),
  });
  const events = data?.events ?? [];

  const addMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/portal-admin/timeline-event', {
        method: 'POST',
        body: JSON.stringify({ project_id: project.id, customer_id: project.customer_id, type, title: title.trim() }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-timeline', project.id] });
      setTitle('');
      toast.success('Evento aggiunto alla timeline del portale');
    },
    onError: (err: Error) => toast.error(err.message || 'Evento non aggiunto'),
  });

  const submit = () => {
    if (title.trim() && !addMutation.isPending) addMutation.mutate();
  };

  return (
    <SectionCard
      icon={Activity}
      title={`Timeline del portale (${events.length})`}
      actions={
        <Button size="sm" variant="outline" onClick={() => setRequestOpen(true)}>
          <Inbox /> Richiedi materiale
        </Button>
      }
    >
      <div className="space-y-3 p-4">
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Select value={type} onValueChange={setType}>
            <SelectTrigger className="sm:w-[170px]" aria-label="Tipo di evento">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MANUAL_EVENT_TYPES.map((t) => (
                <SelectItem key={t} value={t}>{EVENT_TYPE_LABELS[t]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Cosa è successo (lo legge il cliente)…"
            className="flex-1"
            aria-label="Titolo dell'evento"
          />
          <Button type="submit" disabled={!title.trim() || addMutation.isPending}>
            {addMutation.isPending ? <Loader2 className="animate-spin" /> : <Send />}
            Aggiungi
          </Button>
        </form>

        {isLoading ? (
          <p className="text-sm text-muted-foreground">Carico…</p>
        ) : events.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nessun evento. Le consegne, i file caricati e le richieste di materiale compaiono qui da soli.
          </p>
        ) : (
          <ol className="divide-y rounded-md border">
            {events.map((event) => (
              <li key={event.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{event.title}</p>
                  {event.description && <p className="mt-0.5 text-xs text-muted-foreground">{event.description}</p>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <div className="flex items-center gap-1.5">
                    {event.action_required && <Badge variant="warning">Tocca al cliente</Badge>}
                    <Badge variant="outline">{EVENT_TYPE_LABELS[event.type] ?? event.type}</Badge>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {formatDateTime(event.created_at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    {event.actor_type === 'client' ? ' · dal cliente' : ''}
                  </span>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
      <RequestMaterialDialog
        projectId={project.id}
        open={requestOpen}
        onOpenChange={setRequestOpen}
        customerEmail={project.customer_email}
      />
    </SectionCard>
  );
}

/**
 * Tab Portale: cosa vede il cliente. Visibilità e nota, anteprime del sito,
 * traduzioni EN, timeline del portale e richieste di materiale.
 */
export function ProjectPortalTab({ project, phases }: { project: ProjectDetail; phases: ProjectPhase[] }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-2">
        <VisibilitySection project={project} />
        <SectionCard icon={MessageSquareText} title="Nel portale">
          <ul className="space-y-2 p-4 text-sm">
            <li className="flex items-start gap-2">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-status-success-foreground" />
              Stato ({projectStatusLabel(project.status)}) e percentuale di avanzamento.
            </li>
            <li className="flex items-start gap-2">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-status-success-foreground" />
              {phases.filter((p) => p.visible_to_client).length} fasi su {phases.length}, con i task visibili al cliente (si scelgono nella tab Lavoro).
            </li>
            <li className="flex items-start gap-2">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-status-success-foreground" />
              I messaggi del canale «Con il cliente» (tab Messaggi), mai le note interne.
            </li>
            <li className="flex items-start gap-2">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-status-success-foreground" />
              Consegne, anteprime visibili, report e la timeline qui sotto.
            </li>
          </ul>
        </SectionCard>
      </div>
      <ProjectPreviewsPanel projectId={project.id} />
      <TimelineSection project={project} />
      <TranslationsSection project={project} phases={phases} />
    </div>
  );
}
