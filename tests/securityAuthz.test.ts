import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  authorizeCapability,
  authorizeOwnerProvisioning,
  validateComplianceItemPatch,
  validatePharmacistProfilePatch,
  validatePharmacyCreatePayload,
  validatePharmacyProfilePatch,
  type AuthenticatedActor,
} from '../server/authz';
import {
  authorizePublicPriceListDownload,
  canExposeHospitalPricingRow,
  canExposePharmacyProfile,
  validateTenantStoragePath,
} from '../server/mediaAccess';
import { isProductionHttpsUrl } from '../shared/siteUrl';

const PHARMACY_A = '11111111-1111-4111-8111-111111111111';
const PHARMACY_B = '22222222-2222-4222-8222-222222222222';

const superAdmin: AuthenticatedActor = {
  userId: 'u-super',
  email: 'super@example.in',
  isActive: true,
  roles: [{ pharmacyId: null, role: 'super_admin', canPublishWeeklyStock: false, isActive: true }],
};

const ownerA: AuthenticatedActor = {
  userId: 'u-owner-a',
  email: 'owner-a@example.in',
  isActive: true,
  roles: [{ pharmacyId: PHARMACY_A, role: 'pharmacy_owner', canPublishWeeklyStock: false, isActive: true }],
};

const pharmacistA: AuthenticatedActor = {
  userId: 'u-pharm-a',
  email: 'pharm-a@example.in',
  isActive: true,
  roles: [{ pharmacyId: PHARMACY_A, role: 'pharmacist', canPublishWeeklyStock: false, isActive: true }],
};

const invMgrNoGrant: AuthenticatedActor = {
  userId: 'u-inv-no',
  email: 'inv-no@example.in',
  isActive: true,
  roles: [{ pharmacyId: PHARMACY_A, role: 'inventory_manager', canPublishWeeklyStock: false, isActive: true }],
};

const invMgrGranted: AuthenticatedActor = {
  userId: 'u-inv-yes',
  email: 'inv-yes@example.in',
  isActive: true,
  roles: [{ pharmacyId: PHARMACY_A, role: 'inventory_manager', canPublishWeeklyStock: true, isActive: true }],
};

const inactiveOwner: AuthenticatedActor = {
  userId: 'u-inactive',
  email: 'inactive@example.in',
  isActive: false,
  roles: [{ pharmacyId: PHARMACY_A, role: 'pharmacy_owner', canPublishWeeklyStock: true, isActive: true }],
};

test('unauthenticated and inactive actors are rejected on every protected capability', () => {
  assert.equal(authorizeCapability(null, 'pharmacy:view', { pharmacyId: PHARMACY_A }).status, 401);
  assert.equal(authorizeCapability(null, 'stock:publish', { pharmacyId: PHARMACY_A }).status, 401);
  assert.equal(authorizeCapability(null, 'users:provision_owner', { pharmacyId: PHARMACY_A }).status, 401);

  assert.equal(authorizeCapability(inactiveOwner, 'pharmacy:update', { pharmacyId: PHARMACY_A }).status, 403);
  assert.equal(authorizeCapability(inactiveOwner, 'medicines:write', { pharmacyId: PHARMACY_A }).status, 403);
});

test('cross-tenant access is strictly blocked for Pharmacy A users targeting Pharmacy B', () => {
  assert.equal(authorizeCapability(ownerA, 'pharmacy:view', { pharmacyId: PHARMACY_B }).allowed, false);
  assert.equal(authorizeCapability(ownerA, 'pharmacy:update', { pharmacyId: PHARMACY_B }).allowed, false);
  assert.equal(authorizeCapability(ownerA, 'medicines:write', { pharmacyId: PHARMACY_B }).allowed, false);
  assert.equal(authorizeCapability(ownerA, 'users:manage', { pharmacyId: PHARMACY_B, targetUserId: 'u-x' }).allowed, false);
  assert.equal(authorizeCapability(pharmacistA, 'stock:publish', { pharmacyId: PHARMACY_B }).allowed, false);
  assert.equal(authorizeCapability(invMgrGranted, 'medicines:write', { pharmacyId: PHARMACY_B }).allowed, false);

  // Super Admin can access both tenants
  assert.equal(authorizeCapability(superAdmin, 'pharmacy:update', { pharmacyId: PHARMACY_A }).allowed, true);
  assert.equal(authorizeCapability(superAdmin, 'pharmacy:update', { pharmacyId: PHARMACY_B }).allowed, true);
});

test('role permission matrix matches Section 6 across all four roles', () => {
  // Create pharmacy & provision owner: Super Admin only
  assert.equal(authorizeCapability(superAdmin, 'pharmacy:create').allowed, true);
  assert.equal(authorizeCapability(ownerA, 'pharmacy:create').allowed, false);
  assert.equal(authorizeOwnerProvisioning(superAdmin, PHARMACY_A).allowed, true);
  assert.equal(authorizeOwnerProvisioning(ownerA, PHARMACY_A).allowed, false);
  assert.equal(authorizeOwnerProvisioning(pharmacistA, PHARMACY_A).allowed, false);

  // Self role change & super_admin escalation blocked for Owner
  assert.equal(
    authorizeCapability(ownerA, 'users:manage', { pharmacyId: PHARMACY_A, targetUserId: ownerA.userId }).allowed,
    false
  );
  assert.equal(
    authorizeCapability(ownerA, 'users:manage', { pharmacyId: PHARMACY_A, targetUserId: 'u-new', requestedRole: 'super_admin' }).allowed,
    false
  );
  assert.equal(
    authorizeCapability(ownerA, 'users:manage', { pharmacyId: PHARMACY_A, targetUserId: 'u-new', requestedRole: 'pharmacist' }).allowed,
    true
  );

  // Weekly stock publish: Owner, Pharmacist, and granted Inventory Manager only
  assert.equal(authorizeCapability(ownerA, 'stock:publish', { pharmacyId: PHARMACY_A }).allowed, true);
  assert.equal(authorizeCapability(pharmacistA, 'stock:publish', { pharmacyId: PHARMACY_A }).allowed, true);
  assert.equal(authorizeCapability(invMgrGranted, 'stock:publish', { pharmacyId: PHARMACY_A }).allowed, true);
  assert.equal(authorizeCapability(invMgrNoGrant, 'stock:publish', { pharmacyId: PHARMACY_A }).allowed, false);

  // Price publishing & compliance verification: Owner & Super Admin only
  assert.equal(authorizeCapability(pharmacistA, 'price_list:draft', { pharmacyId: PHARMACY_A }).allowed, true);
  assert.equal(authorizeCapability(pharmacistA, 'price_list:publish', { pharmacyId: PHARMACY_A }).allowed, false);
  assert.equal(authorizeCapability(pharmacistA, 'hospital_pricing:publish', { pharmacyId: PHARMACY_A }).allowed, false);
  assert.equal(authorizeCapability(pharmacistA, 'compliance:verify', { pharmacyId: PHARMACY_A }).allowed, false);
  assert.equal(authorizeCapability(pharmacistA, 'compliance:note', { pharmacyId: PHARMACY_A }).allowed, true);
  assert.equal(authorizeCapability(invMgrGranted, 'compliance:note', { pharmacyId: PHARMACY_A }).allowed, false);
  assert.equal(authorizeCapability(invMgrGranted, 'compliance:verify', { pharmacyId: PHARMACY_A }).allowed, false);
  assert.equal(authorizeCapability(ownerA, 'price_list:publish', { pharmacyId: PHARMACY_A }).allowed, true);
  assert.equal(authorizeCapability(ownerA, 'hospital_pricing:publish', { pharmacyId: PHARMACY_A }).allowed, true);
  assert.equal(authorizeCapability(ownerA, 'compliance:verify', { pharmacyId: PHARMACY_A }).allowed, true);
});

test('pharmacist cannot publish, deactivate, or reassign own profile, but can update personal fields', () => {
  // Permitted self-edit
  const validSelf = validatePharmacistProfilePatch(pharmacistA, PHARMACY_A, pharmacistA.userId, {
    professional_bio: 'Updated bio',
    photo_path: `${PHARMACY_A}/photo-123.webp`,
    photo_captured_at: '2026-12-01',
    registration_number: 'UP-12345',
  });
  assert.equal(validSelf.allowed, true);

  // Forbidden self-publish
  const selfPublish = validatePharmacistProfilePatch(pharmacistA, PHARMACY_A, pharmacistA.userId, {
    is_published: true,
  });
  assert.equal(selfPublish.allowed, false);
  assert.equal(selfPublish.status, 403);
  assert.match(selfPublish.reason ?? '', /is_published/);

  // Forbidden self-activation, reassignment, display order, tenant move
  for (const field of ['is_active', 'linked_user_id', 'display_order', 'pharmacy_id']) {
    const res = validatePharmacistProfilePatch(pharmacistA, PHARMACY_A, pharmacistA.userId, {
      [field]: 'tampered',
    });
    assert.equal(res.allowed, false, `Expected ${field} to be blocked`);
  }

  // Cannot edit a different pharmacist's profile
  const otherPharmacist = validatePharmacistProfilePatch(pharmacistA, PHARMACY_A, 'u-other-pharm', {
    professional_bio: 'Tamper',
  });
  assert.equal(otherPharmacist.allowed, false);

  // Owner and Super Admin CAN publish/unpublish pharmacist profile
  assert.equal(
    validatePharmacistProfilePatch(ownerA, PHARMACY_A, pharmacistA.userId, { is_published: true }).allowed,
    true
  );
  assert.equal(
    validatePharmacistProfilePatch(superAdmin, PHARMACY_A, pharmacistA.userId, { is_published: false }).allowed,
    true
  );
});

test('public price-list document access blocks unpublished pharmacies, drafts, archived, cross-tenant, private-docs, and traversal', () => {
  const valid = authorizePublicPriceListDownload({
    pharmacyId: PHARMACY_A,
    requestedPharmacyId: PHARMACY_A,
    pharmacyIsPublished: true,
    status: 'published',
    filePath: `${PHARMACY_A}/a1b2c3d4-price-list.pdf`,
  });
  assert.equal(valid.allowed, true);
  assert.equal(valid.signedUrlTtlSeconds, 60);

  // Unpublished pharmacy rejected even when document itself is published
  const unpubPharmacy = authorizePublicPriceListDownload({
    pharmacyId: PHARMACY_A,
    requestedPharmacyId: PHARMACY_A,
    pharmacyIsPublished: false,
    status: 'published',
    filePath: `${PHARMACY_A}/a1b2c3d4-price-list.pdf`,
  });
  assert.equal(unpubPharmacy.allowed, false);
  assert.equal(unpubPharmacy.status, 403);

  // Draft & archived rejected
  assert.equal(
    authorizePublicPriceListDownload({
      pharmacyId: PHARMACY_A,
      requestedPharmacyId: PHARMACY_A,
      pharmacyIsPublished: true,
      status: 'draft',
      filePath: `${PHARMACY_A}/draft.pdf`,
    }).allowed,
    false
  );
  assert.equal(
    authorizePublicPriceListDownload({
      pharmacyId: PHARMACY_A,
      requestedPharmacyId: PHARMACY_A,
      pharmacyIsPublished: true,
      status: 'archived',
      filePath: `${PHARMACY_A}/old.pdf`,
    }).allowed,
    false
  );

  // Cross-tenant rejected
  assert.equal(
    authorizePublicPriceListDownload({
      pharmacyId: PHARMACY_B,
      requestedPharmacyId: PHARMACY_A,
      pharmacyIsPublished: true,
      status: 'published',
      filePath: `${PHARMACY_B}/doc.pdf`,
    }).status,
    404
  );

  // private-docs bucket, traversal, SVG, and HTML rejected
  assert.equal(
    validateTenantStoragePath('private-docs', PHARMACY_A, `${PHARMACY_A}/licence.pdf`, {
      isPublicRequest: true,
    }).valid,
    false
  );
  assert.equal(
    validateTenantStoragePath('price-list-docs', PHARMACY_A, `${PHARMACY_A}/../${PHARMACY_B}/secret.pdf`, {
      isPublicRequest: true,
    }).valid,
    false
  );
  assert.equal(
    validateTenantStoragePath('medicine-images', PHARMACY_A, `${PHARMACY_A}/xss.svg`, {
      isPublicRequest: true,
    }).valid,
    false
  );
  assert.equal(
    validateTenantStoragePath('medicine-images', PHARMACY_A, `${PHARMACY_A}/page.html`, {
      isPublicRequest: true,
    }).valid,
    false
  );
  assert.equal(
    validateTenantStoragePath('price-list-docs', PHARMACY_A, `${PHARMACY_B}/doc.pdf`, {
      isPublicRequest: true,
    }).valid,
    false
  );
});

test('hospital pricing exposure stays strictly isolated from retail mode and unpublished records/pharmacies', () => {
  assert.equal(
    canExposeHospitalPricingRow({
      pharmacyIsPublished: false,
      pharmacyType: 'hospital',
      hospitalPricingPagePublished: true,
      rowIsPublished: true,
      rowPharmacyId: PHARMACY_A,
      requestedPharmacyId: PHARMACY_A,
    }),
    false
  );
  assert.equal(
    canExposeHospitalPricingRow({
      pharmacyIsPublished: true,
      pharmacyType: 'retail',
      hospitalPricingPagePublished: true,
      rowIsPublished: true,
      rowPharmacyId: PHARMACY_A,
      requestedPharmacyId: PHARMACY_A,
    }),
    false
  );
  assert.equal(
    canExposeHospitalPricingRow({
      pharmacyIsPublished: true,
      pharmacyType: 'hospital',
      hospitalPricingPagePublished: false,
      rowIsPublished: true,
      rowPharmacyId: PHARMACY_A,
      requestedPharmacyId: PHARMACY_A,
    }),
    false
  );
  assert.equal(
    canExposeHospitalPricingRow({
      pharmacyIsPublished: true,
      pharmacyType: 'hospital',
      hospitalPricingPagePublished: true,
      rowIsPublished: false,
      rowPharmacyId: PHARMACY_A,
      requestedPharmacyId: PHARMACY_A,
    }),
    false
  );
  assert.equal(
    canExposeHospitalPricingRow({
      pharmacyIsPublished: true,
      pharmacyType: 'hospital',
      hospitalPricingPagePublished: true,
      rowIsPublished: true,
      rowPharmacyId: PHARMACY_B,
      requestedPharmacyId: PHARMACY_A,
    }),
    false
  );
  assert.equal(
    canExposeHospitalPricingRow({
      pharmacyIsPublished: true,
      pharmacyType: 'hospital',
      hospitalPricingPagePublished: true,
      rowIsPublished: true,
      rowPharmacyId: PHARMACY_A,
      requestedPharmacyId: PHARMACY_A,
    }),
    true
  );
});

test('compliance_items field-level permissions allow pharmacist internal_notes only and protect all metadata/system/verification fields', () => {
  // Permitted: Pharmacist updating internal_notes in own pharmacy
  const pharmacistNote = validateComplianceItemPatch(pharmacistA, PHARMACY_A, {
    internal_notes: 'Checked physical register at counter.',
  });
  assert.equal(pharmacistNote.allowed, true);
  assert.deepEqual(pharmacistNote.allowedFields, ['internal_notes']);

  // Cross-tenant denied even for internal_notes
  assert.equal(
    validateComplianceItemPatch(pharmacistA, PHARMACY_B, { internal_notes: 'cross-tenant' }).allowed,
    false
  );
  assert.equal(
    validateComplianceItemPatch(ownerA, PHARMACY_B, { manual_status: 'verified' }).allowed,
    false
  );

  // Inventory manager & unauthenticated/inactive denied
  assert.equal(
    validateComplianceItemPatch(invMgrGranted, PHARMACY_A, { internal_notes: 'nope' }).allowed,
    false
  );
  assert.equal(
    validateComplianceItemPatch(null, PHARMACY_A, { internal_notes: 'nope' }).status,
    401
  );
  assert.equal(
    validateComplianceItemPatch(inactiveOwner, PHARMACY_A, { manual_status: 'verified' }).status,
    403
  );

  // Negative tests for EVERY protected field on compliance_items for Pharmacists
  const pharmacistProtectedFields = [
    'manual_status',
    'verified_by',
    'verified_at',
    'requirement_id',
    'pharmacy_id',
    'is_hospital_only',
    'is_manual_only',
    'auto_data_present',
    'auto_check_message',
    'auto_checked_at',
    'id',
    'created_at',
  ];
  for (const field of pharmacistProtectedFields) {
    const res = validateComplianceItemPatch(pharmacistA, PHARMACY_A, {
      internal_notes: 'note',
      [field]: 'tampered',
    });
    assert.equal(res.allowed, false, `Expected pharmacist modification of ${field} to be blocked`);
    assert.equal(res.status, 403);
  }

  // Owners & Super Admins retain verification permissions
  const ownerVerify = validateComplianceItemPatch(ownerA, PHARMACY_A, {
    manual_status: 'verified',
    verified_by: ownerA.userId,
    verified_at: '2026-12-25T10:00:00Z',
    internal_notes: 'Verified physically.',
  });
  assert.equal(ownerVerify.allowed, true);
  assert.equal(
    validateComplianceItemPatch(superAdmin, PHARMACY_A, {
      manual_status: 'needs_review',
      verified_by: null,
      verified_at: null,
    }).allowed,
    true
  );

  // Owners & Super Admins CANNOT spoof immutable/system auto-check fields directly
  const systemFields = [
    'id',
    'pharmacy_id',
    'requirement_id',
    'is_hospital_only',
    'is_manual_only',
    'created_at',
    'auto_data_present',
    'auto_check_message',
    'auto_checked_at',
  ];
  for (const field of systemFields) {
    assert.equal(
      validateComplianceItemPatch(ownerA, PHARMACY_A, { [field]: 'spoofed' }).allowed,
      false,
      `Expected owner spoofing of ${field} to be blocked`
    );
    assert.equal(
      validateComplianceItemPatch(superAdmin, PHARMACY_A, { [field]: 'spoofed' }).allowed,
      false,
      `Expected super_admin client spoofing of ${field} to be blocked`
    );
  }
});

test('public pharmacy profile publication restricts publishing to Owner/Super Admin and hides unpublished tenants', () => {
  assert.equal(
    canExposePharmacyProfile({
      pharmacyIsPublished: false,
      rowPharmacyId: PHARMACY_A,
      requestedPharmacyId: PHARMACY_A,
    }),
    false
  );
  assert.equal(
    canExposePharmacyProfile({
      pharmacyIsPublished: true,
      rowPharmacyId: PHARMACY_A,
      requestedPharmacyId: PHARMACY_A,
    }),
    true
  );
  assert.equal(
    canExposePharmacyProfile({
      pharmacyIsPublished: true,
      rowPharmacyId: PHARMACY_B,
      requestedPharmacyId: PHARMACY_A,
    }),
    false
  );

  // Owner & Super Admin can publish/unpublish via is_published only
  assert.equal(
    validatePharmacyProfilePatch(ownerA, PHARMACY_A, { is_published: true }).allowed,
    true
  );
  assert.equal(
    validatePharmacyProfilePatch(ownerA, PHARMACY_A, { is_published: false }).allowed,
    true
  );
  assert.equal(
    validatePharmacyProfilePatch(superAdmin, PHARMACY_A, { is_published: true, is_primary: true }).allowed,
    true
  );
  assert.equal(
    validatePharmacyProfilePatch(superAdmin, PHARMACY_A, { is_published: false }).allowed,
    true
  );

  // NO client role — including Pharmacy Owner & Super Admin — may directly set published_at or published_by
  for (const actor of [ownerA, superAdmin, pharmacistA, invMgrGranted]) {
    for (const metaField of ['published_at', 'published_by']) {
      const res = validatePharmacyProfilePatch(actor, PHARMACY_A, { [metaField]: 'tampered' });
      assert.equal(res.allowed, false, `Expected ${metaField} direct update to be blocked for ${actor.email}`);
      assert.equal(res.status, 403);
      const resWithPublish = validatePharmacyProfilePatch(actor, PHARMACY_A, {
        is_published: true,
        [metaField]: 'tampered',
      });
      assert.equal(resWithPublish.allowed, false, `Expected ${metaField} with is_published to be blocked for ${actor.email}`);
      assert.equal(resWithPublish.status, 403);
    }
  }

  // Non-owners & cross-tenant Owners cannot toggle is_published
  assert.equal(
    validatePharmacyProfilePatch(ownerA, PHARMACY_A, { is_primary: true }).allowed,
    false
  );
  assert.equal(
    validatePharmacyProfilePatch(ownerA, PHARMACY_A, { is_demo: true }).allowed,
    false
  );
  assert.equal(
    validatePharmacyProfilePatch(pharmacistA, PHARMACY_A, { is_published: true }).allowed,
    false
  );
  assert.equal(
    validatePharmacyProfilePatch(invMgrGranted, PHARMACY_A, { is_published: true }).allowed,
    false
  );
  assert.equal(
    validatePharmacyProfilePatch(ownerA, PHARMACY_B, { is_published: true }).allowed,
    false
  );
  assert.equal(
    validatePharmacyProfilePatch(null, PHARMACY_A, { is_published: true }).status,
    401
  );
  assert.equal(
    validatePharmacyProfilePatch(inactiveOwner, PHARMACY_A, { is_published: true }).status,
    403
  );
  assert.equal(
    authorizeCapability(pharmacistA, 'pharmacy:publish', { pharmacyId: PHARMACY_A }).allowed,
    false
  );
  assert.equal(
    authorizeCapability(ownerA, 'pharmacy:publish', { pharmacyId: PHARMACY_A }).allowed,
    true
  );
});

test('pharmacy creation INSERT guard blocks already-published inserts and publication metadata while allowing unpublished creation', () => {
  // Positive: Super Admin creating an unpublished pharmacy (is_published omitted or false)
  const validOmitted = validatePharmacyCreatePayload(superAdmin, {
    slug: 'up-demo-pharmacy',
    name: 'Demo Pharmacy',
    pharmacy_type: 'retail',
  });
  assert.equal(validOmitted.allowed, true);
  assert.equal(validOmitted.status, 200);

  const validExplicitFalse = validatePharmacyCreatePayload(superAdmin, {
    slug: 'up-demo-pharmacy-2',
    name: 'Demo Pharmacy 2',
    pharmacy_type: 'hospital',
    is_published: false,
  });
  assert.equal(validExplicitFalse.allowed, true);
  assert.equal(validExplicitFalse.status, 200);

  // Negative: Authenticated Super Admin attempting to INSERT is_published = true (or non-false values)
  for (const invalidPublished of [true, null, 'true', 1]) {
    const res = validatePharmacyCreatePayload(superAdmin, {
      slug: 'bypass-pharmacy',
      is_published: invalidPublished,
    });
    assert.equal(res.allowed, false, `Expected is_published=${String(invalidPublished)} to be rejected on INSERT`);
    assert.equal(res.status, 403);
    assert.match(res.reason ?? '', /unpublished/i);
  }

  // Negative: Authenticated Super Admin attempting to INSERT custom published_at or published_by
  for (const metaField of ['published_at', 'published_by']) {
    const resOnlyMeta = validatePharmacyCreatePayload(superAdmin, {
      slug: 'meta-bypass',
      [metaField]: metaField === 'published_at' ? '2026-12-01T00:00:00Z' : superAdmin.userId,
    });
    assert.equal(resOnlyMeta.allowed, false, `Expected ${metaField} on INSERT to be rejected`);
    assert.equal(resOnlyMeta.status, 403);
    assert.match(resOnlyMeta.reason ?? '', /system-managed/i);

    const resWithNull = validatePharmacyCreatePayload(superAdmin, {
      slug: 'meta-null-explicit',
      [metaField]: null,
    });
    assert.equal(resWithNull.allowed, false, `Expected explicit ${metaField}=null on INSERT to be rejected`);
    assert.equal(resWithNull.status, 403);

    const resWithPublish = validatePharmacyCreatePayload(superAdmin, {
      slug: 'meta-and-publish',
      is_published: true,
      [metaField]: 'spoofed',
    });
    assert.equal(resWithPublish.allowed, false);
    assert.equal(resWithPublish.status, 403);
  }

  // Negative: Anonymous, inactive, Owner, Pharmacist, Inventory Manager cannot INSERT pharmacies
  assert.equal(
    validatePharmacyCreatePayload(null, { slug: 'anon-pub', is_published: true }).status,
    401
  );
  assert.equal(
    validatePharmacyCreatePayload(null, { slug: 'anon-meta', published_at: '2026-12-01T00:00:00Z' }).status,
    401
  );
  assert.equal(
    validatePharmacyCreatePayload(null, { slug: 'anon-meta-by', published_by: 'u-anon' }).status,
    401
  );
  for (const nonSuper of [inactiveOwner, ownerA, pharmacistA, invMgrGranted]) {
    const res = validatePharmacyCreatePayload(nonSuper, {
      slug: 'unauth-insert',
      is_published: false,
    });
    assert.equal(res.allowed, false, `Expected ${nonSuper.email} to be blocked from INSERT`);
    assert.equal(res.status, 403);
  }
});

test('URL validation corpus aligns between shared/siteUrl.ts and Migration 0004 rules', () => {
  const mustReject = [
    '',
    'http://examplepharmacy.in',
    'https://localhost:5173',
    'https://127.0.0.1:3000',
    'https://0.0.0.0',
    'https://[::1]:5173',
    'https://10.0.0.8',
    'https://172.16.4.2',
    'https://172.31.255.1',
    'https://192.168.1.50',
    'https://169.254.169.254',
    'https://pharmacy.local',
    'https://pharmacy.localhost',
    'https://service.internal',
    'https://ais-dev-lqa7w7uz4lwiezxfnjymga-186621187510.asia-east1.run.app',
    'https://ais-pre-lqa7w7uz4lwiezxfnjymga-186621187510.asia-east1.run.app',
  ];
  for (const url of mustReject) {
    assert.equal(isProductionHttpsUrl(url), false, `Expected JS reject: ${url}`);
  }

  const mustAccept = [
    'https://examplepharmacy.in',
    'https://www.up-pharmacy.co.in/p/main',
    'https://172.32.0.1',
  ];
  for (const url of mustAccept) {
    assert.equal(isProductionHttpsUrl(url), true, `Expected JS accept: ${url}`);
  }

  // Confirm Migration 0004 contains matching SQL checks
  const sql0004 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/0004_security_functions.sql'),
    'utf8'
  );
  assert.match(sql0004, /function public\.is_valid_production_https_url/);
  assert.match(sql0004, /ais-\(dev\|pre\)-/);
  assert.match(sql0004, /192.*168/);
  assert.match(sql0004, /172.*between 16 and 31/);
  assert.match(sql0004, /169.*254/);
  assert.match(sql0004, /%\.local/);
  assert.match(sql0004, /%\.localhost/);
  assert.match(sql0004, /%\.internal/);
  assert.match(sql0004, /new\.is_published is distinct from old\.is_published/);
  assert.match(sql0004, /handle_new_auth_user/);
  assert.match(sql0004, /values \(new\.id, lower\(trim\(new\.email\)\), v_name, false\)/);
});

test('SQL migrations satisfy structural security, composite FK, compliance guard, and publication invariants', () => {
  const migDir = path.resolve(process.cwd(), 'supabase/migrations');
  const sql1 = fs.readFileSync(path.join(migDir, '0001_initial_schema.sql'), 'utf8');
  const sql2 = fs.readFileSync(path.join(migDir, '0002_rls_and_views.sql'), 'utf8');
  const sql3 = fs.readFileSync(path.join(migDir, '0003_storage_buckets.sql'), 'utf8');
  const sql4 = fs.readFileSync(path.join(migDir, '0004_security_functions.sql'), 'utf8');

  // Composite FK on compliance_logs -> compliance_items
  assert.match(sql1, /compliance_items_id_pharmacy_uq unique \(id, pharmacy_id\)/);
  assert.match(sql1, /compliance_logs_item_pharmacy_fk[\s\S]*foreign key \(compliance_item_id, pharmacy_id\)[\s\S]*references public\.compliance_items\(id, pharmacy_id\)/);

  // pharmacies defaults to unpublished with check constraint
  assert.match(sql1, /is_published boolean not null default false/);
  assert.match(sql1, /constraint pharmacies_publish_chk check \(\s*is_published = false or published_at is not null\s*\)/);

  // Zero forward-reference foreign keys inside CREATE TABLE blocks in 0001
  const createdTables = new Set<string>();
  for (const match of sql1.matchAll(/create table public\.(\w+)\s*\(([\s\S]*?)\n\);/gi)) {
    const tableName = match[1];
    const body = match[2];
    for (const ref of body.matchAll(/references public\.(\w+)/gi)) {
      const targetTable = ref[1];
      assert.ok(
        createdTables.has(targetTable) || targetTable === tableName,
        `Forward-reference FK in 0001: public.${tableName} references public.${targetTable} before it is created`
      );
    }
    createdTables.add(tableName);
  }
  assert.match(sql1, /alter table public\.pharmacies\s+add constraint pharmacies_published_by_fk\s+foreign key \(published_by\)\s+references public\.users\(id\)\s+on delete set null;/i);

  // All six public views enforce p.is_published = true
  const publicViews = [
    'public_pharmacy_profile',
    'public_drug_licences',
    'public_pharmacists',
    'public_medicines_latest',
    'public_hospital_pricing',
    'public_price_lists',
  ];
  for (const viewName of publicViews) {
    const viewSql = sql2.match(new RegExp(`create or replace view public\\.${viewName} as[\\s\\S]*?;`, 'i'))?.[0] ?? '';
    assert.ok(viewSql.length > 0, `Missing view ${viewName}`);
    assert.match(viewSql, /p\.is_published = true/, `View ${viewName} must require p.is_published = true`);
  }

  // Authenticated members can still view their own unpublished pharmacy in admin dashboard
  assert.match(sql2, /create policy pharmacies_select_member[\s\S]*using \(app_security\.is_pharmacy_member\(id\)\);/);

  // restrict_compliance_verification() uses SECURITY INVOKER + current_user (no GUC/set_config)
  const complianceGuard = sql4.match(/create or replace function app_security\.restrict_compliance_verification\(\)[\s\S]*?\$\$;/i)?.[0] ?? '';
  assert.match(complianceGuard, /security invoker/i);
  assert.match(complianceGuard, /if current_user not in \('authenticated', 'anon'\) then/);
  assert.doesNotMatch(complianceGuard, /set_config|current_setting/i);
  assert.match(complianceGuard, /has_pharmacy_role\(old\.pharmacy_id, array\['pharmacy_owner'\]\)/);
  for (const col of [
    'id',
    'pharmacy_id',
    'requirement_id',
    'is_hospital_only',
    'is_manual_only',
    'created_at',
    'auto_data_present',
    'auto_check_message',
    'auto_checked_at',
    'manual_status',
    'verified_by',
    'verified_at',
  ]) {
    assert.match(complianceGuard, new RegExp(`new\\.${col} is distinct from old\\.${col}`), `Guard must check ${col}`);
  }

  // Trusted compliance functions run as SECURITY DEFINER so current_user bypasses client guard safely
  for (const fn of ['public.recompute_compliance_checks', 'public.mark_compliance_needs_review']) {
    const fnSql = sql4.match(new RegExp(`create or replace function ${fn.replace('.', '\\.')}\\([\\s\\S]*?\\$\\$;`, 'i'))?.[0] ?? '';
    assert.match(fnSql, /security definer/i, `${fn} must remain SECURITY DEFINER`);
    assert.match(fnSql, /set search_path = public/i, `${fn} must lock search_path`);
  }

  // Pharmacy publication trigger is SECURITY INVOKER with locked search_path,
  // enforces INSERT guard (is_published=false, published_at/by=NULL) for authenticated & anon,
  // blocks published_at/published_by on UPDATE for ALL clients, enforces Owner/Super Admin
  // for is_published, auto-manages timestamps/auth.uid(), and preserves service_role
  const pubGuard = sql4.match(/create or replace function app_security\.restrict_pharmacy_publication\(\)[\s\S]*?\$\$;/i)?.[0] ?? '';
  assert.match(pubGuard, /security invoker/i);
  assert.match(pubGuard, /set search_path = public/i);
  assert.match(pubGuard, /if tg_op = 'INSERT' then/);
  assert.match(pubGuard, /if current_user in \('authenticated', 'anon'\) then[\s\S]*?new\.is_published is distinct from false[\s\S]*?raise exception/);
  assert.match(pubGuard, /new\.published_at is not null or new\.published_by is not null[\s\S]*?raise exception/);
  assert.match(pubGuard, /new\.is_published := false;[\s\S]*?new\.published_at := null;[\s\S]*?new\.published_by := null;[\s\S]*?return new;/);
  // Trusted service_role INSERT path preserves explicit/default UTC timestamp when is_published = true and clears metadata when false
  assert.match(pubGuard, /if new\.is_published = true then[\s\S]*?new\.published_at := coalesce\(new\.published_at, timezone\('utc', now\(\)\)\);[\s\S]*?elsif new\.is_published = false then[\s\S]*?new\.published_at := null;[\s\S]*?new\.published_by := null;/);
  // UPDATE path protections preserved
  assert.match(pubGuard, /-- UPDATE path[\s\S]*?if current_user in \('authenticated', 'anon'\) then/);
  assert.match(pubGuard, /new\.published_at is distinct from old\.published_at[\s\S]*?new\.published_by is distinct from old\.published_by[\s\S]*?raise exception/);
  assert.match(pubGuard, /new\.is_published is distinct from old\.is_published[\s\S]*?has_pharmacy_role\(old\.id, array\['pharmacy_owner'\]\)/);
  assert.match(pubGuard, /if new\.is_published = true and old\.is_published = false then[\s\S]*?new\.published_at := timezone\('utc', now\(\)\);[\s\S]*?new\.published_by := auth\.uid\(\);/);
  assert.match(pubGuard, /elsif new\.is_published = false and old\.is_published = true then[\s\S]*?new\.published_at := null;[\s\S]*?new\.published_by := null;/);
  assert.match(pubGuard, /elsif current_user in \('authenticated', 'anon'\) then[\s\S]*?new\.published_at := old\.published_at;[\s\S]*?new\.published_by := old\.published_by;/);
  // Both INSERT and UPDATE triggers attached, and function revoked from public/anon/authenticated
  assert.match(sql4, /create trigger trg_restrict_pharmacy_publication_insert\s+before insert on public\.pharmacies\s+for each row execute function app_security\.restrict_pharmacy_publication\(\);/i);
  assert.match(sql4, /create trigger trg_restrict_pharmacy_publication\s+before update on public\.pharmacies\s+for each row execute function app_security\.restrict_pharmacy_publication\(\);/i);
  assert.match(sql4, /revoke all on function app_security\.restrict_pharmacy_publication\(\) from public, anon, authenticated;/);

  // R8 & R10 in recompute_compliance_checks respect v_p.is_published
  assert.match(sql4, /auto_data_present = \(v_p\.is_published and v_has_pub_meds\)/);
  assert.match(sql4, /when not v_p\.is_published then 'Pharmacy profile is unpublished/);

  // public_price_lists omits raw file_path and exposes has_document boolean
  const priceListView = sql2.match(/create or replace view public\.public_price_lists as[\s\S]*?;/i)?.[0] ?? '';
  assert.ok(priceListView.length > 0);
  assert.match(priceListView, /has_document/);
  assert.doesNotMatch(priceListView, /pl\.file_path,/);

  // published_stock omits all private columns
  const pubStockTbl = sql1.match(/create table public\.published_stock \([\s\S]*?\);/i)?.[0] ?? '';
  for (const forbidden of ['batch_number', 'expiry_date', 'low_stock_threshold', 'supplier_name', 'purchase_cost', 'internal_notes']) {
    assert.doesNotMatch(pubStockTbl, new RegExp(`\\b${forbidden}\\b`));
  }

  // Every bucket in 0003 is private (public = false)
  assert.doesNotMatch(sql3, /,\s*true\s*,/);

  // Service role key never imported in frontend
  const clientConfig = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/siteConfig.ts'), 'utf8');
  assert.doesNotMatch(clientConfig, /process\.env\.SUPABASE_SERVICE_ROLE_KEY/);
});

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ');
}

function normalizeIdentifierList(raw: string): string[] {
  return raw
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

function expandPrivileges(raw: string): Set<string> {
  const all = ['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger'];
  const cleaned = raw.trim().toLowerCase().replace(/\bprivileges\b/g, '').trim();
  if (cleaned === 'all') {
    return new Set(all);
  }
  return new Set(
    cleaned
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
  );
}

function extractPublicRelationName(token: string): string | null {
  const m = token.trim().toLowerCase().match(/^public\.([a-z_][a-z0-9_]*)$/);
  return m ? m[1] : null;
}

test('every public view revokes ALL from public/anon/authenticated and grants SELECT only (incl. future migrations)', () => {
  const migDir = path.resolve(process.cwd(), 'supabase/migrations');
  const files = fs
    .readdirSync(migDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  // Standalone revoke migration 0005 must exist for fresh databases
  assert.ok(
    files.includes('0005_revoke_public_view_writes.sql'),
    'Expected standalone migration 0005_revoke_public_view_writes.sql'
  );

  const trackedRoles = ['public', 'anon', 'authenticated'] as const;
  type RoleName = (typeof trackedRoles)[number];

  // view -> role -> Set<privilege>
  const viewGrants = new Map<string, Record<RoleName, Set<string>>>();
  const supabaseDefaultPrivs = () => ({
    public: new Set<string>(),
    anon: new Set<string>(['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']),
    authenticated: new Set<string>(['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']),
  });

  const nonSelectPrivs = ['insert', 'update', 'delete', 'truncate', 'references', 'trigger'];

  for (const file of files) {
    const cleaned = stripSqlComments(fs.readFileSync(path.join(migDir, file), 'utf8'));
    const statements = cleaned.split(';');
    const numericPrefix = Number.parseInt(file.slice(0, 4), 10);
    const createdInThisFile = new Map<string, { revokedAll: boolean; grantedWrite: boolean }>();

    for (const stmt of statements) {
      const s = stmt.trim();
      if (!s) continue;

      const createViewMatch = s.match(/^create\s+(?:or\s+replace\s+)?view\s+public\.([a-z_][a-z0-9_]*)\b/i);
      if (createViewMatch) {
        const viewName = createViewMatch[1].toLowerCase();
        // Supabase default privileges apply whenever a view is created (or conservatively reset if re-created)
        viewGrants.set(viewName, supabaseDefaultPrivs());
        createdInThisFile.set(viewName, { revokedAll: false, grantedWrite: false });
        continue;
      }

      const revokeMatch = s.match(/^revoke\s+([\s\S]+?)\s+on\s+(?:table\s+)?([\s\S]+?)\s+from\s+([\s\S]+)$/i);
      if (revokeMatch) {
        const privs = expandPrivileges(revokeMatch[1]);
        const targets = normalizeIdentifierList(revokeMatch[2]);
        const roles = normalizeIdentifierList(revokeMatch[3]).filter((r): r is RoleName =>
          (trackedRoles as readonly string[]).includes(r)
        );
        const revokesAllFromAllThree =
          privs.has('insert') &&
          privs.has('update') &&
          privs.has('delete') &&
          privs.has('select') &&
          roles.includes('public') &&
          roles.includes('anon') &&
          roles.includes('authenticated');

        for (const t of targets) {
          const name = extractPublicRelationName(t);
          if (!name || !viewGrants.has(name)) continue;
          const entry = viewGrants.get(name)!;
          for (const r of roles) {
            for (const p of privs) {
              entry[r].delete(p);
            }
          }
          const created = createdInThisFile.get(name);
          if (created && revokesAllFromAllThree) {
            created.revokedAll = true;
          }
        }
        continue;
      }

      const grantMatch = s.match(/^grant\s+([\s\S]+?)\s+on\s+(?:table\s+)?([\s\S]+?)\s+to\s+([\s\S]+)$/i);
      if (grantMatch) {
        const privs = expandPrivileges(grantMatch[1]);
        const targets = normalizeIdentifierList(grantMatch[2]);
        const roles = normalizeIdentifierList(grantMatch[3]).filter((r): r is RoleName =>
          (trackedRoles as readonly string[]).includes(r)
        );
        const grantsNonSelect = [...privs].some((p) => nonSelectPrivs.includes(p));

        for (const t of targets) {
          const name = extractPublicRelationName(t);
          if (!name || !viewGrants.has(name)) continue;
          const entry = viewGrants.get(name)!;
          for (const r of roles) {
            for (const p of privs) {
              entry[r].add(p);
            }
          }
          const created = createdInThisFile.get(name);
          if (created && grantsNonSelect) {
            created.grantedWrite = true;
          }
        }
      }
    }

    // Rule (b): every migration >= 0005 that creates/replaces a public view MUST revoke ALL
    // from public, anon, authenticated and grant SELECT only in the same migration.
    if (numericPrefix >= 5) {
      for (const [viewName, state] of createdInThisFile.entries()) {
        assert.equal(
          state.revokedAll,
          true,
          `Migration ${file} creates/replaces public.${viewName} without REVOKE ALL FROM public, anon, authenticated`
        );
        assert.equal(
          state.grantedWrite,
          false,
          `Migration ${file} grants non-SELECT privileges on public.${viewName}`
        );
      }
    }
  }

  // All 6 known public views must be tracked
  for (const expected of [
    'public_pharmacy_profile',
    'public_drug_licences',
    'public_pharmacists',
    'public_medicines_latest',
    'public_hospital_pricing',
    'public_price_lists',
  ]) {
    assert.ok(viewGrants.has(expected), `Expected public.${expected} to be tracked`);
  }

  // Final effective state across ALL migrations: zero write/other privileges for public/anon/authenticated
  for (const [viewName, grants] of viewGrants.entries()) {
    assert.deepEqual(
      [...grants.public],
      [],
      `public.${viewName} must grant NO privileges to PUBLIC (found: ${[...grants.public].join(', ')})`
    );
    for (const role of ['anon', 'authenticated'] as const) {
      const forbidden = [...grants[role]].filter((p) => p !== 'select');
      assert.deepEqual(
        forbidden,
        [],
        `public.${viewName} grants non-SELECT privileges to ${role}: ${forbidden.join(', ')}`
      );
      assert.equal(
        grants[role].has('select'),
        true,
        `public.${viewName} must still grant SELECT to ${role}`
      );
    }
  }
});

test('every CREATE TABLE in schema public enables Row Level Security (RLS)', () => {
  const migDir = path.resolve(process.cwd(), 'supabase/migrations');
  const files = fs
    .readdirSync(migDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const tables = new Set<string>();
  const rlsEnabled = new Set<string>();

  for (const file of files) {
    const cleaned = stripSqlComments(fs.readFileSync(path.join(migDir, file), 'utf8'));
    for (const match of cleaned.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-z_][a-z0-9_]*)\b/gi)) {
      tables.add(match[1].toLowerCase());
    }
    for (const match of cleaned.matchAll(/\balter\s+table\s+(?:if\s+exists\s+)?public\.([a-z_][a-z0-9_]*)\s+enable\s+row\s+level\s+security\b/gi)) {
      rlsEnabled.add(match[1].toLowerCase());
    }
  }

  assert.ok(tables.size >= 14, `Expected at least 14 public tables, found ${tables.size}`);
  const missingRls = [...tables].filter((t) => !rlsEnabled.has(t)).sort();
  assert.deepEqual(
    missingRls,
    [],
    `Tables in schema public missing ENABLE ROW LEVEL SECURITY: ${missingRls.join(', ')}`
  );
});

test('Migration 0006 enforces transaction wrapper, qr_code immutability, consent/verification guards, clearing rules, and MRP fallback', () => {
  const mig0006Path = path.resolve(process.cwd(), 'supabase/migrations/0006_phase1_public_disclosure_columns.sql');
  const rawSql6 = fs.readFileSync(mig0006Path, 'utf8');
  const sql6 = stripSqlComments(rawSql6);

  // Wrapped in begin; ... commit;
  assert.match(sql6.trim(), /^begin;/i, '0006 must start with begin;');
  assert.match(sql6.trim(), /commit;$/i, '0006 must end with commit;');

  // qr_code is permanent & immutable for ALL roles (including service_role & SECURITY DEFINER)
  const qrFn = sql6.match(/create or replace function app_security\.protect_pharmacy_qr_code\(\)[\s\S]*?\$\$;/i)?.[0] ?? '';
  assert.ok(qrFn.length > 0, 'Missing protect_pharmacy_qr_code()');
  assert.match(qrFn, /if tg_op = 'INSERT' then[\s\S]*?new\.qr_code := left\(replace\(gen_random_uuid\(\)::text, '-', ''\), 16\);/i);
  assert.match(qrFn, /if new\.qr_code is distinct from old\.qr_code then[\s\S]*?raise exception/i);
  // Must NOT bypass qr_code immutability for service_role
  assert.doesNotMatch(qrFn, /current_user\s+in\s*\(/i, 'qr_code immutability must apply to ALL roles');
  assert.match(sql6, /drop trigger if exists trg_protect_pharmacy_qr_code on public\.pharmacies;/i);
  assert.match(sql6, /create trigger trg_protect_pharmacy_qr_code\s+before insert or update on public\.pharmacies/i);

  // Pharmacist trigger: SECURITY INVOKER, BEFORE INSERT OR UPDATE, drops old trigger first
  const phFn = sql6.match(/create or replace function app_security\.restrict_pharmacist_self_update\(\)[\s\S]*?\$\$;/i)?.[0] ?? '';
  assert.ok(phFn.length > 0, 'Missing restrict_pharmacist_self_update()');
  assert.match(phFn, /security invoker/i);
  assert.match(sql6, /drop trigger if exists trg_restrict_pharmacist_self_update on public\.pharmacists;/i);
  assert.match(sql6, /create trigger trg_restrict_pharmacist_self_update\s+before insert or update on public\.pharmacists/i);

  // Non-owner blocked from setting consent & verification on INSERT
  const insertBranch = phFn.match(/if tg_op = 'INSERT' then([\s\S]*?)return new;\s*end if;/i)?.[1] ?? '';
  assert.ok(insertBranch.length > 0, 'Missing INSERT branch in restrict_pharmacist_self_update()');
  assert.match(insertBranch, /has_pharmacy_role\(new\.pharmacy_id, array\['pharmacy_owner'\]\)/i);
  for (const col of [
    'photo_consent_recorded_at',
    'photo_consent_recorded_by',
    'qualifications_verified',
    'qualifications_verified_at',
    'qualifications_verified_by',
  ]) {
    assert.match(insertBranch, new RegExp(`new\\.${col}`), `INSERT guard must check ${col}`);
  }

  // UPDATE branch preserves all 5 original 0004 checks AND blocks non-owners on consent & verification
  const updateBranch = phFn.split(/return new;\s*end if;/i).slice(1).join('');
  assert.match(updateBranch, /has_pharmacy_role\(old\.pharmacy_id, array\['pharmacy_owner'\]\)/i);
  for (const col of [
    'pharmacy_id',
    'linked_user_id',
    'display_order',
    'is_active',
    'is_published',
    'photo_consent_recorded_at',
    'photo_consent_recorded_by',
    'qualifications_verified',
    'qualifications_verified_at',
    'qualifications_verified_by',
  ]) {
    assert.match(updateBranch, new RegExp(`new\\.${col} is distinct from old\\.${col}`), `UPDATE guard must check ${col}`);
  }

  // Photo change unconditionally clears consent; qualification change unconditionally clears verification
  assert.match(
    updateBranch,
    /if new\.photo_path is distinct from old\.photo_path[\s\S]*?new\.photo_consent_recorded_at := null;\s*new\.photo_consent_recorded_by := null;/i
  );
  assert.match(
    updateBranch,
    /if new\.qualifications is distinct from old\.qualifications[\s\S]*?new\.qualifications_verified := false;\s*new\.qualifications_verified_at := null;\s*new\.qualifications_verified_by := null;/i
  );

  // Batch-level MRP with medicine fallback in publish_weekly_stock_snapshot()
  const pubStockFn = sql6.match(/create or replace function public\.publish_weekly_stock_snapshot\([\s\S]*?\$\$;/i)?.[0] ?? '';
  assert.ok(pubStockFn.length > 0, 'Missing publish_weekly_stock_snapshot() in 0006');
  assert.match(pubStockFn, /max\(b\.mrp\) filter \(where b\.expiry_date >= v_today_ist and b\.quantity > 0\)/i);
  assert.match(pubStockFn, /coalesce\(vs\.active_batch_max_mrp, m\.mrp\)/i);
  assert.match(pubStockFn, /m\.pack_unit/i);
  // Preserves auth & confirmation & activity log checks from 0004
  assert.match(pubStockFn, /if v_uid is null then/i);
  assert.match(pubStockFn, /app_security\.can_publish_stock\(p_pharmacy_id\)/i);
  assert.match(pubStockFn, /if p_confirmed_checkbox is not true then/i);
  assert.match(pubStockFn, /insert into public\.activity_logs/i);

  // Views carry security_barrier = true and revoke/grant statements follow
  for (const viewName of [
    'public_pharmacy_profile',
    'public_drug_licences',
    'public_pharmacists',
    'public_medicines_latest',
    'public_hospital_pricing',
    'public_price_lists',
  ]) {
    assert.match(
      sql6,
      new RegExp(`create or replace view public\\.${viewName}\\s+with \\(security_barrier = true\\) as`, 'i'),
      `View ${viewName} must set with (security_barrier = true)`
    );
  }
  assert.match(sql6, /ph\.photo_consent_recorded_at is not null/i);
  assert.match(sql6, /ph\.qualifications_verified = true/i);
});

test('pharmacist photo endpoint requires consent and pharmacist-photos bucket stays private', () => {
  const routesSql = fs.readFileSync(path.resolve(process.cwd(), 'server/httpRoutes.ts'), 'utf8');
  const photoBlock = routesSql.match(/bucket === 'pharmacist-photos'[\s\S]*?authorized = Boolean\(match\);/)?.[0] ?? '';
  assert.ok(photoBlock.length > 0, 'Missing pharmacist-photos handler in server/httpRoutes.ts');
  assert.match(photoBlock, /\.eq\('is_active', true\)/);
  assert.match(photoBlock, /\.eq\('is_published', true\)/);
  assert.match(photoBlock, /\.not\('photo_consent_recorded_at', 'is', null\)/);

  const storageSql = stripSqlComments(
    fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/0003_storage_buckets.sql'), 'utf8')
  );
  assert.match(storageSql, /'pharmacist-photos',\s*'pharmacist-photos',\s*false,/i);
  assert.doesNotMatch(storageSql, /\bto\s+anon\b/i, 'Storage policies must never grant access to anon');
  assert.doesNotMatch(storageSql, /\bto\s+public\b/i, 'Storage policies must never grant access to public');
});


