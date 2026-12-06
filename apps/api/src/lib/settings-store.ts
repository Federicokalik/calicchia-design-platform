/**
 * Lettura di una impostazione da site_settings, validata con lo schema di
 * lib/settings-schema.ts.
 *
 * - `loadSetting`: valore salvato se valido, altrimenti il default. Un valore
 *   salvato che non passa lo schema non sparisce più in silenzio: finisce nel
 *   log con i campi che non vanno. Per le impostazioni dove il default
 *   sarebbe sbagliato (dati del fornitore) si usa `loadSettingStrict`.
 * - `loadSettingStrict`: come sopra, ma un valore salvato non valido è un
 *   errore (SettingValidationError) con i campi da correggere.
 */
import { sql } from '../db';
import { logger } from './logger';
import { getDefaultSettingValue, validateSettingValue, type SettingKey } from './settings-schema';

const log = logger.child({ scope: 'settings' });

export interface SettingIssue {
  path: string;
  message: string;
}

export class SettingValidationError extends Error {
  constructor(readonly key: SettingKey, readonly issues: SettingIssue[]) {
    super(`Impostazione ${key} non valida: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    this.name = 'SettingValidationError';
  }
}

// Pool o transazione (postgres-js): in una transazione si legge con la sua connessione.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

async function readRaw(key: SettingKey, db: Db): Promise<unknown> {
  const rows = (await db`
    SELECT value FROM site_settings WHERE key = ${key} LIMIT 1
  `) as Array<{ value: unknown }>;
  return rows[0]?.value;
}

function validate<K extends SettingKey>(key: K, raw: unknown) {
  if (raw === undefined || raw === null) return { ok: true as const, data: getDefaultSettingValue(key) };
  const parsed = validateSettingValue(key, raw);
  if (parsed.success) return { ok: true as const, data: parsed.data };
  const issues = parsed.error.issues.map((i) => ({ path: i.path.join('.') || 'valore', message: i.message }));
  return { ok: false as const, issues };
}

export async function loadSetting<K extends SettingKey>(key: K, db: Db = sql) {
  const result = validate(key, await readRaw(key, db));
  if (result.ok) return result.data;
  log.error({ key, issues: result.issues }, 'impostazione salvata non valida: uso i default');
  return getDefaultSettingValue(key);
}

export async function loadSettingStrict<K extends SettingKey>(key: K, db: Db = sql) {
  const result = validate(key, await readRaw(key, db));
  if (!result.ok) throw new SettingValidationError(key, result.issues);
  return result.data;
}
