import { Hono } from 'hono';
import { sql } from '../../db';
import { portalClientAuth, type PortalEnv } from './auth';
import { quoteDisplayTitle, quoteSignUrl } from '../../lib/quotes/format';
import { EXPIRED_SQL } from '../../lib/quotes/sign';

export const quotesRoutes = new Hono<PortalEnv>();

// quotes has NO quote_number column (that lives on the legacy `quotes`
// table): per convention the number sits at the end of the title —
// "Preventivo <cliente> — 2026-TFN-001". Split it out for display.
function splitTitleNumber(rawTitle: unknown): { title: string; quote_number: string | null } {
  const full = quoteDisplayTitle(rawTitle);
  const m = full.match(/^(.*?)\s+[—–-]\s+([A-Z0-9]+(?:-[A-Z0-9]+)+)$/i);
  if (m) return { title: m[1], quote_number: m[2] };
  return { title: full, quote_number: null };
}

// ── List quotes for this customer ─────────────────────────
// Drafts are admin-internal and never exposed; everything from 'sent' onwards
// is visible so the client can find and sign the preventivo from the portal.
// sign_url is the same tokenized OTP sign page linked in the email/WhatsApp
// send — one signing flow, reachable both from the message and from here.
quotesRoutes.get('/', portalClientAuth, async (c) => {
  const customerId = c.get('customer_id') as string;

  const rows = await sql`
    SELECT id, title,
           -- Validità passata ma cron non ancora girato: per il cliente è già scaduto.
           CASE WHEN status IN ('sent', 'viewed') AND ${EXPIRED_SQL('quotes')} THEN 'expired' ELSE status END AS status,
           total, currency, valid_until,
           sent_at, viewed_at, signed_at, signer_name, created_at, signature_token
    FROM quotes
    WHERE customer_id = ${customerId} AND status NOT IN ('draft', 'cancelled')
    ORDER BY created_at DESC
  ` as Array<Record<string, unknown>>;

  return c.json({
    quotes: rows.map((q) => ({
      id: q.id,
      ...splitTitleNumber(q.title),
      status: q.status,
      total: Number(q.total || 0),
      currency: (q.currency as string) || 'EUR',
      valid_until: q.valid_until,
      sent_at: q.sent_at,
      viewed_at: q.viewed_at,
      signed_at: q.signed_at,
      signer_name: q.signer_name,
      created_at: q.created_at,
      sign_url: quoteSignUrl(String(q.signature_token)),
    })),
  });
});
