import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download, ExternalLink, Eye, EyeOff, FileText, Globe, Link2, Loader2, Paperclip, Trash2, Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SectionCard } from '@/components/money/money-ui';
import { LoadingState } from '@/components/shared/loading-state';
import { ClientUploadLightbox } from '@/components/projects/client-upload-lightbox';
import { DeliverablesPanel } from '@/components/projects/deliverables-panel';
import { useConfirm } from '@/hooks/use-confirm';
import { CLIENT_UPLOADS_QUERY_KEY } from '@/hooks/use-client-uploads';
import { apiFetch } from '@/lib/api';
import {
  downloadClientUpload,
  formatBytes,
  formatUploadDate,
  getPreviewKind,
  uploadFileIcon,
  type ClientUpload,
} from '@/lib/client-uploads';
import { fetchProjectFiles, formatProjectDate, projectApi, projectKeys } from '@/lib/projects';
import {
  PREVIEW_PROVIDER_LABELS,
  type ProjectUploadFile,
} from '@/types/projects';
import { formatDate } from '@/lib/format';
import { StatusBadge } from '@/components/shared/status-badge';

type UploadList = 'uploads' | 'unlinked';

function reportPeriod(month: number, year: number): string {
  return formatDate(`${year}-${String(month).padStart(2, '0')}-01`, 'monthYear');
}

/**
 * Tab File: una vista unica da GET /api/client-projects/:id/files —
 * caricamenti del cliente, consegne (versione corrente), anteprime e report —
 * più i file dello stesso cliente caricati senza progetto, da associare.
 */
export function ProjectFilesPanel({
  projectId,
  customerId,
  onOpenPortal,
}: {
  projectId: string;
  customerId: string;
  /** Apre la tab Portale (dove si gestiscono le anteprime). */
  onOpenPortal: () => void;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ list: UploadList; id: string } | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: projectKeys.files(projectId),
    queryFn: () => fetchProjectFiles(projectId),
  });

  // Il lightbox lavora sul tipo dei caricamenti di portal-admin.
  const asUploads = useMemo(() => {
    const map = (rows: ProjectUploadFile[], linked: boolean): ClientUpload[] =>
      rows.map((f) => ({
        ...f,
        customer_id: customerId,
        project_id: linked ? projectId : null,
        project_name: null,
      }));
    return {
      uploads: map(data?.uploads ?? [], true),
      unlinked: map(data?.unlinked_uploads ?? [], false),
    };
  }, [data, customerId, projectId]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: projectKeys.files(projectId) });
    void queryClient.invalidateQueries({ queryKey: [CLIENT_UPLOADS_QUERY_KEY] });
  };

  const linkMutation = useMutation({
    mutationFn: (uploadId: string) => projectApi.linkUpload(uploadId, projectId),
    onSuccess: () => {
      invalidate();
      toast.success('File associato a questo progetto');
    },
    onError: (err: Error) => toast.error(err.message || 'Associazione non riuscita'),
  });

  const deleteMutation = useMutation({
    mutationFn: (uploadId: string) => apiFetch(`/api/portal-admin/uploads/${uploadId}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      toast.success('File eliminato');
    },
    onError: (err: Error) => toast.error(err.message || 'Eliminazione non riuscita'),
  });

  const handleDownload = async (file: Pick<ClientUpload, 'id'>) => {
    setDownloadingId(file.id);
    try {
      await downloadClientUpload(file.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Download non riuscito');
    } finally {
      setDownloadingId(null);
    }
  };

  if (isLoading) return <LoadingState />;
  if (error || !data) {
    return <p className="text-sm text-status-danger-foreground">{error instanceof Error ? error.message : 'File non disponibili'}</p>;
  }

  const previewList = preview ? asUploads[preview.list].filter((f) => getPreviewKind(f) !== null) : [];

  const uploadRow = (file: ClientUpload, list: UploadList) => {
    const Icon = uploadFileIcon(file.content_type);
    const canPreview = getPreviewKind(file) !== null;
    const downloading = downloadingId === file.id;
    return (
      <li key={file.id} className="flex items-center gap-3 px-4 py-2.5">
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          {canPreview ? (
            <button
              type="button"
              className="block max-w-full truncate text-left text-sm font-medium hover:underline focus-visible:underline focus-visible:outline-none"
              title={`Anteprima: ${file.original_name}`}
              onClick={() => setPreview({ list, id: file.id })}
            >
              {file.original_name}
            </button>
          ) : (
            <p className="truncate text-sm font-medium" title={file.original_name}>{file.original_name}</p>
          )}
          <p className="text-xs text-muted-foreground">
            {formatBytes(file.size)} · {formatUploadDate(file.uploaded_at)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {list === 'unlinked' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={linkMutation.isPending}
              onClick={() => linkMutation.mutate(file.id)}
            >
              <Link2 /> Associa a questo progetto
            </Button>
          )}
          {canPreview && (
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8" title="Anteprima" aria-label={`Anteprima di ${file.original_name}`} onClick={() => setPreview({ list, id: file.id })}>
              <Eye className="h-4 w-4" />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            title="Scarica"
            aria-label={`Scarica ${file.original_name}`}
            disabled={downloading}
            onClick={() => void handleDownload(file)}
          >
            {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          </Button>
          {list === 'uploads' && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-status-danger-foreground"
              title="Elimina"
              aria-label={`Elimina ${file.original_name}`}
              disabled={deleteMutation.isPending}
              onClick={async () => {
                const ok = await confirm({
                  title: `Eliminare "${file.original_name}"?`,
                  description: 'Il file viene rimosso dallo storage e sparisce anche dall’area clienti. Operazione irreversibile.',
                  confirmText: 'Elimina',
                  variant: 'destructive',
                });
                if (ok) deleteMutation.mutate(file.id);
              }}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1.5 text-xs">
        <Badge variant="outline">{data.uploads.length} dal cliente</Badge>
        <Badge variant="outline">{data.deliverables.length} consegne</Badge>
        <Badge variant="outline">{data.previews.length} anteprime</Badge>
        <Badge variant="outline">{data.reports.length} report</Badge>
        {data.unlinked_uploads.length > 0 && (
          <Badge variant="warning">{data.unlinked_uploads.length} del cliente non associati</Badge>
        )}
      </div>

      {data.unlinked_uploads.length > 0 && (
        <SectionCard
          icon={Link2}
          title={`File del cliente non associati (${data.unlinked_uploads.length})`}
          className="border-status-warning/40"
        >
          <p className="border-b bg-status-warning-soft/50 px-4 py-2 text-xs text-muted-foreground">
            Caricati dal portale senza scegliere un progetto. Associali qui se riguardano questo lavoro: compaiono al cliente nella scheda del progetto.
          </p>
          <ul className="divide-y">{asUploads.unlinked.map((f) => uploadRow(f, 'unlinked'))}</ul>
        </SectionCard>
      )}

      <SectionCard
        icon={Upload}
        title="Caricati dal cliente"
        actions={
          <Link
            to={`/clienti/${customerId}?tab=files`}
            className="text-xs underline decoration-border-strong underline-offset-2 hover:decoration-primary"
          >
            Tutti i file del cliente, anche incompleti
          </Link>
        }
      >
        {asUploads.uploads.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            Nessun file. Quando il cliente carica qualcosa dal portale per questo progetto, compare qui.
          </p>
        ) : (
          <ul className="divide-y">{asUploads.uploads.map((f) => uploadRow(f, 'uploads'))}</ul>
        )}
      </SectionCard>

      <section className="rounded-md border bg-card p-4">
        <DeliverablesPanel projectId={projectId} />
      </section>

      <SectionCard
        icon={Globe}
        title="Anteprime"
        actions={
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={onOpenPortal}>
            Gestisci nella tab Portale
          </Button>
        }
      >
        {data.previews.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Nessuna anteprima del sito: si aggiungono dalla tab Portale.</p>
        ) : (
          <ul className="divide-y">
            {data.previews.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-4 py-2.5">
                <Globe className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 truncate text-sm font-medium">
                    <span className="truncate">{p.title}</span>
                    {!p.visible_to_client && <EyeOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Non visibile al cliente" />}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {PREVIEW_PROVIDER_LABELS[p.provider] ?? p.provider} · {p.url}
                  </p>
                </div>
                <StatusBadge domain="preview" status={p.status} />
                <Button asChild variant="ghost" size="icon" className="h-8 w-8">
                  <a href={p.url} target="_blank" rel="noopener noreferrer" aria-label={`Apri ${p.title}`} title="Apri">
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard icon={FileText} title="Report">
        {data.reports.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            Nessun report mensile collegato. Si pubblicano dalla scheda del cliente.
          </p>
        ) : (
          <ul className="divide-y">
            {data.reports.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{r.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {reportPeriod(r.month, r.year)}
                    {r.published_at && ` · pubblicato il ${formatProjectDate(r.published_at)}`}
                  </p>
                </div>
                {r.pdf_url ? (
                  <Button asChild variant="ghost" size="sm" className="h-8">
                    <a href={r.pdf_url} target="_blank" rel="noopener noreferrer">
                      <ExternalLink /> PDF
                    </a>
                  </Button>
                ) : (
                  <span className="text-xs text-muted-foreground">Senza PDF</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <ClientUploadLightbox
        files={previewList}
        activeId={preview?.id ?? null}
        onActiveChange={(id) => setPreview((prev) => (id && prev ? { list: prev.list, id } : null))}
        onDownload={(file) => void handleDownload(file)}
        downloadingId={downloadingId}
        showProject={false}
      />
    </div>
  );
}
