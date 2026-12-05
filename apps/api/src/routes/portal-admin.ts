/**
 * Portal Admin routes — consumed by the admin gestionale.
 * Protected by authMiddleware (admin JWT).
 * Manages timeline events, reports, and material requests.
 */

import { Hono } from 'hono';
import { sql, jsonb } from '../db';
import { fail } from '../lib/responses';
import { logger } from '../lib/logger';
import { customerEInvoices, customerLegacyInvoices } from '../lib/einvoice/portal';

const log = logger.child({ scope: 'portal-admin' });

export const portalAdmin = new Hono();

function esc(s: string | null | undefined): string {
  if (!s) return '';
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Branded dark email wrapper for portal notifications
function portalEmailHtml(body: string): string {
  const siteUrl = process.env.SITE_URL || 'https://calicchia.design';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head>
<body style="background:#111;font-family:system-ui,-apple-system,sans-serif;margin:0;padding:40px 16px;">
  <div style="max-width:560px;margin:0 auto;">
    <div style="padding:24px 32px;text-align:center;">
      <img src="${siteUrl}/img/brand/logo-white.png" alt="Calicchia Design" height="28" style="display:inline-block;" />
    </div>
    <div style="background:#0a0a1a;color:#e5e5e5;padding:40px 32px;border-radius:16px;border:1px solid #1a1a2e;">
      ${body}
    </div>
    <div style="padding:24px 32px;text-align:center;">
      <p style="margin:0;font-size:12px;color:#555;">
        <a href="${siteUrl}" style="color:#666;text-decoration:none;">calicchia.design</a>
        &nbsp;·&nbsp;
        <a href="${siteUrl}/privacy-policy" style="color:#666;text-decoration:none;">Privacy Policy</a>
      </p>
    </div>
  </div>
</body></html>`;
}

// Preview aggregated customer portal data for admin
portalAdmin.get('/preview/:customer_id', async (c) => {
  const customerId = c.req.param('customer_id');
  if (!/^[a-f0-9-]{36}$/i.test(customerId)) {
    return c.json({ error: 'customer_id non valido' }, 400);
  }

  const [customer] = await sql`
    SELECT id, email, contact_name, company_name, status, created_at
    FROM customers
    WHERE id = ${customerId}
    LIMIT 1
  ` as Array<Record<string, unknown>>;

  if (!customer) return c.json({ error: 'Cliente non trovato' }, 404);

  const projectRows = await sql`
    SELECT
      cp.id, cp.name, cp.status, cp.progress_percentage,
      cp.client_notes, cp.project_category, cp.visible_to_client,
      cp.created_at
    FROM client_projects cp
    WHERE cp.customer_id = ${customerId} AND cp.deleted_at IS NULL
    ORDER BY cp.created_at DESC
  ` as Array<Record<string, unknown>>;

  const scheduleRows = await sql`
    SELECT
      ps.id, ps.title, ps.schedule_type, ps.amount, ps.currency,
      ps.due_date, ps.status, ps.paid_amount, ps.paid_at,
      jsonb_build_object('id', cp.id, 'name', cp.name) AS project,
      jsonb_build_object('id', q.id, 'quote_number', NULL::text, 'title', q.title) AS quote,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', pl.id, 'provider', pl.provider,
            'checkout_url', pl.checkout_url, 'status', pl.status,
            'amount', pl.amount, 'currency', pl.currency
          )
        ) FILTER (WHERE pl.id IS NOT NULL AND pl.status = 'active'),
        '[]'
      ) AS payment_links
    FROM payment_schedules ps
    LEFT JOIN quotes q ON q.id = ps.quote_id
    LEFT JOIN client_projects cp ON cp.id = ps.project_id
    LEFT JOIN payment_links pl ON pl.payment_schedule_id = ps.id
    WHERE ps.status NOT IN ('cancelled')
      AND (
        ps.project_id IN (SELECT id FROM client_projects WHERE customer_id = ${customerId})
        OR ps.quote_id IN (SELECT id FROM quotes WHERE customer_id = ${customerId})
      )
    GROUP BY ps.id, cp.id, q.id
    ORDER BY ps.due_date ASC NULLS LAST
  ` as Array<Record<string, unknown>>;

  // Le stesse fatture del portale (fase 8): elettroniche emesse + storico.
  const [einvoiceRows, legacyInvoiceRows] = await Promise.all([
    customerEInvoices(customerId),
    customerLegacyInvoices(customerId),
  ]);
  const invoiceRows = [...einvoiceRows, ...legacyInvoiceRows]
    .sort((a, b) => String(b.issue_date ?? '').localeCompare(String(a.issue_date ?? ''))) as Array<Record<string, unknown>>;

  const numberOrNull = (value: unknown): number | null => (
    value === null || value === undefined ? null : Number(value)
  );

  const projects = projectRows.map((project) => ({
    ...project,
    progress_percentage: numberOrNull(project.progress_percentage),
  }));

  const schedules = scheduleRows.map((schedule) => ({
    ...schedule,
    amount: numberOrNull(schedule.amount),
    paid_amount: numberOrNull(schedule.paid_amount),
    payment_links: Array.isArray(schedule.payment_links)
      ? schedule.payment_links.map((link) => {
        const paymentLink = link as Record<string, unknown>;
        return {
          ...paymentLink,
          amount: numberOrNull(paymentLink.amount),
        };
      })
      : [],
  }));

  const invoices = invoiceRows.map((invoice) => ({
    ...invoice,
    subtotal: numberOrNull(invoice.subtotal),
    tax_amount: numberOrNull(invoice.tax_amount),
    total: numberOrNull(invoice.total),
  }));

  const summary = {
    projects_total: projects.length,
    projects_visible: projects.filter((p: Record<string, unknown>) => p.visible_to_client).length,
    schedules_total: schedules.length,
    schedules_paid: schedules.filter((s: Record<string, unknown>) => s.status === 'paid').length,
    invoices_total: invoices.length,
    invoices_total_amount: invoices.reduce((sum: number, i: Record<string, unknown>) => sum + Number(i.total || 0), 0),
  };

  return c.json({
    customer,
    projects,
    schedules,
    invoices,
    summary,
  });
});

// ── Create timeline event manually ───────────────────────
portalAdmin.post('/timeline-event', async (c) => {
  const { project_id, customer_id, type, title, description, action_required, action_type, action_target_id } = await c.req.json();

  if (!project_id || !customer_id || !type || !title) {
    fail('project_id, customer_id, type e title richiesti', 400);
  }

  // 'message' non c'è più (fase 7): i messaggi stanno nei commenti, canale client.
  const validTypes = [
    'status_change', 'deliverable_added', 'deliverable_approved', 'deliverable_rejected',
    'file_uploaded', 'file_requested', 'invoice_sent', 'invoice_paid', 'note',
  ];
  if (!validTypes.includes(type)) fail('Tipo evento non valido', 400);
  if (!/^[a-f0-9-]{36}$/i.test(String(project_id))) fail('project_id non valido', 400);

  const [project] = await sql`
    SELECT customer_id FROM client_projects WHERE id = ${project_id} AND deleted_at IS NULL
  ` as Array<{ customer_id: string }>;
  if (!project) fail('Progetto non trovato', 404);
  if (String(project.customer_id) !== String(customer_id)) fail('Il cliente non è quello del progetto', 422);

  const [event] = await sql`
    INSERT INTO timeline_events (project_id, customer_id, type, title, description, action_required, action_type, action_target_id, actor_type)
    VALUES (${project_id}, ${customer_id}, ${type}, ${title}, ${description || null}, ${action_required || false}, ${action_type || null}, ${action_target_id || null}, 'admin')
    RETURNING id, type, title, created_at
  ` as Array<Record<string, unknown>>;

  return c.json({ event }, 201);
});

// ── Request material from client ─────────────────────────
portalAdmin.post('/request-material/:projectId', async (c) => {
  const projectId = c.req.param('projectId');
  const { title, description } = await c.req.json();

  const [project] = await sql`
    SELECT cp.id, cp.customer_id, cp.name, cu.contact_name, cu.email, cu.company_name
    FROM client_projects cp
    JOIN customers cu ON cu.id = cp.customer_id
    WHERE cp.id = ${projectId} AND cp.deleted_at IS NULL
    LIMIT 1
  ` as Array<Record<string, unknown>>;

  if (!project) fail('Progetto non trovato', 404);

  const custId = String(project.customer_id);
  const reqTitle = title || 'Materiale richiesto';

  const [event] = await sql`
    INSERT INTO timeline_events (project_id, customer_id, type, title, description, action_required, action_type, actor_type)
    VALUES (${projectId}, ${custId}, 'file_requested', ${reqTitle}, ${description || null}, true, 'upload', 'admin')
    RETURNING id, type, title, created_at
  ` as Array<Record<string, unknown>>;

  // Send email notification (standard transport — SMTP)
  try {
    const { sendEmail } = await import('../lib/email');
    const { renderMaterialRequestEmail } = await import('../templates/material-request');
    if (project.email) {
      const portalUrl = process.env.PORTAL_URL || process.env.SITE_URL || 'https://calicchia.design';
      const { subject, html, text } = await renderMaterialRequestEmail({
        contactName: project.contact_name as string,
        projectName: project.name as string,
        title: title || 'Materiale richiesto',
        description: description ?? null,
        // Il progetto nel link preseleziona il form: senza, il file finiva
        // nell'archivio generale e non compariva nella scheda del progetto.
        uploadUrl: `${portalUrl}/clienti/upload?project=${encodeURIComponent(projectId)}`,
      });
      await sendEmail({ to: project.email as string, subject, html, text });
    }
  } catch (err) {
    // Non blocca la richiesta (l'evento in timeline c'è), ma deve emergere nei log.
    log.warn({ err, projectId }, 'material request email failed');
  }

  return c.json({ event }, 201);
});

// ── Publish a monthly report ─────────────────────────────
portalAdmin.post('/reports', async (c) => {
  const { customer_id, project_id, month, year, title, summary, data, pdf_url } = await c.req.json();

  if (!customer_id || !month || !year || !title) {
    fail('customer_id, month, year e title richiesti', 400);
  }

  const [report] = await sql`
    INSERT INTO portal_reports (customer_id, project_id, month, year, title, summary, data, pdf_url, published_at)
    VALUES (${customer_id}, ${project_id || null}, ${month}, ${year}, ${title}, ${summary || null}, ${jsonb(data || {})}, ${pdf_url || null}, NOW())
    ON CONFLICT (customer_id, year, month) DO UPDATE SET
      title = EXCLUDED.title,
      summary = EXCLUDED.summary,
      data = EXCLUDED.data,
      pdf_url = EXCLUDED.pdf_url,
      published_at = NOW()
    RETURNING id, title, published_at
  ` as Array<Record<string, unknown>>;

  // Create timeline event for each project of this customer (or generic)
  if (project_id) {
    await sql`
      INSERT INTO timeline_events (project_id, customer_id, type, title, description, actor_type)
      VALUES (${project_id}, ${customer_id}, 'note', ${'Report pubblicato: ' + title}, ${summary || null}, 'admin')
    `;
  }

  // Send email notification (standard transport — SMTP)
  try {
    const [customer] = await sql`SELECT email, contact_name FROM customers WHERE id = ${customer_id} LIMIT 1` as Array<{ email: string; contact_name: string }>;
    if (customer?.email) {
      const { sendEmail } = await import('../lib/email');
      const { renderReportPublishedEmail } = await import('../templates/report-published');
      const portalUrl = process.env.PORTAL_URL || process.env.SITE_URL || 'https://calicchia.design';
      const period = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' })
        .format(new Date(Number(year), Number(month) - 1, 1));
      const { subject, html, text } = await renderReportPublishedEmail({
        contactName: customer.contact_name,
        reportTitle: title,
        period,
        summary: summary ?? null,
        reportUrl: `${portalUrl}/clienti/report/${report.id}`,
      });
      await sendEmail({ to: customer.email, subject, html, text });
    }
  } catch { /* non-blocking */ }

  return c.json({ report }, 201);
});

// ── List timeline events for a project (admin view) ──────
portalAdmin.get('/timeline/:projectId', async (c) => {
  const projectId = c.req.param('projectId');
  const limit = Math.min(100, Number(c.req.query('limit') || '50'));

  const events = await sql`
    SELECT id, type, title, description, action_required, action_type,
           action_target_id, is_read, actor_type, created_at
    FROM timeline_events te
    WHERE te.project_id = ${projectId}
      AND EXISTS (SELECT 1 FROM client_projects cp WHERE cp.id = te.project_id AND cp.deleted_at IS NULL)
    ORDER BY created_at DESC
    LIMIT ${limit}
  ` as Array<Record<string, unknown>>;

  return c.json({ events });
});

// ── Portal messages thread (admin side) ──────────────────
// Mirrors portal/messages.ts on the client side: GET lists the 'client'
// channel of project_comments, POST inserts as the admin and emails the
// customer. Niente copia nella timeline (fase 7): il portale legge i messaggi
// dai commenti. Audit B-006: the round-trip was broken — admin received
// Telegram pings but had no UI to reply.
portalAdmin.get('/projects/:projectId/messages', async (c) => {
  const projectId = c.req.param('projectId');
  if (!/^[a-f0-9-]{36}$/i.test(projectId)) return c.json({ error: 'projectId non valido' }, 400);
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || '100')));

  // Audit B-013: mirror the portal-side fix so admin sees the same
  // discrimination between admin and collaborator authors.
  const messages = await sql`
    SELECT pc.id, pc.content, pc.sender_name, pc.channel, pc.attachments,
           pc.created_at, pc.updated_at, pc.customer_id,
           CASE
             WHEN pc.customer_id IS NOT NULL THEN 'client'
             WHEN EXISTS (
               SELECT 1 FROM collaborators
               WHERE name = pc.sender_name OR company = pc.sender_name
             ) THEN 'collaborator'
             ELSE 'admin'
           END AS sender_type
    FROM project_comments pc
    JOIN client_projects cp ON cp.id = pc.project_id AND cp.deleted_at IS NULL
    WHERE pc.project_id = ${projectId}
      AND pc.channel = 'client'
      AND pc.task_id IS NULL
    ORDER BY pc.created_at ASC
    LIMIT ${limit}
  ` as Array<Record<string, unknown>>;

  return c.json({ messages });
});

portalAdmin.post('/projects/:projectId/messages', async (c) => {
  const projectId = c.req.param('projectId');
  if (!/^[a-f0-9-]{36}$/i.test(projectId)) return c.json({ error: 'projectId non valido' }, 400);

  const { content, attachment_url, attachment_name, sender_name } = await c.req.json();
  if (!content || typeof content !== 'string' || !content.trim()) fail('Il messaggio non puo\' essere vuoto', 400);
  if (content.length > 5000) fail('Messaggio troppo lungo (max 5000 caratteri)', 400);
  if (attachment_url && !/^https?:\/\//.test(attachment_url)) fail('URL allegato non valido', 400);

  const [project] = await sql`
    SELECT cp.id, cp.name, cp.customer_id, cu.email AS customer_email, cu.contact_name
    FROM client_projects cp
    JOIN customers cu ON cu.id = cp.customer_id
    WHERE cp.id = ${projectId} AND cp.deleted_at IS NULL
    LIMIT 1
  ` as Array<{ id: string; name: string; customer_id: string; customer_email: string | null; contact_name: string | null }>;
  if (!project) fail('Progetto non trovato', 404);

  const adminName = (typeof sender_name === 'string' && sender_name.trim()) ? sender_name.trim().slice(0, 200) : 'Calicchia';
  const attachments = attachment_url
    ? jsonb([{ url: attachment_url, name: attachment_name || 'Allegato' }])
    : null;

  const [message] = await sql`
    INSERT INTO project_comments (project_id, customer_id, content, sender_name, channel, attachments)
    VALUES (${projectId}, NULL, ${content.trim()}, ${adminName}, 'client', ${attachments})
    RETURNING id, content, sender_name, channel, attachments, created_at
  ` as Array<Record<string, unknown>>;

  // Email customer (best-effort)
  if (project.customer_email) {
    try {
      const { sendEmail } = await import('../lib/email');
      const portalUrl = process.env.PORTAL_URL || process.env.SITE_URL || 'https://calicchia.design';
      const subject = `Nuovo messaggio su "${project.name}"`;
      const safeContent = esc(content.trim()).replace(/\n/g, '<br>');
      const html = portalEmailHtml(`
        <h2 style="margin:0 0 16px;color:#fff;font-size:20px;">Hai un nuovo messaggio</h2>
        <p style="margin:0 0 8px;color:#aaa;font-size:14px;">Progetto: <strong style="color:#fff;">${esc(project.name)}</strong></p>
        <p style="margin:0 0 24px;color:#aaa;font-size:14px;">Da: ${esc(adminName)}</p>
        <div style="background:#0f0f1f;border-left:3px solid #888;padding:16px 20px;margin:0 0 24px;color:#ddd;font-size:15px;line-height:1.55;">${safeContent}</div>
        <a href="${portalUrl}/clienti/progetti/${projectId}" style="display:inline-block;background:#fff;color:#000;padding:12px 24px;border-radius:4px;text-decoration:none;font-weight:500;">Apri nel portale</a>
      `);
      await sendEmail({
        to: project.customer_email,
        subject,
        html,
        text: `${adminName} ti ha scritto sul progetto "${project.name}":\n\n${content.trim()}\n\nApri nel portale: ${portalUrl}/clienti/progetti/${projectId}`,
      });
    } catch { /* non-blocking */ }
  }

  return c.json({ message }, 201);
});

// ── List reports for a customer (admin view) ─────────────
portalAdmin.get('/reports/:customerId', async (c) => {
  const customerId = c.req.param('customerId');

  const reports = await sql`
    SELECT id, title, month, year, summary, pdf_url, published_at, project_id
    FROM portal_reports
    WHERE customer_id = ${customerId}
    ORDER BY year DESC, month DESC
  ` as Array<Record<string, unknown>>;

  return c.json({ reports });
});

// ── Client uploads (files the customer sent via /clienti/upload) ──
// The portal writes client_uploads + the object on MEGA S4 (private bucket);
// these endpoints are the admin read side: list per customer / project,
// short-lived presigned download / preview, DOCX/XLSX bytes for the in-admin
// previewers, and delete (object + soft-delete row).
const UUID_RE = /^[a-f0-9-]{36}$/i;
const UPLOAD_LIST_LIMIT = 500;
// A download is authorized once, when it starts: 5 minutes is plenty. A tab
// opened inline keeps issuing Range requests against the same signed URL
// (video seek/buffering, large PDFs), each re-checked against the expiry —
// so preview links must outlive a realistic viewing session.
const UPLOAD_URL_EXPIRY_DOWNLOAD = 300; // 5 minutes
const UPLOAD_URL_EXPIRY_INLINE = 3600; // 1 hour
// Types the browser can render safely in a tab. Everything else is forced to
// download (archives, Office, PSD…). SVG is never accepted at upload.
const INLINE_UPLOAD_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp',
  'application/pdf',
  'video/mp4', 'video/quicktime',
]);
// Illustrator 9+ saved with "Create PDF Compatible File" (the default) is a
// valid PDF: served as application/pdf, the browser's PDF viewer renders it.
const ILLUSTRATOR_TYPE = 'application/illustrator';
// Rendered client-side (docx-preview / SheetJS) from bytes proxied by the API:
// the browser can't fetch the presigned URL cross-origin without bucket CORS.
const PROXY_PREVIEW_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
const PROXY_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;

type ClientUploadRow = { key: string; original_name: string; content_type: string; size: string | number; status: string };

async function loadCompletedUpload(id: string): Promise<ClientUploadRow> {
  if (!UUID_RE.test(id)) fail('id non valido', 400);

  const [upload] = await sql`
    SELECT key, original_name, content_type, size, status
    FROM client_uploads
    WHERE id = ${id}
    LIMIT 1
  ` as ClientUploadRow[];

  if (!upload || upload.status === 'deleted') fail('File non trovato', 404);
  if (upload.status !== 'completed') fail('Upload non completato: il file non è disponibile', 409);
  return upload;
}

portalAdmin.get('/uploads', async (c) => {
  const customerId = c.req.query('customer_id');
  const projectId = c.req.query('project_id');
  const includeAll = c.req.query('include') === 'all';

  if (!customerId && !projectId) fail('customer_id o project_id richiesto', 400);
  if (customerId && !UUID_RE.test(customerId)) fail('customer_id non valido', 400);
  if (projectId && !UUID_RE.test(projectId)) fail('project_id non valido', 400);

  const customerFilter = customerId ? sql`AND cu.customer_id = ${customerId}` : sql``;
  const projectFilter = projectId ? sql`AND cu.project_id = ${projectId}` : sql``;
  // Default view = files actually received. 'all' adds the in-flight /
  // aborted / magic-byte-rejected attempts, useful when a client says
  // "I uploaded it" and nothing shows up.
  const statusFilter = includeAll
    ? sql`AND cu.status != 'deleted'`
    : sql`AND cu.status = 'completed'`;

  const files = await sql`
    SELECT cu.id, cu.customer_id, cu.project_id, cu.original_name, cu.content_type,
           cu.size, cu.status, cu.uploaded_at,
           cp.name AS project_name
    FROM client_uploads cu
    LEFT JOIN client_projects cp ON cp.id = cu.project_id
    WHERE TRUE
      ${customerFilter}
      ${projectFilter}
      ${statusFilter}
    ORDER BY cu.uploaded_at DESC
    LIMIT ${UPLOAD_LIST_LIMIT}
  ` as Array<Record<string, unknown>>;

  return c.json({ files });
});

portalAdmin.get('/uploads/:id/url', async (c) => {
  const upload = await loadCompletedUpload(c.req.param('id'));
  const wantsInline = c.req.query('disposition') === 'inline';
  const { getPresignedDownloadUrl, getObjectHead } = await import('../lib/s4');

  // content_type is from the upload allowlist and magic-byte checked.
  let previewType = upload.content_type;
  if (wantsInline && upload.content_type === ILLUSTRATOR_TYPE) {
    // Old PostScript-based .ai (≤ v8) has no PDF stream: nothing to show.
    const head = await getObjectHead(upload.key, 5);
    if (head.toString('ascii') !== '%PDF-') {
      fail('File Illustrator senza contenuto compatibile PDF: scaricalo per aprirlo', 422);
    }
    previewType = 'application/pdf';
  }

  const inline = wantsInline && INLINE_UPLOAD_TYPES.has(previewType);
  const expiresIn = inline ? UPLOAD_URL_EXPIRY_INLINE : UPLOAD_URL_EXPIRY_DOWNLOAD;
  const url = await getPresignedDownloadUrl(upload.key, {
    filename: upload.original_name,
    inline,
    contentType: inline ? previewType : undefined,
    expiresIn,
  });

  return c.json({ url, inline, expiresIn });
});

// Raw bytes for the in-admin DOCX/XLSX previewers (same-origin, so no bucket CORS
// needed). Served as an opaque attachment: the global middleware adds nosniff
// + a deny-all CSP, so opening this URL directly can never render it.
portalAdmin.get('/uploads/:id/content', async (c) => {
  const upload = await loadCompletedUpload(c.req.param('id'));

  if (!PROXY_PREVIEW_TYPES.has(upload.content_type)) fail('Anteprima non disponibile per questo tipo di file', 422);
  if (Number(upload.size) > PROXY_PREVIEW_MAX_BYTES) {
    fail(`File troppo grande per l'anteprima (max ${PROXY_PREVIEW_MAX_BYTES / 1024 / 1024} MB): scaricalo`, 422);
  }

  const { getObjectBytes } = await import('../lib/s4');
  const bytes = await getObjectBytes(upload.key);

  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment',
      'Cache-Control': 'private, no-store',
    },
  });
});

// Associa un file del cliente a un progetto (o lo riporta all'archivio
// generale con project_id null). Il progetto deve essere dello stesso cliente.
// Alla prima associazione scrive l'evento "file caricato" nella timeline del
// progetto, come avrebbe fatto l'upload se il progetto fosse stato scelto.
portalAdmin.patch('/uploads/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail('id non valido', 400);
  const body = (await c.req.json().catch(() => ({}))) as { project_id?: unknown };
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'project_id') fail('Indica solo project_id (uuid o null)', 400);
  const projectId = body.project_id === null ? null : String(body.project_id);
  if (projectId !== null && !UUID_RE.test(projectId)) fail('project_id non valido', 400);

  const [upload] = await sql`
    SELECT id, customer_id, project_id, original_name, size, status
    FROM client_uploads
    WHERE id = ${id} AND status != 'deleted'
    LIMIT 1
  ` as Array<{ id: string; customer_id: string; project_id: string | null; original_name: string; size: string | number; status: string }>;
  if (!upload) fail('File non trovato', 404);

  if (projectId) {
    const [project] = await sql`
      SELECT id FROM client_projects
      WHERE id = ${projectId} AND customer_id = ${upload.customer_id} AND deleted_at IS NULL
      LIMIT 1
    ` as Array<{ id: string }>;
    if (!project) fail('Il progetto non appartiene allo stesso cliente del file', 422);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- TransactionSql di postgres.js non è chiamabile come template nei tipi (stesso schema delle altre rotte)
  const updated = await sql.begin(async (tx: any) => {
    const [row] = await tx`
      UPDATE client_uploads SET project_id = ${projectId} WHERE id = ${upload.id}
      RETURNING id, customer_id, project_id, original_name, content_type, size, status, uploaded_at
    `;
    if (projectId && projectId !== upload.project_id && upload.status === 'completed') {
      await tx`
        INSERT INTO timeline_events (project_id, customer_id, type, title, description, actor_type)
        VALUES (${projectId}, ${upload.customer_id}, 'file_uploaded', ${'File caricato: ' + upload.original_name},
                ${'Associato al progetto dall\'admin'}, 'client')
      `;
    }
    return row;
  });

  return c.json({ file: updated });
});

portalAdmin.delete('/uploads/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail('id non valido', 400);

  const [upload] = await sql`
    SELECT id, key, status, upload_id
    FROM client_uploads
    WHERE id = ${id} AND status != 'deleted'
    LIMIT 1
  ` as Array<{ id: string; key: string; status: string; upload_id: string | null }>;

  if (!upload) fail('File non trovato', 404);

  // Remove from storage first: if S4 fails the row stays visible so the
  // delete can be retried, instead of leaving an orphan object behind.
  const { deleteObject, abortMultipartUpload } = await import('../lib/s4');
  if (upload.status === 'uploading' && upload.upload_id) {
    // In-flight multipart: abort frees the parts. It may already be gone
    // (completed/expired) — then fall through to a plain delete.
    await abortMultipartUpload(upload.key, upload.upload_id).catch(() => undefined);
  }
  try {
    // DeleteObject is idempotent on S3-compatible stores (204 on missing key).
    await deleteObject(upload.key);
  } catch (err) {
    log.error({ err, uploadId: upload.id }, 'S4 delete failed for client upload');
    fail('Eliminazione dallo storage non riuscita, riprova', 503);
  }

  await sql`UPDATE client_uploads SET status = 'deleted' WHERE id = ${upload.id}`;

  return c.json({ ok: true });
});

// ── Translations CRUD (bilingual portal content) ─────────
// Maps entity table → (translation sidecar table, primary-key column,
// allowed field names). Keep in sync with migration 078.
const TRANSLATION_TABLES = {
  client_projects: {
    sidecar: 'client_projects_translations',
    pk: 'project_id',
    fields: new Set(['name', 'description', 'client_notes']),
  },
  timeline_events: {
    sidecar: 'timeline_events_translations',
    pk: 'event_id',
    fields: new Set(['title', 'description']),
  },
  project_phases: {
    sidecar: 'project_phases_translations',
    pk: 'phase_id',
    fields: new Set(['name']),
  },
  project_deliverables: {
    sidecar: 'project_deliverables_translations',
    pk: 'deliverable_id',
    fields: new Set(['title', 'description']),
  },
  portal_reports: {
    sidecar: 'portal_reports_translations',
    pk: 'report_id',
    fields: new Set(['title', 'summary']),
  },
  subscriptions: {
    sidecar: 'subscriptions_translations',
    pk: 'subscription_id',
    fields: new Set(['name', 'description']),
  },
} as const;

type TranslationEntity = keyof typeof TRANSLATION_TABLES;
const SUPPORTED_LOCALES = new Set(['it', 'en']);

// GET /api/portal-admin/translations/:entity/:id
// Returns: { it: {field: value, ...}, en: {field: value, ...} }
portalAdmin.get('/translations/:entity/:id', async (c) => {
  const entity = c.req.param('entity') as TranslationEntity;
  const id = c.req.param('id');
  const config = TRANSLATION_TABLES[entity];
  if (!config) fail('Entity non supportata', 400);

  const rows = (await sql`
    SELECT locale, field_name, field_value
    FROM ${sql(config.sidecar)}
    WHERE ${sql(config.pk)} = ${id}
  `) as Array<{ locale: string; field_name: string; field_value: string }>;

  const result: Record<string, Record<string, string>> = { it: {}, en: {} };
  for (const r of rows) {
    if (!result[r.locale]) result[r.locale] = {};
    result[r.locale][r.field_name] = r.field_value;
  }
  return c.json(result);
});

// PUT /api/portal-admin/translations/:entity/:id
// Body: { locale: 'it' | 'en', fields: { fieldName: value, ... } }
// Upserts the given fields. Empty/null values delete the row.
portalAdmin.put('/translations/:entity/:id', async (c) => {
  const entity = c.req.param('entity') as TranslationEntity;
  const id = c.req.param('id');
  const body = (await c.req.json()) as {
    locale?: string;
    fields?: Record<string, string | null>;
  };

  const config = TRANSLATION_TABLES[entity];
  if (!config) fail('Entity non supportata', 400);
  if (!body.locale || !SUPPORTED_LOCALES.has(body.locale)) fail('locale richiesto (it|en)', 400);
  if (!body.fields || typeof body.fields !== 'object') fail('fields object richiesto', 400);

  const locale = body.locale;
  const upserts: Array<{ field: string; value: string }> = [];
  const deletes: string[] = [];

  for (const [field, value] of Object.entries(body.fields)) {
    if (!config.fields.has(field)) continue; // silently drop unknown fields
    if (value === null || value === undefined || value === '') {
      deletes.push(field);
    } else {
      upserts.push({ field, value });
    }
  }

  // Run upserts and deletes in sequence (small N, no need for batch).
  for (const { field, value } of upserts) {
    await sql`
      INSERT INTO ${sql(config.sidecar)} (${sql(config.pk)}, locale, field_name, field_value, updated_at)
      VALUES (${id}, ${locale}, ${field}, ${value}, NOW())
      ON CONFLICT (${sql(config.pk)}, locale, field_name)
      DO UPDATE SET field_value = EXCLUDED.field_value, updated_at = NOW()
    `;
  }
  if (deletes.length > 0) {
    await sql`
      DELETE FROM ${sql(config.sidecar)}
      WHERE ${sql(config.pk)} = ${id}
        AND locale = ${locale}
        AND field_name = ANY(${deletes}::text[])
    `;
  }

  return c.json({ ok: true, upserted: upserts.length, deleted: deletes.length });
});
