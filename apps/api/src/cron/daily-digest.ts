import { sql } from '../db';
import { sendTelegramMessage, isTelegramConfigured } from '../lib/telegram';

export async function runDailyDigest() {
  if (!isTelegramConfigured()) return;

  const today = new Date().toISOString().split('T')[0];

  const [bookings, pendingBookings, dueTasks, newLeads, pendingQuotes, revenue, staleLeads] = await Promise.all([
    // Audit J-K-15: digest used to read cal_bookings (legacy read-only since
    // mig 069); the active booking flow inserts into calendar_bookings, so the
    // count was always 0 for new bookings. Switched to the live table.
    sql`SELECT COUNT(*)::int AS c FROM calendar_bookings WHERE DATE(start_time) = ${today} AND status != 'cancelled'`,
    // Richieste in attesa di approvazione (requires_approval, migr. 146)
    sql`SELECT COUNT(*)::int AS c FROM calendar_bookings WHERE status = 'pending' AND start_time >= NOW()`,
    sql`SELECT COUNT(*)::int AS c FROM project_tasks WHERE DATE(due_date) = ${today} AND status != 'done'`,
    sql`SELECT COUNT(*)::int AS c FROM leads WHERE DATE(created_at) = ${today}`,
    sql`SELECT COUNT(*)::int AS c FROM quotes_v2 WHERE status IN ('sent', 'viewed')`,
    // Da incassare: residuo dei crediti aperti nel registro (fase 3).
    sql`SELECT COALESCE(SUM(outstanding_cents), 0)::bigint / 100.0 AS t FROM receivable_balances WHERE status IN ('open', 'partial', 'overdue')`,
    sql`SELECT COUNT(*)::int AS c FROM leads WHERE status IN ('new','contacted','proposal','negotiation') AND updated_at < NOW() - INTERVAL '3 days'`,
  ]);

  const b = bookings[0]?.c || 0;
  const p = pendingBookings[0]?.c || 0;
  const t = dueTasks[0]?.c || 0;
  const l = newLeads[0]?.c || 0;
  const q = pendingQuotes[0]?.c || 0;
  const r = parseFloat(revenue[0]?.t || '0');
  const s = staleLeads[0]?.c || 0;

  const text = `📊 <b>${today}</b>

${b} appuntamenti | ${t} task scadenza | ${l} nuovi lead
${q} preventivi in attesa | €${r.toLocaleString('it-IT')} da incassare
${p > 0 ? `⏳ ${p} prenotazioni da approvare` : ''}
${s > 0 ? `⚠️ ${s} lead senza follow-up` : '✅ Lead ok'}`;

  await sendTelegramMessage(text, undefined, { parse_mode: 'HTML' });
}
