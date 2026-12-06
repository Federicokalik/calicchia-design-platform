import { formatDateTime } from '@/lib/format';

/** "17 ott 2026, 09:30" nel fuso di Roma (formato unico dell'admin). */
export function formatWhen(iso: string | null | undefined): string {
  return formatDateTime(iso);
}

/** Chi ha scritto una versione, dal campo `actor` (device, admin:<id>, mcp, agent, system, sync, rebuild, restore). Non mostra gli identificativi. */
export function actorLabel(actor: string | null): string {
  if (!actor) return 'Sconosciuto';
  const kind = actor.split(':')[0];
  switch (kind) {
    case 'admin': return 'Admin';
    case 'device': return 'Dispositivo';
    case 'mcp': return 'MCP';
    case 'agent': return 'Agente';
    case 'system': return 'Sistema';
    case 'sync': return 'Sincronizzazione';
    case 'rebuild': return 'Ricostruzione dell\'indice';
    case 'restore': return 'Ripristino';
    default: return 'Altro';
  }
}
