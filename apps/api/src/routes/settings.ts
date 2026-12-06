import { Hono } from 'hono';
import { sql, sqlv } from '../db';
import {
  SETTINGS_KEYS,
  getDefaultSettingValue,
  isSettingKey,
  type SettingKey,
  validateSettingValue,
} from '../lib/settings-schema';
import { adminMessage } from '../lib/admin-locale';
import { getWhatsAppStatus, isWhatsAppConfigured } from '../lib/whatsapp';
import { logger } from '../lib/logger';

const settingsLog = logger.child({ scope: 'settings' });

type ApiUser = {
  id: string;
  email: string;
  role: string;
};

function extractPayloadValue(payload: unknown): unknown {
  if (
    payload
    && typeof payload === 'object'
    && !Array.isArray(payload)
    && Object.prototype.hasOwnProperty.call(payload, 'value')
  ) {
    return (payload as { value: unknown }).value;
  }

  return payload;
}

function changedFields(oldValue: unknown, newValue: unknown): string[] | null {
  if (
    !oldValue
    || typeof oldValue !== 'object'
    || Array.isArray(oldValue)
    || !newValue
    || typeof newValue !== 'object'
    || Array.isArray(newValue)
  ) {
    return ['value'];
  }

  const oldRecord = oldValue as Record<string, unknown>;
  const newRecord = newValue as Record<string, unknown>;
  const keys = new Set([...Object.keys(oldRecord), ...Object.keys(newRecord)]);
  const changed = Array.from(keys).filter((key) => {
    return JSON.stringify(oldRecord[key]) !== JSON.stringify(newRecord[key]);
  });

  return changed.length > 0 ? changed : null;
}

async function writeSettingsAuditLog(args: {
  action: 'INSERT' | 'UPDATE';
  key: SettingKey;
  oldValue: unknown;
  newValue: unknown;
  user?: ApiUser;
  userAgent?: string;
}) {
  const { action, key, oldValue, newValue, user, userAgent } = args;
  const changed = changedFields(oldValue, newValue);

  await sql`
    INSERT INTO audit_logs (
      user_id,
      user_email,
      user_role,
      action,
      table_name,
      record_id,
      old_data,
      new_data,
      changed_fields,
      user_agent,
      metadata
    )
    VALUES (
      ${null},
      ${user?.email || null},
      ${user?.role || null},
      ${action},
      ${'site_settings'},
      ${key},
      ${oldValue as any},
      ${newValue as any},
      ${changed as any},
      ${userAgent || null},
      ${sqlv({ source: 'api/settings', key })}
    )
  `;
}

export const settings = new Hono();

settings.get('/', async (c) => {
  const rows = await sql`
    SELECT key, value, updated_at
    FROM site_settings
    WHERE key IN ${sql(SETTINGS_KEYS)}
    ORDER BY key ASC
  ` as Array<{ key: SettingKey; value: unknown; updated_at: string }>;

  const map = new Map(rows.map((row) => [row.key, row]));
  const settingsMap: Record<string, unknown> = {};

  for (const key of SETTINGS_KEYS) {
    settingsMap[key] = map.get(key)?.value ?? getDefaultSettingValue(key);
  }

  return c.json({ settings: settingsMap });
});

// Brain stats
settings.get('/brain-stats', async (c) => {
  const [facts] = await sql`SELECT COUNT(*)::int as count FROM brain_facts`;
  const [convos] = await sql`SELECT COUNT(*)::int as count FROM brain_conversations`;
  const [prefs] = await sql`SELECT COUNT(*)::int as count FROM brain_preferences WHERE active = true`;
  return c.json({ facts: facts?.count || 0, conversations: convos?.count || 0, preferences: prefs?.count || 0 });
});

// AI usage stats
settings.get('/ai-usage', async (c) => {
  const period = c.req.query('period') || '30d';
  const days = period === '7d' ? 7 : period === '24h' ? 1 : 30;

  const [totals] = await sql`
    SELECT COUNT(*)::int as calls, COALESCE(SUM(input_tokens),0)::int as input_tokens,
           COALESCE(SUM(output_tokens),0)::int as output_tokens, COALESCE(SUM(total_tokens),0)::int as total_tokens,
           COALESCE(SUM(cost_eur),0)::numeric as total_cost
    FROM ai_usage_logs WHERE created_at > NOW() - ${days + ' days'}::interval
  `;

  const byProvider = await sql`
    SELECT provider, COUNT(*)::int as calls, COALESCE(SUM(total_tokens),0)::int as tokens,
           COALESCE(SUM(cost_eur),0)::numeric as cost
    FROM ai_usage_logs WHERE created_at > NOW() - ${days + ' days'}::interval
    GROUP BY provider ORDER BY cost DESC
  `;

  const byDay = await sql`
    SELECT DATE(created_at) as date, COUNT(*)::int as calls, COALESCE(SUM(cost_eur),0)::numeric as cost
    FROM ai_usage_logs WHERE created_at > NOW() - ${days + ' days'}::interval
    GROUP BY DATE(created_at) ORDER BY date
  `;

  const recentCalls = await sql`
    SELECT provider, model, task_type, channel, input_tokens, output_tokens, cost_eur, duration_ms, success, error, created_at
    FROM ai_usage_logs ORDER BY created_at DESC LIMIT 20
  `;

  return c.json({
    totals: { ...totals, total_cost: parseFloat(totals?.total_cost || '0') },
    byProvider,
    byDay,
    recentCalls,
  });
});

// IMPORTANT: this must be BEFORE /:key to avoid being caught by the wildcard
settings.get('/integrations-check', async (c) => {
  // Testi per chi usa il gestionale; il nome delle variabili d'ambiente che
  // mancano va in `missing_env`, che l'admin mostra in un dettaglio tecnico
  // comprimibile (mai il valore, solo il nome).
  type Check = { connected: boolean; detail?: string; action?: string; missing_env?: string[] };
  const checks: Record<string, Check> = {};
  const missingEnv: string[] = [];
  const keyConfigured = 'Chiave configurata';
  const notConfigured = (vars: string[], note?: string): Check => {
    missingEnv.push(...vars);
    return { connected: false, action: `Non configurato sul server${note ? ` (${note})` : ''}`, missing_env: vars };
  };
  const env = (key: string) => Boolean(process.env[key]);
  const check = (name: string, vars: string[], detail: string, note?: string) => {
    checks[name] = vars.every(env) ? { connected: true, detail } : notConfigured(vars.filter((v) => !env(v)), note);
  };
  // google_calendar integration was dismissed in migration 073_drop_google_calendar.sql.
  // The audit (E-002 / E-Codex-011) flagged the stale `SELECT FROM google_oauth_tokens`
  // probe here as a phantom-table query. The legacy admin UI row is also removed.
  if (isWhatsAppConfigured()) {
    try {
      const status = await getWhatsAppStatus();
      checks['whatsapp'] = status.connected
        ? { connected: true, detail: status.phone ? `Connesso: ${status.phone}` : 'Connesso' }
        : { connected: false, action: 'Collega il numero WhatsApp da Impostazioni' };
    } catch {
      checks['whatsapp'] = { connected: false, action: 'Configurato, ma il servizio WhatsApp non risponde' };
    }
  } else {
    checks['whatsapp'] = notConfigured(['GOWA_URL']);
  }
  check('resend', ['RESEND_API_KEY'], keyConfigured);
  check('smtp', ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'], 'Server di posta configurato');
  const tgT = process.env.TELEGRAM_BOT_TOKEN, tgC = process.env.TELEGRAM_CHAT_ID;
  if (tgT && tgC) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${tgT}/getMe`);
      const d = await r.json();
      checks['telegram'] = d?.ok ? { connected: true, detail: `Bot: @${d.result.username}` } : { connected: false, action: 'Il bot non è valido: va rigenerato' };
    } catch {
      checks['telegram'] = { connected: false, action: 'Telegram non risponde' };
    }
  } else {
    check('telegram', ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'], '');
  }
  check('turnstile', ['TURNSTILE_SECRET_KEY'], keyConfigured);
  checks['infomaniak'] = env('INFOMANIAK_AI_TOKEN') && env('INFOMANIAK_AI_PRODUCT_ID')
    ? { connected: true, detail: `Prodotto ${process.env.INFOMANIAK_AI_PRODUCT_ID}` }
    : notConfigured(['INFOMANIAK_AI_TOKEN', 'INFOMANIAK_AI_PRODUCT_ID'].filter((v) => !env(v)));
  check('openai', ['OPENAI_API_KEY'], 'Chiave configurata (di riserva)', 'serve se Infomaniak non risponde');
  check('anthropic', ['ANTHROPIC_API_KEY'], keyConfigured, 'facoltativo');
  check('perplexity', ['PERPLEXITY_API_KEY'], keyConfigured);
  check('zimage', ['KIE_API_KEY'], keyConfigured);
  checks['dalle'] = env('OPENAI_API_KEY')
    ? { connected: true, detail: 'Usa la chiave di OpenAI' }
    : { connected: false, action: 'Richiede OpenAI, non configurato sul server', missing_env: ['OPENAI_API_KEY'] };
  check('unsplash', ['UNSPLASH_ACCESS_KEY'], keyConfigured);
  check('stripe', ['STRIPE_SECRET_KEY'], keyConfigured, 'facoltativo');
  check('paypal', ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET'], `PayPal ${process.env.PAYPAL_MODE === 'live' ? 'reale' : 'di prova'}`);
  check('revolut', ['REVOLUT_API_KEY'], `Revolut ${process.env.REVOLUT_MODE === 'live' ? 'reale' : 'di prova'}`);
  check('s4', ['S4_ENDPOINT', 'S4_BUCKET', 'S4_ACCESS_KEY_ID', 'S4_SECRET_ACCESS_KEY'], 'Archivio della Knowledge Base configurato');
  check('gemini', ['GOOGLE_AI_API_KEY'], keyConfigured, 'di riserva');
  check('bugsink', ['BUGSINK_DSN'], 'Configurato', 'facoltativo');
  if (missingEnv.length) settingsLog.debug({ env: missingEnv }, 'integrations-check: variabili d\'ambiente mancanti');
  return c.json(checks);
});

settings.get('/:key', async (c) => {
  const key = c.req.param('key');
  if (!isSettingKey(key)) {
    return c.json(
      { error: adminMessage(c, 'settingsKeyUnsupported'), supported_keys: SETTINGS_KEYS },
      400,
    );
  }

  const [row] = await sql`
    SELECT key, value, updated_at
    FROM site_settings
    WHERE key = ${key}
    LIMIT 1
  ` as Array<{ key: SettingKey; value: unknown; updated_at: string }>;

  if (!row) {
    return c.json({
      key,
      exists: false,
      value: getDefaultSettingValue(key),
      updated_at: null,
    });
  }

  return c.json({
    key: row.key,
    exists: true,
    value: row.value,
    updated_at: row.updated_at,
  });
});

settings.put('/:key', async (c) => {
  const key = c.req.param('key');
  if (!isSettingKey(key)) {
    return c.json(
      { error: adminMessage(c, 'settingsKeyUnsupported'), supported_keys: SETTINGS_KEYS },
      400,
    );
  }

  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    return c.json({ error: adminMessage(c, 'invalidJson') }, 400);
  }

  const value = extractPayloadValue(payload);
  const parsed = validateSettingValue(key, value);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.') || 'root',
      message: issue.message,
    }));
    return c.json({ error: adminMessage(c, 'validationFailed'), details }, 400);
  }

  const [existing] = await sql`
    SELECT value
    FROM site_settings
    WHERE key = ${key}
    LIMIT 1
  ` as Array<{ value: unknown }>;

  const [saved] = await sql`
    INSERT INTO site_settings (key, value)
    VALUES (${key}, ${sqlv(parsed.data as Record<string, unknown>)})
    ON CONFLICT (key)
    DO UPDATE SET
      value = EXCLUDED.value,
      updated_at = NOW()
    RETURNING key, value, updated_at
  ` as Array<{ key: SettingKey; value: unknown; updated_at: string }>;

  const user = (c as unknown as { var?: { user?: ApiUser } }).var?.user;
  await writeSettingsAuditLog({
    action: existing ? 'UPDATE' : 'INSERT',
    key,
    oldValue: existing?.value ?? null,
    newValue: saved.value,
    user,
    userAgent: c.req.header('user-agent'),
  });

  return c.json({
    key: saved.key,
    value: saved.value,
    updated_at: saved.updated_at,
  });
});
