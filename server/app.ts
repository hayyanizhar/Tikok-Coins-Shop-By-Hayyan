import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  claimInitialAdminKey,
  createAccessKey,
  createAdminSession,
  deleteAccessKey,
  extendAccessKey,
  getAdminAuthMode,
  isValidDuration,
  listAccessKeys,
  pruneExpiredRecords,
  revokeAdminSession,
  revokeUserSession,
  toggleAccessKeyDisabled,
  verifyAccessKeyAndCreateSession,
  verifyAdminKey,
  verifyAdminSession,
  verifyUserSession,
} from './db.ts';

dotenv.config();

const USERNAME_REGEX = /^[a-zA-Z0-9._]{1,32}$/;
const PROFILE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const NOT_FOUND_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes
const AVATAR_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_CACHE_ENTRIES = 500;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_INLINE_AVATAR_BYTES = 64 * 1024; // 64 KB for instant single-response DP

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

function buildTikTokHeaders(userAgent: string): Record<string, string> {
  return {
    'User-Agent': userAgent,
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Cache-Control': 'no-cache',
  };
}

interface TikTokProfile {
  username: string;
  displayName: string;
  followerCount: number;
  verified: boolean;
  avatarUrl: string;
}

interface CachedAvatarBytes {
  buffer: Buffer;
  contentType: string;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const profileCache = new Map<string, CacheEntry<TikTokProfile>>();
const notFoundCache = new Map<string, CacheEntry<true>>();
const avatarSourceCache = new Map<string, CacheEntry<string>>();
const avatarBytesCache = new Map<string, CacheEntry<CachedAvatarBytes>>();
const inFlightProfileLookups = new Map<string, Promise<FetchResult>>();
const inFlightAvatarFetches = new Map<string, Promise<CachedAvatarBytes | null>>();

// Bounded in-memory rate limiter for auth endpoints.
const failedAttempts = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 20;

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

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!verifyAdminSession(token)) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return;
  }
  next();
}

function requireDemoOrAdminAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Invalid or expired key' });
    return;
  }
  if (verifyUserSession(token).valid || verifyAdminSession(token)) {
    next();
    return;
  }
  res.status(401).json({ error: 'Invalid or expired key' });
}

function setBoundedCache<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
  value: T,
  ttlMs: number,
): void {
  if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function getBoundedCache<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function normalizeUsername(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^@+/, '');
  if (!USERNAME_REGEX.test(cleaned)) return null;
  return cleaned;
}

function isAllowedAvatarUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const allowed = ALLOWED_AVATAR_SUFFIXES.some((suffix) =>
      host.endsWith(suffix),
    );
    if (!allowed) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseFollowerCount(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.floor(num);
}

function extractScriptJsonById(
  html: string,
  scriptId: string,
): Record<string, unknown> | null {
  const idToken = `id="${scriptId}"`;
  const idIdx = html.indexOf(idToken);
  if (idIdx === -1) return null;

  const openEnd = html.indexOf('>', idIdx);
  if (openEnd === -1) return null;

  const closeIdx = html.indexOf('</script>', openEnd + 1);
  if (closeIdx === -1) return null;

  try {
    return JSON.parse(html.slice(openEnd + 1, closeIdx)) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
}

type FetchResult =
  | { status: 'ok'; profile: TikTokProfile; rawAvatarUrl: string | null }
  | { status: 'not_found' }
  | { status: 'unavailable'; message: string };

function pickFastAvatarUrl(user: Record<string, unknown>): string | null {
  return (
    isAllowedAvatarUrl(user.avatarThumb) ??
    isAllowedAvatarUrl(user.avatarMedium) ??
    isAllowedAvatarUrl(user.avatarLarger)
  );
}

function extractFromUniversalData(html: string): FetchResult | null {
  const data = extractScriptJsonById(html, '__UNIVERSAL_DATA_FOR_REHYDRATION__');
  if (!data) return null;

  const defaultScope = data.__DEFAULT_SCOPE__ as
    | Record<string, unknown>
    | undefined;
  const detail = defaultScope?.['webapp.user-detail'] as
    | Record<string, unknown>
    | undefined;
  if (!detail) return null;

  const statusCode = Number(detail.statusCode);
  const userInfo = detail.userInfo as Record<string, unknown> | undefined;
  const user = userInfo?.user as Record<string, unknown> | undefined;
  const stats = (userInfo?.stats ?? userInfo?.statsV2) as
    | Record<string, unknown>
    | undefined;

  if (user && typeof user.uniqueId === 'string' && user.uniqueId.length > 0) {
    const username = user.uniqueId;
    const displayName =
      typeof user.nickname === 'string' && user.nickname.trim()
        ? user.nickname.trim()
        : username;
    const rawAvatarUrl = pickFastAvatarUrl(user);

    return {
      status: 'ok',
      rawAvatarUrl,
      profile: {
        username,
        displayName,
        followerCount: parseFollowerCount(stats?.followerCount),
        verified: Boolean(user.verified),
        avatarUrl: rawAvatarUrl
          ? `/api/tiktok-avatar?username=${encodeURIComponent(username.toLowerCase())}`
          : '',
      },
    };
  }

  if (Number.isFinite(statusCode) && statusCode !== 0) {
    if (NOT_FOUND_STATUS_CODES.has(statusCode)) {
      return { status: 'not_found' };
    }
    return {
      status: 'unavailable',
      message:
        'TikTok profile service is temporarily unavailable. Please try again shortly.',
    };
  }

  return null;
}

function extractFromSigiState(
  html: string,
  requestedUsername: string,
): FetchResult | null {
  const data = extractScriptJsonById(html, 'SIGI_STATE');
  if (!data) return null;

  const userModule = data.UserModule as Record<string, unknown> | undefined;
  const users = userModule?.users as
    | Record<string, Record<string, unknown>>
    | undefined;
  const statsMap = userModule?.stats as
    | Record<string, Record<string, unknown>>
    | undefined;

  if (!users) return null;

  const lowerReq = requestedUsername.toLowerCase();
  const entryKey =
    Object.keys(users).find((key) => key.toLowerCase() === lowerReq) ??
    Object.keys(users)[0];
  const user = entryKey ? users[entryKey] : undefined;

  if (!user || typeof user.uniqueId !== 'string' || !user.uniqueId) {
    return { status: 'not_found' };
  }

  const username = user.uniqueId;
  const stats = statsMap?.[entryKey] ?? statsMap?.[username];
  const displayName =
    typeof user.nickname === 'string' && user.nickname.trim()
      ? user.nickname.trim()
      : username;
  const rawAvatarUrl = pickFastAvatarUrl(user);

  return {
    status: 'ok',
    rawAvatarUrl,
    profile: {
      username,
      displayName,
      followerCount: parseFollowerCount(stats?.followerCount),
      verified: Boolean(user.verified),
      avatarUrl: rawAvatarUrl
        ? `/api/tiktok-avatar?username=${encodeURIComponent(username.toLowerCase())}`
        : '',
    },
  };
}

async function fetchAvatarBytes(
  usernameKey: string,
  rawAvatarUrl: string,
): Promise<CachedAvatarBytes | null> {
  const cached = getBoundedCache(avatarBytesCache, usernameKey);
  if (cached) return cached;

  const existing = inFlightAvatarFetches.get(usernameKey);
  if (existing) return existing;

  const safeAvatarUrl = isAllowedAvatarUrl(rawAvatarUrl);
  if (!safeAvatarUrl) return null;

  const task = (async (): Promise<CachedAvatarBytes | null> => {
    try {
      let currentUrl = safeAvatarUrl;
      let imgResponse: globalThis.Response | null = null;

      for (let hop = 0; hop < 3; hop += 1) {
        const resHop = await fetch(currentUrl, {
          headers: {
            'User-Agent': USER_AGENTS[0],
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            Referer: 'https://www.tiktok.com/',
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(5_000),
        });
        if (resHop.status >= 300 && resHop.status < 400) {
          const location = resHop.headers.get('location');
          const nextUrl = location
            ? isAllowedAvatarUrl(new URL(location, currentUrl).toString())
            : null;
          if (!nextUrl) return null;
          currentUrl = nextUrl;
          continue;
        }
        imgResponse = resHop;
        break;
      }

      if (!imgResponse || !imgResponse.ok) return null;

      const contentType = (imgResponse.headers.get('content-type') ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (!SAFE_INLINE_IMAGE_TYPES.has(contentType)) return null;

      const contentLength = Number(imgResponse.headers.get('content-length'));
      if (Number.isFinite(contentLength) && contentLength > MAX_AVATAR_BYTES) {
        return null;
      }

      const arrayBuffer = await imgResponse.arrayBuffer();
      if (arrayBuffer.byteLength > MAX_AVATAR_BYTES) return null;

      const entry: CachedAvatarBytes = {
        buffer: Buffer.from(arrayBuffer),
        contentType,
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

function buildInlineAvatarDataUri(avatar: CachedAvatarBytes | null): string | null {
  if (!avatar) return null;
  if (!SAFE_INLINE_IMAGE_TYPES.has(avatar.contentType)) return null;
  if (avatar.buffer.byteLength > MAX_INLINE_AVATAR_BYTES) return null;
  const mime = avatar.contentType === 'image/jpg' ? 'image/jpeg' : avatar.contentType;
  return `data:${mime};base64,${avatar.buffer.toString('base64')}`;
}

async function fetchTikTokProfile(username: string): Promise<FetchResult> {
  const key = username.toLowerCase();

  const cached = getBoundedCache(profileCache, key);
  if (cached) {
    return {
      status: 'ok',
      profile: cached,
      rawAvatarUrl: getBoundedCache(avatarSourceCache, key),
    };
  }

  if (getBoundedCache(notFoundCache, key)) {
    return { status: 'not_found' };
  }

  const inFlight = inFlightProfileLookups.get(key);
  if (inFlight) return inFlight;

  const task = (async (): Promise<FetchResult> => {
    const targetUrl = `https://www.tiktok.com/@${encodeURIComponent(username)}`;
    let parsed: FetchResult | null = null;

    for (let attempt = 0; attempt < USER_AGENTS.length; attempt += 1) {
      let response: globalThis.Response;
      try {
        response = await fetch(targetUrl, {
          headers: buildTikTokHeaders(USER_AGENTS[attempt]),
          redirect: 'follow',
          signal: AbortSignal.timeout(8_000),
        });
      } catch {
        return {
          status: 'unavailable',
          message:
            'Unable to reach TikTok profile service right now. Please try again shortly.',
        };
      }

      if (response.status === 404) {
        setBoundedCache(notFoundCache, key, true, NOT_FOUND_CACHE_TTL_MS);
        return { status: 'not_found' };
      }

      if (!response.ok) {
        if (attempt === USER_AGENTS.length - 1) {
          return {
            status: 'unavailable',
            message:
              'TikTok profile service is temporarily unavailable. Please try again shortly.',
          };
        }
        continue;
      }

      let html: string;
      try {
        html = await response.text();
      } catch {
        return {
          status: 'unavailable',
          message:
            'Failed to read TikTok profile response. Please try again shortly.',
        };
      }

      if (html.length < 15_000 && html.includes('SlardarWAF')) {
        continue;
      }

      parsed =
        extractFromUniversalData(html) ?? extractFromSigiState(html, username);
      if (parsed) break;
    }

    if (!parsed) {
      return {
        status: 'unavailable',
        message:
          'TikTok profile service is temporarily unavailable. Please try again shortly.',
      };
    }

    if (parsed.status === 'not_found') {
      setBoundedCache(notFoundCache, key, true, NOT_FOUND_CACHE_TTL_MS);
      return parsed;
    }

    if (parsed.status === 'ok') {
      const resolvedKey = parsed.profile.username.toLowerCase();

      if (parsed.rawAvatarUrl) {
        setBoundedCache(
          avatarSourceCache,
          key,
          parsed.rawAvatarUrl,
          AVATAR_CACHE_TTL_MS,
        );
        setBoundedCache(
          avatarSourceCache,
          resolvedKey,
          parsed.rawAvatarUrl,
          AVATAR_CACHE_TTL_MS,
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
        PROFILE_CACHE_TTL_MS,
      );
    }

    return parsed;
  })().finally(() => {
    inFlightProfileLookups.delete(key);
  });

  inFlightProfileLookups.set(key, task);
  return task;
}

export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Periodically mark expired keys and remove stale sessions on persistent servers.
  const isServerless = Boolean(
    process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME,
  );
  if (!isServerless) {
    const pruneInterval = setInterval(() => {
      pruneExpiredRecords();
    }, 30_000);
    pruneInterval.unref();
  }

  // =========================================================
  // USER ACCESS KEY ROUTES
  // =========================================================
  app.post('/api/access/verify', (req: Request, res: Response) => {
    const ip = getClientIp(req);
    const bucket = `access:${ip}`;
    if (!checkRateLimit(bucket)) {
      res.status(429).json({ error: 'Too many attempts. Please try again later.' });
      return;
    }

    const rawKey = typeof req.body?.key === 'string' ? req.body.key : '';
    const result = verifyAccessKeyAndCreateSession(rawKey);
    if (!result.ok) {
      recordFailedAttempt(bucket);
      res.status(401).json({ error: 'Invalid or expired key' });
      return;
    }

    clearFailedAttempts(bucket);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      token: result.token,
      expiresAt: result.expiresAt,
      sessionExpiresAt: result.sessionExpiresAt,
      serverNow: Date.now(),
    });
  });

  app.get('/api/access/session', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const result = verifyUserSession(token);
    res.setHeader('Cache-Control', 'no-store');
    if (!result.valid) {
      res.status(401).json({ valid: false, error: 'Invalid or expired key' });
      return;
    }
    res.json({
      valid: true,
      expiresAt: result.expiresAt,
      serverNow: result.serverNow,
    });
  });

  app.post('/api/access/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    revokeUserSession(token);
    res.json({ ok: true });
  });

  // =========================================================
  // ADMIN AUTH & KEY MANAGEMENT ROUTES
  // =========================================================
  app.get('/api/admin/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getAdminAuthMode());
  });

  app.post('/api/admin/setup', (req: Request, res: Response) => {
    const ip = getClientIp(req);
    const bucket = `admin_setup:${ip}`;
    if (!checkRateLimit(bucket)) {
      res.status(429).json({ error: 'Too many attempts. Please try again later.' });
      return;
    }

    const adminKey =
      typeof req.body?.adminKey === 'string' ? req.body.adminKey : '';
    const claim = claimInitialAdminKey(adminKey);
    if (!claim.ok) {
      recordFailedAttempt(bucket);
      res.status(400).json({ error: claim.error });
      return;
    }

    clearFailedAttempts(bucket);
    const session = createAdminSession();
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      mode: getAdminAuthMode().mode,
    });
  });

  app.post('/api/admin/login', (req: Request, res: Response) => {
    const ip = getClientIp(req);
    const bucket = `admin_login:${ip}`;
    if (!checkRateLimit(bucket)) {
      res.status(429).json({ error: 'Too many attempts. Please try again later.' });
      return;
    }

    const mode = getAdminAuthMode();
    if (!mode.configured) {
      res.status(409).json({ error: 'Admin key has not been set up yet.' });
      return;
    }

    const adminKey =
      typeof req.body?.adminKey === 'string' ? req.body.adminKey : '';
    if (!verifyAdminKey(adminKey)) {
      recordFailedAttempt(bucket);
      res.status(401).json({ error: 'Wrong admin key.' });
      return;
    }

    clearFailedAttempts(bucket);
    const session = createAdminSession();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      mode: mode.mode,
    });
  });

  app.post('/api/admin/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    revokeAdminSession(token);
    res.json({ ok: true });
  });

  app.get('/api/admin/keys', requireAdminAuth, (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      keys: listAccessKeys(),
      serverNow: Date.now(),
    });
  });

  app.post('/api/admin/keys', requireAdminAuth, (req: Request, res: Response) => {
    const duration = req.body?.duration;
    if (!isValidDuration(duration)) {
      res.status(400).json({ error: 'Please select a valid key duration.' });
      return;
    }

    const customKey =
      typeof req.body?.customKey === 'string' ? req.body.customKey : undefined;

    const result = createAccessKey(duration, customKey);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({
      key: result.key,
      serverNow: Date.now(),
    });
  });

  app.patch(
    '/api/admin/keys/:id',
    requireAdminAuth,
    (req: Request, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid key ID.' });
        return;
      }

      const action = req.body?.action;
      if (action === 'disable' || action === 'enable') {
        const result = toggleAccessKeyDisabled(id, action === 'disable');
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        res.json({ key: result.key, serverNow: Date.now() });
        return;
      }

      if (action === 'extend') {
        const duration = req.body?.duration;
        if (!isValidDuration(duration)) {
          res.status(400).json({ error: 'Please select a valid duration.' });
          return;
        }
        const result = extendAccessKey(id, duration);
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        res.json({ key: result.key, serverNow: Date.now() });
        return;
      }

      res.status(400).json({ error: 'Invalid action.' });
    },
  );

  app.delete(
    '/api/admin/keys/:id',
    requireAdminAuth,
    (req: Request, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid key ID.' });
        return;
      }

      const deleted = deleteAccessKey(id);
      if (!deleted) {
        res.status(404).json({ error: 'Access key not found.' });
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, id });
    },
  );

  // =========================================================
  // PROTECTED TIKTOK PROFILE LOOKUP ROUTES
  // =========================================================
  app.get(
    '/api/tiktok-profile',
    requireDemoOrAdminAuth,
    async (req: Request, res: Response) => {
      const username = normalizeUsername(req.query.username);
      if (!username) {
        res.status(400).json({
          error: 'Please enter a valid TikTok username.',
        });
        return;
      }

      const result = await fetchTikTokProfile(username);

      if (result.status === 'not_found') {
        res.status(404).json({ error: 'TikTok user not found.' });
        return;
      }

      if (result.status === 'unavailable') {
        res.status(503).json({ error: result.message });
        return;
      }

      res.setHeader('Cache-Control', 'private, max-age=300');
      res.json(result.profile);
    },
  );

  app.get(
    '/api/tiktok-avatar',
    requireDemoOrAdminAuth,
    async (req: Request, res: Response) => {
      const username = normalizeUsername(req.query.username);
      if (!username) {
        res.status(400).json({ error: 'Invalid username.' });
        return;
      }

      const key = username.toLowerCase();

      const cachedBytes = getBoundedCache(avatarBytesCache, key);
      if (cachedBytes) {
        res.setHeader('Content-Type', cachedBytes.contentType);
        res.setHeader('Cache-Control', 'private, max-age=1800');
        res.send(cachedBytes.buffer);
        return;
      }

      let avatarUrl = getBoundedCache(avatarSourceCache, key);
      let resolvedKey = key;

      if (!avatarUrl) {
        const lookup = await fetchTikTokProfile(username);
        if (lookup.status !== 'ok' || !lookup.rawAvatarUrl) {
          res.status(404).end();
          return;
        }
        avatarUrl = lookup.rawAvatarUrl;
        resolvedKey = lookup.profile.username.toLowerCase();
        const warmed = getBoundedCache(avatarBytesCache, resolvedKey);
        if (warmed) {
          res.setHeader('Content-Type', warmed.contentType);
          res.setHeader('Cache-Control', 'private, max-age=1800');
          res.send(warmed.buffer);
          return;
        }
      }

      const fetched = await fetchAvatarBytes(resolvedKey, avatarUrl);
      if (!fetched) {
        res.status(502).end();
        return;
      }

      res.setHeader('Content-Type', fetched.contentType);
      res.setHeader('Cache-Control', 'private, max-age=1800');
      res.send(fetched.buffer);
    },
  );

  return app;
}
