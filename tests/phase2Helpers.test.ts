import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCapabilitiesForPharmacy,
  extractBearerToken,
  isValidPharmacySlug,
  isValidPostalCode,
  isValidUuid,
  normalizePostalCode,
  pickPharmacyCreateFields,
  pickPharmacyPatchFields,
  sanitizeExternalUrl,
  sanitizeSupabaseErrorMessage,
  summarizeComplianceStatuses,
} from '../server/routeHelpers';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthenticatedActor } from '../server/authz';

test('isValidUuid accepts v4 UUIDs and rejects malformed values', () => {
  assert.equal(isValidUuid('123e4567-e89b-12d3-a456-426614174000'), true);
  assert.equal(isValidUuid('not-a-uuid'), false);
  assert.equal(isValidUuid('../123e4567-e89b-12d3-a456-426614174000'), false);
  assert.equal(isValidUuid(null), false);
});

test('isValidPharmacySlug enforces lowercase alphanumeric hyphen slugs', () => {
  assert.equal(isValidPharmacySlug('shree-ganesh-lucknow'), true);
  assert.equal(isValidPharmacySlug('up-med-01'), true);
  assert.equal(isValidPharmacySlug('-leading-hyphen'), false);
  assert.equal(isValidPharmacySlug('has space'), false);
  assert.equal(isValidPharmacySlug('../admin'), false);
  assert.equal(isValidPharmacySlug('a'), true);
});

test('extractBearerToken extracts valid tokens and rejects malformed headers', () => {
  const sample = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.validtokenpayload12345';
  assert.equal(extractBearerToken(`Bearer ${sample}`), sample);
  assert.equal(extractBearerToken(`bearer ${sample}`), sample);
  assert.equal(extractBearerToken('Basic abcdefghijklmnopqrst'), null);
  assert.equal(extractBearerToken('Bearer short'), null);
  assert.equal(extractBearerToken(undefined), null);
});

test('sanitizeExternalUrl preserves safe query params and blocks javascript:/data: URLs', () => {
  assert.equal(sanitizeExternalUrl('https://maps.google.com/?q=Lucknow'), 'https://maps.google.com/?q=Lucknow');
  assert.equal(sanitizeExternalUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeExternalUrl(''), null);
});

test('sanitizeSupabaseErrorMessage maps known codes safely without leaking internals', () => {
  assert.equal(
    sanitizeSupabaseErrorMessage({ code: '23505', message: 'duplicate key raw detail' }, 'Fallback'),
    'A record with this unique identifier already exists.'
  );
  assert.equal(
    sanitizeSupabaseErrorMessage({ code: 'P0001', message: 'Only a Pharmacy Owner can verify.' }, 'Fallback'),
    'Only a Pharmacy Owner can verify.'
  );
  assert.equal(
    sanitizeSupabaseErrorMessage({ code: 'XX000', message: 'internal stack trace secret' }, 'Fallback'),
    'Fallback'
  );
});

test('pickPharmacyCreateFields preserves publication metadata keys so validators reject them explicitly', () => {
  const picked = pickPharmacyCreateFields({
    name: 'Test Store',
    slug: 'test-store',
    is_published: true,
    published_at: '2026-01-01T00:00:00Z',
    published_by: '11111111-1111-1111-1111-111111111111',
    evil_injected_column: 'drop',
  });
  assert.equal(picked.is_published, true);
  assert.equal(picked.published_at, '2026-01-01T00:00:00Z');
  assert.equal('evil_injected_column' in picked, false);
});

test('pickPharmacyPatchFields strips unknown columns while keeping protected keys for explicit rejection', () => {
  const picked = pickPharmacyPatchFields({
    name: 'Updated Name',
    published_at: '2026-01-01T00:00:00Z',
    unknown_field: 123,
  });
  assert.equal(picked.name, 'Updated Name');
  assert.equal(picked.published_at, '2026-01-01T00:00:00Z');
  assert.equal('unknown_field' in picked, false);
});

test('summarizeComplianceStatuses excludes hospital-only items in retail mode', () => {
  const items = [
    { manual_status: 'verified', is_hospital_only: false },
    { manual_status: 'needs_review', is_hospital_only: false },
    { manual_status: 'not_verified', is_hospital_only: false },
    { manual_status: 'verified', is_hospital_only: true },
  ];
  assert.deepEqual(summarizeComplianceStatuses(items, 'retail'), {
    total: 3,
    verified: 1,
    needsReview: 1,
    pending: 1,
  });
  assert.deepEqual(summarizeComplianceStatuses(items, 'hospital'), {
    total: 4,
    verified: 2,
    needsReview: 1,
    pending: 1,
  });
});

test('normalizePostalCode converts empty/whitespace to null and validates 6-digit PINs (SEC-H2)', () => {
  assert.equal(normalizePostalCode(undefined), null);
  assert.equal(normalizePostalCode(null), null);
  assert.equal(normalizePostalCode(''), null);
  assert.equal(normalizePostalCode('   '), null);
  assert.equal(normalizePostalCode(' 226001 '), '226001');
  assert.equal(normalizePostalCode('12345'), '12345');

  assert.equal(isValidPostalCode('226001'), true);
  assert.equal(isValidPostalCode('12345'), false);
  assert.equal(isValidPostalCode('1234567'), false);
  assert.equal(isValidPostalCode('22600A'), false);
  assert.equal(isValidPostalCode(''), false);
  assert.equal(isValidPostalCode(null), false);
});

test('routes enforce SEC-H1 (not_verified), SEC-H2 (PIN before publish), and SEC-L8 (sub-query errors)', () => {
  const routes = fs.readFileSync(path.resolve(process.cwd(), 'server/httpRoutes.ts'), 'utf8');
  assert.match(routes, /nextStatus !== 'not_verified'/);
  assert.doesNotMatch(routes, /nextStatus !== 'pending'/);
  assert.match(routes, /postal_code:\s*postalCode,/);
  assert.doesNotMatch(routes, /postal_code:\s*postalCode \?\? ''/);
  assert.match(routes, /effectivePublished === true && !isValidPostalCode\(effectivePostalCode\)/);
  assert.match(routes, /const subError =\s*licencesRes\.error \|\|/);
  assert.match(routes, /res\.status\(503\)\.json/);
});

test('computeCapabilitiesForPharmacy respects role boundaries', () => {
  const pharmacyId = '11111111-1111-1111-1111-111111111111';
  const pharmacist: AuthenticatedActor = {
    userId: '22222222-2222-2222-2222-222222222222',
    email: 'pharm@example.in',
    isActive: true,
    roles: [
      {
        pharmacyId,
        role: 'pharmacist',
        canPublishWeeklyStock: false,
        isActive: true,
      },
    ],
  };

  const caps = computeCapabilitiesForPharmacy(pharmacist, pharmacyId);
  assert.equal(caps.includes('compliance:note'), true);
  assert.equal(caps.includes('compliance:verify'), false);
  assert.equal(caps.includes('pharmacy:publish'), false);
  assert.equal(caps.includes('pharmacy:create'), false);
});
