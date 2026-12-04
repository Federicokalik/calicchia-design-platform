/**
 * Testo dei messaggi (portale, commenti, WhatsApp) → pezzi da mostrare:
 * testo semplice, link, email, telefoni. Nessun HTML: chi mostra i pezzi
 * crea gli <a> e lascia a React l'escape del testo, così un messaggio non
 * può iniettare markup. Gli a capo restano nel testo (white-space: pre-wrap).
 *
 * Riconosce:
 *   - https://… e http://…            → link così com'è
 *   - www.esempio.it/…                 → https://www.esempio.it/…
 *   - esempio.it/percorso, sito.com    → https:// (solo domini con TLD noti,
 *                                        per non trasformare "file.pdf" o "v1.2")
 *   - nome@dominio.it                  → mailto:
 *   - +39 333 1234567, 333 123 4567    → tel: (internazionali con + e
 *                                        cellulari italiani; i fissi no: troppi
 *                                        falsi positivi con IBAN, importi, codici)
 * La punteggiatura finale (". , ; : ! ?" e la parentesi chiusa senza la sua
 * aperta) resta fuori dal link.
 */

export type MessageToken =
  | { kind: 'text'; text: string }
  | { kind: 'url' | 'email' | 'phone'; text: string; href: string };

const TLDS = [
  'it', 'com', 'net', 'org', 'eu', 'io', 'dev', 'app', 'design', 'info', 'biz', 'me', 'co', 'uk', 'de', 'fr',
  'es', 'ch', 'at', 'be', 'nl', 'us', 'shop', 'store', 'online', 'site', 'cloud', 'tech', 'studio', 'agency',
  'digital', 'ai', 'tv', 'xyz', 'link', 'page', 'pro', 'srl', 'email',
].join('|');

const EMAIL = String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}`;
const URL_SCHEME = String.raw`https?:\/\/[^\s<>"]+`;
const URL_WWW = String.raw`www\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:[\/?#][^\s<>"]*)?`;
const URL_BARE = String.raw`(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+(?:${TLDS})(?![A-Za-z0-9-])(?:[\/?#][^\s<>"]*)?`;
const PHONE = String.raw`(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3}[\s.-]?\d{3,4}(?:[\s.-]?\d{1,4})?`;

// Ordine: email prima dei domini (altrimenti "nome@sito.it" diventa due pezzi).
const TOKEN_RE = new RegExp(
  `(?<email>(?<![\\w.+-])${EMAIL})|(?<url>${URL_SCHEME}|(?<![\\w@.-])(?:${URL_WWW}|${URL_BARE}))|(?<phone>(?<![\\w+])${PHONE}(?!\\w))`,
  'gi',
);

/** Toglie la punteggiatura finale che appartiene alla frase, non al link. */
function trimTrailing(raw: string): string {
  let s = raw.replace(/[.,;:!?'"]+$/, '');
  // Parentesi chiusa finale senza la sua aperta: "(vedi https://x.it/a)".
  while (s.endsWith(')') && (s.match(/\(/g)?.length ?? 0) < (s.match(/\)/g)?.length ?? 0)) {
    s = s.slice(0, -1).replace(/[.,;:!?'"]+$/, '');
  }
  return s;
}

function phoneHref(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, '');
  const plain = digits.replace(/^\+/, '');
  if (raw.trim().startsWith('+')) {
    return plain.length >= 8 && plain.length <= 15 ? `tel:+${plain}` : null;
  }
  // Senza prefisso: solo cellulari italiani (3xx + 6-7 cifre).
  return /^3\d{8,9}$/.test(plain) ? `tel:+39${plain}` : null;
}

export function tokenizeMessage(text: string | null | undefined): MessageToken[] {
  const source = text ?? '';
  const tokens: MessageToken[] = [];
  let last = 0;
  const pushText = (t: string) => {
    if (!t) return;
    const prev = tokens[tokens.length - 1];
    if (prev?.kind === 'text') prev.text += t;
    else tokens.push({ kind: 'text', text: t });
  };

  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(source)) !== null) {
    const raw = m[0];
    const groups = m.groups ?? {};
    let token: MessageToken | null = null;
    let used = raw;

    if (groups.email) {
      used = trimTrailing(raw);
      token = { kind: 'email', text: used, href: `mailto:${used}` };
    } else if (groups.url) {
      used = trimTrailing(raw);
      const href = /^https?:\/\//i.test(used) ? used : `https://${used}`;
      try {
        const u = new URL(href);
        if (u.protocol === 'http:' || u.protocol === 'https:') token = { kind: 'url', text: used, href: u.href };
      } catch { /* non è un URL valido: resta testo */ }
    } else if (groups.phone) {
      used = raw.trim();
      const href = phoneHref(used);
      if (href) token = { kind: 'phone', text: used, href };
    }

    if (!token) continue;
    pushText(source.slice(last, m.index));
    tokens.push(token);
    last = m.index + used.length;
    TOKEN_RE.lastIndex = last;
  }
  pushText(source.slice(last));
  return tokens;
}
