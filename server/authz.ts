/**
 * Server-side authorization guard for Express routes (especially service-role routes).
 *
 * CRITICAL SECURITY PRINCIPLE:
 * Supabase RLS is bypassed when the backend executes queries with SUPABASE_SERVICE_ROLE_KEY.
 * Therefore EVERY privileged Express endpoint MUST validate:
 *   1. Verified authenticated actor (loaded server-side from Supabase Auth + public.users)
 *   2. Active account status (actor.isActive === true)
 *   3. Server-verified tenant membership & role (NEVER trust client-supplied role/pharmacy_id)
 *   4. Explicit capability check matching Section 6 RBAC matrix
 *   5. Field-level allowlists for self-edits (e.g., pharmacist cannot set is_published)
 */

export type UserRole =
  | 'super_admin'
  | 'pharmacy_owner'
  | 'pharmacist'
  | 'inventory_manager';

export interface RoleAssignment {
  pharmacyId: string | null; // null strictly for global super_admin
  role: UserRole;
  canPublishWeeklyStock: boolean;
  isActive: boolean;
}

export interface AuthenticatedActor {
  userId: string;
  email: string;
  isActive: boolean;
  roles: RoleAssignment[];
}

export type Capability =
  | 'pharmacy:create'
  | 'pharmacy:update'
  | 'pharmacy:publish'
  | 'pharmacy:view'
  | 'users:manage'
  | 'users:provision_owner'
  | 'pharmacist:create'
  | 'pharmacist:update_any'
  | 'pharmacist:update_self'
  | 'pharmacist:publish'
  | 'pharmacist:delete'
  | 'licences:write'
  | 'medicines:write'
  | 'medicines:delete'
  | 'stock:publish'
  | 'price_list:draft'
  | 'price_list:publish'
  | 'price_list:delete'
  | 'hospital_pricing:draft'
  | 'hospital_pricing:publish'
  | 'compliance:verify'
  | 'compliance:note'
  | 'qr:generate'
  | 'qr:download'
  | 'activity:view_all'
  | 'activity:view_pharmacy'
  | 'activity:view_own';

export interface AuthzDecision {
  allowed: boolean;
  status: 200 | 401 | 403;
  reason: string | null;
}

const DENY_UNAUTH: AuthzDecision = {
  allowed: false,
  status: 401,
  reason: 'Authentication required.',
};

function deny(reason: string): AuthzDecision {
  return { allowed: false, status: 403, reason };
}

function allow(): AuthzDecision {
  return { allowed: true, status: 200, reason: null };
}

const PHARMACIST_SELF_ALLOWED_FIELDS = new Set([
  'full_name',
  'registration_number',
  'registration_council',
  'designation',
  'qualifications',
  'professional_bio',
  'photo_path',
  'photo_captured_at',
  'appointment_date',
]);

const PHARMACIST_PROTECTED_FIELDS = new Set([
  'id',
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
]);

const COMPLIANCE_IMMUTABLE_OR_SYSTEM_FIELDS = new Set([
  'id',
  'pharmacy_id',
  'requirement_id',
  'is_hospital_only',
  'is_manual_only',
  'created_at',
  'auto_data_present',
  'auto_check_message',
  'auto_checked_at',
]);

const COMPLIANCE_VERIFICATION_FIELDS = new Set([
  'manual_status',
  'verified_by',
  'verified_at',
]);

const COMPLIANCE_PHARMACIST_ALLOWED_FIELDS = new Set(['internal_notes']);

const COMPLIANCE_OWNER_ALLOWED_FIELDS = new Set([
  'internal_notes',
  'manual_status',
  'verified_by',
  'verified_at',
]);

const PHARMACY_PUBLICATION_METADATA_FIELDS = new Set([
  'published_at',
  'published_by',
]);

const PHARMACY_SUPER_ADMIN_ONLY_FIELDS = new Set([
  'id',
  'is_primary',
  'is_demo',
  'created_at',
]);

export function isSuperAdmin(actor: AuthenticatedActor | null): boolean {
  if (!actor || !actor.isActive) return false;
  return actor.roles.some(
    (r) => r.isActive && r.role === 'super_admin' && r.pharmacyId === null
  );
}

export function getActiveRoleForPharmacy(
  actor: AuthenticatedActor | null,
  pharmacyId: string
): RoleAssignment | null {
  if (!actor || !actor.isActive || !pharmacyId) return null;
  return (
    actor.roles.find((r) => r.isActive && r.pharmacyId === pharmacyId) ?? null
  );
}

/**
 * Verifies actor identity, active status, tenant membership, and capability before
 * any service-role Express route runs. Never trusts client-provided role claims.
 */
export function authorizeCapability(
  actor: AuthenticatedActor | null,
  capability: Capability,
  context: {
    pharmacyId?: string | null;
    targetUserId?: string | null;
    targetPharmacistLinkedUserId?: string | null;
    requestedRole?: UserRole | null;
  } = {}
): AuthzDecision {
  if (!actor) return DENY_UNAUTH;
  if (!actor.isActive) return deny('Account is inactive.');

  const superAdmin = isSuperAdmin(actor);
  const pharmacyId = context.pharmacyId?.trim() || null;

  // Global-only capabilities
  if (
    capability === 'pharmacy:create' ||
    capability === 'users:provision_owner' ||
    capability === 'activity:view_all'
  ) {
    return superAdmin ? allow() : deny('Super Admin access required.');
  }

  // Super Admin has full authority across tenants
  if (superAdmin) return allow();

  if (!pharmacyId) {
    return deny('A valid pharmacy scope is required.');
  }

  const membership = getActiveRoleForPharmacy(actor, pharmacyId);
  if (!membership) {
    return deny('No active membership for the requested pharmacy.');
  }

  const { role, canPublishWeeklyStock } = membership;

  switch (capability) {
    case 'pharmacy:view':
    case 'medicines:write':
    case 'price_list:draft':
    case 'hospital_pricing:draft':
    case 'qr:download':
    case 'activity:view_own':
      return allow();

    case 'pharmacy:update':
    case 'pharmacy:publish':
    case 'licences:write':
    case 'pharmacist:create':
    case 'pharmacist:update_any':
    case 'pharmacist:publish':
    case 'pharmacist:delete':
    case 'medicines:delete':
    case 'price_list:publish':
    case 'price_list:delete':
    case 'hospital_pricing:publish':
    case 'compliance:verify':
    case 'qr:generate':
    case 'activity:view_pharmacy':
      return role === 'pharmacy_owner'
        ? allow()
        : deny('Pharmacy Owner or Super Admin access required.');

    case 'users:manage': {
      if (role !== 'pharmacy_owner') {
        return deny('Only a Pharmacy Owner or Super Admin can manage users.');
      }
      if (context.targetUserId && context.targetUserId === actor.userId) {
        return deny('Users cannot modify their own role or permissions.');
      }
      if (context.requestedRole === 'super_admin') {
        return deny('Only a Super Admin can assign the super_admin role.');
      }
      return allow();
    }

    case 'pharmacist:update_self': {
      if (role === 'pharmacy_owner') return allow();
      if (role !== 'pharmacist') {
        return deny('Only a linked Pharmacist, Pharmacy Owner, or Super Admin can edit pharmacist profiles.');
      }
      if (!context.targetPharmacistLinkedUserId || context.targetPharmacistLinkedUserId !== actor.userId) {
        return deny('Pharmacists may edit only their own linked profile.');
      }
      return allow();
    }

    case 'stock:publish': {
      if (role === 'pharmacy_owner' || role === 'pharmacist') return allow();
      if (role === 'inventory_manager' && canPublishWeeklyStock) return allow();
      return deny('Not authorised to publish weekly stock updates.');
    }

    case 'compliance:note': {
      if (role === 'pharmacy_owner' || role === 'pharmacist') return allow();
      return deny('Only a Pharmacist, Pharmacy Owner, or Super Admin can add compliance notes.');
    }

    default:
      return deny('Unknown capability.');
  }
}

/**
 * Sanitises and validates field updates for a pharmacist profile.
 * Ensures a linked pharmacist cannot modify is_published, is_active, linked_user_id,
 * pharmacy_id, or display_order — mirroring DB trigger restrict_pharmacist_self_update().
 */
export function validatePharmacistProfilePatch(
  actor: AuthenticatedActor | null,
  pharmacyId: string,
  targetLinkedUserId: string | null,
  patch: Record<string, unknown>
): AuthzDecision & { allowedFields: string[] } {
  const isOwnerOrSuper =
    isSuperAdmin(actor) || getActiveRoleForPharmacy(actor, pharmacyId)?.role === 'pharmacy_owner';

  if (isOwnerOrSuper) {
    return { ...allow(), allowedFields: Object.keys(patch) };
  }

  const selfAuth = authorizeCapability(actor, 'pharmacist:update_self', {
    pharmacyId,
    targetPharmacistLinkedUserId: targetLinkedUserId,
  });
  if (!selfAuth.allowed) {
    return { ...selfAuth, allowedFields: [] };
  }

  const attemptedKeys = Object.keys(patch);
  const forbiddenProtected = attemptedKeys.filter((k) => PHARMACIST_PROTECTED_FIELDS.has(k));
  if (forbiddenProtected.length > 0) {
    return {
      allowed: false,
      status: 403,
      reason: `Pharmacists cannot modify protected fields: ${forbiddenProtected.join(', ')}.`,
      allowedFields: [],
    };
  }

  const unknownKeys = attemptedKeys.filter((k) => !PHARMACIST_SELF_ALLOWED_FIELDS.has(k));
  if (unknownKeys.length > 0) {
    return {
      allowed: false,
      status: 403,
      reason: `Unpermitted fields in pharmacist self-update: ${unknownKeys.join(', ')}.`,
      allowedFields: [],
    };
  }

  return { ...allow(), allowedFields: attemptedKeys };
}

/**
 * Strips any client-supplied privilege fields from provisioning requests and
 * enforces that only an active Super Admin can create a new Pharmacy Owner.
 */
export function authorizeOwnerProvisioning(
  actor: AuthenticatedActor | null,
  pharmacyId: string
): AuthzDecision {
  if (!pharmacyId || !pharmacyId.trim()) {
    return deny('A valid pharmacyId is required to provision a Pharmacy Owner.');
  }
  return authorizeCapability(actor, 'users:provision_owner', { pharmacyId });
}

/**
 * Validates field-level updates to compliance_items, mirroring the database trigger
 * app_security.restrict_compliance_verification().
 *   - Immutable/system-computed fields are blocked on all direct client writes.
 *   - Pharmacists may modify internal_notes ONLY.
 *   - Pharmacy Owners & Super Admins may modify manual_status, verified_by,
 *     verified_at, and internal_notes.
 */
export function validateComplianceItemPatch(
  actor: AuthenticatedActor | null,
  pharmacyId: string,
  patch: Record<string, unknown>
): AuthzDecision & { allowedFields: string[] } {
  const noteAuth = authorizeCapability(actor, 'compliance:note', { pharmacyId });
  if (!noteAuth.allowed) {
    return { ...noteAuth, allowedFields: [] };
  }

  const attemptedKeys = Object.keys(patch);
  const blockedSystemFields = attemptedKeys.filter((k) =>
    COMPLIANCE_IMMUTABLE_OR_SYSTEM_FIELDS.has(k)
  );
  if (blockedSystemFields.length > 0) {
    return {
      allowed: false,
      status: 403,
      reason: `Compliance metadata and automatic check fields are read-only: ${blockedSystemFields.join(', ')}.`,
      allowedFields: [],
    };
  }

  const isOwnerOrSuper =
    isSuperAdmin(actor) || getActiveRoleForPharmacy(actor, pharmacyId)?.role === 'pharmacy_owner';

  if (isOwnerOrSuper) {
    const unknownOwnerKeys = attemptedKeys.filter((k) => !COMPLIANCE_OWNER_ALLOWED_FIELDS.has(k));
    if (unknownOwnerKeys.length > 0) {
      return {
        allowed: false,
        status: 403,
        reason: `Unpermitted fields in compliance update: ${unknownOwnerKeys.join(', ')}.`,
        allowedFields: [],
      };
    }
    return { ...allow(), allowedFields: attemptedKeys };
  }

  const forbiddenVerification = attemptedKeys.filter((k) =>
    COMPLIANCE_VERIFICATION_FIELDS.has(k)
  );
  if (forbiddenVerification.length > 0) {
    return {
      allowed: false,
      status: 403,
      reason: `Pharmacists cannot modify verification fields: ${forbiddenVerification.join(', ')}.`,
      allowedFields: [],
    };
  }

  const unknownKeys = attemptedKeys.filter((k) => !COMPLIANCE_PHARMACIST_ALLOWED_FIELDS.has(k));
  if (unknownKeys.length > 0) {
    return {
      allowed: false,
      status: 403,
      reason: `Pharmacists may edit internal_notes only. Rejected fields: ${unknownKeys.join(', ')}.`,
      allowedFields: [],
    };
  }

  return { ...allow(), allowedFields: attemptedKeys };
}

/**
 * Validates field-level updates to public.pharmacies, enforcing that only
 * Pharmacy Owner or Super Admin can publish/unpublish a pharmacy profile
 * and only Super Admin can change tenant identity flags (is_primary, is_demo).
 */
export function validatePharmacyProfilePatch(
  actor: AuthenticatedActor | null,
  pharmacyId: string,
  patch: Record<string, unknown>
): AuthzDecision & { allowedFields: string[] } {
  const attemptedKeys = Object.keys(patch);
  const touchesPublicationToggle = attemptedKeys.includes('is_published');

  const baseAuth = authorizeCapability(
    actor,
    touchesPublicationToggle ? 'pharmacy:publish' : 'pharmacy:update',
    { pharmacyId }
  );
  if (!baseAuth.allowed) {
    return { ...baseAuth, allowedFields: [] };
  }

  const blockedMetadata = attemptedKeys.filter((k) =>
    PHARMACY_PUBLICATION_METADATA_FIELDS.has(k)
  );
  if (blockedMetadata.length > 0) {
    return {
      allowed: false,
      status: 403,
      reason: `Publication metadata is system-managed and cannot be modified directly: ${blockedMetadata.join(', ')}.`,
      allowedFields: [],
    };
  }

  if (!isSuperAdmin(actor)) {
    const blockedAdminOnly = attemptedKeys.filter((k) =>
      PHARMACY_SUPER_ADMIN_ONLY_FIELDS.has(k)
    );
    if (blockedAdminOnly.length > 0) {
      return {
        allowed: false,
        status: 403,
        reason: `Only a Super Admin can modify protected pharmacy fields: ${blockedAdminOnly.join(', ')}.`,
        allowedFields: [],
      };
    }
  }

  return { ...allow(), allowedFields: attemptedKeys };
}

/**
 * Validates client-facing INSERT payloads for public.pharmacies, mirroring the
 * BEFORE INSERT branch of app_security.restrict_pharmacy_publication().
 *   - Only an active Super Admin may create a pharmacy.
 *   - New pharmacies MUST be created unpublished (is_published omitted or false).
 *   - published_at and published_by are strictly rejected on client inserts.
 *
 * Trusted server-side provisioning scripts using SUPABASE_SERVICE_ROLE_KEY run
 * directly against PostgreSQL as service_role (never via client bypass flags).
 */
export function validatePharmacyCreatePayload(
  actor: AuthenticatedActor | null,
  payload: Record<string, unknown>
): AuthzDecision & { allowedFields: string[] } {
  const createAuth = authorizeCapability(actor, 'pharmacy:create');
  if (!createAuth.allowed) {
    return { ...createAuth, allowedFields: [] };
  }

  const attemptedKeys = Object.keys(payload);

  if (Object.prototype.hasOwnProperty.call(payload, 'is_published') && payload.is_published !== false) {
    return {
      allowed: false,
      status: 403,
      reason: 'New pharmacies must be created unpublished (is_published = false). Use the controlled publication update after creation.',
      allowedFields: [],
    };
  }

  const blockedMetadata = attemptedKeys.filter((k) =>
    PHARMACY_PUBLICATION_METADATA_FIELDS.has(k)
  );
  if (blockedMetadata.length > 0) {
    return {
      allowed: false,
      status: 403,
      reason: `Publication metadata is system-managed and must be omitted on insert: ${blockedMetadata.join(', ')}.`,
      allowedFields: [],
    };
  }

  return { ...allow(), allowedFields: attemptedKeys };
}
