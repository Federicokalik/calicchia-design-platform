import type { Context } from 'hono';
import { sql } from '../../db';
import { PORTAL_STATUSES } from '../../lib/projects/status';
import type { PortalEnv } from './auth';

/**
 * Quali progetti vede chi è entrato nel portale (fase 7). Un solo punto, così
 * elenco, dettaglio, messaggi, upload e timeline non divergono.
 *
 *   cliente        i progetti del cliente visibili, fuori dal cestino, in corso,
 *                  in revisione o conclusi (bozze, pause e annullati no)
 *   collaboratore  i progetti assegnati, fuori dal cestino e non annullati
 *                  (anche le bozze e le pause: ci lavora)
 *
 * `alias` è l'alias di client_projects nella query (default cp).
 */
export function visibleProjects(c: Context<PortalEnv>, alias = 'cp') {
  const t = sql(alias);
  if (c.get('actor_role') === 'collaborator') {
    return sql`${t}.collaborator_id = ${c.get('actor_id')} AND ${t}.deleted_at IS NULL AND ${t}.status <> 'cancelled'`;
  }
  return sql`
    ${t}.customer_id = ${c.get('customer_id') as string}
    AND ${t}.visible_to_client = true
    AND ${t}.deleted_at IS NULL
    AND ${t}.status IN ${sql(PORTAL_STATUSES as string[])}
  `;
}

/** Il progetto `id`, se chi chiede lo vede (null altrimenti). */
export async function visibleProject(
  c: Context<PortalEnv>,
  id: string,
): Promise<{ id: string; name: string; customer_id: string; status: string } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await sql`
    SELECT cp.id, cp.name, cp.customer_id, cp.status FROM client_projects cp
    WHERE cp.id = ${id} AND ${visibleProjects(c)}
    LIMIT 1
  `;
  return (row as { id: string; name: string; customer_id: string; status: string }) ?? null;
}
