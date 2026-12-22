'use client';

import { useRef, useState, useTransition, type ChangeEvent, type DragEvent } from 'react';
import { useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/Button';
import { MonoLabel } from '@/components/ui/MonoLabel';
import {
  abortPortalUploadAction,
  finishPortalUploadAction,
  startPortalUploadAction,
  uploadPortalPartAction,
} from '@/lib/portal-actions';
import type { PortalProject } from '@/lib/portal-api';

/** Valore del select per "nessun progetto": portal-api lo traduce in archivio generale. */
export const GENERAL_ARCHIVE_VALUE = '__general';

/** Progetti a cui ha senso associare un file nuovo (non chiusi né annullati). */
const CLOSED_STATUSES = new Set(['completed', 'cancelled']);

interface UploadZoneProps {
  projects?: PortalProject[];
  /** Progetto da preselezionare (es. ?project=<id> dalla pagina del progetto). */
  defaultProjectId?: string | null;
  labels: {
    project: string;
    chooseProject: string;
    generalArchive: string;
    singleProjectHint: string;
  };
}

/**
 * Prima il select partiva su "Archivio generale" e quasi tutti i file finivano
 * senza progetto: invisibili nella scheda del progetto in admin, senza evento
 * in timeline. Ora: progetto indicato nel link → preselezionato; un solo
 * progetto attivo → preselezionato; più progetti → scelta obbligatoria, con
 * "nessun progetto specifico" come opzione esplicita.
 */
function initialProject(projects: PortalProject[], defaultProjectId?: string | null): string {
  if (defaultProjectId && projects.some((p) => p.id === defaultProjectId)) return defaultProjectId;
  const open = projects.filter((p) => !CLOSED_STATUSES.has(p.status));
  if (open.length === 1) return open[0].id;
  return '';
}

/**
 * Carica il file a parti: una Server Action per parte (al massimo `chunkSize`,
 * 10 MB), così nessuna richiesta supera il limite del body delle Server Action
 * né quello di Cloudflare. Su errore annulla l'upload multipart.
 */
async function uploadInParts(file: File, projectId: string, onProgress: (pct: number) => void): Promise<void> {
  const session = await startPortalUploadAction({
    fileName: file.name,
    fileSize: file.size,
    contentType: file.type || 'application/octet-stream',
    projectId,
  });
  const parts: Array<{ PartNumber: number; ETag: string }> = [];
  try {
    onProgress(0);
    for (let partNumber = 1; partNumber <= session.totalParts; partNumber += 1) {
      const start = (partNumber - 1) * session.chunkSize;
      const end = Math.min(start + session.chunkSize, file.size);
      const body = new FormData();
      body.set('uploadId', session.uploadId);
      body.set('key', session.key);
      body.set('partNumber', String(partNumber));
      body.set('chunk', file.slice(start, end), file.name);
      parts.push(await uploadPortalPartAction(body));
      onProgress(Math.round((end / file.size) * 100));
    }
    await finishPortalUploadAction({ uploadId: session.uploadId, key: session.key, parts });
  } catch (err) {
    await abortPortalUploadAction({ uploadId: session.uploadId, key: session.key }).catch(() => undefined);
    throw err;
  }
}

export function UploadZone({ projects = [], defaultProjectId, labels }: UploadZoneProps) {
  const [projectId, setProjectId] = useState(() => initialProject(projects, defaultProjectId));
  const openProjects = projects.filter((p) => !CLOSED_STATUSES.has(p.status));
  const closedProjects = projects.filter((p) => CLOSED_STATUSES.has(p.status));
  const singleOpenProject = openProjects.length === 1 && projectId === openProjects[0].id;
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [progress, setProgress] = useState<number | null>(null);

  const setFile = (files: FileList | null) => {
    const file = files?.[0];
    setFileName(file?.name ?? null);
  };

  const onDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    if (!event.dataTransfer.files.length || !inputRef.current) return;
    inputRef.current.files = event.dataTransfer.files;
    setFile(event.dataTransfer.files);
  };

  return (
    <form
      ref={formRef}
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        const file = inputRef.current?.files?.[0];
        if (!file) return;
        setError(null);
        startTransition(async () => {
          try {
            await uploadInParts(file, projectId, setProgress);
            if (inputRef.current) inputRef.current.value = '';
            setFileName(null);
            router.refresh();
          } catch {
            setError('Upload non completato. Verifica il file e riprova.');
          } finally {
            setProgress(null);
          }
        });
      }}
    >
      {projects.length > 0 && (
        <label className="flex flex-col gap-3">
          <MonoLabel>{labels.project.toUpperCase()}</MonoLabel>
          <select
            name="projectId"
            required
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            className="px-4 py-4 text-base outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
            style={{
              background: 'var(--color-surface)',
              border: '1px solid var(--color-border-strong)',
              color: 'var(--color-text-primary)',
            }}
          >
            <option value="" disabled>
              {labels.chooseProject}
            </option>
            {openProjects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
            {closedProjects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
            <option value={GENERAL_ARCHIVE_VALUE}>{labels.generalArchive}</option>
          </select>
          {singleOpenProject && (
            <span className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
              {labels.singleProjectHint}
            </span>
          )}
        </label>
      )}

      <label
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className="flex min-h-[260px] cursor-pointer flex-col items-center justify-center gap-5 px-8 py-16 text-center transition-hover-color"
        style={{
          border: `2px dashed ${dragging ? 'var(--color-text-primary)' : 'var(--color-border-strong)'}`,
          background: dragging ? 'var(--color-surface-elev)' : 'transparent',
        }}
      >
        <MonoLabel>{dragging ? 'RILASCIA' : 'UPLOAD'}</MonoLabel>
        <span
          className="font-[family-name:var(--font-display)] text-2xl md:text-3xl"
          style={{ fontWeight: 500, letterSpacing: '-0.02em', lineHeight: 1.15 }}
        >
          {fileName ?? 'Seleziona o trascina un file'}
        </span>
        <span className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
          PDF, immagini, archivi, documenti Office e video.
        </span>
        <input
          ref={inputRef}
          name="file"
          type="file"
          required
          className="hidden"
          onChange={(event: ChangeEvent<HTMLInputElement>) => setFile(event.target.files)}
        />
      </label>

      {error && (
        <p role="alert" className="text-sm" style={{ color: 'var(--color-text-error)' }}>
          {error}
        </p>
      )}

      <Button type="submit" disabled={pending || !fileName}>
        {pending ? `Caricamento${progress !== null ? ` ${progress}%` : '...'}` : 'Carica file'}
      </Button>
    </form>
  );
}
