var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});

// server/netlify.ts
import express2 from "express";
import serverless from "serverless-http";

// server/app.ts
import dotenv from "dotenv";
import express from "express";

// server/db.ts
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
var isServerless = Boolean(
  process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME
);
var DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : isServerless ? path.join(os.tmpdir(), "coins-studio-demo") : path.resolve(process.cwd(), "data");
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch {
}
var DB_PATH = path.join(DATA_DIR, "studio.db");
var FALLBACK_STORE_PATH = path.join(DATA_DIR, "store.json");
var DURATION_MS = {
  "1m": 60 * 1e3,
  "10m": 10 * 60 * 1e3,
  "1h": 60 * 60 * 1e3,
  "24h": 24 * 60 * 60 * 1e3,
  "1mo": 30 * 24 * 60 * 60 * 1e3,
  "1y": 365 * 24 * 60 * 60 * 1e3,
  permanent: null
};
var VALID_DURATIONS = new Set(Object.keys(DURATION_MS));
var CUSTOM_KEY_REGEX = /^[A-Za-z0-9._-]{4,64}$/;
var ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1e3;
var DEFAULT_PERMANENT_SESSION_TTL_MS = 24 * 60 * 60 * 1e3;
var db = null;
try {
  const sqliteLoader = typeof __require === "function" ? __require : typeof import.meta?.url === "string" && import.meta.url ? createRequire(import.meta.url) : null;
  if (!sqliteLoader) {
    throw new Error("SQLite module loader unavailable");
  }
  const sqliteModule = sqliteLoader("node:sqlite");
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
  db = null;
}
var fallbackState = {
  adminConfig: null,
  nextKeyId: 1,
  accessKeys: [],
  adminSessions: [],
  userSessions: []
};
if (!db) {
  try {
    if (fs.existsSync(FALLBACK_STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(FALLBACK_STORE_PATH, "utf8"));
      if (parsed.adminConfig) fallbackState.adminConfig = parsed.adminConfig;
      if (typeof parsed.nextKeyId === "number" && parsed.nextKeyId > 0) {
        fallbackState.nextKeyId = parsed.nextKeyId;
      }
      if (Array.isArray(parsed.accessKeys)) fallbackState.accessKeys = parsed.accessKeys;
      if (Array.isArray(parsed.adminSessions)) fallbackState.adminSessions = parsed.adminSessions;
      if (Array.isArray(parsed.userSessions)) fallbackState.userSessions = parsed.userSessions;
    }
  } catch {
  }
}
function persistFallback() {
  if (db) return;
  try {
    fs.writeFileSync(FALLBACK_STORE_PATH, JSON.stringify(fallbackState), "utf8");
  } catch {
  }
}
var revokedStatelessAdminTokens = /* @__PURE__ */ new Map();
function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
function hashSecret(secret, saltHex) {
  return crypto.scryptSync(secret, Buffer.from(saltHex, "hex"), 64);
}
function safeEqualStrings(a, b) {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}
function getStatelessAdminSecret(envKey) {
  return crypto.createHash("sha256").update(`coins-studio-admin-session-v1:${envKey}`).digest();
}
function signStatelessAdminToken(envKey, expiresAt) {
  const nonce = crypto.randomBytes(16).toString("hex");
  const payload = `${expiresAt}.${nonce}`;
  const sig = crypto.createHmac("sha256", getStatelessAdminSecret(envKey)).update(payload).digest("hex");
  return `adm.${payload}.${sig}`;
}
function verifyStatelessAdminToken(token, envKey) {
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "adm") return false;
  const expiresAt = Number(parts[1]);
  const nonce = parts[2];
  const sig = parts[3];
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
  if (!nonce || !sig) return false;
  const tokenHash = hashToken(token);
  const revokedUntil = revokedStatelessAdminTokens.get(tokenHash);
  if (revokedUntil && revokedUntil > Date.now()) return false;
  const payload = `${parts[1]}.${nonce}`;
  const expected = crypto.createHmac("sha256", getStatelessAdminSecret(envKey)).update(payload).digest("hex");
  return safeEqualStrings(sig, expected);
}
function isValidDuration(value) {
  return typeof value === "string" && VALID_DURATIONS.has(value);
}
function isValidCustomKey(value) {
  return typeof value === "string" && CUSTOM_KEY_REGEX.test(value.trim());
}
function getAdminAuthMode() {
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey) {
    return { configured: true, mode: "env" };
  }
  if (db) {
    const row = db.prepare("SELECT id FROM admin_config WHERE id = 1").get();
    if (row) return { configured: true, mode: "claimed" };
    return { configured: false, mode: "unset" };
  }
  if (fallbackState.adminConfig) {
    return { configured: true, mode: "claimed" };
  }
  return { configured: false, mode: "unset" };
}
function claimInitialAdminKey(plainKey) {
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey) {
    return { ok: false, error: "Admin key is already configured via server secret." };
  }
  const trimmed = plainKey.trim();
  if (trimmed.length < 6 || trimmed.length > 128) {
    return { ok: false, error: "Admin key must be between 6 and 128 characters." };
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = hashSecret(trimmed, salt).toString("hex");
  const now = Date.now();
  if (db) {
    const result = db.prepare(
      "INSERT OR IGNORE INTO admin_config (id, key_hash, salt, updated_at) VALUES (1, ?, ?, ?)"
    ).run(derived, salt, now);
    if (Number(result.changes) === 0) {
      return { ok: false, error: "Admin key has already been set up." };
    }
    return { ok: true };
  }
  if (fallbackState.adminConfig) {
    return { ok: false, error: "Admin key has already been set up." };
  }
  fallbackState.adminConfig = { key_hash: derived, salt, updated_at: now };
  persistFallback();
  return { ok: true };
}
function verifyAdminKey(plainKey) {
  const candidate = plainKey.trim();
  if (!candidate) return false;
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey) {
    return safeEqualStrings(candidate, envKey) || safeEqualStrings(candidate.toUpperCase(), envKey.toUpperCase());
  }
  const row = db ? db.prepare("SELECT key_hash, salt FROM admin_config WHERE id = 1").get() : fallbackState.adminConfig ?? void 0;
  if (!row) return false;
  try {
    const stored = Buffer.from(row.key_hash, "hex");
    const derivedExact = hashSecret(candidate, row.salt);
    const derivedUpper = hashSecret(candidate.toUpperCase(), row.salt);
    const exactOk = derivedExact.length === stored.length && crypto.timingSafeEqual(derivedExact, stored);
    const upperOk = derivedUpper.length === stored.length && crypto.timingSafeEqual(derivedUpper, stored);
    return exactOk || upperOk;
  } catch {
    return false;
  }
}
function pruneExpiredRecords(now = Date.now()) {
  for (const [tokenHash, expiresAt] of revokedStatelessAdminTokens) {
    if (expiresAt <= now) revokedStatelessAdminTokens.delete(tokenHash);
  }
  if (db) {
    db.prepare(
      `UPDATE access_keys
       SET status = 'expired'
       WHERE status = 'active'
         AND expires_at IS NOT NULL
         AND expires_at <= ?`
    ).run(now);
    db.prepare("DELETE FROM admin_sessions WHERE expires_at <= ?").run(now);
    db.prepare("DELETE FROM user_sessions WHERE expires_at <= ?").run(now);
    return;
  }
  let changed = false;
  for (const k of fallbackState.accessKeys) {
    if (k.status === "active" && k.expiresAt !== null && k.expiresAt <= now) {
      k.status = "expired";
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
function createAdminSession() {
  const now = Date.now();
  pruneExpiredRecords(now);
  const expiresAt = now + ADMIN_SESSION_TTL_MS;
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey) {
    return {
      token: signStatelessAdminToken(envKey, expiresAt),
      expiresAt
    };
  }
  const token = crypto.randomBytes(32).toString("hex");
  if (db) {
    db.prepare(
      "INSERT INTO admin_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)"
    ).run(hashToken(token), now, expiresAt);
  } else {
    fallbackState.adminSessions.push({ tokenHash: hashToken(token), expiresAt });
    persistFallback();
  }
  return { token, expiresAt };
}
function verifyAdminSession(token) {
  if (!token) return false;
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey && token.startsWith("adm.")) {
    return verifyStatelessAdminToken(token, envKey);
  }
  const now = Date.now();
  if (db) {
    const row = db.prepare("SELECT expires_at FROM admin_sessions WHERE token_hash = ?").get(hashToken(token));
    if (!row) return false;
    if (row.expires_at <= now) {
      db.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").run(hashToken(token));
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
function revokeAdminSession(token) {
  if (!token) return;
  if (token.startsWith("adm.")) {
    if (revokedStatelessAdminTokens.size > 1e3) {
      const oldest = revokedStatelessAdminTokens.keys().next().value;
      if (oldest !== void 0) revokedStatelessAdminTokens.delete(oldest);
    }
    revokedStatelessAdminTokens.set(hashToken(token), Date.now() + ADMIN_SESSION_TTL_MS);
    return;
  }
  if (db) {
    db.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").run(hashToken(token));
    return;
  }
  const hash = hashToken(token);
  fallbackState.adminSessions = fallbackState.adminSessions.filter((s) => s.tokenHash !== hash);
  persistFallback();
}
function generateRandomKey() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(12);
  let out = "";
  for (let i = 0; i < 12; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
    if (i === 3 || i === 7) out += "-";
  }
  return `CSD-${out}`;
}
function mapKeyRow(row) {
  return {
    id: row.id,
    keyValue: row.key_value,
    duration: isValidDuration(row.duration) ? row.duration : "24h",
    status: row.status === "disabled" || row.status === "expired" ? row.status : "active",
    createdAt: row.created_at,
    expiresAt: row.expires_at
  };
}
function createAccessKey(duration, customKey) {
  const now = Date.now();
  pruneExpiredRecords(now);
  const delta = DURATION_MS[duration];
  const expiresAt = delta === null ? null : now + delta;
  const trimmedCustom = typeof customKey === "string" ? customKey.trim() : "";
  if (trimmedCustom) {
    if (!isValidCustomKey(trimmedCustom)) {
      return {
        ok: false,
        status: 400,
        error: "Custom key must be 4\u201364 characters and use only letters, numbers, dots, underscores, or hyphens."
      };
    }
    if (db) {
      const existing = db.prepare("SELECT id FROM access_keys WHERE key_value = ?").get(trimmedCustom);
      if (existing) {
        return {
          ok: false,
          status: 409,
          error: "That access key already exists. Choose another key."
        };
      }
      const result = db.prepare(
        `INSERT INTO access_keys (key_value, duration, status, created_at, expires_at)
           VALUES (?, ?, 'active', ?, ?)`
      ).run(trimmedCustom, duration, now, expiresAt);
      const row = db.prepare("SELECT * FROM access_keys WHERE id = ?").get(Number(result.lastInsertRowid));
      return { ok: true, key: mapKeyRow(row) };
    }
    if (fallbackState.accessKeys.some((k) => k.keyValue === trimmedCustom)) {
      return {
        ok: false,
        status: 409,
        error: "That access key already exists. Choose another key."
      };
    }
    const created = {
      id: fallbackState.nextKeyId++,
      keyValue: trimmedCustom,
      duration,
      status: "active",
      createdAt: now,
      expiresAt
    };
    fallbackState.accessKeys.unshift(created);
    persistFallback();
    return { ok: true, key: created };
  }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const generated = generateRandomKey();
    if (db) {
      const exists = db.prepare("SELECT id FROM access_keys WHERE key_value = ?").get(generated);
      if (exists) continue;
      const result = db.prepare(
        `INSERT INTO access_keys (key_value, duration, status, created_at, expires_at)
           VALUES (?, ?, 'active', ?, ?)`
      ).run(generated, duration, now, expiresAt);
      const row = db.prepare("SELECT * FROM access_keys WHERE id = ?").get(Number(result.lastInsertRowid));
      return { ok: true, key: mapKeyRow(row) };
    }
    if (fallbackState.accessKeys.some((k) => k.keyValue === generated)) continue;
    const created = {
      id: fallbackState.nextKeyId++,
      keyValue: generated,
      duration,
      status: "active",
      createdAt: now,
      expiresAt
    };
    fallbackState.accessKeys.unshift(created);
    persistFallback();
    return { ok: true, key: created };
  }
  return {
    ok: false,
    status: 500,
    error: "Could not generate a unique key. Please try again."
  };
}
function listAccessKeys() {
  pruneExpiredRecords();
  if (db) {
    const rows = db.prepare("SELECT * FROM access_keys ORDER BY created_at DESC, id DESC").all();
    return rows.map(mapKeyRow);
  }
  return [...fallbackState.accessKeys].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
}
function toggleAccessKeyDisabled(id, disabled) {
  const now = Date.now();
  pruneExpiredRecords(now);
  if (db) {
    const row = db.prepare("SELECT * FROM access_keys WHERE id = ?").get(id);
    if (!row) {
      return { ok: false, status: 404, error: "Access key not found." };
    }
    const nextStatus = disabled ? "disabled" : row.expires_at !== null && row.expires_at <= now ? "expired" : "active";
    db.prepare("UPDATE access_keys SET status = ? WHERE id = ?").run(nextStatus, id);
    if (nextStatus !== "active") {
      db.prepare("DELETE FROM user_sessions WHERE key_id = ?").run(id);
    }
    const updated = db.prepare("SELECT * FROM access_keys WHERE id = ?").get(id);
    return { ok: true, key: mapKeyRow(updated) };
  }
  const record = fallbackState.accessKeys.find((k) => k.id === id);
  if (!record) return { ok: false, status: 404, error: "Access key not found." };
  record.status = disabled ? "disabled" : record.expiresAt !== null && record.expiresAt <= now ? "expired" : "active";
  if (record.status !== "active") {
    fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.keyId !== id);
  }
  persistFallback();
  return { ok: true, key: { ...record } };
}
function extendAccessKey(id, duration) {
  const now = Date.now();
  pruneExpiredRecords(now);
  const delta = DURATION_MS[duration];
  if (db) {
    const row = db.prepare("SELECT * FROM access_keys WHERE id = ?").get(id);
    if (!row) {
      return { ok: false, status: 404, error: "Access key not found." };
    }
    let nextExpiresAt2;
    if (delta === null) {
      nextExpiresAt2 = null;
    } else if (row.expires_at === null && row.status === "active") {
      nextExpiresAt2 = null;
    } else {
      const base = row.expires_at !== null && row.expires_at > now ? row.expires_at : now;
      nextExpiresAt2 = base + delta;
    }
    const nextStatus = row.status === "disabled" ? "disabled" : "active";
    db.prepare(
      "UPDATE access_keys SET duration = ?, status = ?, expires_at = ? WHERE id = ?"
    ).run(
      nextExpiresAt2 === null ? "permanent" : duration,
      nextStatus,
      nextExpiresAt2,
      id
    );
    if (nextStatus === "active") {
      const nextSessionExpiry = nextExpiresAt2 === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : nextExpiresAt2;
      db.prepare("UPDATE user_sessions SET expires_at = ? WHERE key_id = ?").run(
        nextSessionExpiry,
        id
      );
    }
    const updated = db.prepare("SELECT * FROM access_keys WHERE id = ?").get(id);
    return { ok: true, key: mapKeyRow(updated) };
  }
  const record = fallbackState.accessKeys.find((k) => k.id === id);
  if (!record) return { ok: false, status: 404, error: "Access key not found." };
  let nextExpiresAt;
  if (delta === null) {
    nextExpiresAt = null;
  } else if (record.expiresAt === null && record.status === "active") {
    nextExpiresAt = null;
  } else {
    const base = record.expiresAt !== null && record.expiresAt > now ? record.expiresAt : now;
    nextExpiresAt = base + delta;
  }
  record.duration = nextExpiresAt === null ? "permanent" : duration;
  record.status = record.status === "disabled" ? "disabled" : "active";
  record.expiresAt = nextExpiresAt;
  if (record.status === "active") {
    const nextSessionExpiry = nextExpiresAt === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : nextExpiresAt;
    for (const s of fallbackState.userSessions) {
      if (s.keyId === id) s.expiresAt = nextSessionExpiry;
    }
  }
  persistFallback();
  return { ok: true, key: { ...record } };
}
function deleteAccessKey(id) {
  if (db) {
    const result = db.prepare("DELETE FROM access_keys WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }
  const prevLen = fallbackState.accessKeys.length;
  fallbackState.accessKeys = fallbackState.accessKeys.filter((k) => k.id !== id);
  fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.keyId !== id);
  const deleted = fallbackState.accessKeys.length !== prevLen;
  if (deleted) persistFallback();
  return deleted;
}
function verifyAccessKeyAndCreateSession(rawKey) {
  const key = rawKey.trim();
  if (!key || key.length > 64) return { ok: false };
  const now = Date.now();
  pruneExpiredRecords(now);
  if (db) {
    const row = db.prepare("SELECT * FROM access_keys WHERE key_value = ?").get(key);
    if (!row) return { ok: false };
    if (row.status !== "active") return { ok: false };
    if (row.expires_at !== null && row.expires_at <= now) {
      db.prepare("UPDATE access_keys SET status = 'expired' WHERE id = ?").run(row.id);
      db.prepare("DELETE FROM user_sessions WHERE key_id = ?").run(row.id);
      return { ok: false };
    }
    const token2 = crypto.randomBytes(32).toString("hex");
    const sessionExpiresAt2 = row.expires_at === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : row.expires_at;
    db.prepare(
      "INSERT INTO user_sessions (token_hash, key_id, created_at, expires_at) VALUES (?, ?, ?, ?)"
    ).run(hashToken(token2), row.id, now, sessionExpiresAt2);
    return {
      ok: true,
      token: token2,
      expiresAt: row.expires_at,
      sessionExpiresAt: sessionExpiresAt2
    };
  }
  const record = fallbackState.accessKeys.find((k) => k.keyValue === key);
  if (!record || record.status !== "active") return { ok: false };
  if (record.expiresAt !== null && record.expiresAt <= now) {
    record.status = "expired";
    fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.keyId !== record.id);
    persistFallback();
    return { ok: false };
  }
  const token = crypto.randomBytes(32).toString("hex");
  const sessionExpiresAt = record.expiresAt === null ? now + DEFAULT_PERMANENT_SESSION_TTL_MS : record.expiresAt;
  fallbackState.userSessions.push({
    tokenHash: hashToken(token),
    keyId: record.id,
    expiresAt: sessionExpiresAt
  });
  persistFallback();
  return {
    ok: true,
    token,
    expiresAt: record.expiresAt,
    sessionExpiresAt
  };
}
function verifyUserSession(token) {
  if (!token) return { valid: false };
  const now = Date.now();
  if (db) {
    const row = db.prepare(
      `SELECT s.token_hash, s.expires_at AS session_expires_at,
                k.id AS key_id, k.status AS key_status, k.expires_at AS key_expires_at
         FROM user_sessions s
         JOIN access_keys k ON k.id = s.key_id
         WHERE s.token_hash = ?`
    ).get(hashToken(token));
    if (!row) return { valid: false };
    if (row.key_status !== "active") {
      db.prepare("DELETE FROM user_sessions WHERE token_hash = ?").run(row.token_hash);
      return { valid: false };
    }
    if (row.key_expires_at !== null && row.key_expires_at <= now) {
      db.prepare("UPDATE access_keys SET status = 'expired' WHERE id = ?").run(row.key_id);
      db.prepare("DELETE FROM user_sessions WHERE key_id = ?").run(row.key_id);
      return { valid: false };
    }
    if (row.session_expires_at <= now) {
      db.prepare("DELETE FROM user_sessions WHERE token_hash = ?").run(row.token_hash);
      return { valid: false };
    }
    return {
      valid: true,
      expiresAt: row.key_expires_at,
      serverNow: now
    };
  }
  const hash = hashToken(token);
  const session = fallbackState.userSessions.find((s) => s.tokenHash === hash);
  if (!session) return { valid: false };
  const record = fallbackState.accessKeys.find((k) => k.id === session.keyId);
  if (!record || record.status !== "active") {
    fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.tokenHash !== hash);
    persistFallback();
    return { valid: false };
  }
  if (record.expiresAt !== null && record.expiresAt <= now) {
    record.status = "expired";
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
    serverNow: now
  };
}
function revokeUserSession(token) {
  if (!token) return;
  if (db) {
    db.prepare("DELETE FROM user_sessions WHERE token_hash = ?").run(hashToken(token));
    return;
  }
  const hash = hashToken(token);
  fallbackState.userSessions = fallbackState.userSessions.filter((s) => s.tokenHash !== hash);
  persistFallback();
}

// server/app.ts
dotenv.config();
var USERNAME_REGEX = /^[a-zA-Z0-9._]{1,32}$/;
var PROFILE_CACHE_TTL_MS = 10 * 60 * 1e3;
var NOT_FOUND_CACHE_TTL_MS = 2 * 60 * 1e3;
var AVATAR_CACHE_TTL_MS = 30 * 60 * 1e3;
var MAX_CACHE_ENTRIES = 500;
var MAX_AVATAR_BYTES = 5 * 1024 * 1024;
var MAX_INLINE_AVATAR_BYTES = 64 * 1024;
var ALLOWED_AVATAR_SUFFIXES = [
  ".tiktokcdn.com",
  ".tiktokcdn-us.com",
  ".tiktokcdn-eu.com",
  ".byteimg.com",
  ".muscdn.com",
  ".ttwstatic.com",
  ".tiktokv.com"
];
var SAFE_INLINE_IMAGE_TYPES = /* @__PURE__ */ new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/avif"
]);
var NOT_FOUND_STATUS_CODES = /* @__PURE__ */ new Set([10202, 10221, 10222, 10223, 10231]);
var USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
];
function buildTikTokHeaders(userAgent) {
  return {
    "User-Agent": userAgent,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "no-cache"
  };
}
var profileCache = /* @__PURE__ */ new Map();
var notFoundCache = /* @__PURE__ */ new Map();
var avatarSourceCache = /* @__PURE__ */ new Map();
var avatarBytesCache = /* @__PURE__ */ new Map();
var inFlightProfileLookups = /* @__PURE__ */ new Map();
var inFlightAvatarFetches = /* @__PURE__ */ new Map();
var failedAttempts = /* @__PURE__ */ new Map();
var RATE_LIMIT_WINDOW_MS = 5 * 60 * 1e3;
var RATE_LIMIT_MAX_ATTEMPTS = 20;
function checkRateLimit(bucketKey) {
  const now = Date.now();
  const entry = failedAttempts.get(bucketKey);
  if (!entry || entry.resetAt <= now) return true;
  return entry.count < RATE_LIMIT_MAX_ATTEMPTS;
}
function recordFailedAttempt(bucketKey) {
  const now = Date.now();
  if (failedAttempts.size > 1e3 && !failedAttempts.has(bucketKey)) {
    const oldest = failedAttempts.keys().next().value;
    if (oldest !== void 0) failedAttempts.delete(oldest);
  }
  const entry = failedAttempts.get(bucketKey);
  if (!entry || entry.resetAt <= now) {
    failedAttempts.set(bucketKey, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}
function clearFailedAttempts(bucketKey) {
  failedAttempts.delete(bucketKey);
}
function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? "unknown";
}
function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || typeof header !== "string") return null;
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}
function requireAdminAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!verifyAdminSession(token)) {
    res.status(401).json({ error: "Admin authentication required." });
    return;
  }
  next();
}
function requireDemoOrAdminAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: "Invalid or expired key" });
    return;
  }
  if (verifyUserSession(token).valid || verifyAdminSession(token)) {
    next();
    return;
  }
  res.status(401).json({ error: "Invalid or expired key" });
}
function setBoundedCache(cache, key, value, ttlMs) {
  if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== void 0) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
}
function getBoundedCache(cache, key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}
function normalizeUsername(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^@+/, "");
  if (!USERNAME_REGEX.test(cleaned)) return null;
  return cleaned;
}
function isAllowedAvatarUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    const allowed = ALLOWED_AVATAR_SUFFIXES.some(
      (suffix) => host.endsWith(suffix)
    );
    if (!allowed) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
function parseFollowerCount(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.floor(num);
}
function extractScriptJsonById(html, scriptId) {
  const idToken = `id="${scriptId}"`;
  const idIdx = html.indexOf(idToken);
  if (idIdx === -1) return null;
  const openEnd = html.indexOf(">", idIdx);
  if (openEnd === -1) return null;
  const closeIdx = html.indexOf("</script>", openEnd + 1);
  if (closeIdx === -1) return null;
  try {
    return JSON.parse(html.slice(openEnd + 1, closeIdx));
  } catch {
    return null;
  }
}
function pickFastAvatarUrl(user) {
  return isAllowedAvatarUrl(user.avatarThumb) ?? isAllowedAvatarUrl(user.avatarMedium) ?? isAllowedAvatarUrl(user.avatarLarger);
}
function extractFromUniversalData(html) {
  const data = extractScriptJsonById(html, "__UNIVERSAL_DATA_FOR_REHYDRATION__");
  if (!data) return null;
  const defaultScope = data.__DEFAULT_SCOPE__;
  const detail = defaultScope?.["webapp.user-detail"];
  if (!detail) return null;
  const statusCode = Number(detail.statusCode);
  const userInfo = detail.userInfo;
  const user = userInfo?.user;
  const stats = userInfo?.stats ?? userInfo?.statsV2;
  if (user && typeof user.uniqueId === "string" && user.uniqueId.length > 0) {
    const username = user.uniqueId;
    const displayName = typeof user.nickname === "string" && user.nickname.trim() ? user.nickname.trim() : username;
    const rawAvatarUrl = pickFastAvatarUrl(user);
    return {
      status: "ok",
      rawAvatarUrl,
      profile: {
        username,
        displayName,
        followerCount: parseFollowerCount(stats?.followerCount),
        verified: Boolean(user.verified),
        avatarUrl: rawAvatarUrl ? `/api/tiktok-avatar?username=${encodeURIComponent(username.toLowerCase())}` : ""
      }
    };
  }
  if (Number.isFinite(statusCode) && statusCode !== 0) {
    if (NOT_FOUND_STATUS_CODES.has(statusCode)) {
      return { status: "not_found" };
    }
    return {
      status: "unavailable",
      message: "TikTok profile service is temporarily unavailable. Please try again shortly."
    };
  }
  return null;
}
function extractFromSigiState(html, requestedUsername) {
  const data = extractScriptJsonById(html, "SIGI_STATE");
  if (!data) return null;
  const userModule = data.UserModule;
  const users = userModule?.users;
  const statsMap = userModule?.stats;
  if (!users) return null;
  const lowerReq = requestedUsername.toLowerCase();
  const entryKey = Object.keys(users).find((key) => key.toLowerCase() === lowerReq) ?? Object.keys(users)[0];
  const user = entryKey ? users[entryKey] : void 0;
  if (!user || typeof user.uniqueId !== "string" || !user.uniqueId) {
    return { status: "not_found" };
  }
  const username = user.uniqueId;
  const stats = statsMap?.[entryKey] ?? statsMap?.[username];
  const displayName = typeof user.nickname === "string" && user.nickname.trim() ? user.nickname.trim() : username;
  const rawAvatarUrl = pickFastAvatarUrl(user);
  return {
    status: "ok",
    rawAvatarUrl,
    profile: {
      username,
      displayName,
      followerCount: parseFollowerCount(stats?.followerCount),
      verified: Boolean(user.verified),
      avatarUrl: rawAvatarUrl ? `/api/tiktok-avatar?username=${encodeURIComponent(username.toLowerCase())}` : ""
    }
  };
}
async function fetchAvatarBytes(usernameKey, rawAvatarUrl) {
  const cached = getBoundedCache(avatarBytesCache, usernameKey);
  if (cached) return cached;
  const existing = inFlightAvatarFetches.get(usernameKey);
  if (existing) return existing;
  const safeAvatarUrl = isAllowedAvatarUrl(rawAvatarUrl);
  if (!safeAvatarUrl) return null;
  const task = (async () => {
    try {
      let currentUrl = safeAvatarUrl;
      let imgResponse = null;
      for (let hop = 0; hop < 3; hop += 1) {
        const resHop = await fetch(currentUrl, {
          headers: {
            "User-Agent": USER_AGENTS[0],
            Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            Referer: "https://www.tiktok.com/"
          },
          redirect: "manual",
          signal: AbortSignal.timeout(5e3)
        });
        if (resHop.status >= 300 && resHop.status < 400) {
          const location = resHop.headers.get("location");
          const nextUrl = location ? isAllowedAvatarUrl(new URL(location, currentUrl).toString()) : null;
          if (!nextUrl) return null;
          currentUrl = nextUrl;
          continue;
        }
        imgResponse = resHop;
        break;
      }
      if (!imgResponse || !imgResponse.ok) return null;
      const contentType = (imgResponse.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!SAFE_INLINE_IMAGE_TYPES.has(contentType)) return null;
      const contentLength = Number(imgResponse.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_AVATAR_BYTES) {
        return null;
      }
      const arrayBuffer = await imgResponse.arrayBuffer();
      if (arrayBuffer.byteLength > MAX_AVATAR_BYTES) return null;
      const entry = {
        buffer: Buffer.from(arrayBuffer),
        contentType
      };
      setBoundedCache(avatarBytesCache, usernameKey, entry, AVATAR_CACHE_TTL_MS);
      return entry;
    } catch {
      return null;
    } finally {
      inFlightAvatarFetches.delete(usernameKey);
    }
  })();
  inFlightAvatarFetches.set(usernameKey, task);
  return task;
}
function buildInlineAvatarDataUri(avatar) {
  if (!avatar) return null;
  if (!SAFE_INLINE_IMAGE_TYPES.has(avatar.contentType)) return null;
  if (avatar.buffer.byteLength > MAX_INLINE_AVATAR_BYTES) return null;
  const mime = avatar.contentType === "image/jpg" ? "image/jpeg" : avatar.contentType;
  return `data:${mime};base64,${avatar.buffer.toString("base64")}`;
}
async function fetchTikTokProfile(username) {
  const key = username.toLowerCase();
  const cached = getBoundedCache(profileCache, key);
  if (cached) {
    return {
      status: "ok",
      profile: cached,
      rawAvatarUrl: getBoundedCache(avatarSourceCache, key)
    };
  }
  if (getBoundedCache(notFoundCache, key)) {
    return { status: "not_found" };
  }
  const inFlight = inFlightProfileLookups.get(key);
  if (inFlight) return inFlight;
  const task = (async () => {
    const targetUrl = `https://www.tiktok.com/@${encodeURIComponent(username)}`;
    let parsed = null;
    for (let attempt = 0; attempt < USER_AGENTS.length; attempt += 1) {
      let response;
      try {
        response = await fetch(targetUrl, {
          headers: buildTikTokHeaders(USER_AGENTS[attempt]),
          redirect: "follow",
          signal: AbortSignal.timeout(8e3)
        });
      } catch {
        return {
          status: "unavailable",
          message: "Unable to reach TikTok profile service right now. Please try again shortly."
        };
      }
      if (response.status === 404) {
        setBoundedCache(notFoundCache, key, true, NOT_FOUND_CACHE_TTL_MS);
        return { status: "not_found" };
      }
      if (!response.ok) {
        if (attempt === USER_AGENTS.length - 1) {
          return {
            status: "unavailable",
            message: "TikTok profile service is temporarily unavailable. Please try again shortly."
          };
        }
        continue;
      }
      let html;
      try {
        html = await response.text();
      } catch {
        return {
          status: "unavailable",
          message: "Failed to read TikTok profile response. Please try again shortly."
        };
      }
      if (html.length < 15e3 && html.includes("SlardarWAF")) {
        continue;
      }
      parsed = extractFromUniversalData(html) ?? extractFromSigiState(html, username);
      if (parsed) break;
    }
    if (!parsed) {
      return {
        status: "unavailable",
        message: "TikTok profile service is temporarily unavailable. Please try again shortly."
      };
    }
    if (parsed.status === "not_found") {
      setBoundedCache(notFoundCache, key, true, NOT_FOUND_CACHE_TTL_MS);
      return parsed;
    }
    if (parsed.status === "ok") {
      const resolvedKey = parsed.profile.username.toLowerCase();
      if (parsed.rawAvatarUrl) {
        setBoundedCache(
          avatarSourceCache,
          key,
          parsed.rawAvatarUrl,
          AVATAR_CACHE_TTL_MS
        );
        setBoundedCache(
          avatarSourceCache,
          resolvedKey,
          parsed.rawAvatarUrl,
          AVATAR_CACHE_TTL_MS
        );
        const avatarBytes = await fetchAvatarBytes(resolvedKey, parsed.rawAvatarUrl);
        const inlineDataUri = buildInlineAvatarDataUri(avatarBytes);
        if (inlineDataUri) {
          parsed.profile.avatarUrl = inlineDataUri;
        }
      }
      setBoundedCache(profileCache, key, parsed.profile, PROFILE_CACHE_TTL_MS);
      setBoundedCache(
        profileCache,
        resolvedKey,
        parsed.profile,
        PROFILE_CACHE_TTL_MS
      );
    }
    return parsed;
  })().finally(() => {
    inFlightProfileLookups.delete(key);
  });
  inFlightProfileLookups.set(key, task);
  return task;
}
function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  const isServerless2 = Boolean(
    process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME
  );
  if (!isServerless2) {
    const pruneInterval = setInterval(() => {
      pruneExpiredRecords();
    }, 3e4);
    pruneInterval.unref();
  }
  app.post("/api/access/verify", (req, res) => {
    const ip = getClientIp(req);
    const bucket = `access:${ip}`;
    if (!checkRateLimit(bucket)) {
      res.status(429).json({ error: "Too many attempts. Please try again later." });
      return;
    }
    const rawKey = typeof req.body?.key === "string" ? req.body.key : "";
    const result = verifyAccessKeyAndCreateSession(rawKey);
    if (!result.ok) {
      recordFailedAttempt(bucket);
      res.status(401).json({ error: "Invalid or expired key" });
      return;
    }
    clearFailedAttempts(bucket);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      token: result.token,
      expiresAt: result.expiresAt,
      sessionExpiresAt: result.sessionExpiresAt,
      serverNow: Date.now()
    });
  });
  app.get("/api/access/session", (req, res) => {
    const token = extractBearerToken(req);
    const result = verifyUserSession(token);
    res.setHeader("Cache-Control", "no-store");
    if (!result.valid) {
      res.status(401).json({ valid: false, error: "Invalid or expired key" });
      return;
    }
    res.json({
      valid: true,
      expiresAt: result.expiresAt,
      serverNow: result.serverNow
    });
  });
  app.post("/api/access/logout", (req, res) => {
    const token = extractBearerToken(req);
    revokeUserSession(token);
    res.json({ ok: true });
  });
  app.get("/api/admin/status", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(getAdminAuthMode());
  });
  app.post("/api/admin/setup", (req, res) => {
    const ip = getClientIp(req);
    const bucket = `admin_setup:${ip}`;
    if (!checkRateLimit(bucket)) {
      res.status(429).json({ error: "Too many attempts. Please try again later." });
      return;
    }
    const adminKey = typeof req.body?.adminKey === "string" ? req.body.adminKey : "";
    const claim = claimInitialAdminKey(adminKey);
    if (!claim.ok) {
      recordFailedAttempt(bucket);
      res.status(400).json({ error: claim.error });
      return;
    }
    clearFailedAttempts(bucket);
    const session = createAdminSession();
    res.setHeader("Cache-Control", "no-store");
    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      mode: getAdminAuthMode().mode
    });
  });
  app.post("/api/admin/login", (req, res) => {
    const ip = getClientIp(req);
    const bucket = `admin_login:${ip}`;
    if (!checkRateLimit(bucket)) {
      res.status(429).json({ error: "Too many attempts. Please try again later." });
      return;
    }
    const mode = getAdminAuthMode();
    if (!mode.configured) {
      res.status(409).json({ error: "Admin key has not been set up yet." });
      return;
    }
    const adminKey = typeof req.body?.adminKey === "string" ? req.body.adminKey : "";
    if (!verifyAdminKey(adminKey)) {
      recordFailedAttempt(bucket);
      res.status(401).json({ error: "Wrong admin key." });
      return;
    }
    clearFailedAttempts(bucket);
    const session = createAdminSession();
    res.setHeader("Cache-Control", "no-store");
    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      mode: mode.mode
    });
  });
  app.post("/api/admin/logout", (req, res) => {
    const token = extractBearerToken(req);
    revokeAdminSession(token);
    res.json({ ok: true });
  });
  app.get("/api/admin/keys", requireAdminAuth, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      keys: listAccessKeys(),
      serverNow: Date.now()
    });
  });
  app.post("/api/admin/keys", requireAdminAuth, (req, res) => {
    const duration = req.body?.duration;
    if (!isValidDuration(duration)) {
      res.status(400).json({ error: "Please select a valid key duration." });
      return;
    }
    const customKey = typeof req.body?.customKey === "string" ? req.body.customKey : void 0;
    const result = createAccessKey(duration, customKey);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.status(201).json({
      key: result.key,
      serverNow: Date.now()
    });
  });
  app.patch(
    "/api/admin/keys/:id",
    requireAdminAuth,
    (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: "Invalid key ID." });
        return;
      }
      const action = req.body?.action;
      if (action === "disable" || action === "enable") {
        const result = toggleAccessKeyDisabled(id, action === "disable");
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.setHeader("Cache-Control", "no-store");
        res.json({ key: result.key, serverNow: Date.now() });
        return;
      }
      if (action === "extend") {
        const duration = req.body?.duration;
        if (!isValidDuration(duration)) {
          res.status(400).json({ error: "Please select a valid duration." });
          return;
        }
        const result = extendAccessKey(id, duration);
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.setHeader("Cache-Control", "no-store");
        res.json({ key: result.key, serverNow: Date.now() });
        return;
      }
      res.status(400).json({ error: "Invalid action." });
    }
  );
  app.delete(
    "/api/admin/keys/:id",
    requireAdminAuth,
    (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: "Invalid key ID." });
        return;
      }
      const deleted = deleteAccessKey(id);
      if (!deleted) {
        res.status(404).json({ error: "Access key not found." });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, id });
    }
  );
  app.get(
    "/api/tiktok-profile",
    requireDemoOrAdminAuth,
    async (req, res) => {
      const username = normalizeUsername(req.query.username);
      if (!username) {
        res.status(400).json({
          error: "Please enter a valid TikTok username."
        });
        return;
      }
      const result = await fetchTikTokProfile(username);
      if (result.status === "not_found") {
        res.status(404).json({ error: "TikTok user not found." });
        return;
      }
      if (result.status === "unavailable") {
        res.status(503).json({ error: result.message });
        return;
      }
      res.setHeader("Cache-Control", "private, max-age=300");
      res.json(result.profile);
    }
  );
  app.get(
    "/api/tiktok-avatar",
    requireDemoOrAdminAuth,
    async (req, res) => {
      const username = normalizeUsername(req.query.username);
      if (!username) {
        res.status(400).json({ error: "Invalid username." });
        return;
      }
      const key = username.toLowerCase();
      const cachedBytes = getBoundedCache(avatarBytesCache, key);
      if (cachedBytes) {
        res.setHeader("Content-Type", cachedBytes.contentType);
        res.setHeader("Cache-Control", "private, max-age=1800");
        res.send(cachedBytes.buffer);
        return;
      }
      let avatarUrl = getBoundedCache(avatarSourceCache, key);
      let resolvedKey = key;
      if (!avatarUrl) {
        const lookup = await fetchTikTokProfile(username);
        if (lookup.status !== "ok" || !lookup.rawAvatarUrl) {
          res.status(404).end();
          return;
        }
        avatarUrl = lookup.rawAvatarUrl;
        resolvedKey = lookup.profile.username.toLowerCase();
        const warmed = getBoundedCache(avatarBytesCache, resolvedKey);
        if (warmed) {
          res.setHeader("Content-Type", warmed.contentType);
          res.setHeader("Cache-Control", "private, max-age=1800");
          res.send(warmed.buffer);
          return;
        }
      }
      const fetched = await fetchAvatarBytes(resolvedKey, avatarUrl);
      if (!fetched) {
        res.status(502).end();
        return;
      }
      res.setHeader("Content-Type", fetched.contentType);
      res.setHeader("Cache-Control", "private, max-age=1800");
      res.send(fetched.buffer);
    }
  );
  return app;
}

// server/netlify.ts
var wrapper = express2();
wrapper.use((req, _res, next) => {
  const prefix = "/.netlify/functions/api";
  if (req.url === prefix || req.url.startsWith(`${prefix}/`) || req.url.startsWith(`${prefix}?`)) {
    req.url = `/api${req.url.slice(prefix.length)}`;
  }
  next();
});
wrapper.use(createApp());
var handler = serverless(wrapper, {
  binary: ["image/*"]
});
export {
  handler
};
