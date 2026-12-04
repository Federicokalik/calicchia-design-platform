import { Hono } from 'hono';
import crypto from 'crypto';
import { resolveContractArticles, type ContractArticle } from '@calicchia/shared';
import { sql, jsonb } from '../db';
import { sendEmail } from '../lib/email';
import { renderOtpCodeEmail } from '../templates/otp-code';
import { logger } from '../lib/logger';
import {
  OTP_MAX_ATTEMPTS,
  extractIpUa,
  generateOtpCode,
  hashOtp,
  otpExpiresAt,
  verifyOtpHash,
} from '../lib/signing';
import { decodeEntities, escapeHtml, quoteCustomAmountSummary, quoteDisplayTitle } from '../lib/quotes/format';
import { quotePdfAvailable, quotePdfName } from '../lib/quotes/pdf';
import { getPaymentPlan, installmentDueDate, optionAmounts, quoteStampSettings } from '../lib/quotes/plan';
import {
  EXPIRED_SQL,
  SignError,
  commitSignature,
  deliverSignedQuote,
  resolvePaymentChoice,
} from '../lib/quotes/sign';
import { readPrivateFile } from '../lib/private-files';
import { sendWhatsAppText, isWhatsAppConfigured } from '../lib/whatsapp';

const log = logger.child({ scope: 'quote-sign' });

// signature_token is a uuid column — a non-uuid path segment would blow up the
// Postgres cast (22P02) into a 500 + Bugsink noise. Reject early with a 404.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const quotePublic = new Hono();

/**
 * Vessatorie clauses (artt. 1341-1342 c.c.) applicable to a quote: only when
 * the quote carries a contract section, resolved from the global settings
 * boilerplate + per-quote article overrides — same logic as the PDF template.
 */
async function getVessatorieForQuote(projectTemplate: unknown): Promise<ContractArticle[]> {
  let pt: Record<string, unknown> | null = null;
  try {
    const parsed = typeof projectTemplate === 'string' ? JSON.parse(projectTemplate) : projectTemplate;
    if (parsed && typeof parsed === 'object') pt = parsed as Record<string, unknown>;
  } catch { /* malformed template → no contract → no vessatorie gate */ }
  if (!pt) return [];

  // Custom HTML quotes declare their clauses explicitly at import time.
  if (Array.isArray(pt.vessatorie_custom) && pt.vessatorie_custom.length) {
    return (pt.vessatorie_custom as Array<Record<string, unknown>>).map((v, i) => ({
      numero: Number(v.numero) || i + 1,
      titolo: String(v.titolo ?? ''),
      testo: String(v.testo ?? ''),
      vessatoria: true,
    }));
  }
  // Documento su misura senza vessatorie dichiarate: nessuna. Le sezioni
  // eventualmente presenti sono i default iniettati dall'editor, non il documento.
  if (pt.custom_html) return [];

  const sections = Array.isArray(pt.sections) ? (pt.sections as Array<{ type?: string; data?: unknown }>) : [];
  const contratto = sections.find((s) => s?.type === 'contratto');
  if (!contratto) return [];

  const settingsRows = await sql`SELECT value FROM site_settings WHERE key = 'quote.settings'`;
  const settings = settingsRows[0]?.value || {};
  return resolveContractArticles(settings, contratto.data).filter((a) => a.vessatoria);
}

/**
 * Payment options for the sign page, normalized from the two template shapes:
 *   - custom HTML quotes: project_template.pagamento_custom = [{nome, importo}]
 *   - template quotes: sections[type=pagamento].data.modalita =
 *       [{nome, importo?, sconto_percentuale?, rate: [{percentuale, momento}]}]
 * The customer must see the payment terms (e.g. "anticipato €549") BEFORE
 * signing, not only inside the PDF.
 */
function getPagamentoForQuote(projectTemplate: unknown): Array<Record<string, unknown>> {
  let pt: Record<string, unknown> | null = null;
  try {
    const parsed = typeof projectTemplate === 'string' ? JSON.parse(projectTemplate) : projectTemplate;
    if (parsed && typeof parsed === 'object') pt = parsed as Record<string, unknown>;
  } catch { /* malformed → no payment box */ }
  if (!pt) return [];

  const normalize = (list: unknown[]): Array<Record<string, unknown>> =>
    list
      .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
      .map((p) => ({
        nome: decodeEntities(String(p.nome ?? '')),
        importo: Number(p.importo) > 0 ? Number(p.importo) : null,
        sconto_percentuale: Number(p.sconto_percentuale) > 0 ? Number(p.sconto_percentuale) : null,
        rate: Array.isArray(p.rate)
          ? (p.rate as Array<Record<string, unknown>>).map((r) => ({
              percentuale: Number(r.percentuale) || 0,
              momento: decodeEntities(String(r.momento ?? '')),
            }))
          : [],
      }))
      .filter((p) => p.nome);

  if (Array.isArray(pt.pagamento_custom) && pt.pagamento_custom.length) {
    return normalize(pt.pagamento_custom as unknown[]);
  }
  if (pt.custom_html) return [];
  const sections = Array.isArray(pt.sections) ? (pt.sections as Array<{ type?: string; data?: unknown }>) : [];
  const pagamento = sections.find((s) => s?.type === 'pagamento');
  const modalita = (pagamento?.data as { modalita?: unknown[] } | undefined)?.modalita;
  return Array.isArray(modalita) ? normalize(modalita) : [];
}

// GET /api/quote-sign/:token — view quote
quotePublic.get('/:token', async (c) => {
  const { token } = c.req.param();
  if (!UUID_RE.test(token)) return c.json({ error: 'Preventivo non trovato' }, 404);
  const rows = await sql`
    SELECT q.id, q.title, q.description, q.items, q.subtotal, q.tax_rate, q.tax_amount, q.total,
           q.currency, q.valid_until, q.notes, q.status, q.signed_at, q.signer_name,
           q.project_template, q.vessatorie_approved_at, q.custom_html_path,
           q.pdf_path, q.signed_pdf_path, q.chosen_payment_option_id,
           ${EXPIRED_SQL()} AS is_expired,
           c.contact_name AS customer_name, c.company_name,
           c.email AS customer_email, c.phone AS customer_phone
    FROM quotes q
    LEFT JOIN customers c ON c.id = q.customer_id
    WHERE q.signature_token = ${token}
  `;
  if (!rows.length) return c.json({ error: 'Preventivo non trovato' }, 404);

  const quote = rows[0];
  if (quote.status === 'sent') {
    await sql`UPDATE quotes SET status = 'viewed', viewed_at = now() WHERE id = ${quote.id} AND status = 'sent'`;
    await sql`INSERT INTO signature_audit_log (quote_id, action, ip_address, user_agent) VALUES (${quote.id}, 'viewed', ${c.req.header('x-forwarded-for') || null}, ${c.req.header('user-agent') || null})`;
    // Prima apertura: il momento giusto per ricontattare. Una volta sola.
    const { notify } = await import('../lib/notify');
    await notify('quote.viewed', {
      title: `${quote.company_name || quote.customer_name || 'Il cliente'} ha aperto il preventivo`,
      body: quoteDisplayTitle(quote.title),
      entity: { type: 'quote', id: String(quote.id) },
      url: `/preventivi/${quote.id}`,
      dedupeKey: `quote:${quote.id}:viewed`,
    });
  }

  // Clauses requiring specific approval (artt. 1341-1342 c.c.) — the client
  // must tick a dedicated consent before the signature is accepted.
  const vessatorie = await getVessatorieForQuote(quote.project_template);
  const pagamento = getPagamentoForQuote(quote.project_template);
  // Piano strutturato: le modalità tra cui il cliente sceglie, con gli
  // importi già calcolati (rata per rata, in centesimi).
  const stamp = await quoteStampSettings();
  const paymentOptions = (await getPaymentPlan(String(quote.id))).map((o) => {
    const amounts = optionAmounts(quote, o, stamp);
    return {
      id: o.id,
      label: o.label,
      method: o.method,
      note: o.note,
      is_recommended: o.is_recommended,
      discount_percent: o.discount_percent,
      total_cents: amounts.base_cents,
      installments: o.installments.map((inst, i) => ({
        label: inst.label,
        percent: inst.percent,
        amount_cents: amounts.installments[i].amount_cents,
        due_rule: inst.due_rule,
        due_days: inst.due_days,
        due_date: inst.due_date,
        milestone: inst.milestone,
      })),
    };
  });
  // Raw contacts stay server-side — the page only learns WHICH OTP channels
  // are available; masked hints are returned by the /otp endpoint after use.
  const {
    project_template: _pt, custom_html_path, pdf_path, signed_pdf_path,
    customer_email, customer_phone, ...publicQuote
  } = quote;
  // The document the customer reads before signing: the imported HTML for
  // custom quotes, otherwise the rendered PDF (signed copy once available).
  const documentType: 'html' | 'pdf' | null = custom_html_path
    ? 'html'
    : quotePdfAvailable(signed_pdf_path) || quotePdfAvailable(pdf_path)
      ? 'pdf'
      : null;
  const otpChannels = [
    ...(customer_email ? ['email'] : []),
    ...(customer_phone && isWhatsAppConfigured() ? ['whatsapp'] : []),
  ];

  // items can be double-encoded depending on the write path (jsonb holding a
  // JSON *string* — e.g. the import-html route): normalize to a real array or
  // the sign page crashes on items.map. Entities in title/descriptions arrive
  // HTML-escaped from imports; React re-escapes on render, so decoding is safe.
  let rawItems: unknown = publicQuote.items;
  if (typeof rawItems === 'string') {
    try { rawItems = JSON.parse(rawItems); } catch { rawItems = []; }
  }
  const items = (Array.isArray(rawItems) ? rawItems : []).map((it) =>
    it && typeof it === 'object' && typeof (it as Record<string, unknown>).description === 'string'
      ? { ...(it as Record<string, unknown>), description: decodeEntities((it as Record<string, unknown>).description as string) }
      : it,
  );

  return c.json({
    quote: {
      ...publicQuote,
      title: decodeEntities(String(publicQuote.title || '')),
      items,
      // Boolean + kind only — the storage path stays server-side.
      has_document: documentType !== null,
      document_type: documentType,
      amount_summary: quoteCustomAmountSummary(quote.project_template),
      otp_channels: otpChannels,
    },
    pagamento,
    payment_options: paymentOptions,
    vessatorie: vessatorie.map((a) => ({ numero: a.numero, titolo: a.titolo, testo: a.testo })),
  });
});

// GET /api/quote-sign/:token/document — the full document, so the customer
// can READ what they sign (the items table on the page is only a summary).
//   - custom-HTML quotes: the imported document (sanitized at import:
//     cleanCustomQuoteHtml strips scripts/active content)
//   - template quotes: the rendered PDF (pdf_path, or signed_pdf_path once
//     signed). sendQuote() regenerates it before every send and the editor
//     drops it on content changes, so it reflects the current content.
// Same trust level as the quote itself: possessing the signature token grants
// view access.
quotePublic.get('/:token/document', async (c) => {
  const { token } = c.req.param();
  if (!UUID_RE.test(token)) return c.json({ error: 'Documento non disponibile' }, 404);
  const rows = await sql`
    SELECT id, title, custom_html_path, pdf_path, signed_pdf_path FROM quotes WHERE signature_token = ${token}
  `;
  if (!rows.length) return c.json({ error: 'Documento non disponibile' }, 404);
  const row = rows[0];

  // The sign page embeds this document in an iframe. The global security
  // headers (X-Frame-Options DENY + frame-ancestors 'none', app.ts) must be
  // relaxed HERE ONLY — same pattern as the trust-index embed in public.ts.
  // Via the admin nginx /api proxy the iframe is same-origin ('self'); the
  // direct api origin is allowed for the admin host too.
  const adminOrigin = (process.env.ADMIN_URL || 'http://localhost:5173').replace(/\/$/, '');
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('Cache-Control', 'private, no-store');
  c.header('X-Frame-Options', 'SAMEORIGIN');

  if (row.custom_html_path) {
    const name = String(row.custom_html_path).split('/').pop() || '';
    let html: string;
    try {
      html = (await readPrivateFile('quotes', name)).toString('utf-8');
    } catch {
      return c.json({ error: 'Documento non trovato nello storage' }, 404);
    }
    // CSP still blocks any script as defense in depth.
    c.header(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; frame-ancestors 'self' ${adminOrigin}; base-uri 'none'`,
    );
    return c.html(html);
  }

  const pdfName = [row.signed_pdf_path, row.pdf_path]
    .filter((p) => quotePdfAvailable(p))
    .map((p) => quotePdfName(p))
    .find((n): n is string => !!n);
  if (!pdfName) return c.json({ error: 'Documento non disponibile' }, 404);

  let pdf: Buffer;
  try {
    pdf = await readPrivateFile('quotes', pdfName);
  } catch {
    return c.json({ error: 'Documento non trovato nello storage' }, 404);
  }
  const filename = `Preventivo ${quoteDisplayTitle(row.title)}`
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Preventivo';
  const download = c.req.query('download') === '1';
  c.header('Content-Type', 'application/pdf');
  c.header(
    'Content-Disposition',
    `${download ? 'attachment' : 'inline'}; filename="preventivo.pdf"; filename*=UTF-8''${encodeURIComponent(filename)}.pdf`,
  );
  c.header('Content-Security-Policy', `default-src 'none'; frame-ancestors 'self' ${adminOrigin}`);
  return c.body(new Uint8Array(pdf));
});

// POST /api/quote-sign/:token/otp — request OTP via email (default) or
// WhatsApp ({"channel":"whatsapp"}), when the customer has a phone and GOWA
// is up. Same code strength/expiry either way; the channel is audit-logged.
quotePublic.post('/:token/otp', async (c) => {
  const { token } = c.req.param();
  if (!UUID_RE.test(token)) return c.json({ error: 'Non trovato' }, 404);
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const channel = body.channel === 'whatsapp' ? 'whatsapp' : 'email';

  const rows = await sql`
    SELECT q.id, q.status,
           ${EXPIRED_SQL()} AS is_expired,
           c.email AS customer_email, c.phone AS customer_phone, c.contact_name
    FROM quotes q LEFT JOIN customers c ON c.id = q.customer_id
    WHERE q.signature_token = ${token}
  `;
  if (!rows.length) return c.json({ error: 'Non trovato' }, 404);
  if (rows[0].status === 'signed') return c.json({ error: 'Già firmato' }, 400);
  if (!['sent', 'viewed'].includes(rows[0].status) || rows[0].is_expired) {
    return c.json({ error: 'Preventivo non più valido o scaduto' }, 410);
  }
  if (channel === 'email' && !rows[0].customer_email) {
    return c.json({ error: 'Email cliente non configurata' }, 400);
  }
  if (channel === 'whatsapp' && (!rows[0].customer_phone || !isWhatsAppConfigured())) {
    return c.json({ error: 'Verifica via WhatsApp non disponibile — usa la verifica via email' }, 400);
  }

  const otp = generateOtpCode();
  const expiresAt = otpExpiresAt(10);

  // Store only the keyed hash; reset failure counter on new code.
  // otp_code (legacy plaintext column) is nulled so any in-flight verifier
  // routed to the old comparison path can't accept a stale code.
  await sql`
    UPDATE quotes
    SET otp_code = NULL,
        otp_hash = ${hashOtp(otp)},
        otp_expires_at = ${expiresAt.toISOString()},
        otp_attempts = 0
    WHERE id = ${rows[0].id}
  `;

  let hint: string;
  if (channel === 'whatsapp') {
    try {
      await sendWhatsAppText(
        rows[0].customer_phone,
        `🔐 *${otp}* è il tuo codice di verifica per la firma del preventivo.\n\nValido 10 minuti. Se non l'hai richiesto tu, ignora questo messaggio.`,
      );
    } catch (err) {
      log.error({ err }, 'OTP WhatsApp send failed');
      return c.json({ error: 'Invio WhatsApp fallito — riprova o usa la verifica via email' }, 502);
    }
    hint = String(rows[0].customer_phone).replace(/.(?=.{4})/g, '•');
  } else {
    const otpEmail = await renderOtpCodeEmail({ code: otp, expiresMinutes: 10 });
    const sent = await sendEmail({
      to: rows[0].customer_email,
      subject: 'Codice di verifica per firma preventivo',
      html: otpEmail.html,
      text: otpEmail.text,
      transport: 'critical',
    });
    if (!sent.success) {
      log.error({ error: sent.error }, 'OTP email send failed');
      return c.json({ error: 'Invio email fallito — riprova' }, 502);
    }
    hint = rows[0].customer_email.replace(/(.{2})(.*)(@.*)/, '$1***$3');
  }

  await sql`INSERT INTO signature_audit_log (quote_id, action, ip_address, user_agent, metadata) VALUES (${rows[0].id}, 'otp_sent', ${c.req.header('x-forwarded-for') || null}, ${c.req.header('user-agent') || null}, ${jsonb({ channel, ...(channel === 'whatsapp' ? { phone: rows[0].customer_phone } : { email: rows[0].customer_email }) })})`;

  // email_hint kept for backward compatibility with already-built clients.
  return c.json({ success: true, channel, hint, email_hint: hint });
});

// POST /api/quote-sign/:token/sign — verify OTP + submit signature.
// Body: { otp, signature_image, signer_name, vessatorie_approved, payment_option_id }
// payment_option_id è obbligatorio quando il preventivo propone più modalità.
const SIGNATURE_IMAGE_RE = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const SIGNATURE_IMAGE_MAX = 1_500_000;

quotePublic.post('/:token/sign', async (c) => {
  const { token } = c.req.param();
  if (!UUID_RE.test(token)) return c.json({ error: 'Non trovato' }, 404);
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const { otp, signature_image, signer_name, vessatorie_approved, payment_option_id } = body as Record<string, unknown>;

  if (!otp || !signature_image) return c.json({ error: 'OTP e firma richiesti' }, 400);
  if (typeof signature_image !== 'string' || signature_image.length > SIGNATURE_IMAGE_MAX || !SIGNATURE_IMAGE_RE.test(signature_image)) {
    return c.json({ error: 'Immagine della firma non valida' }, 400);
  }
  const signerName = typeof signer_name === 'string' && signer_name.trim() ? signer_name.trim().slice(0, 200) : null;

  const rows = await sql`
    SELECT q.*, ${EXPIRED_SQL()} AS is_expired, c.email AS customer_email
    FROM quotes q LEFT JOIN customers c ON c.id = q.customer_id
    WHERE q.signature_token = ${token}
  `;
  if (!rows.length) return c.json({ error: 'Non trovato' }, 404);

  const quote = rows[0];
  if (quote.status === 'signed') return c.json({ error: 'Già firmato' }, 400);
  // Bozze, annullati, rifiutati e scaduti non si firmano: solo ciò che è stato inviato.
  if (!['sent', 'viewed'].includes(quote.status) || quote.is_expired) {
    return c.json({ error: 'Preventivo non più valido o scaduto' }, 410);
  }

  // Artt. 1341-1342 c.c.: when the quote carries vessatorie clauses, the
  // general signature is not enough — a distinct explicit approval is required.
  const vessatorie = await getVessatorieForQuote(quote.project_template);
  if (vessatorie.length && vessatorie_approved !== true) {
    return c.json({ error: 'È richiesta l\'approvazione specifica delle clausole vessatorie (artt. 1341-1342 c.c.)' }, 400);
  }

  let option;
  try {
    option = resolvePaymentChoice(await getPaymentPlan(String(quote.id)), payment_option_id);
  } catch (err) {
    if (err instanceof SignError) return c.json({ error: err.message }, err.status);
    throw err;
  }

  const { ip: clientIp, ua: clientUa } = extractIpUa({ header: (name) => c.req.header(name) });

  if (!verifyOtpHash(quote.otp_hash, quote.otp_expires_at, String(otp))) {
    // Atomic increment so parallel brute-force attempts each burn a real slot
    // (read-modify-write would let a batch share one increment).
    const [bumped] = await sql`
      UPDATE quotes SET otp_attempts = otp_attempts + 1
      WHERE id = ${quote.id}
      RETURNING otp_attempts
    `;
    const attempts = Number(bumped?.otp_attempts ?? (quote.otp_attempts ?? 0) + 1);
    if (attempts >= OTP_MAX_ATTEMPTS) {
      // Burn the code so the remaining TTL can't be used; client must request a new one.
      await sql`
        UPDATE quotes
        SET otp_hash = NULL, otp_code = NULL, otp_expires_at = NULL
        WHERE id = ${quote.id}
      `;
      await sql`INSERT INTO signature_audit_log (quote_id, action, ip_address, user_agent, metadata) VALUES (${quote.id}, 'otp_locked', ${clientIp}, ${clientUa}, ${jsonb({ attempts })})`;
      return c.json({ error: 'Troppi tentativi. Richiedi un nuovo codice OTP.' }, 429);
    }
    await sql`INSERT INTO signature_audit_log (quote_id, action, ip_address, user_agent, metadata) VALUES (${quote.id}, 'otp_failed', ${clientIp}, ${clientUa}, ${jsonb({ attempts })})`;
    return c.json({ error: 'Codice OTP non valido o scaduto' }, 400);
  }

  const ip = clientIp || 'unknown';
  const ua = clientUa || 'unknown';
  const signedAtIso = new Date().toISOString();

  // Freeze the approved clauses as presented at signature time — later edits
  // to quote.settings must not change what was approved (evidentiary value).
  const vessatorieList = vessatorie.length
    ? vessatorie.map((a) => ({ numero: a.numero, titolo: a.titolo }))
    : null;

  // Importi della modalità scelta, congelati nell'hash insieme al contenuto.
  const stamp = await quoteStampSettings();
  const amounts = option ? optionAmounts(quote, option, stamp) : null;
  const paymentEvidence = option && amounts
    ? {
        id: option.id,
        label: option.label,
        discount_percent: option.discount_percent,
        amount_cents: option.amount_cents,
        total_cents: amounts.base_cents,
        installments: option.installments.map((inst, i) => ({
          label: inst.label,
          percent: inst.percent,
          due_rule: inst.due_rule,
          due_days: inst.due_days,
          due_date: inst.due_date,
          milestone: inst.milestone,
          amount_cents: amounts.installments[i].amount_cents,
        })),
      }
    : null;

  // Evidentiary hash bound to the ACTUAL approved content + signer + signature
  // + chosen payment terms. Recomputable from the stored quote and plan to
  // prove in a dispute that the signed content is exactly what was approved.
  const evidenceHash = crypto.createHash('sha256').update(JSON.stringify({
    id: quote.id,
    title: quote.title,
    items: quote.items,
    subtotal: quote.subtotal,
    tax_rate: quote.tax_rate,
    tax_amount: quote.tax_amount,
    total: quote.total,
    currency: quote.currency,
    notes: quote.notes,
    project_template: quote.project_template,
    vessatorie_snapshot: vessatorieList,
    payment_option: paymentEvidence,
    signer_name: signerName,
    signer_email: quote.customer_email,
    signature_image_sha: crypto.createHash('sha256').update(signature_image).digest('hex'),
    signed_at: signedAtIso,
  })).digest('hex');

  let result;
  try {
    // Transazione con la riga bloccata: una sola richiesta firma (la seconda
    // trova 'signed' o un OTP già consumato), progetto e rate una volta sola.
    result = await commitSignature({
      quoteId: String(quote.id),
      otpHash: String(quote.otp_hash),
      signedAtIso,
      signerName,
      signerEmail: quote.customer_email ?? null,
      signatureImage: signature_image,
      ip,
      ua,
      evidenceHash,
      vessatorieList,
      option,
    });
  } catch (err) {
    if (err instanceof SignError) return c.json({ error: err.message }, err.status);
    throw err;
  }

  // Copia firmata (PDF) e conferma al cliente: dopo il commit, mai bloccanti.
  void deliverSignedQuote(String(quote.id));

  const displayTitle = quoteDisplayTitle(quote.title);
  const totalFmt = parseFloat(quote.total || '0').toLocaleString('it-IT');
  const { project, schedules, warnings } = result;
  const paymentLine = option
    ? `\nPagamento: ${option.label}${schedules.length ? ` · ${schedules.length} rat${schedules.length === 1 ? 'a' : 'e'} creat${schedules.length === 1 ? 'a' : 'e'}` : ''}`
    : '';

  // Notifica all'admin: campanella + Telegram + email (catalogo quote.signed).
  const { notify } = await import('../lib/notify');
  await notify('quote.signed', {
    title: `Preventivo firmato: ${displayTitle}`,
    body: `Firmato da ${signerName || quote.customer_email || 'cliente'} · €${totalFmt}${paymentLine}${project?.created ? `\nProgetto creato: ${project.name}` : ''}${warnings.length ? `\n⚠️ ${warnings.join(' · ')}` : ''}\nIP ${ip} · ${new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}`,
    entity: { type: 'quote', id: String(quote.id) },
    url: project ? `/progetti/${project.id}` : `/preventivi/${quote.id}`,
    dedupeKey: `quote:${quote.id}:signed`,
    metadata: { project_id: project?.id ?? null, payment_option_id: option?.id ?? null, schedules: schedules.length },
  });
  // Fire workflow event
  import('../lib/workflow/triggers').then(({ fireEvent }) => {
    fireEvent('preventivo_firmato', { quote_id: quote.id, title: quote.title, total: quote.total, signer_name: signerName, customer_email: quote.customer_email });
  }).catch((err) => log.error({ err }, 'Workflow trigger failed'));

  // Tutte le rate della modalità scelta (anche quelle a una fase, senza data),
  // nello stesso ordine della pagina; schedule_id = la rata del progetto nata dalla firma.
  const signedOn = result.signedOn;
  const installments = option && amounts
    ? option.installments.map((inst, i) => ({
        label: inst.label,
        percent: inst.percent,
        amount_cents: amounts.installments[i].amount_cents,
        due_rule: inst.due_rule,
        due_days: inst.due_days,
        milestone: inst.milestone,
        due_date: installmentDueDate(inst, signedOn),
        schedule_id: schedules.find((s) => s.installment_id === inst.id)?.id ?? null,
      }))
    : [];

  return c.json({
    success: true,
    signed_at: signedAtIso,
    payment_option_id: option?.id ?? null,
    total_cents: amounts?.base_cents ?? null,
    installments,
  });
});
