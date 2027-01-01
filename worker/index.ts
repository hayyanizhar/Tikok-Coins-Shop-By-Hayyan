interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ meta?: { changes?: number; last_row_id?: number } }>;
}

interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  exec(query: string): Promise<unknown>;
}

interface Env {
  ASSETS: AssetsBinding;
  ADMIN_KEY?: string;
  DB?: D1DatabaseLike;
}

const DURATION_MS = {
  '1m': 60 * 1000,
  '10m': 10 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '1mo': 30 * 24 * 60 * 60 * 1000,
  '1y': 365 * 24 * 60 * 60 * 1000,
  permanent: null,
} as const;

type KeyDuration = keyof typeof DURATION_MS;
type KeyStatus = 'active' | 'expired' | 'disabled';

interface AccessKeyRecord {
  id: number;
  keyValue: string;
  duration: KeyDuration;
  status: KeyStatus;
  createdAt: number;
  expiresAt: number | null;
}

interface TikTokProfile {
  username: string;
  displayName: string;
  followerCount: number;
  verified: boolean;
  avatarUrl: string;
}

const VALID_DURATIONS = new Set<string>(Object.keys(DURATION_MS));
const CUSTOM_KEY_REGEX = /^[A-Za-z0-9._-]{4,64}$/;
const USERNAME_REGEX = /^[a-zA-Z0-9._]{1,32}$/;
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_PERMANENT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const PROFILE_CACHE_TTL_MS = 10 * 60 * 1000;
const NOT_FOUND_CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const MAX_INLINE_AVATAR_BYTES = 64 * 1024;

const ALLOWED_AVATAR_SUFFIXES = [
  '.tiktokcdn.com',
  '.tiktokcdn-us.com',
  '.tiktokcdn-eu.com',
  '.byteimg.com',
  '.muscdn.com',
  '.ttwstatic.com',
  '.tiktokv.com',
];

const SAFE_INLINE_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
]);

const NOT_FOUND_STATUS_CODES = new Set([10202, 10221, 10222, 10223, 10231]);

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
];

const encoder = new TextEncoder();

// Isolate-local caches & fallback state (used when optional D1 `DB` binding is not attached).
let nextKeyId = 1;
let memoryKeys: AccessKeyRecord[] = [];
let memoryUserSessions: Array<{ tokenHash: string; keyId: number; expiresAt: number }> = [];
const revokedAdminTokens = new Map<string, number>();
const profileCache = new Map<string, { value: TikTokProfile; expiresAt: number }>();
const notFoundCache = new Map<string, number>();
const avatarSourceCache = new Map<string, { value: string; expiresAt: number }>();
const failedAttempts = new Map<string, { count: number; resetAt: number }>();
let d1Initialized = false;

const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 20;

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

async function safeEqualStrings(a: string, b: string): Promise<boolean> {
  const hashA = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(a)));
  const hashB = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(b)));
  let diff = 0;
  for (let i = 0; i < hashA.length; i += 1) {
    diff |= hashA[i] ^ hashB[i];
  }
  return diff === 0;
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

function getClientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'unknown';
}

function checkRateLimit(bucketKey: string): boolean {
  const now = Date.now();
  const entry = failedAttempts.get(bucketKey);
  if (!entry || entry.resetAt <= now) return true;
  return entry.count < RATE_LIMIT_MAX_ATTEMPTS;
}

function recordFailedAttempt(bucketKey: string): void {
  const now = Date.now();
  if (failedAttempts.size > 1000 && !failedAttempts.has(bucketKey)) {
    const oldest = failedAttempts.keys().next().value;
    if (oldest !== undefined) failedAttempts.delete(oldest);
  }
  const entry = failedAttempts.get(bucketKey);
  if (!entry || entry.resetAt <= now) {
    failedAttempts.set(bucketKey, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearFailedAttempts(bucketKey: string): void {
  failedAttempts.delete(bucketKey);
}

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const text = await request.text();
    if (!text || text.length > 16_384) return {};
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isValidDuration(value: unknown): value is KeyDuration {
  return typeof value === 'string' && VALID_DURATIONS.has(value);
}

function isValidCustomKey(value: unknown): value is string {
  return typeof value === 'string' && CUSTOM_KEY_REGEX.test(value.trim());
}

function generateRandomKey(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < 12; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
    if (i === 3 || i === 7) out += '-';
  }
  return `CSD-${out}`;
}

async function verifyAdminKey(candidate: string, env: Env): Promise<boolean> {
  const envKey = env.ADMIN_KEY?.trim();
  const trimmed = candidate.trim();
  if (!envKey || !trimmed) return false;
  return (
    (await safeEqualStrings(trimmed, envKey)) ||
    (await safeEqualStrings(trimmed.toUpperCase(), envKey.toUpperCase()))
  );
}

async function createAdminSession(env: Env): Promise<{ token: string; expiresAt: number }> {
  const envKey = env.ADMIN_KEY?.trim() ?? '';
  const expiresAt = Date.now() + ADMIN_SESSION_TTL_MS;
  const nonce = randomHex(16);
  const payload = `${expiresAt}.${nonce}`;
  const sig = await hmacSha256Hex(`coins-studio-admin-session-v1:${envKey}`, payload);
  return { token: `adm.${payload}.${sig}`, expiresAt };
}

async function verifyAdminSession(token: string | null, env: Env): Promise<boolean> {
  const envKey = env.ADMIN_KEY?.trim();
  if (!token || !envKey) return false;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'adm') return false;
  const expiresAt = Number(parts[1]);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
  const tokenHash = await sha256Hex(token);
  const revokedUntil = revokedAdminTokens.get(tokenHash);
  if (revokedUntil && revokedUntil > Date.now()) return false;
  const expected = await hmacSha256Hex(
    `coins-studio-admin-session-v1:${envKey}`,
    `${parts[1]}.${parts[2]}`,
  );
  return safeEqualStrings(parts[3], expected);
}

async function ensureD1(db: D1DatabaseLike): Promise<void> {
  if (d1Initialized) return;
  await db.exec(`
    CREATE TABLE IF NOT EXISTS access_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_value TEXT NOT NULL UNIQUE,
      duration TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS user_sessions (
      token_hash TEXT PRIMARY KEY,
      key_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `);
  d1Initialized = true;
}

function mapD1KeyRow(row: Record<string, unknown>): AccessKeyRecord {
  const duration = String(row.duration ?? '24h');
  const status = String(row.status ?? 'active');
  return {
    id: Number(row.id),
    keyValue: String(row.key_value),
    duration: isValidDuration(duration) ? duration : '24h',
    status: status === 'disabled' || status === 'expired' ? status : 'active',
    createdAt: Number(row.created_at),
    expiresAt: row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at),
  };
}

async function pruneRecords(env: Env, now = Date.now()): Promise<void> {
  for (const [k, exp] of revokedAdminTokens) {
    if (exp <= now) revokedAdminTokens.delete(k);
  }
  if (env.DB) {
    await ensureD1(env.DB);
    await env.DB.prepare(
      "UPDATE access_keys SET status = 'expired' WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?",
    )
      .bind(now)
      .run();
    await env.DB.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').bind(now).run();
    return;
  }
  for (const k of memoryKeys) {
    if (k.status === 'active' && k.expiresAt !== null && k.expiresAt <= now) {
      k.status = 'expired';
    }
  }
  memoryUserSessions = memoryUserSessions.filter((s) => s.expiresAt > now);
}

async function listKeys(env: Env): Promise<AccessKeyRecord[]> {
  await pruneRecords(env);
  if (env.DB) {
    const res = await env.DB.prepare(
      'SELECT id, key_value, duration, status, created_at, expires_at FROM access_keys ORDER BY created_at DESC, id DESC',
    ).all();
    return (res.results ?? []).map(mapD1KeyRow);
  }
  return [...memoryKeys].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
}

async function createKey(
  env: Env,
  duration: KeyDuration,
  customKey?: string,
): Promise<{ ok: true; key: AccessKeyRecord } | { ok: false; status: number; error: string }> {
  const now = Date.now();
  await pruneRecords(env, now);
  const delta = DURATION_MS[duration];
  const expiresAt = delta === null ? null : now + delta;
  const trimmed = typeof customKey === 'string' ? customKey.trim() : '';

  if (trimmed) {
    if (!isValidCustomKey(trimmed)) {
      return {
        ok: false,
        status: 400,
        error: 'Custom key must be 4–64 characters and use only letters, numbers, dots, underscores, or hyphens.',
      };
    }
    if (env.DB) {
      const existing = await env.DB.prepare('SELECT id FROM access_keys WHERE key_value = ?').bind(trimmed).first();
      if (existing) return { ok: false, status: 409, error: 'That access key already exists. Choose another key.' };
      const inserted = await env.DB.prepare(
        "INSERT INTO access_keys (key_value, duration, status, created_at, expires_at) VALUES (?, ?, 'active', ?, ?)",
      )
        .bind(trimmed, duration, now, expiresAt)
        .run();
      const row = await env.DB.prepare('SELECT * FROM access_keys WHERE id = ?')
        .bind(Number(inserted.meta?.last_row_id))
        .first();
      return { ok: true, key: mapD1KeyRow(row!) };
    }
    if (memoryKeys.some((k) => k.keyValue === trimmed)) {
      return { ok: false, status: 409, error: 'That access key already exists. Choose another key.' };
    }
    const created: AccessKeyRecord = {
      id: nextKeyId++,
      keyValue: trimmed,
      duration,
      status: 'active',
      createdAt: now,
      expiresAt,
    };
    memoryKeys.unshift(created);
    return { ok: true, key: created };
  }

  for (let i = 0; i < 8; i += 1) {
    const generated = generateRandomKey();
    if (env.DB) {
      const existing = await env.DB.prepare('SELECT id FROM access_keys WHERE key_value = ?').bind(generated).first();
      if (existing) continue;
      const inserted = await env.DB.prepare(
        "INSERT INTO access_keys (key_value, duration, status, created_at, expires_at) VALUES (?, ?, 'active', ?, ?)",
      )
        .bind(generated, duration, now, expiresAt)
        .run();
      const row = await env.DB.prepare('SELECT * FROM access_keys WHERE id = ?')
        .bind(Number(inserted.meta?.last_row_id))
        .first();
      return { ok: true, key: mapD1KeyRow(row!) };
    }
    if (memoryKeys.some((k) => k.keyValue === generated)) continue;
    const created: AccessKeyRecord = {
      id: nextKeyId++,
      keyValue: generated,
      duration,
      status: 'active',
      createdAt: now,
      expiresAt,
    };
    memoryKeys.unshift(created);
    return { ok: true, key: created };
  }

  return { ok: false, status: 500, error: 'Could not generate a unique key. Please try again.' };
}

async function toggleKeyDisabled(
  env: Env,
  id: number,
  disabled: boolean,
): Promise<{ ok: true; key: AccessKeyRecord } | { ok: false; status: number; error: string }> {
  const now = Date.now();
  await pruneRecords(env, now);

  if (env.DB) {
    const row = await env.DB.prepare('SELECT * FROM access_keys WHERE id = ?').bind(id).first();
    if (!row) return { ok: false, status: 404, error: 'Access key not found.' };
    const existing = mapD1KeyRow(row);
    const nextStatus: KeyStatus = disabled
      ? 'disabled'
      : existing.expiresAt !== null && existing.expiresAt <= now
        ? 'expired'
        : 'active';
    await env.DB.prepare('UPDATE access_keys SET status = ? WHERE id = ?').bind(nextStatus, id).run();
    if (nextStatus !== 'active') {
      await env.DB.prepare('DELETE FROM user_sessions WHERE key_id = ?').bind(id).run();
    }
    return { ok: true, key: { ...existing, status: nextStatus } };
  }

  const record = memoryKeys.find((k) => k.id === id);
  if (!record) return { ok: false, status: 404, error: 'Access key not found.' };
  record.status = disabled
    ? 'disabled'
    : record.expiresAt !== null && record.expiresAt <= now
      ? 'expired'
      : 'active';
  if (record.status !== 'active') {
    memoryUserSessions = memoryUserSessions.filter((s) => s.keyId !== id);
  }
  return { ok: true, key: { ...record } };
}

async function extendKey(
  env: Env,
  id: number,
  duration: KeyDuration,
): Promise<{ ok: true; key: AccessKeyRecord } | { ok: false; status: number; error: string }> {
  const now = Date.now();
  await pruneRecords(env, now);
  const delta = DURATION_MS[duration];

  if (env.DB) {
    const row = await env.DB.prepare('SELECT * FROM access_keys WHERE id = ?').bind(id).first();
    if (!row) return { ok: false, status: 404, error: 'Access key not found.' };
    const existing = mapD1KeyRow(row);
    const nextExpiresAt =
      delta === null || (existing.expiresAt === null && existing.status === 'active')
        ? null
        : (existing.expiresAt !== null && existing.expiresAt > now ? existing.expiresAt : now) + delta;
    const nextStatus: KeyStatus = existing.status === 'disabled' ? 'disabled' : 'active';
    const nextDuration: KeyDuration = nextExpiresAt === null ? 'permanent' : duration;
    await env.DB.prepare('UPDATE access_keys SET duration = ?, status = ?, expires_at = ? WHERE id = ?')
      .bind(nextDuration, nextStatus, nextExpiresAt, id)
      .run();
    if (nextStatus === 'active') {
      const nextSessionExp = nextExpiresAt === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : nextExpiresAt;
      await env.DB.prepare('UPDATE user_sessions SET expires_at = ? WHERE key_id = ?')
        .bind(nextSessionExp, id)
        .run();
    }
    return {
      ok: true,
      key: { ...existing, duration: nextDuration, status: nextStatus, expiresAt: nextExpiresAt },
    };
  }

  const record = memoryKeys.find((k) => k.id === id);
  if (!record) return { ok: false, status: 404, error: 'Access key not found.' };
  record.expiresAt =
    delta === null || (record.expiresAt === null && record.status === 'active')
      ? null
      : (record.expiresAt !== null && record.expiresAt > now ? record.expiresAt : now) + delta;
  record.duration = record.expiresAt === null ? 'permanent' : duration;
  record.status = record.status === 'disabled' ? 'disabled' : 'active';
  if (record.status === 'active') {
    const nextSessionExp = record.expiresAt === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : record.expiresAt;
    for (const s of memoryUserSessions) {
      if (s.keyId === id) s.expiresAt = nextSessionExp;
    }
  }
  return { ok: true, key: { ...record } };
}

async function deleteKey(env: Env, id: number): Promise<boolean> {
  if (env.DB) {
    await ensureD1(env.DB);
    await env.DB.prepare('DELETE FROM user_sessions WHERE key_id = ?').bind(id).run();
    const res = await env.DB.prepare('DELETE FROM access_keys WHERE id = ?').bind(id).run();
    return Number(res.meta?.changes ?? 0) > 0;
  }
  const prevLen = memoryKeys.length;
  memoryKeys = memoryKeys.filter((k) => k.id !== id);
  memoryUserSessions = memoryUserSessions.filter((s) => s.keyId !== id);
  return memoryKeys.length !== prevLen;
}

async function verifyAccessKey(
  env: Env,
  rawKey: string,
): Promise<{ ok: true; token: string; expiresAt: number | null; sessionExpiresAt: number } | { ok: false }> {
  const key = rawKey.trim();
  if (!key || key.length > 64) return { ok: false };
  const now = Date.now();
  await pruneRecords(env, now);

  if (env.DB) {
    const row = await env.DB.prepare('SELECT * FROM access_keys WHERE key_value = ?').bind(key).first();
    if (!row) return { ok: false };
    const record = mapD1KeyRow(row);
    if (record.status !== 'active') return { ok: false };
    if (record.expiresAt !== null && record.expiresAt <= now) {
      await env.DB.prepare("UPDATE access_keys SET status = 'expired' WHERE id = ?").bind(record.id).run();
      await env.DB.prepare('DELETE FROM user_sessions WHERE key_id = ?').bind(record.id).run();
      return { ok: false };
    }
    const token = randomHex(32);
    const sessionExpiresAt = record.expiresAt === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : record.expiresAt;
    await env.DB.prepare('INSERT INTO user_sessions (token_hash, key_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256Hex(token), record.id, now, sessionExpiresAt)
      .run();
    return { ok: true, token, expiresAt: record.expiresAt, sessionExpiresAt };
  }

  const record = memoryKeys.find((k) => k.keyValue === key);
  if (!record || record.status !== 'active') return { ok: false };
  if (record.expiresAt !== null && record.expiresAt <= now) {
    record.status = 'expired';
    memoryUserSessions = memoryUserSessions.filter((s) => s.keyId !== record.id);
    return { ok: false };
  }
  const token = randomHex(32);
  const sessionExpiresAt = record.expiresAt === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : record.expiresAt;
  memoryUserSessions.push({ tokenHash: await sha256Hex(token), keyId: record.id, expiresAt: sessionExpiresAt });
  return { ok: true, token, expiresAt: record.expiresAt, sessionExpiresAt };
}

async function verifyUserSession(
  env: Env,
  token: string | null,
): Promise<{ valid: true; expiresAt: number | null; serverNow: number } | { valid: false }> {
  if (!token) return { valid: false };
  const now = Date.now();
  const tokenHash = await sha256Hex(token);

  if (env.DB) {
    await ensureD1(env.DB);
    const row = await env.DB.prepare(
      `SELECT s.token_hash, s.expires_at AS session_expires_at,
              k.id AS key_id, k.status AS key_status, k.expires_at AS key_expires_at
       FROM user_sessions s
       JOIN access_keys k ON k.id = s.key_id
       WHERE s.token_hash = ?`,
    )
      .bind(tokenHash)
      .first();
    if (!row) return { valid: false };
    const status = String(row.key_status);
    const keyId = Number(row.key_id);
    const keyExpiresAt = row.key_expires_at === null || row.key_expires_at === undefined ? null : Number(row.key_expires_at);
    const sessionExpiresAt = Number(row.session_expires_at);
    if (status !== 'active' || sessionExpiresAt <= now) {
      await env.DB.prepare('DELETE FROM user_sessions WHERE token_hash = ?').bind(tokenHash).run();
      return { valid: false };
    }
    if (keyExpiresAt !== null && keyExpiresAt <= now) {
      await env.DB.prepare("UPDATE access_keys SET status = 'expired' WHERE id = ?").bind(keyId).run();
      await env.DB.prepare('DELETE FROM user_sessions WHERE key_id = ?').bind(keyId).run();
      return { valid: false };
    }
    return { valid: true, expiresAt: keyExpiresAt, serverNow: now };
  }

  const session = memoryUserSessions.find((s) => s.tokenHash === tokenHash);
  if (!session) return { valid: false };
  const record = memoryKeys.find((k) => k.id === session.keyId);
  if (!record || record.status !== 'active' || session.expiresAt <= now) {
    memoryUserSessions = memoryUserSessions.filter((s) => s.tokenHash !== tokenHash);
    return { valid: false };
  }
  if (record.expiresAt !== null && record.expiresAt <= now) {
    record.status = 'expired';
    memoryUserSessions = memoryUserSessions.filter((s) => s.keyId !== record.id);
    return { valid: false };
  }
  return { valid: true, expiresAt: record.expiresAt, serverNow: now };
}

function normalizeUsername(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^@+/, '');
  return USERNAME_REGEX.test(cleaned) ? cleaned : null;
}

function isAllowedAvatarUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_AVATAR_SUFFIXES.some((s) => host.endsWith(s)) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function extractScriptJsonById(html: string, scriptId: string): Record<string, unknown> | null {
  const idIdx = html.indexOf(`id="${scriptId}"`);
  if (idIdx === -1) return null;
  const openEnd = html.indexOf('>', idIdx);
  if (openEnd === -1) return null;
  const closeIdx = html.indexOf('</script>', openEnd + 1);
  if (closeIdx === -1) return null;
  try {
    return JSON.parse(html.slice(openEnd + 1, closeIdx)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function pickFastAvatarUrl(user: Record<string, unknown>): string | null {
  return (
    isAllowedAvatarUrl(user.avatarThumb) ??
    isAllowedAvatarUrl(user.avatarMedium) ??
    isAllowedAvatarUrl(user.avatarLarger)
  );
}

function parseFollowerCount(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : 0;
}

type FetchResult =
  | { status: 'ok'; profile: TikTokProfile; rawAvatarUrl: string | null }
  | { status: 'not_found' }
  | { status: 'unavailable'; message: string };

function extractFromUniversalData(html: string): FetchResult | null {
  const data = extractScriptJsonById(html, '__UNIVERSAL_DATA_FOR_REHYDRATION__');
  if (!data) return null;
  const detail = (data.__DEFAULT_SCOPE__ as Record<string, unknown> | undefined)?.[
    'webapp.user-detail'
  ] as Record<string, unknown> | undefined;
  if (!detail) return null;

  const statusCode = Number(detail.statusCode);
  const userInfo = detail.userInfo as Record<string, unknown> | undefined;
  const user = userInfo?.user as Record<string, unknown> | undefined;
  const stats = (userInfo?.stats ?? userInfo?.statsV2) as Record<string, unknown> | undefined;

  if (user && typeof user.uniqueId === 'string' && user.uniqueId.length > 0) {
    const username = user.uniqueId;
    const rawAvatarUrl = pickFastAvatarUrl(user);
    return {
      status: 'ok',
      rawAvatarUrl,
      profile: {
        username,
        displayName:
          typeof user.nickname === 'string' && user.nickname.trim() ? user.nickname.trim() : username,
        followerCount: parseFollowerCount(stats?.followerCount),
        verified: Boolean(user.verified),
        avatarUrl: rawAvatarUrl ? `/api/tiktok-avatar?username=${encodeURIComponent(username.toLowerCase())}` : '',
      },
    };
  }
  if (Number.isFinite(statusCode) && statusCode !== 0) {
    return NOT_FOUND_STATUS_CODES.has(statusCode)
      ? { status: 'not_found' }
      : {
          status: 'unavailable',
          message: 'TikTok profile service is temporarily unavailable. Please try again shortly.',
        };
  }
  return null;
}

function extractFromSigiState(html: string, requestedUsername: string): FetchResult | null {
  const data = extractScriptJsonById(html, 'SIGI_STATE');
  if (!data) return null;
  const userModule = data.UserModule as Record<string, unknown> | undefined;
  const users = userModule?.users as Record<string, Record<string, unknown>> | undefined;
  const statsMap = userModule?.stats as Record<string, Record<string, unknown>> | undefined;
  if (!users) return null;

  const lowerReq = requestedUsername.toLowerCase();
  const entryKey = Object.keys(users).find((k) => k.toLowerCase() === lowerReq) ?? Object.keys(users)[0];
  const user = entryKey ? users[entryKey] : undefined;
  if (!user || typeof user.uniqueId !== 'string' || !user.uniqueId) return { status: 'not_found' };

  const username = user.uniqueId;
  const stats = statsMap?.[entryKey] ?? statsMap?.[username];
  const rawAvatarUrl = pickFastAvatarUrl(user);
  return {
    status: 'ok',
    rawAvatarUrl,
    profile: {
      username,
      displayName:
        typeof user.nickname === 'string' && user.nickname.trim() ? user.nickname.trim() : username,
      followerCount: parseFollowerCount(stats?.followerCount),
      verified: Boolean(user.verified),
      avatarUrl: rawAvatarUrl ? `/api/tiktok-avatar?username=${encodeURIComponent(username.toLowerCase())}` : '',
    },
  };
}

async function fetchAvatarBytes(
  rawAvatarUrl: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const safeUrl = isAllowedAvatarUrl(rawAvatarUrl);
  if (!safeUrl) return null;
  try {
    let currentUrl = safeUrl;
    let imgResponse: Response | null = null;
    for (let hop = 0; hop < 3; hop += 1) {
      const resHop = await fetch(currentUrl, {
        headers: {
          'User-Agent': USER_AGENTS[0],
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          Referer: 'https://www.tiktok.com/',
        },
        redirect: 'manual',
      });
      if (resHop.status >= 300 && resHop.status < 400) {
        const location = resHop.headers.get('location');
        const nextUrl = location ? isAllowedAvatarUrl(new URL(location, currentUrl).toString()) : null;
        if (!nextUrl) return null;
        currentUrl = nextUrl;
        continue;
      }
      imgResponse = resHop;
      break;
    }
    if (!imgResponse || !imgResponse.ok) return null;
    const contentType = (imgResponse.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!SAFE_INLINE_IMAGE_TYPES.has(contentType)) return null;
    const buf = new Uint8Array(await imgResponse.arrayBuffer());
    if (buf.byteLength > MAX_AVATAR_BYTES) return null;
    return { bytes: buf, contentType };
  } catch {
    return null;
  }
}

async function fetchTikTokProfile(username: string): Promise<FetchResult> {
  const key = username.toLowerCase();
  const cached = profileCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      status: 'ok',
      profile: cached.value,
      rawAvatarUrl: avatarSourceCache.get(key)?.value ?? null,
    };
  }
  const nfExp = notFoundCache.get(key);
  if (nfExp && nfExp > Date.now()) return { status: 'not_found' };

  const targetUrl = `https://www.tiktok.com/@${encodeURIComponent(username)}`;
  let parsed: FetchResult | null = null;

  for (let i = 0; i < USER_AGENTS.length; i += 1) {
    let response: Response;
    try {
      response = await fetch(targetUrl, {
        headers: {
          'User-Agent': USER_AGENTS[i],
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Cache-Control': 'no-cache',
        },
        redirect: 'follow',
      });
    } catch {
      return {
        status: 'unavailable',
        message: 'Unable to reach TikTok profile service right now. Please try again shortly.',
      };
    }
    if (response.status === 404) {
      notFoundCache.set(key, Date.now() + NOT_FOUND_CACHE_TTL_MS);
      return { status: 'not_found' };
    }
    if (!response.ok) continue;
    const html = await response.text();
    if (html.length < 15_000 && html.includes('SlardarWAF')) continue;
    parsed = extractFromUniversalData(html) ?? extractFromSigiState(html, username);
    if (parsed) break;
  }

  if (!parsed) {
    return {
      status: 'unavailable',
      message: 'TikTok profile service is temporarily unavailable. Please try again shortly.',
    };
  }
  if (parsed.status === 'not_found') {
    notFoundCache.set(key, Date.now() + NOT_FOUND_CACHE_TTL_MS);
    return parsed;
  }

  if (parsed.status === 'ok') {
    const resolvedKey = parsed.profile.username.toLowerCase();
    if (parsed.rawAvatarUrl) {
      avatarSourceCache.set(key, { value: parsed.rawAvatarUrl, expiresAt: Date.now() + 30 * 60 * 1000 });
      avatarSourceCache.set(resolvedKey, { value: parsed.rawAvatarUrl, expiresAt: Date.now() + 30 * 60 * 1000 });
      const avatar = await fetchAvatarBytes(parsed.rawAvatarUrl);
      if (avatar && avatar.bytes.byteLength <= MAX_INLINE_AVATAR_BYTES) {
        const mime = avatar.contentType === 'image/jpg' ? 'image/jpeg' : avatar.contentType;
        parsed.profile.avatarUrl = `data:${mime};base64,${bytesToBase64(avatar.bytes)}`;
      }
    }
    profileCache.set(key, { value: parsed.profile, expiresAt: Date.now() + PROFILE_CACHE_TTL_MS });
    profileCache.set(resolvedKey, { value: parsed.profile, expiresAt: Date.now() + PROFILE_CACHE_TTL_MS });
  }
  return parsed;
}

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const { pathname } = url;
  const method = request.method.toUpperCase();
  const ip = getClientIp(request);

  // USER ACCESS KEY ROUTES
  if (pathname === '/api/access/verify' && method === 'POST') {
    const bucket = `access:${ip}`;
    if (!checkRateLimit(bucket)) {
      return jsonResponse({ error: 'Too many attempts. Please try again later.' }, 429);
    }
    const body = await readJsonBody(request);
    const result = await verifyAccessKey(env, typeof body.key === 'string' ? body.key : '');
    if (!result.ok) {
      recordFailedAttempt(bucket);
      return jsonResponse({ error: 'Invalid or expired key' }, 401);
    }
    clearFailedAttempts(bucket);
    return jsonResponse({
      token: result.token,
      expiresAt: result.expiresAt,
      sessionExpiresAt: result.sessionExpiresAt,
      serverNow: Date.now(),
    });
  }

  if (pathname === '/api/access/session' && method === 'GET') {
    const result = await verifyUserSession(env, extractBearerToken(request));
    if (!result.valid) {
      return jsonResponse({ valid: false, error: 'Invalid or expired key' }, 401);
    }
    return jsonResponse({ valid: true, expiresAt: result.expiresAt, serverNow: result.serverNow });
  }

  if (pathname === '/api/access/logout' && method === 'POST') {
    const token = extractBearerToken(request);
    if (token) {
      const tokenHash = await sha256Hex(token);
      if (env.DB) {
        await ensureD1(env.DB);
        await env.DB.prepare('DELETE FROM user_sessions WHERE token_hash = ?').bind(tokenHash).run();
      } else {
        memoryUserSessions = memoryUserSessions.filter((s) => s.tokenHash !== tokenHash);
      }
    }
    return jsonResponse({ ok: true });
  }

  // ADMIN ROUTES
  if (pathname === '/api/admin/status' && method === 'GET') {
    const configured = Boolean(env.ADMIN_KEY?.trim());
    return jsonResponse({ configured, mode: configured ? 'env' : 'unset' });
  }

  if (pathname === '/api/admin/setup' && method === 'POST') {
    return jsonResponse(
      { error: 'Please add the ADMIN_KEY secret in Cloudflare Worker Settings -> Variables and Secrets.' },
      400,
    );
  }

  if (pathname === '/api/admin/login' && method === 'POST') {
    const bucket = `admin_login:${ip}`;
    if (!checkRateLimit(bucket)) {
      return jsonResponse({ error: 'Too many attempts. Please try again later.' }, 429);
    }
    if (!env.ADMIN_KEY?.trim()) {
      return jsonResponse({ error: 'ADMIN_KEY secret is not configured in Cloudflare yet.' }, 409);
    }
    const body = await readJsonBody(request);
    const ok = await verifyAdminKey(typeof body.adminKey === 'string' ? body.adminKey : '', env);
    if (!ok) {
      recordFailedAttempt(bucket);
      return jsonResponse({ error: 'Wrong admin key.' }, 401);
    }
    clearFailedAttempts(bucket);
    const session = await createAdminSession(env);
    return jsonResponse({ token: session.token, expiresAt: session.expiresAt, mode: 'env' });
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    const token = extractBearerToken(request);
    if (token) {
      revokedAdminTokens.set(await sha256Hex(token), Date.now() + ADMIN_SESSION_TTL_MS);
    }
    return jsonResponse({ ok: true });
  }

  if (pathname === '/api/admin/keys') {
    if (!(await verifyAdminSession(extractBearerToken(request), env))) {
      return jsonResponse({ error: 'Admin authentication required.' }, 401);
    }
    if (method === 'GET') {
      return jsonResponse({ keys: await listKeys(env), serverNow: Date.now() });
    }
    if (method === 'POST') {
      const body = await readJsonBody(request);
      if (!isValidDuration(body.duration)) {
        return jsonResponse({ error: 'Please select a valid key duration.' }, 400);
      }
      const res = await createKey(env, body.duration, typeof body.customKey === 'string' ? body.customKey : undefined);
      if (!res.ok) return jsonResponse({ error: res.error }, res.status);
      return jsonResponse({ key: res.key, serverNow: Date.now() }, 201);
    }
  }

  const keyIdMatch = pathname.match(/^\/api\/admin\/keys\/(\d+)$/);
  if (keyIdMatch) {
    if (!(await verifyAdminSession(extractBearerToken(request), env))) {
      return jsonResponse({ error: 'Admin authentication required.' }, 401);
    }
    const id = Number(keyIdMatch[1]);
    if (!Number.isInteger(id) || id <= 0) {
      return jsonResponse({ error: 'Invalid key ID.' }, 400);
    }
    if (method === 'PATCH') {
      const body = await readJsonBody(request);
      if (body.action === 'disable' || body.action === 'enable') {
        const res = await toggleKeyDisabled(env, id, body.action === 'disable');
        if (!res.ok) return jsonResponse({ error: res.error }, res.status);
        return jsonResponse({ key: res.key, serverNow: Date.now() });
      }
      if (body.action === 'extend') {
        if (!isValidDuration(body.duration)) {
          return jsonResponse({ error: 'Please select a valid duration.' }, 400);
        }
        const res = await extendKey(env, id, body.duration);
        if (!res.ok) return jsonResponse({ error: res.error }, res.status);
        return jsonResponse({ key: res.key, serverNow: Date.now() });
      }
      return jsonResponse({ error: 'Invalid action.' }, 400);
    }
    if (method === 'DELETE') {
      const deleted = await deleteKey(env, id);
      if (!deleted) return jsonResponse({ error: 'Access key not found.' }, 404);
      return jsonResponse({ ok: true, id });
    }
  }

  // PROTECTED TIKTOK PROFILE LOOKUP ROUTES
  if (pathname === '/api/tiktok-profile' && method === 'GET') {
    const token = extractBearerToken(request);
    const authed =
      (await verifyUserSession(env, token)).valid || (await verifyAdminSession(token, env));
    if (!authed) return jsonResponse({ error: 'Invalid or expired key' }, 401);

    const username = normalizeUsername(url.searchParams.get('username'));
    if (!username) return jsonResponse({ error: 'Please enter a valid TikTok username.' }, 400);

    const result = await fetchTikTokProfile(username);
    if (result.status === 'not_found') return jsonResponse({ error: 'TikTok user not found.' }, 404);
    if (result.status === 'unavailable') return jsonResponse({ error: result.message }, 503);
    return jsonResponse(result.profile, 200, { 'Cache-Control': 'private, max-age=300' });
  }

  if (pathname === '/api/tiktok-avatar' && method === 'GET') {
    const token = extractBearerToken(request);
    const authed =
      (await verifyUserSession(env, token)).valid || (await verifyAdminSession(token, env));
    if (!authed) return jsonResponse({ error: 'Invalid or expired key' }, 401);

    const username = normalizeUsername(url.searchParams.get('username'));
    if (!username) return jsonResponse({ error: 'Invalid username.' }, 400);
    const key = username.toLowerCase();
    let avatarUrl = avatarSourceCache.get(key)?.value ?? null;
    if (!avatarUrl) {
      const lookup = await fetchTikTokProfile(username);
      if (lookup.status !== 'ok' || !lookup.rawAvatarUrl) return new Response(null, { status: 404 });
      avatarUrl = lookup.rawAvatarUrl;
    }
    const avatar = await fetchAvatarBytes(avatarUrl);
    if (!avatar) return new Response(null, { status: 502 });
    const bodyBytes = new Uint8Array(avatar.bytes.byteLength);
    bodyBytes.set(avatar.bytes);
    return new Response(bodyBytes.buffer, {
      status: 200,
      headers: {
        'Content-Type': avatar.contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=1800',
      },
    });
  }

  return jsonResponse({ error: 'Not found.' }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return handleApi(request, env, url);
    }
    return env.ASSETS.fetch(request);
  },
};
