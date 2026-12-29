/**
 * Server-side security controls for the AI medicine-pack scanner:
 *  1. HMAC-SHA256 signed, single-use scan-session tokens binding the server's
 *     original extraction, low-confidence fields, conflict fields, userId, and
 *     pharmacyId (prevents client tampering or forging confirmations).
 *  2. Per-user burst rate limiter (10 scans / 60s sliding window, in-memory).
 *  3. Per-pharmacy daily scan cap (100 scans / IST day, persisted via activity_logs).
 *  4. Original-vs-corrected field diff builder for append-only audit logs.
 *
 * Security invariants:
 * - Signing key uses SCAN_TOKEN_SECRET (>=16 chars), else SESSION_SECRET (>=16 chars)
 *   with domain separation ('medicine-scan-token-v1'), else an ephemeral CSPRNG key.
 * - Never derives from SUPABASE_SERVICE_ROLE_KEY or any hardcoded secret.
 * - Note: Burst limiter and consumed scanId set are single-instance in-memory stores
 *   and reset on server restart; the daily per-pharmacy cap is persisted in PostgreSQL.
 */

import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  SCANNED_FIELD_KEYS,
  type MedicineScanExtraction,
  type ScannedFieldKey,
} from '../shared/medicineScanHelpers.js';

export const SCAN_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
export const USER_SCAN_BURST_LIMIT = 10;
export const USER_SCAN_BURST_WINDOW_MS = 60 * 1000;
export const PHARMACY_SCAN_DAILY_LIMIT = 100;

const TOKEN_VERSION = 'ms1';
const DOMAIN_TAG = 'medicine-scan-token-v1';
const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const MAX_CONSUMED_CACHE = 5_000;
const consumedScanIds = new Map<string, number>(); // scanId -> expSec
const userScanTimestamps = new Map<string, number[]>(); // userId -> epoch ms[]

export interface ScanSessionPayload {
  v: typeof TOKEN_VERSION;
  scanId: string;
  userId: string;
  pharmacyId: string;
  iat: number;
  exp: number;
  originalHash: string;
  originalValues: Record<ScannedFieldKey, string>;
  lowConfidenceFields: ScannedFieldKey[];
  conflictFields: ScannedFieldKey[];
  derivedDateFields?: ScannedFieldKey[];
  originalPrintedDates?: Partial<Record<ScannedFieldKey, string>>;
}

export type VerifyScanTokenResult =
  | { ok: true; payload: ScanSessionPayload }
  | {
      ok: false;
      status: 400 | 401 | 403 | 409;
      code:
        | 'token_missing'
        | 'token_invalid'
        | 'token_expired'
        | 'token_user_mismatch'
        | 'token_pharmacy_mismatch'
        | 'token_replayed';
      error: string;
    };

export interface FieldChangeEntry {
  field: ScannedFieldKey;
  originalValue: string;
  correctedValue: string;
}

export interface BurstRateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface DailyCapResult {
  allowed: boolean;
  limit: number;
  used: number;
  remaining: number;
  resetAtIso: string;
  error: string | null;
}

function getSigningKey(): Buffer {
  const scanSecret = (process.env.SCAN_TOKEN_SECRET ?? '').trim();
  const baseSecret =
    scanSecret.length >= 16
      ? scanSecret
      : (process.env.SESSION_SECRET ?? '').trim().length >= 16
        ? (process.env.SESSION_SECRET ?? '').trim()
        : null;

  if (!baseSecret) {
    return crypto.createHmac('sha256', EPHEMERAL_FALLBACK_KEY).update(DOMAIN_TAG).digest();
  }
  return crypto.createHmac('sha256', baseSecret).update(DOMAIN_TAG).digest();
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): Buffer | null {
  if (!input || !/^[A-Za-z0-9\-_]+$/.test(input)) return null;
  try {
    return Buffer.from(input, 'base64url');
  } catch {
    return null;
  }
}

export function buildCanonicalOriginalValues(
  extraction: MedicineScanExtraction
): Record<ScannedFieldKey, string> {
  const out = {} as Record<ScannedFieldKey, string>;
  for (const key of SCANNED_FIELD_KEYS) {
    out[key] = (extraction.fields[key]?.value ?? '').trim();
  }
  return out;
}

export function computeExtractionHash(values: Record<ScannedFieldKey, string>): string {
  const ordered: Record<string, string> = {};
  for (const key of SCANNED_FIELD_KEYS) {
    ordered[key] = values[key] ?? '';
  }
  return crypto.createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

function signSegment(payloadB64: string): string {
  return crypto.createHmac('sha256', getSigningKey()).update(payloadB64).digest('base64url');
}

function pruneConsumedCache(nowSec: number): void {
  if (consumedScanIds.size < MAX_CONSUMED_CACHE) return;
  for (const [id, exp] of consumedScanIds.entries()) {
    if (exp <= nowSec) consumedScanIds.delete(id);
  }
  // If still full, drop oldest entries
  while (consumedScanIds.size >= MAX_CONSUMED_CACHE) {
    const firstKey = consumedScanIds.keys().next().value;
    if (!firstKey) break;
    consumedScanIds.delete(firstKey);
  }
}

export function isScanSessionConsumed(scanId: string, nowSec: number = Math.floor(Date.now() / 1000)): boolean {
  const exp = consumedScanIds.get(scanId);
  if (exp === undefined) return false;
  if (exp <= nowSec) {
    consumedScanIds.delete(scanId);
    return false;
  }
  return true;
}

export function consumeScanSessionId(scanId: string, expSec: number, nowSec: number = Math.floor(Date.now() / 1000)): void {
  pruneConsumedCache(nowSec);
  consumedScanIds.set(scanId, expSec);
}

/**
 * Issues a signed token binding the exact AI extraction to this user and pharmacy.
 */
export function issueScanSessionToken(params: {
  userId: string;
  pharmacyId: string;
  extraction: MedicineScanExtraction;
  nowMs?: number;
  ttlSeconds?: number;
  scanId?: string;
}): { token: string; payload: ScanSessionPayload } {
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttl = params.ttlSeconds ?? SCAN_TOKEN_TTL_SECONDS;
  const originalValues = buildCanonicalOriginalValues(params.extraction);
  const lowConfidenceFields = SCANNED_FIELD_KEYS.filter(
    (k) => params.extraction.fields[k]?.confidence === 'low'
  );
  const conflictFields = SCANNED_FIELD_KEYS.filter(
    (k) => params.extraction.fields[k]?.conflictDetected === true
  );
  const derivedDateFields = SCANNED_FIELD_KEYS.filter(
    (k) => params.extraction.fields[k]?.derivedFromMonthYear === true
  );
  const originalPrintedDates: Partial<Record<ScannedFieldKey, string>> = {};
  for (const key of derivedDateFields) {
    const printed =
      (params.extraction.fields[key]?.exactPrintedText ||
        params.extraction.fields[key]?.rawPrinted ||
        '').trim();
    if (printed) originalPrintedDates[key] = printed;
  }

  const payload: ScanSessionPayload = {
    v: TOKEN_VERSION,
    scanId: params.scanId ?? crypto.randomUUID(),
    userId: params.userId,
    pharmacyId: params.pharmacyId,
    iat: nowSec,
    exp: nowSec + ttl,
    originalHash: computeExtractionHash(originalValues),
    originalValues,
    lowConfidenceFields,
    conflictFields,
    derivedDateFields,
    originalPrintedDates,
  };

  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const sig = signSegment(payloadB64);
  return {
    token: `${TOKEN_VERSION}.${payloadB64}.${sig}`,
    payload,
  };
}

/**
 * Verifies signature, integrity, expiry, actor/pharmacy scope, and single-use replay status.
 */
export function verifyScanSessionToken(params: {
  token: unknown;
  userId: string;
  pharmacyId: string;
  nowMs?: number;
}): VerifyScanTokenResult {
  if (typeof params.token !== 'string' || !params.token.trim()) {
    return {
      ok: false,
      status: 400,
      code: 'token_missing',
      error: 'Missing scan verification token. Please re-scan the pack or choose manual entry.',
    };
  }

  const parts = params.token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) {
    return {
      ok: false,
      status: 401,
      code: 'token_invalid',
      error: 'Invalid scan verification token. Your photos and typed entries are kept — please re-scan or switch to manual entry.',
    };
  }

  const [, payloadB64, suppliedSig] = parts;
  const expectedSig = signSegment(payloadB64);
  const suppliedBuf = base64UrlDecode(suppliedSig);
  const expectedBuf = base64UrlDecode(expectedSig);

  if (!suppliedBuf || !expectedBuf || suppliedBuf.length !== expectedBuf.length) {
    return {
      ok: false,
      status: 401,
      code: 'token_invalid',
      error: 'Scan verification token signature is invalid. Please re-scan the pack.',
    };
  }

  if (!crypto.timingSafeEqual(suppliedBuf, expectedBuf)) {
    return {
      ok: false,
      status: 401,
      code: 'token_invalid',
      error: 'Scan verification token signature is invalid. Please re-scan the pack.',
    };
  }

  const rawPayload = base64UrlDecode(payloadB64);
  if (!rawPayload) {
    return {
      ok: false,
      status: 401,
      code: 'token_invalid',
      error: 'Scan verification token could not be decoded. Please re-scan the pack.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawPayload.toString('utf8'));
  } catch {
    return {
      ok: false,
      status: 401,
      code: 'token_invalid',
      error: 'Scan verification token is malformed. Please re-scan the pack.',
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      ok: false,
      status: 401,
      code: 'token_invalid',
      error: 'Scan verification token is malformed. Please re-scan the pack.',
    };
  }

  const rec = parsed as Partial<ScanSessionPayload>;
  if (
    rec.v !== TOKEN_VERSION ||
    typeof rec.scanId !== 'string' ||
    !rec.scanId ||
    typeof rec.userId !== 'string' ||
    typeof rec.pharmacyId !== 'string' ||
    typeof rec.iat !== 'number' ||
    typeof rec.exp !== 'number' ||
    typeof rec.originalHash !== 'string' ||
    !rec.originalValues ||
    typeof rec.originalValues !== 'object' ||
    !Array.isArray(rec.lowConfidenceFields) ||
    !Array.isArray(rec.conflictFields)
  ) {
    return {
      ok: false,
      status: 401,
      code: 'token_invalid',
      error: 'Scan verification token payload is incomplete. Please re-scan the pack.',
    };
  }

  // Re-verify canonical hash integrity
  const sanitizedOriginals = {} as Record<ScannedFieldKey, string>;
  for (const key of SCANNED_FIELD_KEYS) {
    const val = (rec.originalValues as Record<string, unknown>)[key];
    sanitizedOriginals[key] = typeof val === 'string' ? val : '';
  }
  if (computeExtractionHash(sanitizedOriginals) !== rec.originalHash) {
    return {
      ok: false,
      status: 401,
      code: 'token_invalid',
      error: 'Scan verification token integrity check failed. Please re-scan the pack.',
    };
  }

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (rec.exp <= nowSec) {
    return {
      ok: false,
      status: 401,
      code: 'token_expired',
      error: 'Your scan review session expired (15 minutes). Your typed entries and photos are kept — re-scan to refresh verification.',
    };
  }

  if (rec.userId !== params.userId) {
    return {
      ok: false,
      status: 403,
      code: 'token_user_mismatch',
      error: 'This scan session belongs to a different signed-in user.',
    };
  }

  if (rec.pharmacyId !== params.pharmacyId) {
    return {
      ok: false,
      status: 403,
      code: 'token_pharmacy_mismatch',
      error: 'This scan session belongs to a different pharmacy.',
    };
  }

  if (isScanSessionConsumed(rec.scanId, nowSec)) {
    return {
      ok: false,
      status: 409,
      code: 'token_replayed',
      error: 'This scan result was already saved. Re-scan the pack to add another record.',
    };
  }

  const validKeySet = new Set<string>(SCANNED_FIELD_KEYS);
  const payload: ScanSessionPayload = {
    v: TOKEN_VERSION,
    scanId: rec.scanId,
    userId: rec.userId,
    pharmacyId: rec.pharmacyId,
    iat: rec.iat,
    exp: rec.exp,
    originalHash: rec.originalHash,
    originalValues: sanitizedOriginals,
    lowConfidenceFields: rec.lowConfidenceFields.filter((k): k is ScannedFieldKey =>
      typeof k === 'string' && validKeySet.has(k)
    ),
    conflictFields: rec.conflictFields.filter((k): k is ScannedFieldKey =>
      typeof k === 'string' && validKeySet.has(k)
    ),
    derivedDateFields: Array.isArray(rec.derivedDateFields)
      ? rec.derivedDateFields.filter((k): k is ScannedFieldKey =>
          typeof k === 'string' && validKeySet.has(k)
        )
      : [],
    originalPrintedDates: (() => {
      const out: Partial<Record<ScannedFieldKey, string>> = {};
      if (rec.originalPrintedDates && typeof rec.originalPrintedDates === 'object') {
        for (const [k, v] of Object.entries(rec.originalPrintedDates)) {
          if (validKeySet.has(k) && typeof v === 'string' && v.trim()) {
            out[k as ScannedFieldKey] = v.trim();
          }
        }
      }
      return out;
    })(),
  };

  return { ok: true, payload };
}

/**
 * Sliding 60-second burst limiter per authenticated user (10 scans/min).
 * In-memory, single-instance; resets on server restart.
 */
export function checkAndRecordUserScanBurst(
  userId: string,
  nowMs: number = Date.now(),
  limit: number = USER_SCAN_BURST_LIMIT,
  windowMs: number = USER_SCAN_BURST_WINDOW_MS
): BurstRateLimitResult {
  const cutoff = nowMs - windowMs;
  const existing = (userScanTimestamps.get(userId) ?? []).filter((ts) => ts > cutoff);

  if (existing.length >= limit) {
    userScanTimestamps.set(userId, existing);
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
  userScanTimestamps.set(userId, existing);
  return {
    allowed: true,
    limit,
    remaining: Math.max(0, limit - existing.length),
    retryAfterSeconds: 0,
  };
}

/**
 * Computes UTC ISO bounds for the current calendar day in IST (Asia/Kolkata, UTC+05:30).
 */
export function getStartOfTodayIstIso(nowMs: number = Date.now()): string {
  const istDate = new Date(nowMs + IST_OFFSET_MS);
  const startUtcMs =
    Date.UTC(istDate.getUTCFullYear(), istDate.getUTCMonth(), istDate.getUTCDate(), 0, 0, 0, 0) -
    IST_OFFSET_MS;
  return new Date(startUtcMs).toISOString();
}

export function getNextMidnightIstIso(nowMs: number = Date.now()): string {
  const istDate = new Date(nowMs + IST_OFFSET_MS);
  const nextUtcMs =
    Date.UTC(istDate.getUTCFullYear(), istDate.getUTCMonth(), istDate.getUTCDate() + 1, 0, 0, 0, 0) -
    IST_OFFSET_MS;
  return new Date(nextUtcMs).toISOString();
}

/**
 * Counts today's completed or failed scans for a pharmacy from append-only activity_logs.
 * Does NOT count HTTP 429 rate-limited rejections.
 */
export async function checkPharmacyDailyScanCap(
  admin: Pick<SupabaseClient, 'from'>,
  pharmacyId: string,
  nowMs: number = Date.now(),
  limit: number = PHARMACY_SCAN_DAILY_LIMIT
): Promise<DailyCapResult> {
  const startIso = getStartOfTodayIstIso(nowMs);
  const resetAtIso = getNextMidnightIstIso(nowMs);

  const { count, error } = await admin
    .from('activity_logs')
    .select('id', { count: 'exact', head: true })
    .eq('pharmacy_id', pharmacyId)
    .eq('action', 'medicine_scan_attempted')
    .gte('created_at', startIso)
    .in('after_data->>status', ['completed', 'failed']);

  if (error) {
    console.error('[scanSecurity] daily cap check error:', error.code ?? 'unknown');
    // Fail closed so a transient DB error cannot bypass daily billing caps
    return {
      allowed: false,
      limit,
      used: limit,
      remaining: 0,
      resetAtIso,
      error: 'Could not verify daily AI scan quota right now. Please try again shortly or enter details manually.',
    };
  }

  const used = typeof count === 'number' ? count : 0;
  return {
    allowed: used < limit,
    limit,
    used,
    remaining: Math.max(0, limit - used),
    resetAtIso,
    error: null,
  };
}

/**
 * Computes field-level diff between the server-signed original extraction and
 * the final values saved by the authenticated user.
 */
export function computeFieldChanges(
  originalValues: Partial<Record<ScannedFieldKey, string>>,
  savedValues: Partial<Record<ScannedFieldKey, string | null | undefined>>
): FieldChangeEntry[] {
  const changes: FieldChangeEntry[] = [];
  for (const key of SCANNED_FIELD_KEYS) {
    const orig = (originalValues[key] ?? '').trim();
    const saved = (savedValues[key] ?? '').trim();
    if (orig !== saved) {
      changes.push({
        field: key,
        originalValue: orig,
        correctedValue: saved,
      });
    }
  }
  return changes;
}

/**
 * Test helper to clear in-memory burst/replay maps cleanly between test cases.
 */
export function __resetScanSecurityMemoryForTests(): void {
  consumedScanIds.clear();
  userScanTimestamps.clear();
}
