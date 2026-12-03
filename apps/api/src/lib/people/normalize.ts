/**
 * Normalizzazione di email e telefono, identica alle funzioni SQL
 * norm_email() e norm_phone() della migrazione 181 (people.email_norm e
 * people.phone_e164 sono colonne generate con quelle): il confronto lato
 * applicazione deve dare lo stesso risultato del database.
 */

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Email minuscola senza spazi; null se non è un'email o è il segnaposto GDPR. */
export function normEmail(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const e = value.trim().toLowerCase();
  if (!EMAIL_RE.test(e) || /@deleted\.invalid$/.test(e)) return null;
  return e;
}

/**
 * Telefono in E.164: `+`/`00` iniziali = prefisso internazionale; cellulari
 * 3xx e fissi 0x senza prefisso = Italia (+39); 11–15 cifre senza `+` (come
 * le salva WhatsApp) = prefisso già incluso. null se non si capisce.
 */
export function normPhone(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  let intl = value.trim().startsWith('+');
  let d = value.replace(/\D/g, '');
  if (!d) return null;
  if (!intl && d.startsWith('00')) {
    d = d.slice(2);
    intl = true;
  }
  if (intl) return d.length >= 6 && d.length <= 15 ? `+${d}` : null;
  if (/^3\d{8,9}$/.test(d) || /^0\d{5,10}$/.test(d)) return `+39${d}`;
  if (d.length >= 11 && d.length <= 15) return `+${d}`;
  return null;
}

/** Cifre senza `+` per WhatsApp (GOWA usa il numero internazionale senza prefisso +). */
export function waDigits(value: string | null | undefined): string | null {
  const e164 = normPhone(value);
  return e164 ? e164.slice(1) : null;
}
