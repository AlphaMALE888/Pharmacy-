import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CSRF_COOKIE_NAME,
  SESSION_ABSOLUTE_MAX_AGE_MS,
  SESSION_COOKIE_NAME,
  buildCookieString,
  decryptSessionPayload,
  encryptSessionPayload,
  parseCookieHeader,
  shouldRefreshSession,
  verifyCsrfForMutation,
} from '../server/sessionCookies';
import {
  detectImageMimeType,
  extensionForImageMime,
  getLicenceRemovalWarnings,
  getPharmacistRemovalWarnings,
  getPharmacyRemovalWarnings,
  normalizeOperatingHoursForForm,
  validateLicenceInput,
  validateOperatingHours,
  validateOptionalEmail,
  validateOptionalPhone,
  validatePharmacistInput,
} from '../shared/pharmacyDetailsHelpers';
import { authorizeCapability, type AuthenticatedActor } from '../server/authz';
import { authorizePharmacistPhotoWrite } from '../server/detailsRoutes';
import { sanitizeSupabaseErrorMessage } from '../server/routeHelpers';

test('session cookie encrypts and decrypts payload cleanly', () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const original = {
    at: 'header.payload.signature',
    rt: 'refresh_token_value',
    exp: nowSec + 3600,
    iat: Date.now(),
  };

  const encrypted = encryptSessionPayload(original);
  assert.ok(!encrypted.includes('header.payload.signature'), 'raw access token must not appear in cookie');
  assert.ok(!encrypted.includes('refresh_token_value'), 'raw refresh token must not appear in cookie');

  const decrypted = decryptSessionPayload(encrypted);
  assert.deepEqual(decrypted, original);
});

test('session cookie rejects tampered ciphertext and expired absolute age', () => {
  const payload = {
    at: 'token-abc',
    rt: 'refresh-xyz',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Date.now(),
  };
  const encrypted = encryptSessionPayload(payload);
  const parts = encrypted.split('.');
  const flippedChar = parts[2].endsWith('A') ? 'B' : 'A';
  const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -1)}${flippedChar}`;
  assert.equal(decryptSessionPayload(tampered), null);

  const expiredAbsolute = encryptSessionPayload({
    ...payload,
    iat: Date.now() - SESSION_ABSOLUTE_MAX_AGE_MS - 60_000,
  });
  assert.equal(decryptSessionPayload(expiredAbsolute), null);
});

test('shouldRefreshSession triggers within 120 seconds of expiry', () => {
  const now = 1_700_000_000;
  const base = { at: 'a', rt: 'r', iat: now * 1000 };
  assert.equal(shouldRefreshSession({ ...base, exp: now + 600 }, now), false);
  assert.equal(shouldRefreshSession({ ...base, exp: now + 120 }, now), true);
  assert.equal(shouldRefreshSession({ ...base, exp: now - 10 }, now), true);
});

test('buildCookieString sets HttpOnly, SameSite=None, Secure, Partitioned flags', () => {
  const cookie = buildCookieString(SESSION_COOKIE_NAME, 'abc', {
    httpOnly: true,
    maxAgeSeconds: 604800,
    secure: true,
    partitioned: true,
  });
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=None/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /Partitioned/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Max-Age=604800/);

  const cleared = buildCookieString(CSRF_COOKIE_NAME, '', {
    httpOnly: false,
    maxAgeSeconds: 0,
    secure: true,
    partitioned: true,
  });
  assert.doesNotMatch(cleared, /HttpOnly/);
  assert.match(cleared, /Max-Age=0/);
});

test('parseCookieHeader handles multiple cookies safely', () => {
  const parsed = parseCookieHeader('a=1; pp_csrf=token%5F123; pp_session=x.y.z');
  assert.equal(parsed.a, '1');
  assert.equal(parsed.pp_csrf, 'token_123');
  assert.equal(parsed.pp_session, 'x.y.z');
});

test('verifyCsrfForMutation enforces Origin match and double-submit token', () => {
  // Cross-origin rejected
  assert.equal(
    verifyCsrfForMutation(
      {
        headers: {
          host: 'localhost:3000',
          origin: 'https://evil.example',
          cookie: 'pp_csrf=secret_token_1234567890',
          'x-csrf-token': 'secret_token_1234567890',
        },
      },
      { requireToken: true }
    ).ok,
    false
  );

  // Null origin rejected
  assert.equal(
    verifyCsrfForMutation(
      {
        headers: {
          host: 'localhost:3000',
          origin: 'null',
          'x-requested-with': 'fetch',
        },
      },
      { requireToken: false }
    ).ok,
    false
  );

  // Missing double-submit token rejected on protected mutations
  assert.equal(
    verifyCsrfForMutation(
      {
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          cookie: 'pp_csrf=secret_token_1234567890',
        },
      },
      { requireToken: true }
    ).ok,
    false
  );

  // Matching double-submit token passes
  assert.equal(
    verifyCsrfForMutation(
      {
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          cookie: 'pp_csrf=secret_token_1234567890',
          'x-csrf-token': 'secret_token_1234567890',
        },
      },
      { requireToken: true }
    ).ok,
    true
  );

  // Pre-session login requires X-Requested-With: fetch when no CSRF token exists yet
  assert.equal(
    verifyCsrfForMutation(
      {
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
        },
      },
      { requireToken: false }
    ).ok,
    false
  );
  assert.equal(
    verifyCsrfForMutation(
      {
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          'x-requested-with': 'fetch',
        },
      },
      { requireToken: false }
    ).ok,
    true
  );
});

test('detectImageMimeType verifies magic bytes and rejects disguised files', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const webp = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x12, 0x34, 0x56, 0x78, 0x57, 0x45, 0x42, 0x50,
  ]);
  const svgFake = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const htmlFake = new TextEncoder().encode('<!doctype html><script>alert(1)</script>');

  assert.equal(detectImageMimeType(jpeg), 'image/jpeg');
  assert.equal(extensionForImageMime('image/jpeg'), 'jpg');
  assert.equal(detectImageMimeType(png), 'image/png');
  assert.equal(extensionForImageMime('image/png'), 'png');
  assert.equal(detectImageMimeType(webp), 'image/webp');
  assert.equal(extensionForImageMime('image/webp'), 'webp');
  assert.equal(detectImageMimeType(svgFake), null);
  assert.equal(detectImageMimeType(htmlFake), null);
  assert.equal(detectImageMimeType(new Uint8Array([1, 2, 3])), null);
});

test('validates email, phone, and operating hours cleanly', () => {
  assert.equal(validateOptionalEmail('  Owner@Pharmacy.IN ').value, 'owner@pharmacy.in');
  assert.equal(validateOptionalEmail('bad-email').ok, false);
  assert.equal(validateOptionalEmail('').value, null);

  assert.equal(validateOptionalPhone('+91 522 220 1234').ok, true);
  assert.equal(validateOptionalPhone('123').ok, false);
  assert.equal(validateOptionalPhone('call me maybe').ok, false);

  const hours = validateOperatingHours({ mon: '9:00 AM - 9:00 PM', sun: '  ' });
  assert.equal(hours.ok, true);
  assert.deepEqual(hours.value, { mon: '9:00 AM - 9:00 PM' });
  assert.equal(validateOperatingHours(['bad']).ok, false);

  const formHours = normalizeOperatingHoursForForm({ mon: '9–9', tue: '9–8' });
  assert.equal(formHours.mon, '9–9');
  assert.equal(formHours.tue, '9–8');
  assert.equal(formHours.wed, '');
});

test('validateLicenceInput enforces required fields and date ordering', () => {
  assert.equal(validateLicenceInput({}, { isCreate: true }).ok, false);
  assert.equal(
    validateLicenceInput(
      {
        licence_number: 'UP-LKO-20-123',
        licence_type: 'Retail Form 20',
        issued_date: '2025-05-10',
        expiry_date: '2025-05-01',
      },
      { isCreate: true }
    ).ok,
    false
  );
  assert.equal(
    validateLicenceInput(
      { expiry_date: '2024-01-01' },
      { isCreate: false, existing: { issued_date: '2025-01-01', expiry_date: '2027-01-01' } }
    ).ok,
    false
  );
  const ok = validateLicenceInput(
    {
      licence_number: 'UP-LKO-20-123',
      licence_type: 'Retail Form 20',
      issued_date: '2025-01-01',
      expiry_date: '2030-01-01',
    },
    { isCreate: true }
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.values?.is_published, false);
});

test('validatePharmacistInput blocks direct consent/verification and owner-only toggles', () => {
  assert.equal(
    validatePharmacistInput(
      { photo_consent_recorded_at: new Date().toISOString() },
      { isCreate: false, isOwnerOrSuper: true }
    ).ok,
    false
  );
  assert.equal(
    validatePharmacistInput(
      { qualifications_verified: true },
      { isCreate: false, isOwnerOrSuper: true }
    ).ok,
    false
  );
  assert.equal(
    validatePharmacistInput(
      { is_published: true },
      { isCreate: false, isOwnerOrSuper: false }
    ).ok,
    false
  );

  // Deactivating forces is_published = false
  const deactivated = validatePharmacistInput(
    { is_active: false, is_published: true },
    { isCreate: false, isOwnerOrSuper: true }
  );
  assert.equal(deactivated.ok, true);
  assert.equal(deactivated.values?.is_published, false);
});

test('removal warnings alert when public info, last licence/pharmacist, consent, or verification would be lost', () => {
  const phWarnings = getPharmacyRemovalWarnings(
    {
      is_published: true,
      phone: '+91 522 123 4567',
      licence_holder_name: 'Owner Name',
    },
    { phone: null, licence_holder_name: '' }
  );
  assert.equal(phWarnings.length, 2);

  const licWarnings = getLicenceRemovalWarnings(
    'hide',
    { licence_number: 'UP-20', is_published: true },
    1
  );
  assert.equal(licWarnings.length, 2);

  const replacePhotoWarnings = getPharmacistRemovalWarnings(
    {
      full_name: 'Dr. Demo',
      is_active: true,
      is_published: true,
      photo_path: 'abc/photo.jpg',
      photo_consent_recorded_at: '2026-01-01T00:00:00Z',
    },
    { action: 'replace_photo' },
    1
  );
  assert.equal(replacePhotoWarnings.length, 1);
  assert.match(replacePhotoWarnings[0], /consent/i);

  const qualEditWarnings = getPharmacistRemovalWarnings(
    {
      full_name: 'Dr. Demo',
      is_active: true,
      is_published: true,
      qualifications: 'B.Pharm',
      qualifications_verified: true,
    },
    { action: 'update', qualifications: 'M.Pharm' },
    1
  );
  assert.equal(qualEditWarnings.length, 1);
  assert.match(qualEditWarnings[0], /verification/i);

  const deleteLastWarnings = getPharmacistRemovalWarnings(
    {
      full_name: 'Dr. Demo',
      is_active: true,
      is_published: true,
    },
    { action: 'delete' },
    1
  );
  assert.equal(deleteLastWarnings.length, 2);
});

test('pharmacist photo and logo uploads allow Super Admin and same-pharmacy Owner only (plus linked self for photo)', () => {
  const PHARM_A = '11111111-1111-4111-8111-111111111111';
  const PHARM_B = '22222222-2222-4222-8222-222222222222';
  const LINKED_USER = '33333333-3333-4333-8333-333333333333';

  const superAdmin: AuthenticatedActor = {
    userId: 'sa-1',
    email: 'sa@example.test',
    isActive: true,
    roles: [{ pharmacyId: null, role: 'super_admin', canPublishWeeklyStock: true, isActive: true }],
  };
  const ownerA: AuthenticatedActor = {
    userId: 'owner-a',
    email: 'ownera@example.test',
    isActive: true,
    roles: [{ pharmacyId: PHARM_A, role: 'pharmacy_owner', canPublishWeeklyStock: true, isActive: true }],
  };
  const ownerB: AuthenticatedActor = {
    userId: 'owner-b',
    email: 'ownerb@example.test',
    isActive: true,
    roles: [{ pharmacyId: PHARM_B, role: 'pharmacy_owner', canPublishWeeklyStock: true, isActive: true }],
  };
  const linkedPharmacistA: AuthenticatedActor = {
    userId: LINKED_USER,
    email: 'pharma@example.test',
    isActive: true,
    roles: [{ pharmacyId: PHARM_A, role: 'pharmacist', canPublishWeeklyStock: true, isActive: true }],
  };
  const otherPharmacistA: AuthenticatedActor = {
    userId: 'other-ph-a',
    email: 'otherpha@example.test',
    isActive: true,
    roles: [{ pharmacyId: PHARM_A, role: 'pharmacist', canPublishWeeklyStock: true, isActive: true }],
  };
  const pharmacistB: AuthenticatedActor = {
    userId: LINKED_USER,
    email: 'pharmb@example.test',
    isActive: true,
    roles: [{ pharmacyId: PHARM_B, role: 'pharmacist', canPublishWeeklyStock: true, isActive: true }],
  };
  const inventoryMgrA: AuthenticatedActor = {
    userId: 'inv-a',
    email: 'inva@example.test',
    isActive: true,
    roles: [{ pharmacyId: PHARM_A, role: 'inventory_manager', canPublishWeeklyStock: true, isActive: true }],
  };
  const inactiveSuperAdmin: AuthenticatedActor = {
    ...superAdmin,
    isActive: false,
  };

  // Super Admin & same-pharmacy Owner can upload pharmacist photo and logo
  assert.equal(authorizePharmacistPhotoWrite(superAdmin, PHARM_A, LINKED_USER).allowed, true);
  assert.equal(authorizePharmacistPhotoWrite(superAdmin, PHARM_B, null).allowed, true);
  assert.equal(authorizePharmacistPhotoWrite(ownerA, PHARM_A, LINKED_USER).allowed, true);
  assert.equal(authorizePharmacistPhotoWrite(ownerA, PHARM_A, null).allowed, true);
  assert.equal(authorizeCapability(superAdmin, 'pharmacy:update', { pharmacyId: PHARM_A }).allowed, true);
  assert.equal(authorizeCapability(ownerA, 'pharmacy:update', { pharmacyId: PHARM_A }).allowed, true);

  // Linked pharmacist in same pharmacy can upload own photo, not pharmacy logo
  assert.equal(authorizePharmacistPhotoWrite(linkedPharmacistA, PHARM_A, LINKED_USER).allowed, true);
  assert.equal(authorizeCapability(linkedPharmacistA, 'pharmacy:update', { pharmacyId: PHARM_A }).allowed, false);

  // Other pharmacies denied
  assert.equal(authorizePharmacistPhotoWrite(ownerB, PHARM_A, LINKED_USER).allowed, false);
  assert.equal(authorizePharmacistPhotoWrite(ownerB, PHARM_A, LINKED_USER).status, 403);
  assert.equal(authorizePharmacistPhotoWrite(pharmacistB, PHARM_A, LINKED_USER).allowed, false);
  assert.equal(authorizeCapability(ownerB, 'pharmacy:update', { pharmacyId: PHARM_A }).allowed, false);

  // Other roles denied
  assert.equal(authorizePharmacistPhotoWrite(otherPharmacistA, PHARM_A, LINKED_USER).allowed, false);
  assert.equal(authorizePharmacistPhotoWrite(inventoryMgrA, PHARM_A, LINKED_USER).allowed, false);
  assert.equal(authorizeCapability(inventoryMgrA, 'pharmacy:update', { pharmacyId: PHARM_A }).allowed, false);

  // Inactive and unauthenticated denied
  assert.equal(authorizePharmacistPhotoWrite(inactiveSuperAdmin, PHARM_A, LINKED_USER).allowed, false);
  assert.equal(authorizePharmacistPhotoWrite(null, PHARM_A, LINKED_USER).allowed, false);
  assert.equal(authorizePharmacistPhotoWrite(null, PHARM_A, LINKED_USER).status, 401);

  // Confirm 42501 maps to the exact user-facing error message shown in the UI
  assert.equal(
    sanitizeSupabaseErrorMessage(
      { code: '42501', message: 'permission denied for schema app_security' },
      'Could not save photo reference.'
    ),
    'You do not have permission to perform this action.'
  );
});
