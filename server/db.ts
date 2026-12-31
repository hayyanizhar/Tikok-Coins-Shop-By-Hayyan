import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const isServerless = Boolean(
  process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME,
);
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : isServerless
    ? path.join(os.tmpdir(), 'coins-studio-demo')
    : path.resolve(process.cwd(), 'data');

try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch {
  // Ignore if filesystem is completely read-only; fallback store stays in memory.
}

const DB_PATH = path.join(DATA_DIR, 'studio.db');
const FALLBACK_STORE_PATH = path.join(DATA_DIR, 'store.json');

export const DURATION_MS = {
  '1m': 60 * 1000,
  '10m': 10 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '1mo': 30 * 24 * 60 * 60 * 1000,
  '1y': 365 * 24 * 60 * 60 * 1000,
  permanent: null,
} as const;

export type KeyDuration = keyof typeof DURATION_MS;

export type KeyStatus = 'active' | 'expired' | 'disabled';

export interface AccessKeyRecord {
  id: number;
  keyValue: string;
  duration: KeyDuration;
  status: KeyStatus;
  createdAt: number;
  expiresAt: number | null;
}

const VALID_DURATIONS = new Set<string>(Object.keys(DURATION_MS));
const CUSTOM_KEY_REGEX = /^[A-Za-z0-9._-]{4,64}$/;
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const DEFAULT_PERMANENT_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours per sign-in (re-checks key status live)

interface SqliteStatementLike {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}

interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
}

let db: SqliteDatabaseLike | null = null;

try {
  const sqliteLoader =
    typeof require === 'function'
      ? require
      : typeof import.meta?.url === 'string' && import.meta.url
        ? createRequire(import.meta.url)
        : null;
  if (!sqliteLoader) {
    throw new Error('SQLite module loader unavailable');
  }
  const sqliteModule = sqliteLoader('node:sqlite') as {
    DatabaseSync: new (filename: string) => SqliteDatabaseLike;
  };
  const instance = new sqliteModule.DatabaseSync(DB_PATH);
  instance.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS admin_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      key_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_value TEXT NOT NULL UNIQUE,
      duration TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'disabled')),
      created_at INTEGER NOT NULL,
      expires_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS admin_sessions (
      token_hash TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      token_hash TEXT PRIMARY KEY,
      key_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (key_id) REFERENCES access_keys(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_access_keys_status ON access_keys(status);
    CREATE INDEX IF NOT EXISTS idx_access_keys_expires_at ON access_keys(expires_at);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_key_id ON user_sessions(key_id);
  `);
  db = instance;
} catch {
  // Pure-JS fallback for runtimes where node:sqlite is unavailable.
  db = null;
}

interface FallbackState {
  adminConfig: { key_hash: string; salt: string; updated_at: number } | null;
  nextKeyId: number;
  accessKeys: AccessKeyRecord[];
  adminSessions: Array<{ tokenHash: string; expiresAt: number }>;
  userSessions: Array<{ tokenHash: string; keyId: number; expiresAt: number }>;
}

const fallbackState: FallbackState = {
  adminConfig: null,
  nextKeyId: 1,
  accessKeys: [],
  adminSessions: [],
  userSessions: [],
};

if (!db) {
  try {
    if (fs.existsSync(FALLBACK_STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(FALLBACK_STORE_PATH, 'utf8')) as Partial<FallbackState>;
      if (parsed.adminConfig) fallbackState.adminConfig = parsed.adminConfig;
      if (typeof parsed.nextKeyId === 'number' && parsed.nextKeyId > 0) {
        fallbackState.nextKeyId = parsed.nextKeyId;
      }
      if (Array.isArray(parsed.accessKeys)) fallbackState.accessKeys = parsed.accessKeys;
      if (Array.isArray(parsed.adminSessions)) fallbackState.adminSessions = parsed.adminSessions;
      if (Array.isArray(parsed.userSessions)) fallbackState.userSessions = parsed.userSessions;
    }
  } catch {
    // Start with empty in-memory state if store file cannot be parsed.
  }
}

function persistFallback(): void {
  if (db) return;
  try {
    fs.writeFileSync(FALLBACK_STORE_PATH, JSON.stringify(fallbackState), 'utf8');
  } catch {
    // Ignore write failures in completely read-only environments.
  }
}

// Tracks explicitly logged-out stateless admin tokens on warm serverless instances.
const revokedStatelessAdminTokens = new Map<string, number>();

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function hashSecret(secret: string, saltHex: string): Buffer {
  return crypto.scryptSync(secret, Buffer.from(saltHex, 'hex'), 64);
}

function safeEqualStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function getStatelessAdminSecret(envKey: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(`coins-studio-admin-session-v1:${envKey}`)
    .digest();
}

function signStatelessAdminToken(envKey: string, expiresAt: number): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload = `${expiresAt}.${nonce}`;
  const sig = crypto
    .createHmac('sha256', getStatelessAdminSecret(envKey))
    .update(payload)
    .digest('hex');
  return `adm.${payload}.${sig}`;
}

function verifyStatelessAdminToken(token: string, envKey: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'adm') return false;
  const expiresAt = Number(parts[1]);
  const nonce = parts[2];
  const sig = parts[3];
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
  if (!nonce || !sig) return false;

  const tokenHash = hashToken(token);
  const revokedUntil = revokedStatelessAdminTokens.get(tokenHash);
  if (revokedUntil && revokedUntil > Date.now()) return false;

  const payload = `${parts[1]}.${nonce}`;
  const expected = crypto
    .createHmac('sha256', getStatelessAdminSecret(envKey))
    .update(payload)
    .digest('hex');
  return safeEqualStrings(sig, expected);
}

export function isValidDuration(value: unknown): value is KeyDuration {
  return typeof value === 'string' && VALID_DURATIONS.has(value);
}

export function isValidCustomKey(value: unknown): value is string {
  return typeof value === 'string' && CUSTOM_KEY_REGEX.test(value.trim());
}

export function getAdminAuthMode(): { configured: boolean; mode: 'env' | 'claimed' | 'unset' } {
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey) {
    return { configured: true, mode: 'env' };
  }
  if (db) {
    const row = db.prepare('SELECT id FROM admin_config WHERE id = 1').get() as
      | { id: number }
      | undefined;
    if (row) return { configured: true, mode: 'claimed' };
    return { configured: false, mode: 'unset' };
  }
  if (fallbackState.adminConfig) {
    return { configured: true, mode: 'claimed' };
  }
  return { configured: false, mode: 'unset' };
}

/**
 * Atomically claim the initial admin key when ADMIN_KEY env var is not configured.
 * Once claimed or when ADMIN_KEY env var is set, this refuses further claims.
 */
export function claimInitialAdminKey(plainKey: string): { ok: true } | { ok: false; error: string } {
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey) {
    return { ok: false, error: 'Admin key is already configured via server secret.' };
  }
  const trimmed = plainKey.trim();
  if (trimmed.length < 6 || trimmed.length > 128) {
    return { ok: false, error: 'Admin key must be between 6 and 128 characters.' };
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = hashSecret(trimmed, salt).toString('hex');
  const now = Date.now();

  if (db) {
    const result = db
      .prepare(
        'INSERT OR IGNORE INTO admin_config (id, key_hash, salt, updated_at) VALUES (1, ?, ?, ?)',
      )
      .run(derived, salt, now);

    if (Number(result.changes) === 0) {
      return { ok: false, error: 'Admin key has already been set up.' };
    }
    return { ok: true };
  }

  if (fallbackState.adminConfig) {
    return { ok: false, error: 'Admin key has already been set up.' };
  }
  fallbackState.adminConfig = { key_hash: derived, salt, updated_at: now };
  persistFallback();
  return { ok: true };
}

export function verifyAdminKey(plainKey: string): boolean {
  const candidate = plainKey.trim();
  if (!candidate) return false;

  // A configured process.env.ADMIN_KEY always takes precedence.
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey) {
    return (
      safeEqualStrings(candidate, envKey) ||
      safeEqualStrings(candidate.toUpperCase(), envKey.toUpperCase())
    );
  }

  const row = db
    ? (db.prepare('SELECT key_hash, salt FROM admin_config WHERE id = 1').get() as
        | { key_hash: string; salt: string }
        | undefined)
    : fallbackState.adminConfig ?? undefined;

  if (!row) return false;

  try {
    const stored = Buffer.from(row.key_hash, 'hex');
    const derivedExact = hashSecret(candidate, row.salt);
    const derivedUpper = hashSecret(candidate.toUpperCase(), row.salt);
    const exactOk =
      derivedExact.length === stored.length &&
      crypto.timingSafeEqual(derivedExact, stored);
    const upperOk =
      derivedUpper.length === stored.length &&
      crypto.timingSafeEqual(derivedUpper, stored);
    return exactOk || upperOk;
  } catch {
    return false;
  }
}

export function pruneExpiredRecords(now = Date.now()): void {
  for (const [tokenHash, expiresAt] of revokedStatelessAdminTokens) {
    if (expiresAt <= now) revokedStatelessAdminTokens.delete(tokenHash);
  }

  if (db) {
    db.prepare(
      `UPDATE access_keys
       SET status = 'expired'
       WHERE status = 'active'
         AND expires_at IS NOT NULL
         AND expires_at <= ?`,
    ).run(now);

    db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').run(now);
    db.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').run(now);
    return;
  }

  let changed = false;
  for (const k of fallbackState.accessKeys) {
    if (k.status === 'active' && k.expiresAt !== null && k.expiresAt <= now) {
      k.status = 'expired';
      changed = true;
    }
  }
  const prevAdminLen = fallbackState.adminSessions.length;
  fallbackState.adminSessions = fallbackState.adminSessions.filter((s) => s.expiresAt > now);
  if (fallbackState.adminSessions.length !== prevAdminLen) changed = true;

  const prevUserLen = fallbackState.userSessions.length;
  fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.expiresAt > now);
  if (fallbackState.userSessions.length !== prevUserLen) changed = true;

  if (changed) persistFallback();
}

export function createAdminSession(): { token: string; expiresAt: number } {
  const now = Date.now();
  pruneExpiredRecords(now);
  const expiresAt = now + ADMIN_SESSION_TTL_MS;

  // Use stateless HMAC-signed admin session tokens when ADMIN_KEY env var is set
  // so Admin login survives serverless cold starts and multiple instances.
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey) {
    return {
      token: signStatelessAdminToken(envKey, expiresAt),
      expiresAt,
    };
  }

  const token = crypto.randomBytes(32).toString('hex');
  if (db) {
    db.prepare(
      'INSERT INTO admin_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)',
    ).run(hashToken(token), now, expiresAt);
  } else {
    fallbackState.adminSessions.push({ tokenHash: hashToken(token), expiresAt });
    persistFallback();
  }
  return { token, expiresAt };
}

export function verifyAdminSession(token: string | null): boolean {
  if (!token) return false;
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey && token.startsWith('adm.')) {
    return verifyStatelessAdminToken(token, envKey);
  }

  const now = Date.now();
  if (db) {
    const row = db
      .prepare('SELECT expires_at FROM admin_sessions WHERE token_hash = ?')
      .get(hashToken(token)) as { expires_at: number } | undefined;
    if (!row) return false;
    if (row.expires_at <= now) {
      db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(hashToken(token));
      return false;
    }
    return true;
  }

  const hash = hashToken(token);
  const session = fallbackState.adminSessions.find((s) => s.tokenHash === hash);
  if (!session) return false;
  if (session.expiresAt <= now) {
    fallbackState.adminSessions = fallbackState.adminSessions.filter((s) => s.tokenHash !== hash);
    persistFallback();
    return false;
  }
  return true;
}

export function revokeAdminSession(token: string | null): void {
  if (!token) return;
  if (token.startsWith('adm.')) {
    if (revokedStatelessAdminTokens.size > 1000) {
      const oldest = revokedStatelessAdminTokens.keys().next().value;
      if (oldest !== undefined) revokedStatelessAdminTokens.delete(oldest);
    }
    revokedStatelessAdminTokens.set(hashToken(token), Date.now() + ADMIN_SESSION_TTL_MS);
    return;
  }
  if (db) {
    db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(hashToken(token));
    return;
  }
  const hash = hashToken(token);
  fallbackState.adminSessions = fallbackState.adminSessions.filter((s) => s.tokenHash !== hash);
  persistFallback();
}

function generateRandomKey(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
    if (i === 3 || i === 7) out += '-';
  }
  return `CSD-${out}`;
}

interface RawKeyRow {
  id: number;
  key_value: string;
  duration: string;
  status: string;
  created_at: number;
  expires_at: number | null;
}

function mapKeyRow(row: RawKeyRow): AccessKeyRecord {
  return {
    id: row.id,
    keyValue: row.key_value,
    duration: isValidDuration(row.duration) ? row.duration : '24h',
    status:
      row.status === 'disabled' || row.status === 'expired' ? row.status : 'active',
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

export function createAccessKey(
  duration: KeyDuration,
  customKey?: string,
): { ok: true; key: AccessKeyRecord } | { ok: false; status: number; error: string } {
  const now = Date.now();
  pruneExpiredRecords(now);

  const delta = DURATION_MS[duration];
  const expiresAt = delta === null ? null : now + delta;

  const trimmedCustom = typeof customKey === 'string' ? customKey.trim() : '';

  if (trimmedCustom) {
    if (!isValidCustomKey(trimmedCustom)) {
      return {
        ok: false,
        status: 400,
        error:
          'Custom key must be 4–64 characters and use only letters, numbers, dots, underscores, or hyphens.',
      };
    }

    if (db) {
      const existing = db
        .prepare('SELECT id FROM access_keys WHERE key_value = ?')
        .get(trimmedCustom) as { id: number } | undefined;

      if (existing) {
        return {
          ok: false,
          status: 409,
          error: 'That access key already exists. Choose another key.',
        };
      }

      const result = db
        .prepare(
          `INSERT INTO access_keys (key_value, duration, status, created_at, expires_at)
           VALUES (?, ?, 'active', ?, ?)`,
        )
        .run(trimmedCustom, duration, now, expiresAt);

      const row = db
        .prepare('SELECT * FROM access_keys WHERE id = ?')
        .get(Number(result.lastInsertRowid)) as unknown as RawKeyRow;

      return { ok: true, key: mapKeyRow(row) };
    }

    if (fallbackState.accessKeys.some((k) => k.keyValue === trimmedCustom)) {
      return {
        ok: false,
        status: 409,
        error: 'That access key already exists. Choose another key.',
      };
    }
    const created: AccessKeyRecord = {
      id: fallbackState.nextKeyId++,
      keyValue: trimmedCustom,
      duration,
      status: 'active',
      createdAt: now,
      expiresAt,
    };
    fallbackState.accessKeys.unshift(created);
    persistFallback();
    return { ok: true, key: created };
  }

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const generated = generateRandomKey();

    if (db) {
      const exists = db
        .prepare('SELECT id FROM access_keys WHERE key_value = ?')
        .get(generated) as { id: number } | undefined;
      if (exists) continue;

      const result = db
        .prepare(
          `INSERT INTO access_keys (key_value, duration, status, created_at, expires_at)
           VALUES (?, ?, 'active', ?, ?)`,
        )
        .run(generated, duration, now, expiresAt);

      const row = db
        .prepare('SELECT * FROM access_keys WHERE id = ?')
        .get(Number(result.lastInsertRowid)) as unknown as RawKeyRow;

      return { ok: true, key: mapKeyRow(row) };
    }

    if (fallbackState.accessKeys.some((k) => k.keyValue === generated)) continue;
    const created: AccessKeyRecord = {
      id: fallbackState.nextKeyId++,
      keyValue: generated,
      duration,
      status: 'active',
      createdAt: now,
      expiresAt,
    };
    fallbackState.accessKeys.unshift(created);
    persistFallback();
    return { ok: true, key: created };
  }

  return {
    ok: false,
    status: 500,
    error: 'Could not generate a unique key. Please try again.',
  };
}

export function listAccessKeys(): AccessKeyRecord[] {
  pruneExpiredRecords();
  if (db) {
    const rows = db
      .prepare('SELECT * FROM access_keys ORDER BY created_at DESC, id DESC')
      .all() as unknown as RawKeyRow[];
    return rows.map(mapKeyRow);
  }
  return [...fallbackState.accessKeys].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
}

export function toggleAccessKeyDisabled(
  id: number,
  disabled: boolean,
): { ok: true; key: AccessKeyRecord } | { ok: false; status: number; error: string } {
  const now = Date.now();
  pruneExpiredRecords(now);

  if (db) {
    const row = db
      .prepare('SELECT * FROM access_keys WHERE id = ?')
      .get(id) as unknown as RawKeyRow | undefined;

    if (!row) {
      return { ok: false, status: 404, error: 'Access key not found.' };
    }

    const nextStatus: KeyStatus = disabled
      ? 'disabled'
      : row.expires_at !== null && row.expires_at <= now
        ? 'expired'
        : 'active';

    db.prepare('UPDATE access_keys SET status = ? WHERE id = ?').run(nextStatus, id);

    if (nextStatus !== 'active') {
      db.prepare('DELETE FROM user_sessions WHERE key_id = ?').run(id);
    }

    const updated = db
      .prepare('SELECT * FROM access_keys WHERE id = ?')
      .get(id) as unknown as RawKeyRow;

    return { ok: true, key: mapKeyRow(updated) };
  }

  const record = fallbackState.accessKeys.find((k) => k.id === id);
  if (!record) return { ok: false, status: 404, error: 'Access key not found.' };
  record.status = disabled
    ? 'disabled'
    : record.expiresAt !== null && record.expiresAt <= now
      ? 'expired'
      : 'active';
  if (record.status !== 'active') {
    fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.keyId !== id);
  }
  persistFallback();
  return { ok: true, key: { ...record } };
}

export function extendAccessKey(
  id: number,
  duration: KeyDuration,
): { ok: true; key: AccessKeyRecord } | { ok: false; status: number; error: string } {
  const now = Date.now();
  pruneExpiredRecords(now);

  const delta = DURATION_MS[duration];

  if (db) {
    const row = db
      .prepare('SELECT * FROM access_keys WHERE id = ?')
      .get(id) as unknown as RawKeyRow | undefined;

    if (!row) {
      return { ok: false, status: 404, error: 'Access key not found.' };
    }

    let nextExpiresAt: number | null;
    if (delta === null) {
      nextExpiresAt = null;
    } else if (row.expires_at === null && row.status === 'active') {
      nextExpiresAt = null;
    } else {
      const base =
        row.expires_at !== null && row.expires_at > now ? row.expires_at : now;
      nextExpiresAt = base + delta;
    }

    const nextStatus: KeyStatus = row.status === 'disabled' ? 'disabled' : 'active';

    db.prepare(
      'UPDATE access_keys SET duration = ?, status = ?, expires_at = ? WHERE id = ?',
    ).run(
      nextExpiresAt === null ? 'permanent' : duration,
      nextStatus,
      nextExpiresAt,
      id,
    );

    if (nextStatus === 'active') {
      const nextSessionExpiry =
        nextExpiresAt === null
          ? now + DEFAULT_PERMANENT_SESSION_TTL_MS
          : nextExpiresAt;
      db.prepare('UPDATE user_sessions SET expires_at = ? WHERE key_id = ?').run(
        nextSessionExpiry,
        id,
      );
    }

    const updated = db
      .prepare('SELECT * FROM access_keys WHERE id = ?')
      .get(id) as unknown as RawKeyRow;

    return { ok: true, key: mapKeyRow(updated) };
  }

  const record = fallbackState.accessKeys.find((k) => k.id === id);
  if (!record) return { ok: false, status: 404, error: 'Access key not found.' };

  let nextExpiresAt: number | null;
  if (delta === null) {
    nextExpiresAt = null;
  } else if (record.expiresAt === null && record.status === 'active') {
    nextExpiresAt = null;
  } else {
    const base = record.expiresAt !== null && record.expiresAt > now ? record.expiresAt : now;
    nextExpiresAt = base + delta;
  }
  record.duration = nextExpiresAt === null ? 'permanent' : duration;
  record.status = record.status === 'disabled' ? 'disabled' : 'active';
  record.expiresAt = nextExpiresAt;

  if (record.status === 'active') {
    const nextSessionExpiry =
      nextExpiresAt === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : nextExpiresAt;
    for (const s of fallbackState.userSessions) {
      if (s.keyId === id) s.expiresAt = nextSessionExpiry;
    }
  }
  persistFallback();
  return { ok: true, key: { ...record } };
}

export function deleteAccessKey(id: number): boolean {
  if (db) {
    const result = db.prepare('DELETE FROM access_keys WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }
  const prevLen = fallbackState.accessKeys.length;
  fallbackState.accessKeys = fallbackState.accessKeys.filter((k) => k.id !== id);
  fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.keyId !== id);
  const deleted = fallbackState.accessKeys.length !== prevLen;
  if (deleted) persistFallback();
  return deleted;
}

export function verifyAccessKeyAndCreateSession(
  rawKey: string,
):
  | {
      ok: true;
      token: string;
      expiresAt: number | null;
      sessionExpiresAt: number;
    }
  | { ok: false } {
  const key = rawKey.trim();
  if (!key || key.length > 64) return { ok: false };

  const now = Date.now();
  pruneExpiredRecords(now);

  if (db) {
    const row = db
      .prepare('SELECT * FROM access_keys WHERE key_value = ?')
      .get(key) as unknown as RawKeyRow | undefined;

    if (!row) return { ok: false };
    if (row.status !== 'active') return { ok: false };
    if (row.expires_at !== null && row.expires_at <= now) {
      db.prepare("UPDATE access_keys SET status = 'expired' WHERE id = ?").run(row.id);
      db.prepare('DELETE FROM user_sessions WHERE key_id = ?').run(row.id);
      return { ok: false };
    }

    const token = crypto.randomBytes(32).toString('hex');
    const sessionExpiresAt =
      row.expires_at === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : row.expires_at;

    db.prepare(
      'INSERT INTO user_sessions (token_hash, key_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    ).run(hashToken(token), row.id, now, sessionExpiresAt);

    return {
      ok: true,
      token,
      expiresAt: row.expires_at,
      sessionExpiresAt,
    };
  }

  const record = fallbackState.accessKeys.find((k) => k.keyValue === key);
  if (!record || record.status !== 'active') return { ok: false };
  if (record.expiresAt !== null && record.expiresAt <= now) {
    record.status = 'expired';
    fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.keyId !== record.id);
    persistFallback();
    return { ok: false };
  }

  const token = crypto.randomBytes(32).toString('hex');
  const sessionExpiresAt =
    record.expiresAt === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : record.expiresAt;
  fallbackState.userSessions.push({
    tokenHash: hashToken(token),
    keyId: record.id,
    expiresAt: sessionExpiresAt,
  });
  persistFallback();

  return {
    ok: true,
    token,
    expiresAt: record.expiresAt,
    sessionExpiresAt,
  };
}

export function verifyUserSession(
  token: string | null,
):
  | { valid: true; expiresAt: number | null; serverNow: number }
  | { valid: false } {
  if (!token) return { valid: false };
  const now = Date.now();

  if (db) {
    const row = db
      .prepare(
        `SELECT s.token_hash, s.expires_at AS session_expires_at,
                k.id AS key_id, k.status AS key_status, k.expires_at AS key_expires_at
         FROM user_sessions s
         JOIN access_keys k ON k.id = s.key_id
         WHERE s.token_hash = ?`,
      )
      .get(hashToken(token)) as
      | {
          token_hash: string;
          session_expires_at: number;
          key_id: number;
          key_status: string;
          key_expires_at: number | null;
        }
      | undefined;

    if (!row) return { valid: false };

    if (row.key_status !== 'active') {
      db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(row.token_hash);
      return { valid: false };
    }

    if (row.key_expires_at !== null && row.key_expires_at <= now) {
      db.prepare("UPDATE access_keys SET status = 'expired' WHERE id = ?").run(row.key_id);
      db.prepare('DELETE FROM user_sessions WHERE key_id = ?').run(row.key_id);
      return { valid: false };
    }

    if (row.session_expires_at <= now) {
      db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(row.token_hash);
      return { valid: false };
    }

    return {
      valid: true,
      expiresAt: row.key_expires_at,
      serverNow: now,
    };
  }

  const hash = hashToken(token);
  const session = fallbackState.userSessions.find((s) => s.tokenHash === hash);
  if (!session) return { valid: false };
  const record = fallbackState.accessKeys.find((k) => k.id === session.keyId);
  if (!record || record.status !== 'active') {
    fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.tokenHash !== hash);
    persistFallback();
    return { valid: false };
  }
  if (record.expiresAt !== null && record.expiresAt <= now) {
    record.status = 'expired';
    fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.keyId !== record.id);
    persistFallback();
    return { valid: false };
  }
  if (session.expiresAt <= now) {
    fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.tokenHash !== hash);
    persistFallback();
    return { valid: false };
  }

  return {
    valid: true,
    expiresAt: record.expiresAt,
    serverNow: now,
  };
}

export function revokeUserSession(token: string | null): void {
  if (!token) return;
  if (db) {
    db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(hashToken(token));
    return;
  }
  const hash = hashToken(token);
  fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.tokenHash !== hash);
  persistFallback();
}
