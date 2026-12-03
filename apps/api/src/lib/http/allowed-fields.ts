/**
 * Corpo di una richiesta di scrittura ristretto ai campi ammessi.
 *
 * Le rotte che facevano `sql(body)` scrivevano qualsiasi colonna ricevuta:
 * progress_percentage (gestito da un trigger), deleted_at, created_at, gli
 * stati fiscali di una fattura, il token di conferma di un iscritto… Qui si
 * dichiara cosa il client può scrivere; un campo sconosciuto è un 400 con
 * l'elenco dei campi rifiutati (stesso comportamento del PUT dei clienti),
 * così un errore del client emerge invece di finire in silenzio nel DB.
 */

import { fail } from '../responses';

export function pickAllowedFields(
  body: unknown,
  allowed: readonly string[],
  opts: { entity: string },
): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    fail(`Corpo della richiesta non valido per ${opts.entity}`, 400);
  }
  const allowedSet = new Set(allowed);
  const rejected = Object.keys(body).filter((key) => !allowedSet.has(key));
  if (rejected.length) {
    fail(`Campi non ammessi per ${opts.entity}: ${rejected.join(', ')}`, 400);
  }
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (value !== undefined) picked[key] = value;
  }
  return picked;
}
