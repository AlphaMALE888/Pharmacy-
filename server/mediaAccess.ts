/**
 * Server-verified access gate for private-by-default Supabase Storage buckets.
 *
 * All buckets remain public = false (Migration 0003).
 * Public downloads (especially price-list-docs) MUST pass through this gate to verify:
 *   1. Valid bucket (never 'private-docs' for public access)
 *   2. Valid UUID pharmacy_id prefix with zero path traversal ('..', '\', null bytes)
 *   3. Exact database record match proving publication status ('published' / is_published / show_publicly)
 *   4. Short-lived signed URL TTL (60 seconds max for public documents)
 */

export const ALLOWED_PUBLIC_BUCKETS = new Set([
  'pharmacy-logos',
  'pharmacist-photos',
  'medicine-images',
  'price-list-docs',
]);

export const MAX_PUBLIC_SIGNED_URL_SECONDS = 60;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_FILENAME_REGEX = /^[a-z0-9][a-z0-9._-]{0,120}$/i;
const FORBIDDEN_EXTENSIONS = /\.(svg|html?|xhtml|js|mjs|cjs|php|sh|exe|bat|cmd)$/i;

export interface StorageAccessCheck {
  allowed: boolean;
  status: 200 | 400 | 403 | 404;
  reason: string | null;
  signedUrlTtlSeconds: number;
}

/**
 * Validates that a storage object path belongs to the expected pharmacy UUID folder,
 * contains no traversal segments, and uses a safe non-executable filename.
 */
export function validateTenantStoragePath(
  bucket: string,
  expectedPharmacyId: string,
  storagePath: string | null | undefined,
  options: { isPublicRequest: boolean }
): { valid: boolean; reason: string | null } {
  if (options.isPublicRequest && !ALLOWED_PUBLIC_BUCKETS.has(bucket)) {
    return { valid: false, reason: 'Bucket is private and cannot be accessed publicly.' };
  }

  if (!UUID_REGEX.test(expectedPharmacyId)) {
    return { valid: false, reason: 'Invalid pharmacy identifier.' };
  }

  if (!storagePath || storagePath.trim() === '') {
    return { valid: false, reason: 'Missing storage path.' };
  }

  if (
    storagePath.includes('..') ||
    storagePath.includes('\\') ||
    storagePath.includes('\0') ||
    storagePath.startsWith('/')
  ) {
    return { valid: false, reason: 'Invalid storage path.' };
  }

  const segments = storagePath.split('/');
  if (segments.length !== 2) {
    return { valid: false, reason: 'Storage path must follow <pharmacy_id>/<filename> format.' };
  }

  const [folderId, filename] = segments;
  if (folderId.toLowerCase() !== expectedPharmacyId.toLowerCase()) {
    return { valid: false, reason: 'Storage path does not match the requested pharmacy.' };
  }

  if (!SAFE_FILENAME_REGEX.test(filename) || FORBIDDEN_EXTENSIONS.test(filename)) {
    return { valid: false, reason: 'Disallowed filename or file type.' };
  }

  return { valid: true, reason: null };
}

/**
 * Validates that a pharmacy's public profile has been explicitly published.
 */
export function canExposePharmacyProfile(params: {
  pharmacyIsPublished: boolean;
  rowPharmacyId: string;
  requestedPharmacyId: string;
}): boolean {
  return (
    params.pharmacyIsPublished === true &&
    params.rowPharmacyId.toLowerCase() === params.requestedPharmacyId.toLowerCase()
  );
}

/**
 * Decides whether a public visitor may download a price-list document.
 * Requires pharmacyIsPublished === true, status === 'published', matching pharmacy_id,
 * valid private-bucket path, and returns a short-lived signed URL TTL (60s).
 */
export function authorizePublicPriceListDownload(record: {
  pharmacyId: string;
  requestedPharmacyId: string;
  pharmacyIsPublished: boolean;
  status: 'draft' | 'published' | 'archived';
  filePath: string | null;
  bucket?: string;
}): StorageAccessCheck {
  const bucket = record.bucket ?? 'price-list-docs';

  if (bucket !== 'price-list-docs') {
    return {
      allowed: false,
      status: 403,
      reason: 'Invalid document bucket.',
      signedUrlTtlSeconds: 0,
    };
  }

  if (record.pharmacyId.toLowerCase() !== record.requestedPharmacyId.toLowerCase()) {
    return {
      allowed: false,
      status: 404,
      reason: 'Document not found.',
      signedUrlTtlSeconds: 0,
    };
  }

  if (record.pharmacyIsPublished !== true) {
    return {
      allowed: false,
      status: 403,
      reason: 'Pharmacy profile is not published.',
      signedUrlTtlSeconds: 0,
    };
  }

  if (record.status !== 'published') {
    return {
      allowed: false,
      status: 403,
      reason: 'Only published price-list documents are publicly downloadable.',
      signedUrlTtlSeconds: 0,
    };
  }

  const pathCheck = validateTenantStoragePath(
    bucket,
    record.requestedPharmacyId,
    record.filePath,
    { isPublicRequest: true }
  );
  if (!pathCheck.valid) {
    return {
      allowed: false,
      status: 400,
      reason: pathCheck.reason,
      signedUrlTtlSeconds: 0,
    };
  }

  return {
    allowed: true,
    status: 200,
    reason: null,
    signedUrlTtlSeconds: MAX_PUBLIC_SIGNED_URL_SECONDS,
  };
}

/**
 * Validates that a pharmacy's hospital pricing row is safe to expose publicly.
 */
export function canExposeHospitalPricingRow(params: {
  pharmacyIsPublished: boolean;
  pharmacyType: 'retail' | 'hospital';
  hospitalPricingPagePublished: boolean;
  rowIsPublished: boolean;
  rowPharmacyId: string;
  requestedPharmacyId: string;
}): boolean {
  return (
    params.pharmacyIsPublished === true &&
    params.pharmacyType === 'hospital' &&
    params.hospitalPricingPagePublished === true &&
    params.rowIsPublished === true &&
    params.rowPharmacyId.toLowerCase() === params.requestedPharmacyId.toLowerCase()
  );
}
