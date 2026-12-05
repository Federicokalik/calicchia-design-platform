/**
 * Cestino dei progetti (fase 7).
 *
 *   trashProject     "Elimina": deleted_at, il progetto sparisce ovunque
 *                    (vista, portale, conteggi) ma si ripristina
 *   restoreProject   lo riporta com'era
 *   purgeProject     eliminazione definitiva dal cestino: task, fasi,
 *                    commenti, timeline, consegne, anteprime, ore e i file del
 *                    cliente su S4. Incassi, crediti, fatture, proforma, spese
 *                    e preventivi NON si toccano: restano con il progetto
 *                    azzerato (foreign key SET NULL)
 *   purgeExpiredProjects  il job project-trash: eliminazione definitiva dopo
 *                    TRASH_DAYS giorni nel cestino
 */

import { sql } from '../../db';
import type { Tx } from '../money/ledger';
import { logger } from '../logger';

const log = logger.child({ scope: 'project-trash' });

export const TRASH_DAYS = 30;

export class TrashError extends Error {
  constructor(message: string, readonly status: 404 | 409 = 409) {
    super(message);
    this.name = 'TrashError';
  }
}

export interface TrashedProject {
  id: string;
  name: string;
  status: string;
  customer_id: string;
  /** Come client_projects_view: referente e ragione sociale. */
  customer_name: string | null;
  customer_company: string | null;
  deleted_at: string;
  purge_on: string;
}

export async function trashProject(projectId: string): Promise<{ id: string; deleted_at: string }> {
  const [row] = await sql`
    UPDATE client_projects SET deleted_at = now(), updated_at = now()
    WHERE id = ${projectId} AND deleted_at IS NULL
    RETURNING id, deleted_at
  `;
  if (!row) {
    const [exists] = await sql`SELECT deleted_at FROM client_projects WHERE id = ${projectId}`;
    throw new TrashError(exists ? 'Il progetto è già nel cestino' : 'Progetto non trovato', exists ? 409 : 404);
  }
  return { id: String(row.id), deleted_at: new Date(row.deleted_at).toISOString() };
}

export async function restoreProject(projectId: string): Promise<void> {
  const [row] = await sql`
    UPDATE client_projects SET deleted_at = NULL, updated_at = now()
    WHERE id = ${projectId} AND deleted_at IS NOT NULL
    RETURNING id
  `;
  if (!row) {
    const [exists] = await sql`SELECT 1 FROM client_projects WHERE id = ${projectId}`;
    throw new TrashError(exists ? 'Il progetto non è nel cestino' : 'Progetto non trovato', exists ? 409 : 404);
  }
}

export async function listTrash(): Promise<TrashedProject[]> {
  const rows = await sql`
    SELECT cp.id, cp.name, cp.status, cp.customer_id, c.contact_name AS customer_name, c.company_name AS customer_company,
           cp.deleted_at, cp.deleted_at + make_interval(days => ${TRASH_DAYS}) AS purge_on
    FROM client_projects cp LEFT JOIN customers c ON c.id = cp.customer_id
    WHERE cp.deleted_at IS NOT NULL
    ORDER BY cp.deleted_at DESC
  `;
  return rows.map((r: Record<string, any>) => ({
    id: String(r.id),
    name: String(r.name),
    status: String(r.status),
    customer_id: String(r.customer_id),
    customer_name: r.customer_name ?? null,
    customer_company: r.customer_company ?? null,
    deleted_at: new Date(r.deleted_at).toISOString(),
    purge_on: new Date(r.purge_on).toISOString(),
  }));
}

export interface PurgeResult {
  id: string;
  name: string;
  files_deleted: number;
  files_failed: number;
}

/**
 * Eliminazione definitiva (solo dal cestino). Il database prima, in una
 * transazione; poi i file su S4: un file che non si cancella resta
 * nell'archivio del cliente (riga 'deleted' non più collegata) e finisce nel
 * log, ma il progetto è comunque eliminato.
 */
export async function purgeProject(projectId: string): Promise<PurgeResult> {
  const { project, keys } = await sql.begin(async (tx: Tx) => {
    const [p] = await tx`SELECT id, name, deleted_at FROM client_projects WHERE id = ${projectId} FOR UPDATE`;
    if (!p) throw new TrashError('Progetto non trovato', 404);
    if (!p.deleted_at) throw new TrashError('Si elimina definitivamente solo un progetto nel cestino');

    // File del cliente collegati al progetto: le righe spariscono, gli oggetti
    // su S4 si cancellano dopo il commit.
    const uploads = await tx`
      DELETE FROM client_uploads WHERE project_id = ${projectId}
      RETURNING key, status, upload_id
    ` as Array<{ key: string; status: string; upload_id: string | null }>;

    // Appunti e lavagne collegati: restano, scollegati.
    await tx`UPDATE notes SET linked_type = NULL, linked_id = NULL, updated_at = now()
             WHERE linked_type = 'project' AND linked_id = ${projectId}`;
    await tx`UPDATE boards SET linked_type = NULL, linked_id = NULL, updated_at = now()
             WHERE linked_type = 'project' AND linked_id = ${projectId}`;

    // Cascata: task (e commenti dei task), fasi, commenti, timeline, consegne,
    // anteprime, ore, traduzioni. Soldi e documenti fiscali: SET NULL.
    await tx`DELETE FROM client_projects WHERE id = ${projectId}`;
    return {
      project: { id: String(p.id), name: String(p.name) },
      keys: uploads.filter((u) => u.status !== 'deleted' && u.key).map((u) => ({ key: u.key, uploadId: u.status === 'uploading' ? u.upload_id : null })),
    };
  }) as { project: { id: string; name: string }; keys: Array<{ key: string; uploadId: string | null }> };

  let deleted = 0;
  let failed = 0;
  if (keys.length) {
    const { deleteObject, abortMultipartUpload } = await import('../s4');
    for (const k of keys) {
      try {
        if (k.uploadId) await abortMultipartUpload(k.key, k.uploadId).catch(() => undefined);
        await deleteObject(k.key);
        deleted++;
      } catch (err) {
        failed++;
        log.error({ err, projectId, key: k.key }, 'purge: file S4 non cancellato');
      }
    }
  }
  log.info({ projectId, files: deleted, failed }, 'project purged');
  return { ...project, files_deleted: deleted, files_failed: failed };
}

/** Job project-trash: definitivi i progetti nel cestino da più di TRASH_DAYS giorni. */
export async function purgeExpiredProjects(): Promise<PurgeResult[]> {
  const due = await sql`
    SELECT id FROM client_projects
    WHERE deleted_at IS NOT NULL AND deleted_at < now() - make_interval(days => ${TRASH_DAYS})
    ORDER BY deleted_at LIMIT 20
  ` as Array<{ id: string }>;
  const results: PurgeResult[] = [];
  for (const row of due) {
    try {
      results.push(await purgeProject(String(row.id)));
    } catch (err) {
      log.error({ err, projectId: row.id }, 'purge automatico non riuscito');
    }
  }
  return results;
}
