/**
 * Campi di quotes_v2 che non escono dall'API admin.
 *
 * - signature_token: è la capability del link di firma. Nell'elenco non serve;
 *   nel dettaglio si espone il link già pronto (`sign_url`), non il token.
 * - otp_code / otp_hash / otp_expires_at / otp_attempts: segreto del secondo
 *   fattore della firma, mai necessario all'admin.
 * - signature_image: PNG base64 (~30 KB) della firma: nell'elenco gonfiava le
 *   risposte oltre 50 KB; resta consultabile nel PDF firmato.
 * - signature_ip / signature_user_agent: prova della firma, utile solo nel
 *   dettaglio (dove resta), non nell'elenco.
 */

import { quoteSignUrl } from './format';

const SECRET_KEYS = ['signature_token', 'otp_code', 'otp_hash', 'otp_expires_at', 'otp_attempts', 'signature_image'] as const;
const LIST_ONLY_HIDDEN = ['signature_ip', 'signature_user_agent'] as const;

function omit(row: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** Riga per l'elenco dei preventivi: niente segreti né dati della firma. */
export function redactQuoteForList(row: Record<string, unknown>): Record<string, unknown> {
  return omit(row, [...SECRET_KEYS, ...LIST_ONLY_HIDDEN]);
}

/** Riga per il dettaglio: niente segreti, con il link di firma pronto da copiare. */
export function redactQuoteForDetail(row: Record<string, unknown>): Record<string, unknown> {
  const token = typeof row.signature_token === 'string' ? row.signature_token : null;
  return { ...omit(row, SECRET_KEYS), sign_url: token ? quoteSignUrl(token) : null };
}
