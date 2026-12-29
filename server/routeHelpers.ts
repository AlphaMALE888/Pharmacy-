/**
 * Pure validation and sanitization helpers shared by Express routes and unit tests.
 * Zero framework or database dependencies so every rule is deterministically testable.
 */

import { normalizeHttpUrl } from '../shared/siteUrl.js';
import type { Capability, AuthenticatedActor } from './authz.js';
import { authorizeCapability } from './authz.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
const POSTAL_CODE_REGEX = /^[0-9]{6}$/;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

/**
 * Normalizes an optional Indian postal code (PIN).
 * Converts undefined, null, empty strings, and whitespace-only strings to null.
 * Returns the trimmed string otherwise so callers can validate 6 digits explicitly.
 */
export function normalizePostalCode(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function isValidPostalCode(value: unknown): value is string {
  return typeof value === 'string' && POSTAL_CODE_REGEX.test(value.trim());
}

export function isValidPharmacySlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_REGEX.test(value.trim().toLowerCase());
}

export function normalizeSlug(value: string): string {
  return value.trim().toLowerCase();
}

export function extractBearerToken(authorizationHeader: string | string[] | undefined): string | null {
  const raw = Array.isArray(authorizationHeader) ? authorizationHeader[0] : authorizationHeader;
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.match(/^Bearer\s+(\S+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  if (token.length < 20 || token.length > 4096) return null;
  return token;
}

export function sanitizeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Validate scheme via shared helper first
  if (!normalizeHttpUrl(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function sanitizeText(raw: unknown, maxLength: number): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, maxLength);
}

export function sanitizeBoolean(raw: unknown): boolean | null {
  if (typeof raw !== 'boolean') return null;
  return raw;
}

export function sanitizeSupabaseErrorMessage(err: unknown, fallback: string): string {
  if (!err || typeof err !== 'object') return fallback;
  const record = err as { code?: unknown; message?: unknown };
  const code = typeof record.code === 'string' ? record.code : '';
  // Map safe PostgreSQL constraint/trigger errors to user-facing messages
  if (code === '23505') return 'A record with this unique identifier already exists.';
  if (code === '23503') return 'The referenced record does not exist or belongs to another pharmacy.';
  if (code === '23514') return 'One or more field values did not pass database validation.';
  if (code === '42501') return 'You do not have permission to perform this action.';
  if (code === 'P0001' && typeof record.message === 'string') {
    const clean = record.message.trim();
    if (clean.length > 0 && clean.length <= 240) {
      return clean;
    }
  }
  return fallback;
}

const PHARMACY_WRITABLE_PROFILE_FIELDS = new Set([
  'name',
  'pharmacy_type',
  'licence_holder_name',
  'address_line1',
  'address_line2',
  'locality',
  'city',
  'district',
  'state',
  'postal_code',
  'phone',
  'email',
  'introduction',
  'operating_hours',
  'map_url',
  'map_embed_url',
  'public_url',
  'seo_title',
  'seo_description',
  'hospital_pricing_published',
  'show_public_quantities',
  'legal_citation_note',
  'is_published',
  'page_visibility',
]);

export function pickPharmacyCreateFields(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(body)) {
    if (key === 'slug' || key === 'is_published' || key === 'published_at' || key === 'published_by') {
      out[key] = body[key];
      continue;
    }
    if (PHARMACY_WRITABLE_PROFILE_FIELDS.has(key)) {
      out[key] = body[key];
    }
  }
  return out;
}

export function pickPharmacyPatchFields(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(body)) {
    if (
      key === 'published_at' ||
      key === 'published_by' ||
      key === 'id' ||
      key === 'is_primary' ||
      key === 'is_demo' ||
      key === 'created_at' ||
      PHARMACY_WRITABLE_PROFILE_FIELDS.has(key)
    ) {
      out[key] = body[key];
    }
  }
  return out;
}

const ALL_CAPABILITIES: Capability[] = [
  'pharmacy:create',
  'pharmacy:update',
  'pharmacy:publish',
  'pharmacy:view',
  'users:manage',
  'users:provision_owner',
  'pharmacist:create',
  'pharmacist:update_any',
  'pharmacist:update_self',
  'pharmacist:publish',
  'pharmacist:delete',
  'licences:write',
  'medicines:write',
  'medicines:delete',
  'stock:publish',
  'price_list:draft',
  'price_list:publish',
  'price_list:delete',
  'hospital_pricing:draft',
  'hospital_pricing:publish',
  'compliance:verify',
  'compliance:note',
  'qr:generate',
  'qr:download',
  'activity:view_all',
  'activity:view_pharmacy',
  'activity:view_own',
];

export function computeCapabilitiesForPharmacy(
  actor: AuthenticatedActor,
  pharmacyId: string | null
): Capability[] {
  return ALL_CAPABILITIES.filter(
    (cap) => authorizeCapability(actor, cap, { pharmacyId }).allowed
  );
}

export interface PharmacyOverviewCounts {
  licencesTotal: number;
  licencesPublished: number;
  pharmacistsTotal: number;
  pharmacistsPublished: number;
  medicinesActive: number;
  medicinesPublic: number;
  priceListsPublished: number;
  hospitalPricingPublished: number;
  complianceTotal: number;
  complianceVerified: number;
  complianceNeedsReview: number;
  compliancePending: number;
}

export function summarizeComplianceStatuses(
  items: Array<{ manual_status?: string | null; is_hospital_only?: boolean | null }>,
  pharmacyType: 'retail' | 'hospital'
): { total: number; verified: number; needsReview: number; pending: number } {
  const applicable = items.filter((item) =>
    pharmacyType === 'hospital' ? true : !item.is_hospital_only
  );
  let verified = 0;
  let needsReview = 0;
  let pending = 0;
  for (const item of applicable) {
    if (item.manual_status === 'verified') verified += 1;
    else if (item.manual_status === 'needs_review') needsReview += 1;
    else pending += 1;
  }
  return { total: applicable.length, verified, needsReview, pending };
}

export function safeCsvErrorHint(message: string): string {
  return message.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
}
