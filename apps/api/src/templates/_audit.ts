/**
 * Pezzi comuni delle email della sequenza audit (jobs/lead-audit-sequence.ts).
 */

function escAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Piè di pagina con il link di disiscrizione unico (vale per tutto il marketing). */
export function unsubscribeFooter(url: string): string {
  return `<p style="margin-top:32px;font-size:12px;line-height:1.5;color:#6b7280">Ricevi questa email perché hai chiesto un audit dal sito. <a href="${escAttr(url)}" style="color:#6b7280">Non voglio più ricevere queste email</a>.</p>`;
}
