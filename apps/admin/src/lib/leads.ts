import { apiFetch } from './api';
import type { Lead } from '@/types/lead';

/** Chiave e lettura condivise della lista delle trattative (pipeline, richieste dal sito). */
export const LEADS_QUERY_KEY = ['leads'] as const;

export async function fetchLeads(): Promise<Lead[]> {
  const res = await apiFetch('/api/leads');
  return res.leads as Lead[];
}

const isOpen = (l: Lead) => l.status !== 'won' && l.status !== 'lost';
const phoneTail = (phone: string | null | undefined) => {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(-9) : null;
};

/**
 * Trattativa di un messaggio del form contatti (fase 5). Ogni messaggio
 * diventa una trattativa da solo: nuova (stesso id del contatto in
 * source_id) oppure aggiunta a quella aperta della stessa persona, che si
 * riconosce per email e poi per telefono. Qui lo stesso ordine; a parità
 * vince la trattativa aperta, poi la più recente.
 */
export function findLeadForContact(
  contact: { id: string; email: string | null; phone: string | null },
  leads: Lead[],
): Lead | null {
  const exact = leads.find((l) => l.source === 'website_form' && l.source_id === contact.id);
  if (exact) return exact;
  const pick = (candidates: Lead[]) =>
    [...candidates].sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))[0] ?? null;
  const email = contact.email?.trim().toLowerCase();
  if (email) {
    const byEmail = leads.filter((l) => l.email?.trim().toLowerCase() === email);
    if (byEmail.length) return pick(byEmail);
  }
  const tail = phoneTail(contact.phone);
  if (tail) {
    const byPhone = leads.filter((l) => phoneTail(l.phone) === tail);
    if (byPhone.length) return pick(byPhone);
  }
  return null;
}
