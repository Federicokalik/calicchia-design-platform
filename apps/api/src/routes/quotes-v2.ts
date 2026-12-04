import { Hono } from 'hono';
import crypto from 'crypto';
import { sql, jsonb } from '../db';
import { sanitizeBlogHtml } from '../lib/html-sanitize';

// Sanitize Tiptap-authored HTML inside line items before persist (audit D-002).
// Items are rendered raw on the public quote-sign page; an admin compromise or
// a hand-rolled POST could otherwise inject <script> into the signing surface.
function sanitizeItems(items: unknown): unknown[] {
  if (!Array.isArray(items)) return [];
  return items.map((it) => {
    if (!it || typeof it !== 'object') return it;
    const item = it as Record<string, unknown>;
    if (typeof item.description === 'string') {
      return { ...item, description: sanitizeBlogHtml(item.description) };
    }
    return item;
  });
}
import { sendEmail } from '../lib/email';
import { sendWhatsAppText, sendWhatsAppMedia, isWhatsAppConfigured } from '../lib/whatsapp';
import { renderAndStoreQuotePdf, QuotePdfError } from '../lib/quotes/pdf';
import { defaultTaxRate } from '../lib/tax/default-rate';
import { savePrivateFile, readPrivateFile } from '../lib/private-files';
import { unbundleArtifactHtml, cleanCustomQuoteHtml } from '../lib/artifact-unbundle';
import {
  generateQuoteDraft,
  generateQuoteFromMarkdown,
  GenerateQuoteInputSchema,
  GenerateFromMarkdownInputSchema,
} from '../lib/quotes/generate';
import { sendQuote } from '../lib/quotes/send';
import {
  PlanError,
  getPaymentPlan,
  optionAmounts,
  paymentPlanSchema,
  quoteStampSettings,
  replacePaymentPlan,
  syncPlanFromTemplate,
  syncPlanFromTemplateNow,
  writePlanIntoTemplate,
  type PaymentOption,
} from '../lib/quotes/plan';
import { ensureProjectForQuote } from '../lib/quotes/project';
import { EXPIRED_SQL, deliverSignedQuote, markLeadWon, signedCopyStatus, todayRome } from '../lib/quotes/sign';
import { redactQuoteForDetail, redactQuoteForList } from '../lib/quotes/redact';
import { logger } from '../lib/logger';

const log = logger.child({ scope: 'quotes-v2' });

export const quotesV2 = new Hono();

/** Piano con gli importi calcolati (in centesimi) per l'editor e la scheda. */
async function planWithAmounts(quote: { id: string; total?: unknown }, plan?: PaymentOption[]) {
  const options = plan ?? await getPaymentPlan(quote.id);
  const stamp = await quoteStampSettings();
  return options.map((o) => {
    const amounts = optionAmounts(quote, o, stamp);
    const sum = o.installments.reduce((acc, i) => acc + i.percent, 0);
    return {
      ...o,
      total_cents: amounts.base_cents,
      valid: o.installments.length > 0 && Math.abs(sum - 100) < 0.001,
      installments: o.installments.map((inst, i) => ({ ...inst, amount_cents: amounts.installments[i].amount_cents })),
    };
  });
}

// GET /api/quotes-v2 — list all quotes
quotesV2.get('/', async (c) => {
  const status = c.req.query('status');
  const customerId = c.req.query('customer_id');

  const statusFilter = status && status !== 'all' ? sql`AND q.status = ${status}` : sql``;
  const customerFilter = customerId ? sql`AND q.customer_id = ${customerId}` : sql``;

  const rows = await sql`
    SELECT q.*,
      ${EXPIRED_SQL()} AS is_expired,
      c.contact_name AS customer_name,
      c.company_name,
      c.email AS customer_email,
      c.phone AS customer_phone
    FROM quotes q
    LEFT JOIN customers c ON c.id = q.customer_id
    WHERE 1=1 ${statusFilter} ${customerFilter}
    ORDER BY q.created_at DESC
  `;

  const stats = {
    total: rows.length,
    draft: rows.filter((r) => r.status === 'draft').length,
    sent: rows.filter((r) => r.status === 'sent').length,
    signed: rows.filter((r) => r.status === 'signed').length,
    totalValue: rows.reduce((sum, r) => sum + parseFloat(r.total || '0'), 0),
  };

  return c.json({ quotes: rows.map((r) => redactQuoteForList(r)), stats });
});

// GET /api/quotes-v2/:id — single quote
quotesV2.get('/:id', async (c) => {
  const { id } = c.req.param();
  const rows = await sql`
    SELECT q.*,
      ${EXPIRED_SQL()} AS is_expired,
      c.contact_name AS customer_name,
      c.company_name,
      c.email AS customer_email,
      c.phone AS customer_phone
    FROM quotes q
    LEFT JOIN customers c ON c.id = q.customer_id
    WHERE q.id = ${id}
  `;
  if (!rows.length) return c.json({ error: 'Preventivo non trovato' }, 404);
  const [paymentPlan, signedCopy] = await Promise.all([
    planWithAmounts({ id, total: rows[0].total }),
    signedCopyStatus(id),
  ]);

  // Fetch audit log
  const audit = await sql`
    SELECT * FROM signature_audit_log WHERE quote_id = ${id} ORDER BY created_at ASC
  `;

  return c.json({
    quote: redactQuoteForDetail(rows[0]),
    audit,
    payment_plan: paymentPlan,
    // Copia firmata: link (URL firmato), SHA-256 del file, hash probatorio, ultimo invio.
    signed_copy: rows[0].status === 'signed' ? signedCopy : null,
  });
});

// POST /api/quotes-v2/generate — AI-assisted quote generation
// Auth: admin only (enforced by middleware on /api/quotes-v2 in app.ts).
// Privacy invariant: only services/budget/notes reach the LLM. Client identity
// (customer_id, names) is stored as metadata and never sent to the model.
// Idempotency: optional Idempotency-Key header, in-memory 10 min TTL.
quotesV2.post('/generate', async (c) => {
  const idempotencyKey = c.req.header('Idempotency-Key') || undefined;
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Body JSON non valido' }, 400);
  }
  const parseResult = GenerateQuoteInputSchema.safeParse(rawBody);
  if (!parseResult.success) {
    return c.json({ error: 'Input non valido', details: parseResult.error.flatten() }, 400);
  }
  try {
    const draft = await generateQuoteDraft(parseResult.data, { idempotencyKey });
    return c.json(draft, 201);
  } catch (err) {
    log.error({ err }, 'quotes-v2 generate error');
    return c.json(
      { error: 'Generazione preventivo fallita', detail: (err as Error).message },
      502,
    );
  }
});

// POST /api/quotes-v2/generate-from-markdown — AI quote draft from a Markdown
// brief (YAML frontmatter + prose). Auth: admin only (middleware in app.ts).
// The draft is inserted as `draft` and never auto-sent. The customer is never
// auto-linked: the response carries non-binding `suggested_customers` matches
// (by name / VAT from the frontmatter) for the admin to confirm in the editor.
quotesV2.post('/generate-from-markdown', async (c) => {
  const idempotencyKey = c.req.header('Idempotency-Key') || undefined;
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Body JSON non valido' }, 400);
  }
  const parseResult = GenerateFromMarkdownInputSchema.safeParse(rawBody);
  if (!parseResult.success) {
    return c.json({ error: 'Input non valido', details: parseResult.error.flatten() }, 400);
  }

  try {
    const { draft, frontmatter } = await generateQuoteFromMarkdown(parseResult.data, { idempotencyKey });

    // Best-effort customer suggestions from the frontmatter — never binding.
    const nameHint = String(frontmatter.cliente || '').trim() || String(frontmatter.referente || '').trim();
    const pivaHint = String(frontmatter.cliente_piva || frontmatter.piva_cliente || '').replace(/\s+/g, '');
    let suggested: readonly object[] = [];
    if (nameHint || pivaHint) {
      try {
        suggested = await sql`
          SELECT id, contact_name, company_name, email,
                 COALESCE(vat_number, billing_address->>'vat_number') AS vat_number
          FROM customers
          WHERE (${nameHint} <> '' AND (contact_name ILIKE ${'%' + nameHint + '%'} OR company_name ILIKE ${'%' + nameHint + '%'}))
             OR (${pivaHint} <> '' AND COALESCE(vat_number, billing_address->>'vat_number') ILIKE ${'%' + pivaHint.replace(/^IT(?=\d{11}$)/i, '') + '%'})
          LIMIT 5
        `;
      } catch (err) {
        log.warn({ err }, 'customer suggestion lookup failed');
      }
    }

    // Client identity from the frontmatter — used by the editor banner to
    // offer "create & link" when no existing customer matches. Never binding.
    const clientHint = (nameHint || pivaHint)
      ? {
          nome: nameHint,
          piva: pivaHint,
          referente: String(frontmatter.referente || '').trim(),
        }
      : null;

    return c.json({ ...draft, suggested_customers: suggested, client_hint: clientHint }, 201);
  } catch (err) {
    log.error({ err }, 'quotes-v2 generate-from-markdown error');
    return c.json(
      { error: 'Generazione preventivo da Markdown fallita', detail: (err as Error).message },
      502,
    );
  }
});

// POST /api/quotes-v2/import-html — hand-crafted quote document (custom HTML).
// The admin uploads a finished HTML design; the system wraps it with the
// machinery only (totals, PDF, send, OTP sign, vessatorie gate). The HTML is
// stored in the private file store and rendered to PDF as-is — the shared
// template is bypassed. Financial data can't be parsed from arbitrary HTML,
// so totale/pagamento/vessatorie arrive as explicit fields.
quotesV2.post('/import-html', async (c) => {
  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Body JSON non valido' }, 400);
  }

  let html = typeof body.html === 'string' ? body.html : '';
  if (html.length < 200 || html.length > 8 * 1024 * 1024 || !html.includes('<')) {
    return c.json({ error: 'File HTML mancante o non valido (min 200 byte, max 8MB)' }, 400);
  }

  // claude.ai artifact exports arrive "bundled" (assets in __bundler scripts,
  // unpacked by JS at runtime) — unpack server-side so Puppeteer prints the
  // real document deterministically. Plain HTML passes through untouched.
  const unbundled = unbundleArtifactHtml(html);
  if (unbundled) html = unbundled;

  // Cleaner: strip active content and screen-only UI — the stored document is
  // a static print artifact (also keeps scripts out of server-side Chrome).
  const cleaned = cleanCustomQuoteHtml(html);
  html = cleaned.html;

  const totale = Number(body.totale);
  if (!Number.isFinite(totale) || totale < 0) {
    return c.json({ error: 'Totale mancante o non valido' }, 400);
  }

  const title = (typeof body.title === 'string' && body.title.trim())
    || /<title>([^<]{1,200})<\/title>/i.exec(html)?.[1]?.trim()
    || 'Preventivo su misura';

  // Stessa forma della sezione "pagamento" (vedi lib/quotes/plan.ts): le rate
  // e le loro regole restano, così il piano strutturato nasce completo.
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const pagamento = Array.isArray(body.pagamento)
    ? body.pagamento
        .filter((p: unknown) => p && typeof p === 'object')
        .map((p: Record<string, unknown>) => {
          const rate = Array.isArray(p.rate)
            ? (p.rate as Array<Record<string, unknown>>)
                .filter((r) => r && typeof r === 'object' && Number(r.percentuale) > 0)
                .slice(0, 12)
                .map((r) => ({
                  percentuale: Number(r.percentuale),
                  momento: text(r.momento, 200) ?? '',
                  ...(['on_sign', 'days_after_sign', 'date', 'milestone'].includes(String(r.scadenza)) ? { scadenza: r.scadenza } : {}),
                  ...(Number.isInteger(Number(r.giorni)) && Number(r.giorni) >= 0 ? { giorni: Number(r.giorni) } : {}),
                  ...(typeof r.data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.data) ? { data: r.data } : {}),
                  ...(text(r.fase, 200) ? { fase: text(r.fase, 200) } : {}),
                }))
            : [];
          return {
            nome: String(p.nome ?? '').slice(0, 200),
            importo: Number(p.importo) || 0,
            ...(Number(p.sconto_percentuale) > 0 ? { sconto_percentuale: Math.min(Number(p.sconto_percentuale), 99.99) } : {}),
            ...(text(p.metodo, 100) ? { metodo: text(p.metodo, 100) } : {}),
            ...(text(p.nota, 1000) ? { nota: text(p.nota, 1000) } : {}),
            ...(rate.length ? { rate } : {}),
          };
        })
        .filter((p: { nome: string }) => p.nome)
    : [];

  const vessatorie = Array.isArray(body.vessatorie)
    ? body.vessatorie
        .filter((v: unknown) => v && typeof v === 'object')
        .map((v: Record<string, unknown>) => ({ numero: Number(v.numero) || 0, titolo: String(v.titolo ?? '').slice(0, 200) }))
        .filter((v: { titolo: string }) => v.titolo)
    : [];

  const htmlName = `custom_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.html`;
  await savePrivateFile('quotes', htmlName, Buffer.from(html, 'utf-8'));

  const items = [{ description: title, quantity: 1, unit_price: totale, total: totale }];

  const rows = await sql`
    INSERT INTO quotes (
      customer_id, title, description, items,
      subtotal, tax_rate, tax_amount, total,
      valid_until, internal_notes,
      custom_html_path, project_template
    ) VALUES (
      ${typeof body.customer_id === 'string' && body.customer_id ? body.customer_id : null},
      ${title},
      ${'Documento su misura'},
      ${jsonb(items)},
      ${totale}, ${0}, ${0}, ${totale},
      ${typeof body.valid_until === 'string' && body.valid_until ? body.valid_until : null},
      ${'Importato da HTML su misura.'},
      ${`quotes/${htmlName}`},
      ${jsonb({ custom_html: true, pagamento_custom: pagamento, vessatorie_custom: vessatorie })}
    )
    RETURNING id, title, project_template
  `;
  await syncPlanFromTemplateNow(String(rows[0].id), rows[0].project_template);

  return c.json({ quote_id: rows[0].id, title: rows[0].title, cleaned: cleaned.report }, 201);
});

// POST /api/quotes-v2 — create quote
quotesV2.post('/', async (c) => {
  const body = await c.req.json();
  const { customer_id, lead_id, title, description, items, tax_rate, valid_until, notes, internal_notes, materials_checklist, project_template, auto_create_project } = body;

  if (!title) return c.json({ error: 'Titolo richiesto' }, 400);

  // Calculate totals
  const parsedItems = sanitizeItems(items || []);
  const subtotal = parsedItems.reduce((sum: number, item: any) => sum + (parseFloat(item.total) || 0), 0);
  const rate = tax_rate ?? await defaultTaxRate();
  const taxAmount = subtotal * (rate / 100);
  const total = subtotal + taxAmount;

  const quote = await sql.begin(async (tx: any) => {
    const [row] = await tx`
      INSERT INTO quotes (
        customer_id, lead_id, title, description, items,
        subtotal, tax_rate, tax_amount, total,
        valid_until, notes, internal_notes,
        materials_checklist, project_template, auto_create_project
      )
      VALUES (
        ${customer_id || null}, ${lead_id || null}, ${title}, ${description || null}, ${jsonb(parsedItems)},
        ${subtotal}, ${rate}, ${taxAmount}, ${total},
        ${valid_until || null}, ${notes || null}, ${internal_notes || null},
        ${jsonb(materials_checklist || [])}, ${jsonb(project_template || null)}, ${auto_create_project ?? true}
      )
      RETURNING *
    `;
    await syncPlanFromTemplate(tx, String(row.id), row.project_template);
    return row;
  });

  return c.json({ quote }, 201);
});

// POST /api/quotes-v2/:id/convert-to-project — progetto dal preventivo (manuale).
// Firmato o almeno inviato (il cliente ha confermato a voce); la trattativa
// d'origine passa a vinta. Stessa creazione della firma: idempotente.
quotesV2.post('/:id/convert-to-project', async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));

  const result = await sql.begin(async (tx: any) => {
    const [quote] = await tx`SELECT id, status, customer_id, project_id, lead_id FROM quotes WHERE id = ${id} FOR UPDATE`;
    if (!quote) return { error: 'Preventivo non trovato', status: 404 as const };
    if (!['signed', 'sent', 'viewed'].includes(quote.status)) {
      return { error: 'Preventivo non in stato convertibile', status: 409 as const, current_status: quote.status };
    }
    if (!quote.customer_id) return { error: 'Preventivo senza cliente associato', status: 422 as const };
    if (quote.project_id) return { error: 'Preventivo già convertito', status: 409 as const, project_id: quote.project_id };

    const project = await ensureProjectForQuote(tx, id, {
      force: true,
      name: typeof body.name === 'string' ? body.name : null,
      projectType: typeof body.project_type === 'string' ? body.project_type : null,
    });
    if (!project) return { error: 'Preventivo senza cliente associato', status: 422 as const };
    await markLeadWon(tx, quote.lead_id, quote.customer_id, project.id);
    const [full] = await tx`SELECT * FROM client_projects WHERE id = ${project.id}`;
    return { project: full, quote_id: id };
  });

  if ('error' in result) {
    const { error, status, ...extra } = result;
    return c.json({ error, ...extra }, status);
  }
  return c.json({ project: result.project, quote: { id, project_id: result.project.id } }, 201);
});

// PUT /api/quotes-v2/:id — update quote
quotesV2.put('/:id', async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json();

  // A signed quote is a binding contract — its content must not change after
  // signature (would desync the "✓ Firmato digitalmente" PDF from what was
  // approved). The editor is reachable by URL even for signed quotes.
  const [existing] = await sql`SELECT status, tax_rate FROM quotes WHERE id = ${id}`;
  if (!existing) return c.json({ error: 'Preventivo non trovato' }, 404);
  if (existing.status === 'signed') {
    return c.json({ error: 'Preventivo già firmato: non modificabile' }, 409);
  }

  // Recalculate totals if items changed
  let subtotal = body.subtotal;
  let taxAmount = body.tax_amount;
  let total = body.total;

  if (body.items) {
    body.items = sanitizeItems(body.items);
    subtotal = body.items.reduce((sum: number, item: any) => sum + (parseFloat(item.total) || 0), 0);
    // Senza tax_rate nel body vale quella salvata (prima: 22 fisso, mentre la
    // colonna restava invariata → imposta e aliquota incoerenti).
    const rate = Number(body.tax_rate ?? existing.tax_rate ?? await defaultTaxRate());
    taxAmount = subtotal * (rate / 100);
    total = subtotal + taxAmount;
  }

  // Fields that end up in the rendered document. Internal notes, materials
  // checklist and the auto-project flag don't, so they keep the PDF valid.
  const contentChanged = ['customer_id', 'title', 'description', 'items', 'tax_rate', 'valid_until', 'notes', 'project_template']
    .some((k) => body[k] !== undefined);

  const rows = await sql.begin(async (tx: any) => {
   const updated = await tx`
    UPDATE quotes SET
      customer_id = COALESCE(${body.customer_id || null}, customer_id),
      title = COALESCE(${body.title || null}, title),
      description = ${body.description !== undefined ? body.description : sql`description`},
      items = COALESCE(${body.items ? jsonb(body.items) : null}, items),
      -- ?? null: un parametro undefined (campo assente nel body) faceva fallire la query (UNDEFINED_VALUE → 500).
      subtotal = COALESCE(${subtotal ?? null}, subtotal),
      tax_rate = COALESCE(${body.tax_rate ?? null}, tax_rate),
      tax_amount = COALESCE(${taxAmount ?? null}, tax_amount),
      total = COALESCE(${total ?? null}, total),
      valid_until = ${body.valid_until !== undefined ? body.valid_until : sql`valid_until`},
      notes = ${body.notes !== undefined ? body.notes : sql`notes`},
      internal_notes = ${body.internal_notes !== undefined ? body.internal_notes : sql`internal_notes`},
      materials_checklist = COALESCE(${body.materials_checklist ? jsonb(body.materials_checklist) : null}, materials_checklist),
      project_template = ${body.project_template !== undefined ? jsonb(body.project_template) : sql`project_template`},
      auto_create_project = ${body.auto_create_project !== undefined ? body.auto_create_project : sql`auto_create_project`},
      -- Content edited → the stored PDF no longer matches what the customer
      -- would sign. Drop it: the sign page hides a stale document and the next
      -- send / "Genera PDF" renders a fresh one.
      pdf_path = ${contentChanged ? null : sql`pdf_path`},
      updated_at = now()
    WHERE id = ${id}
    RETURNING *
  `;
    // La sezione "pagamento" dell'editor è la fonte del piano strutturato.
    if (updated.length && body.project_template !== undefined) {
      await syncPlanFromTemplate(tx, id, updated[0].project_template);
    }
    return updated;
  });

  if (!rows.length) return c.json({ error: 'Preventivo non trovato' }, 404);
  return c.json({ quote: rows[0] });
});

// DELETE /api/quotes-v2/:id
quotesV2.delete('/:id', async (c) => {
  const { id } = c.req.param();
  const rows = await sql`SELECT status FROM quotes WHERE id = ${id}`;
  if (!rows.length) return c.json({ error: 'Non trovato' }, 404);
  if (rows[0].status === 'signed') return c.json({ error: 'Non puoi eliminare un preventivo firmato' }, 400);

  await sql`DELETE FROM signature_audit_log WHERE quote_id = ${id}`;
  await sql`DELETE FROM quotes WHERE id = ${id}`;
  return c.json({ success: true });
});

// POST /api/quotes-v2/:id/send — send via email/whatsapp (immediate)
quotesV2.post('/:id/send', async (c) => {
  const { id } = c.req.param();
  const { channels } = await c.req.json(); // ['email', 'whatsapp']

  const result = await sendQuote(id, Array.isArray(channels) ? channels : []);
  if (!result.ok) {
    const status = result.error === 'Preventivo non trovato' ? 404 : result.refused ? 409 : 502;
    return c.json({ error: result.error, failed: result.failed }, status);
  }
  return c.json({
    success: true,
    sent_via: result.sentVia,
    failed: Object.keys(result.failed).length ? result.failed : undefined,
    sign_url: result.signUrl,
  });
});

// POST /api/quotes-v2/:id/schedule-send — schedule the send for later.
// Body: { send_at: ISO string (future), channels: ['email'|'whatsapp'] }
quotesV2.post('/:id/schedule-send', async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json();

  const sendAt = new Date(String(body.send_at || ''));
  if (Number.isNaN(sendAt.getTime()) || sendAt.getTime() <= Date.now()) {
    return c.json({ error: 'Data di invio non valida (deve essere nel futuro)' }, 400);
  }
  const channels = Array.isArray(body.channels)
    ? body.channels.filter((ch: unknown) => ch === 'email' || ch === 'whatsapp')
    : [];
  if (!channels.length) return c.json({ error: 'Seleziona almeno un canale' }, 400);

  const [current] = await sql`SELECT status, ${EXPIRED_SQL('quotes')} AS is_expired FROM quotes WHERE id = ${id}`;
  if (!current) return c.json({ error: 'Preventivo non trovato' }, 404);
  if (['signed', 'cancelled', 'rejected', 'expired'].includes(current.status) || current.is_expired) {
    return c.json({ error: current.status === 'signed' ? 'Preventivo già firmato' : 'Preventivo scaduto o annullato: riattivalo prima di programmare l\'invio' }, 409);
  }

  const rows = await sql`
    UPDATE quotes SET
      scheduled_send_at = ${sendAt.toISOString()},
      scheduled_send_channels = ${channels},
      scheduled_send_attempts = 0,
      updated_at = now()
    WHERE id = ${id} AND status <> 'signed'
    RETURNING id, scheduled_send_at
  `;
  if (!rows.length) return c.json({ error: 'Preventivo non trovato o già firmato' }, 404);

  return c.json({ success: true, scheduled_send_at: rows[0].scheduled_send_at, channels });
});

// DELETE /api/quotes-v2/:id/schedule-send — cancel a scheduled send
quotesV2.delete('/:id/schedule-send', async (c) => {
  const { id } = c.req.param();
  const rows = await sql`
    UPDATE quotes SET
      scheduled_send_at = NULL,
      scheduled_send_channels = NULL,
      scheduled_send_attempts = 0,
      updated_at = now()
    WHERE id = ${id}
    RETURNING id
  `;
  if (!rows.length) return c.json({ error: 'Non trovato' }, 404);
  return c.json({ success: true });
});

// POST /api/quotes-v2/:id/materials — update materials checklist.
// Materiali tutti arrivati su un preventivo FIRMATO senza progetto (firma
// avvenuta senza cliente, o creazione fallita): nasce il progetto. Mai da un
// preventivo non firmato o da una checklist vuota.
quotesV2.post('/:id/materials', async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const checklist = Array.isArray(body.materials_checklist) ? body.materials_checklist as Array<Record<string, unknown>> : null;
  if (!checklist) return c.json({ error: 'materials_checklist deve essere un elenco' }, 400);

  const allComplete = checklist.length > 0 && checklist.every((m) => m && m.received === true);

  const result = await sql.begin(async (tx: any) => {
    const [quote] = await tx`
      UPDATE quotes SET
        materials_checklist = ${jsonb(checklist)},
        materials_complete = ${allComplete},
        updated_at = now()
      WHERE id = ${id}
      RETURNING *
    `;
    if (!quote) return null;
    let project = null;
    if (allComplete && quote.status === 'signed' && !quote.project_id) {
      project = await ensureProjectForQuote(tx, id);
    }
    return { quote: project ? { ...quote, project_id: project.id } : quote };
  });

  if (!result) return c.json({ error: 'Non trovato' }, 404);
  return c.json({ quote: result.quote, materials_complete: allComplete });
});

// GET /api/quotes-v2/:id/payment-plan — modalità e rate con gli importi.
quotesV2.get('/:id/payment-plan', async (c) => {
  const { id } = c.req.param();
  const [quote] = await sql`SELECT id, total, status, chosen_payment_option_id FROM quotes WHERE id = ${id}`;
  if (!quote) return c.json({ error: 'Preventivo non trovato' }, 404);
  return c.json({
    payment_plan: await planWithAmounts({ id, total: quote.total }),
    chosen_payment_option_id: quote.chosen_payment_option_id,
    editable: quote.status !== 'signed',
  });
});

// PUT /api/quotes-v2/:id/payment-plan — piano strutturato. Riscrive anche la
// sezione "pagamento" del documento (il PDF mostra lo stesso piano).
quotesV2.put('/:id/payment-plan', async (c) => {
  const { id } = c.req.param();
  const raw = await c.req.json().catch(() => null);
  const parsed = paymentPlanSchema.safeParse(Array.isArray(raw) ? raw : raw?.payment_plan);
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Piano non valido', details: parsed.error.issues }, 400);

  try {
    const result = await sql.begin(async (tx: any) => {
      const [quote] = await tx`SELECT id, status, total, project_template FROM quotes WHERE id = ${id} FOR UPDATE`;
      if (!quote) throw new PlanError('Preventivo non trovato', 404);
      if (quote.status === 'signed') throw new PlanError('Preventivo firmato: il piano dei pagamenti non è modificabile', 409);
      const template = writePlanIntoTemplate(quote.project_template, parsed.data);
      await tx`
        UPDATE quotes SET project_template = ${jsonb(template)}, pdf_path = NULL, updated_at = now()
        WHERE id = ${id}
      `;
      const plan = await replacePaymentPlan(tx, id, parsed.data);
      return { plan, total: quote.total };
    });
    return c.json({ payment_plan: await planWithAmounts({ id, total: result.total }, result.plan) });
  } catch (err) {
    if (err instanceof PlanError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});

// POST /api/quotes-v2/:id/reactivate — preventivo scaduto di nuovo firmabile.
// Body: { valid_until: 'AAAA-MM-GG' (futura), channels?: ['email','whatsapp'] }.
// Stesso link di firma; con channels lo reinvia subito.
quotesV2.post('/:id/reactivate', async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const validUntil = typeof body.valid_until === 'string' ? body.valid_until : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil) || Number.isNaN(Date.parse(validUntil))) {
    return c.json({ error: 'Nuova validità richiesta (AAAA-MM-GG)' }, 400);
  }
  if (validUntil <= todayRome()) return c.json({ error: 'La nuova validità deve essere futura' }, 400);

  const [quote] = await sql`SELECT id, status, sent_at, viewed_at, ${EXPIRED_SQL('quotes')} AS is_expired FROM quotes WHERE id = ${id}`;
  if (!quote) return c.json({ error: 'Preventivo non trovato' }, 404);
  if (!['draft', 'sent', 'viewed', 'expired'].includes(quote.status)) {
    return c.json({ error: quote.status === 'signed' ? 'Preventivo già firmato' : 'Preventivo annullato o rifiutato: non si riattiva' }, 409);
  }
  if (quote.status !== 'expired' && !quote.is_expired) {
    return c.json({ error: 'Il preventivo non è scaduto' }, 409);
  }
  const nextStatus = quote.status !== 'expired'
    ? quote.status
    : quote.viewed_at ? 'viewed' : quote.sent_at ? 'sent' : 'draft';

  const [row] = await sql`
    UPDATE quotes SET
      status = ${nextStatus}, valid_until = ${validUntil}, reactivated_at = now(),
      otp_code = NULL, otp_hash = NULL, otp_expires_at = NULL, otp_attempts = 0,
      updated_at = now()
    WHERE id = ${id} AND status IN ('draft', 'sent', 'viewed', 'expired')
      AND (status = 'expired' OR ${EXPIRED_SQL('quotes')})
    RETURNING *
  `;
  if (!row) return c.json({ error: 'Il preventivo non è scaduto' }, 409);
  await sql`INSERT INTO signature_audit_log (quote_id, action, metadata)
            VALUES (${id}, 'reactivated', ${jsonb({ from_status: quote.status, valid_until: validUntil })})`;

  const channels = Array.isArray(body.channels) ? (body.channels as unknown[]).filter((ch): ch is string => typeof ch === 'string') : [];
  let send = null;
  if (channels.length) {
    const result = await sendQuote(id, channels);
    send = result.ok
      ? { ok: true, sent_via: result.sentVia, sign_url: result.signUrl }
      : { ok: false, error: result.error, failed: result.failed };
  }
  const [fresh] = await sql`SELECT * FROM quotes WHERE id = ${id}`;
  return c.json({ quote: redactQuoteForDetail(fresh ?? row), send });
});

// POST /api/quotes-v2/:id/cancel — ritira un preventivo non firmato (il link
// di firma smette di funzionare). Body: { reason? }.
quotesV2.post('/:id/cancel', async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) || null : null;
  const [current] = await sql`SELECT status FROM quotes WHERE id = ${id}`;
  if (!current) return c.json({ error: 'Preventivo non trovato' }, 404);
  if (current.status === 'signed') return c.json({ error: 'Un preventivo firmato non si annulla' }, 409);
  if (current.status === 'cancelled') return c.json({ error: 'Preventivo già annullato' }, 409);
  const [row] = await sql`
    UPDATE quotes SET status = 'cancelled', cancelled_at = now(), cancel_reason = ${reason},
      scheduled_send_at = NULL, scheduled_send_channels = NULL, scheduled_send_attempts = 0,
      otp_code = NULL, otp_hash = NULL, otp_expires_at = NULL, updated_at = now()
    WHERE id = ${id} AND status NOT IN ('signed', 'cancelled')
    RETURNING *
  `;
  if (!row) return c.json({ error: 'Preventivo non annullabile' }, 409);
  await sql`INSERT INTO signature_audit_log (quote_id, action, metadata)
            VALUES (${id}, 'cancelled', ${jsonb({ from_status: current.status, reason })})`;
  return c.json({ quote: redactQuoteForDetail(row) });
});

// POST /api/quotes-v2/:id/signed-copy — rigenera il PDF firmato (nuovo file,
// nuovo hash nel registro) e lo reinvia al firmatario. Body: { regenerate?: true }
// (false: reinvia la copia esistente).
quotesV2.post('/:id/signed-copy', async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const [quote] = await sql`SELECT status FROM quotes WHERE id = ${id}`;
  if (!quote) return c.json({ error: 'Preventivo non trovato' }, 404);
  if (quote.status !== 'signed') return c.json({ error: 'Il preventivo non è firmato' }, 409);
  const result = await deliverSignedQuote(id, { regenerate: body.regenerate !== false, trigger: 'admin' });
  const signedCopy = await signedCopyStatus(id);
  if (!result.emailed) return c.json({ error: result.error ?? 'Invio non riuscito', signed_copy: signedCopy }, 502);
  return c.json({ success: true, signed_copy: signedCopy });
});

// POST /api/quotes-v2/:id/generate-pdf — generate PDF
quotesV2.post('/:id/generate-pdf', async (c) => {
  const { id } = c.req.param();
  try {
    const result = await renderAndStoreQuotePdf(id);
    return c.json({ pdf_url: result.pdfUrl, pdf_hash: result.pdfHash });
  } catch (err) {
    if (err instanceof QuotePdfError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});

// Public endpoints are in quote-public.ts (mounted without auth)
