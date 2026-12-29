/**
 * Lightweight, zero-dependency sliding-window rate limiter for Express routes.
 *
 * Security notes:
 * - Bounds brute-force login attempts, AI extraction abuse, and public endpoint scraping.
 * - Uses an in-memory Map with periodic pruning so memory remains bounded.
 * - Note: Single-instance in-memory state resets on process restart. For multi-instance
 *   deployments, back rate limiting with a shared store (e.g. Redis) or edge WAF.
 */

import type { Request } from 'express';

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface SlidingWindowRateLimiter {
  check(key: string, nowMs?: number): RateLimitDecision;
  reset(): void;
  size(): number;
}

function firstHeaderIp(header: string | string[] | undefined): string | null {
  if (!header) return null;
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return null;
  const first = raw.split(',')[0]?.trim() ?? '';
  if (!first || first.length > 64 || !/^[0-9a-fA-F.:]+$/.test(first)) return null;
  return first;
}

export function getClientIpKey(req: Pick<Request, 'ip' | 'headers' | 'socket'>): string {
  // Prefer Vercel's edge-set IP headers (cannot be spoofed by clients on Vercel),
  // then fall back to Express req.ip (uses trust proxy: 1) and socket address.
  const headers = req.headers ?? {};
  const vercelIp = firstHeaderIp(headers['x-vercel-forwarded-for']);
  if (vercelIp) return vercelIp;

  const realIp = firstHeaderIp(headers['x-real-ip']);
  if (realIp) return realIp;

  if (process.env.VERCEL === '1') {
    const forwardedIp = firstHeaderIp(headers['x-forwarded-for']);
    if (forwardedIp) return forwardedIp;
  }

  const ip = (req.ip ?? req.socket?.remoteAddress ?? 'unknown').trim();
  return ip || 'unknown';
}

export function createSlidingWindowRateLimiter(options: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
}): SlidingWindowRateLimiter {
  const { limit, windowMs, maxKeys = 10_000 } = options;
  const buckets = new Map<string, number[]>();
  let opsSincePrune = 0;

  function prune(nowMs: number): void {
    const cutoff = nowMs - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) buckets.delete(key);
      else buckets.set(key, fresh);
    }
    while (buckets.size > maxKeys) {
      const firstKey = buckets.keys().next().value;
      if (firstKey === undefined) break;
      buckets.delete(firstKey);
    }
  }

  return {
    check(rawKey: string, nowMs: number = Date.now()): RateLimitDecision {
      const key = rawKey.trim().toLowerCase() || 'unknown';
      opsSincePrune += 1;
      if (opsSincePrune >= 250 || buckets.size > maxKeys) {
        opsSincePrune = 0;
        prune(nowMs);
      }

      const cutoff = nowMs - windowMs;
      const existing = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);

      if (existing.length >= limit) {
        buckets.set(key, existing);
        const oldest = existing[0] ?? nowMs;
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
        return {
          allowed: false,
          limit,
          remaining: 0,
          retryAfterSeconds,
        };
      }

      existing.push(nowMs);
      buckets.set(key, existing);
      return {
        allowed: true,
        limit,
        remaining: Math.max(0, limit - existing.length),
        retryAfterSeconds: 0,
      };
    },
    reset(): void {
      buckets.clear();
      opsSincePrune = 0;
    },
    size(): number {
      return buckets.size;
    },
  };
}
