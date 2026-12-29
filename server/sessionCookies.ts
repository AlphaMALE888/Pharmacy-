/**
 * Server-managed HTTP-only session cookie encryption and CSRF verification.
 *
 * Security notes:
 * - Stores Supabase access + refresh tokens ONLY in encrypted, HTTP-only cookies
 *   so browser JavaScript, localStorage, and sessionStorage never hold raw tokens.
 * - Uses AES-256-GCM with a key derived from process.env.SESSION_SECRET when set,
 *   or an in-memory CSPRNG key generated per process (never hardcoded and never
 *   derived from SUPABASE_SERVICE_ROLE_KEY).
 * - Sets SameSite=None; Secure; Partitioned; Path=/ for compatibility with both
 *   HTTPS deployments and cross-site preview frames (CHIPS).
 */

import crypto from 'node:crypto';
import type { Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'pp_session';
export const CSRF_COOKIE_NAME = 'pp_csrf';

// Sliding cookie lifetime: 7 days; absolute hard ceiling: 30 days.
export const SESSION_SLIDING_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;
export const SESSION_ABSOLUTE_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 30;
// Refresh access token proactively when fewer than 120 seconds remain.
export const SESSION_REFRESH_LEEWAY_SECONDS = 120;

export interface SessionCookiePayload {
  at: string; // access_token
  rt: string; // refresh_token
  exp: number; // access token expiry epoch seconds
  iat: number; // original sign-in epoch milliseconds (enforces absolute max age)
}

const EPHEMERAL_SECRET = crypto.randomBytes(32);

function getSessionKey(): Buffer {
  const configured = (process.env.SESSION_SECRET ?? '').trim();
  if (configured.length >= 16) {
    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }
  return EPHEMERAL_SECRET;
}

export function isSessionSecretConfigured(): boolean {
  return (process.env.SESSION_SECRET ?? '').trim().length >= 16;
}

/**
 * Hard startup guard for production deployments: refuses to boot when
 * SESSION_SECRET is missing or shorter than 16 characters so sessions are
 * never signed with an ephemeral per-process key in production.
 */
export function assertProductionSessionSecretIfRequired(
  env: NodeJS.ProcessEnv = process.env
): void {
  if (env.NODE_ENV !== 'production') return;
  const secret = (env.SESSION_SECRET ?? '').trim();
  if (secret.length < 16) {
    throw new Error(
      'SESSION_SECRET must be set to at least 16 characters when NODE_ENV=production.'
    );
  }
}

export function encryptSessionPayload(payload: SessionCookiePayload): string {
  const key = getSessionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [
    iv.toString('base64url'),
    authTag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

export function decryptSessionPayload(token: string | null | undefined): SessionCookiePayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) return null;

  try {
    const key = getSessionKey();
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const ciphertext = Buffer.from(dataB64, 'base64url');

    if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
      return null;
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString('utf8')) as Partial<SessionCookiePayload>;

    if (
      typeof parsed.at !== 'string' ||
      !parsed.at ||
      typeof parsed.rt !== 'string' ||
      !parsed.rt ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      typeof parsed.iat !== 'number' ||
      !Number.isFinite(parsed.iat)
    ) {
      return null;
    }

    // Enforce absolute maximum session lifetime
    const nowMs = Date.now();
    if (nowMs - parsed.iat > SESSION_ABSOLUTE_MAX_AGE_MS || parsed.iat > nowMs + 60_000) {
      return null;
    }

    return {
      at: parsed.at,
      rt: parsed.rt,
      exp: parsed.exp,
      iat: parsed.iat,
    };
  } catch {
    return null;
  }
}

export function shouldRefreshSession(payload: SessionCookiePayload, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  return payload.exp - nowSeconds <= SESSION_REFRESH_LEEWAY_SECONDS;
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;

  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const rawName = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    if (!rawName) continue;
    try {
      out[rawName] = decodeURIComponent(rawValue);
    } catch {
      out[rawName] = rawValue;
    }
  }
  return out;
}

function appendSetCookie(res: Response, cookieLine: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', [cookieLine]);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing.map(String), cookieLine]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieLine]);
  }
}

export function buildCookieString(
  name: string,
  value: string,
  options: {
    httpOnly: boolean;
    maxAgeSeconds: number;
    secure?: boolean;
    partitioned?: boolean;
  }
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
    'SameSite=None',
  ];
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.secure !== false) parts.push('Secure');
  if (options.partitioned !== false) parts.push('Partitioned');
  return parts.join('; ');
}

export function shouldUseSecureCookie(req: Pick<Request, 'secure' | 'headers'>): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  if (forwardedProto === 'https') return true;
  if (req.secure) return true;
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').toLowerCase();
  // Chromium treats localhost / 127.0.0.1 as secure contexts, so Secure; SameSite=None works cleanly.
  if (host.startsWith('localhost') || host.startsWith('127.0.0.1')) return true;
  return process.env.NODE_ENV === 'production';
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function setSessionCookies(
  res: Response,
  req: Pick<Request, 'secure' | 'headers'>,
  payload: SessionCookiePayload,
  csrfToken?: string
): string {
  const secure = shouldUseSecureCookie(req);
  const encrypted = encryptSessionPayload(payload);
  appendSetCookie(
    res,
    buildCookieString(SESSION_COOKIE_NAME, encrypted, {
      httpOnly: true,
      maxAgeSeconds: SESSION_SLIDING_MAX_AGE_SECONDS,
      secure,
      partitioned: secure,
    })
  );

  const nextCsrf = csrfToken && csrfToken.length >= 16 ? csrfToken : generateCsrfToken();
  appendSetCookie(
    res,
    buildCookieString(CSRF_COOKIE_NAME, nextCsrf, {
      httpOnly: false,
      maxAgeSeconds: SESSION_SLIDING_MAX_AGE_SECONDS,
      secure,
      partitioned: secure,
    })
  );

  return nextCsrf;
}

export function ensureCsrfCookie(
  res: Response,
  req: Pick<Request, 'secure' | 'headers'>
): string {
  const cookies = parseCookieHeader(req.headers.cookie);
  const existing = cookies[CSRF_COOKIE_NAME];
  if (existing && /^[a-zA-Z0-9_-]{20,128}$/.test(existing)) {
    return existing;
  }
  const fresh = generateCsrfToken();
  const secure = shouldUseSecureCookie(req);
  appendSetCookie(
    res,
    buildCookieString(CSRF_COOKIE_NAME, fresh, {
      httpOnly: false,
      maxAgeSeconds: SESSION_SLIDING_MAX_AGE_SECONDS,
      secure,
      partitioned: secure,
    })
  );
  return fresh;
}

export function clearSessionCookies(
  res: Response,
  req: Pick<Request, 'secure' | 'headers'>
): void {
  const secure = shouldUseSecureCookie(req);
  appendSetCookie(
    res,
    buildCookieString(SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      maxAgeSeconds: 0,
      secure,
      partitioned: secure,
    })
  );
  appendSetCookie(
    res,
    buildCookieString(CSRF_COOKIE_NAME, '', {
      httpOnly: false,
      maxAgeSeconds: 0,
      secure,
      partitioned: secure,
    })
  );
}

export function getSessionPayloadFromRequest(req: Pick<Request, 'headers'>): SessionCookiePayload | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  return decryptSessionPayload(cookies[SESSION_COOKIE_NAME]);
}

export function getExpectedHost(req: Pick<Request, 'headers'>): string | null {
  const forwardedHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim().toLowerCase();
  const host = String(req.headers.host ?? '').trim().toLowerCase();
  return forwardedHost || host || null;
}

export function verifyOriginMatchesHost(req: Pick<Request, 'headers'>): {
  ok: boolean;
  reason: string | null;
} {
  const originHeader = req.headers.origin;
  if (!originHeader || typeof originHeader !== 'string') {
    return { ok: true, reason: null };
  }
  if (originHeader === 'null') {
    return { ok: false, reason: 'Invalid request origin.' };
  }

  let originHost: string;
  try {
    originHost = new URL(originHeader).host.toLowerCase();
  } catch {
    return { ok: false, reason: 'Malformed request origin.' };
  }

  const expectedHost = getExpectedHost(req);
  if (!expectedHost || originHost !== expectedHost) {
    return { ok: false, reason: 'Cross-site request rejected.' };
  }

  return { ok: true, reason: null };
}

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies CSRF protection for state-changing requests authenticated via cookies.
 * Checks:
 *  1. Origin header (when present) matches X-Forwarded-Host / Host.
 *  2. Either a matching double-submit X-CSRF-Token header vs pp_csrf cookie
 *     (mandatory whenever the session cookie is present), OR Origin matches Host
 *     with X-Requested-With: fetch on pre-session auth endpoints (e.g. /login).
 */
export function verifyCsrfForMutation(
  req: Pick<Request, 'headers'>,
  options: { requireToken: boolean }
): { ok: boolean; reason: string | null } {
  const originCheck = verifyOriginMatchesHost(req);
  if (!originCheck.ok) {
    return originCheck;
  }

  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieToken = cookies[CSRF_COOKIE_NAME] ?? '';
  const headerToken = String(req.headers['x-csrf-token'] ?? '').trim();

  if (options.requireToken) {
    if (!cookieToken || !headerToken || !timingSafeEquals(cookieToken, headerToken)) {
      return {
        ok: false,
        reason: 'Missing or invalid security token. Please reload the page and try again.',
      };
    }
    return { ok: true, reason: null };
  }

  // For pre-session login: require either matching CSRF header or custom fetch header + matching Origin
  if (cookieToken && headerToken) {
    if (!timingSafeEquals(cookieToken, headerToken)) {
      return {
        ok: false,
        reason: 'Invalid security token. Please reload the page and try again.',
      };
    }
    return { ok: true, reason: null };
  }

  const requestedWith = String(req.headers['x-requested-with'] ?? '').trim().toLowerCase();
  if (requestedWith !== 'fetch') {
    return {
      ok: false,
      reason: 'Request blocked by CSRF protection.',
    };
  }

  return { ok: true, reason: null };
}
