/**
 * Pure validation, media-sniffing, and removal-warning helpers for
 * pharmacy details, drug licences, and pharmacist management.
 *
 * Shared cleanly between Express server routes and React UI panels.
 * No database, Node, or browser-only dependencies.
 */

export type AllowedImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

export const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB (matches storage bucket limit)

export const OPERATING_DAY_KEYS = [
  { key: 'mon', label: 'Monday' },
  { key: 'tue', label: 'Tuesday' },
  { key: 'wed', label: 'Wednesday' },
  { key: 'thu', label: 'Thursday' },
  { key: 'fri', label: 'Friday' },
  { key: 'sat', label: 'Saturday' },
  { key: 'sun', label: 'Sunday' },
] as const;

export type OperatingHoursValue = Record<string, string> | string | null;

export interface LicenceInputResult {
  ok: boolean;
  error?: string;
  values?: {
    licence_number?: string;
    licence_type?: string;
    issuing_authority?: string | null;
    issued_date?: string | null;
    expiry_date?: string | null;
    is_published?: boolean;
  };
}

export interface PharmacistInputResult {
  ok: boolean;
  error?: string;
  values?: Record<string, unknown>;
}

/**
 * Verifies real image format from file magic bytes rather than trusting
 * Content-Type headers or file extensions.
 */
export function detectImageMimeType(bytes: Uint8Array): AllowedImageMime | null {
  if (!bytes || bytes.length < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: "RIFF" <4 bytes> "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

export function extensionForImageMime(mime: AllowedImageMime): 'jpg' | 'png' | 'webp' {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/png') return 'png';
  return 'webp';
}

export function validateOptionalEmail(raw: unknown): { ok: boolean; value: string | null; error?: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, value: null, error: 'Email must be text.' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
    return { ok: false, value: null, error: 'Enter a valid email address.' };
  }
  return { ok: true, value: trimmed.toLowerCase() };
}

export function validateOptionalPhone(raw: unknown): { ok: boolean; value: string | null; error?: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, value: null, error: 'Phone must be text.' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.length > 30 || digits.length < 7 || digits.length > 15 || !/^[0-9+\-()\s]+$/.test(trimmed)) {
    return { ok: false, value: null, error: 'Enter a valid phone number (7–15 digits).' };
  }
  return { ok: true, value: trimmed };
}

export function validateOperatingHours(raw: unknown): {
  ok: boolean;
  value: OperatingHoursValue;
  error?: string;
} {
  if (raw === null || raw === undefined) return { ok: true, value: null };

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: null };
    if (trimmed.length > 400) {
      return { ok: false, value: null, error: 'Opening hours text is too long (max 400 characters).' };
    }
    return { ok: true, value: { summary: trimmed } };
  }

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, value: null, error: 'Opening hours must be a key-value schedule or text.' };
  }

  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 14) {
    return { ok: false, value: null, error: 'Opening hours has too many entries.' };
  }

  const clean: Record<string, string> = {};
  for (const [rawKey, rawVal] of entries) {
    const key = rawKey.trim().toLowerCase();
    if (!key || key.length > 32 || !/^[a-z0-9_-]+$/.test(key)) {
      return { ok: false, value: null, error: `Invalid opening hours key: "${rawKey}".` };
    }
    if (rawVal === null || rawVal === undefined) continue;
    if (typeof rawVal !== 'string') {
      return { ok: false, value: null, error: `Opening hours value for "${key}" must be text.` };
    }
    const val = rawVal.trim();
    if (!val) continue;
    if (val.length > 120) {
      return { ok: false, value: null, error: `Opening hours value for "${key}" is too long.` };
    }
    clean[key] = val;
  }

  return { ok: true, value: Object.keys(clean).length > 0 ? clean : null };
}

export function isIsoDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function validateLicenceInput(
  raw: Record<string, unknown>,
  options: { isCreate: boolean; existing?: { issued_date?: string | null; expiry_date?: string | null } }
): LicenceInputResult {
  const values: NonNullable<LicenceInputResult['values']> = {};

  if (options.isCreate || Object.prototype.hasOwnProperty.call(raw, 'licence_number')) {
    const num = typeof raw.licence_number === 'string' ? raw.licence_number.trim() : '';
    if (!num) {
      return { ok: false, error: 'Licence number is required.' };
    }
    if (num.length > 100) {
      return { ok: false, error: 'Licence number must be 100 characters or fewer.' };
    }
    values.licence_number = num;
  }

  if (options.isCreate || Object.prototype.hasOwnProperty.call(raw, 'licence_type')) {
    const type = typeof raw.licence_type === 'string' ? raw.licence_type.trim() : '';
    if (!type) {
      return { ok: false, error: 'Licence type is required (e.g. Form 20 & 21 Retail).' };
    }
    if (type.length > 120) {
      return { ok: false, error: 'Licence type must be 120 characters or fewer.' };
    }
    values.licence_type = type;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'issuing_authority')) {
    if (raw.issuing_authority === null || raw.issuing_authority === '') {
      values.issuing_authority = null;
    } else if (typeof raw.issuing_authority === 'string') {
      const trimmed = raw.issuing_authority.trim();
      if (trimmed.length > 200) {
        return { ok: false, error: 'Issuing authority must be 200 characters or fewer.' };
      }
      values.issuing_authority = trimmed || null;
    } else {
      return { ok: false, error: 'Issuing authority must be text.' };
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'issued_date')) {
    if (raw.issued_date === null || raw.issued_date === '') {
      values.issued_date = null;
    } else if (isIsoDateString(raw.issued_date)) {
      values.issued_date = raw.issued_date;
    } else {
      return { ok: false, error: 'Issued date must be a valid date (YYYY-MM-DD).' };
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'expiry_date')) {
    if (raw.expiry_date === null || raw.expiry_date === '') {
      values.expiry_date = null;
    } else if (isIsoDateString(raw.expiry_date)) {
      values.expiry_date = raw.expiry_date;
    } else {
      return { ok: false, error: 'Expiry date must be a valid date (YYYY-MM-DD).' };
    }
  }

  const effectiveIssued = Object.prototype.hasOwnProperty.call(values, 'issued_date')
    ? values.issued_date ?? null
    : options.existing?.issued_date ?? null;
  const effectiveExpiry = Object.prototype.hasOwnProperty.call(values, 'expiry_date')
    ? values.expiry_date ?? null
    : options.existing?.expiry_date ?? null;

  if (effectiveIssued && effectiveExpiry && effectiveExpiry < effectiveIssued) {
    return { ok: false, error: 'Expiry date cannot be earlier than issued date.' };
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'is_published')) {
    if (typeof raw.is_published !== 'boolean') {
      return { ok: false, error: 'Publish status must be true or false.' };
    }
    values.is_published = raw.is_published;
  } else if (options.isCreate) {
    values.is_published = false;
  }

  if (!options.isCreate && Object.keys(values).length === 0) {
    return { ok: false, error: 'No valid licence fields provided.' };
  }

  return { ok: true, values };
}

export function validatePharmacistInput(
  raw: Record<string, unknown>,
  options: { isCreate: boolean; isOwnerOrSuper: boolean }
): PharmacistInputResult {
  const values: Record<string, unknown> = {};

  // Owner-only consent & verification flags may NEVER be changed directly through profile save.
  const systemManagedKeys = [
    'photo_consent',
    'photo_consent_recorded_at',
    'photo_consent_recorded_by',
    'qualifications_verified',
    'qualifications_verified_at',
    'qualifications_verified_by',
    'id',
    'pharmacy_id',
    'linked_user_id',
    'photo_path',
    'photo_captured_at',
  ];
  for (const key of systemManagedKeys) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      return { ok: false, error: `Field "${key}" cannot be updated through this endpoint.` };
    }
  }

  if (!options.isOwnerOrSuper) {
    for (const ownerOnlyKey of ['is_active', 'is_published', 'display_order']) {
      if (Object.prototype.hasOwnProperty.call(raw, ownerOnlyKey)) {
        return { ok: false, error: 'Only a Pharmacy Owner or Super Admin can change this setting.' };
      }
    }
  }

  const textFieldLimits: Array<{ key: string; label: string; max: number; requiredOnCreate?: boolean }> = [
    { key: 'full_name', label: 'Full name', max: 160, requiredOnCreate: true },
    { key: 'registration_number', label: 'Registration number', max: 100 },
    { key: 'registration_council', label: 'Registration council', max: 160 },
    { key: 'designation', label: 'Designation', max: 120 },
    { key: 'qualifications', label: 'Qualifications', max: 200 },
    { key: 'professional_bio', label: 'Introduction', max: 1000 },
  ];

  for (const field of textFieldLimits) {
    if (options.isCreate && field.requiredOnCreate && !Object.prototype.hasOwnProperty.call(raw, field.key)) {
      return { ok: false, error: `${field.label} is required.` };
    }
    if (!Object.prototype.hasOwnProperty.call(raw, field.key)) continue;

    const input = raw[field.key];
    if (input === null || input === '') {
      if (field.requiredOnCreate) {
        return { ok: false, error: `${field.label} is required.` };
      }
      values[field.key] = null;
      continue;
    }
    if (typeof input !== 'string') {
      return { ok: false, error: `${field.label} must be text.` };
    }
    const trimmed = input.trim();
    if (field.requiredOnCreate && trimmed.length < 2) {
      return { ok: false, error: `${field.label} must be at least 2 characters.` };
    }
    if (trimmed.length > field.max) {
      return { ok: false, error: `${field.label} must be ${field.max} characters or fewer.` };
    }
    values[field.key] = trimmed || null;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'appointment_date')) {
    if (raw.appointment_date === null || raw.appointment_date === '') {
      values.appointment_date = null;
    } else if (isIsoDateString(raw.appointment_date)) {
      values.appointment_date = raw.appointment_date;
    } else {
      return { ok: false, error: 'Appointment date must be a valid date (YYYY-MM-DD).' };
    }
  }

  if (options.isOwnerOrSuper) {
    if (Object.prototype.hasOwnProperty.call(raw, 'is_active')) {
      if (typeof raw.is_active !== 'boolean') {
        return { ok: false, error: 'Active status must be true or false.' };
      }
      values.is_active = raw.is_active;
    } else if (options.isCreate) {
      values.is_active = true;
    }

    if (Object.prototype.hasOwnProperty.call(raw, 'is_published')) {
      if (typeof raw.is_published !== 'boolean') {
        return { ok: false, error: 'Publish status must be true or false.' };
      }
      values.is_published = raw.is_published;
    } else if (options.isCreate) {
      values.is_published = false;
    }

    if (Object.prototype.hasOwnProperty.call(raw, 'display_order')) {
      const n = Number(raw.display_order);
      if (!Number.isInteger(n) || n < 0 || n > 999) {
        return { ok: false, error: 'Display order must be a whole number from 0 to 999.' };
      }
      values.display_order = n;
    }
  }

  // Never allow an inactive pharmacist to remain published
  if (values.is_active === false) {
    values.is_published = false;
  }

  if (!options.isCreate && Object.keys(values).length === 0) {
    return { ok: false, error: 'No valid pharmacist fields provided.' };
  }

  return { ok: true, values };
}

function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length === 0;
  return false;
}

/**
 * Returns human-readable warnings when a pharmacy profile update removes
 * required or customer-visible information from the live website.
 */
export function getPharmacyRemovalWarnings(
  before: {
    name?: string | null;
    licence_holder_name?: string | null;
    address_line1?: string | null;
    city?: string | null;
    postal_code?: string | null;
    phone?: string | null;
    email?: string | null;
    operating_hours?: unknown;
    is_published?: boolean;
  },
  after: Record<string, unknown>
): string[] {
  const warnings: string[] = [];
  if (!before.is_published) return warnings;

  if (after.is_published === false) {
    warnings.push('Unpublishing hides this entire pharmacy website from customers immediately.');
  }

  const requiredChecks: Array<{ key: keyof typeof before; label: string }> = [
    { key: 'licence_holder_name', label: 'licence holder name' },
    { key: 'address_line1', label: 'street address' },
    { key: 'postal_code', label: '6-digit PIN code' },
    { key: 'phone', label: 'phone number' },
    { key: 'operating_hours', label: 'opening hours' },
  ];

  for (const check of requiredChecks) {
    if (!Object.prototype.hasOwnProperty.call(after, check.key)) continue;
    if (!isBlank(before[check.key]) && isBlank(after[check.key])) {
      warnings.push(
        `Removing the ${check.label} will display "Information not yet published" or hide it on the public website.`
      );
    }
  }

  return warnings;
}

export function getLicenceRemovalWarnings(
  action: 'hide' | 'delete',
  licence: { licence_number: string; is_published: boolean },
  totalPublishedCount: number
): string[] {
  const warnings: string[] = [];
  if (!licence.is_published) return warnings;

  if (action === 'delete') {
    warnings.push(`Deleting licence "${licence.licence_number}" removes it permanently from the public website.`);
  } else {
    warnings.push(`Hiding licence "${licence.licence_number}" removes it from the public website immediately.`);
  }

  if (totalPublishedCount <= 1) {
    warnings.push(
      'This is the last published drug licence. Without it, public pages will show "Information not yet published".'
    );
  }

  return warnings;
}

export function getPharmacistRemovalWarnings(
  before: {
    full_name: string;
    is_active: boolean;
    is_published: boolean;
    registration_number?: string | null;
    registration_council?: string | null;
    qualifications?: string | null;
    qualifications_verified?: boolean;
    photo_path?: string | null;
    photo_consent_recorded_at?: string | null;
  },
  after: {
    action?: 'update' | 'delete' | 'replace_photo' | 'remove_photo' | 'revoke_consent' | 'unverify_qualifications';
    is_active?: boolean;
    is_published?: boolean;
    registration_number?: string | null;
    registration_council?: string | null;
    qualifications?: string | null;
  },
  totalPublishedActiveCount: number
): string[] {
  const warnings: string[] = [];

  if (after.action === 'replace_photo' && before.photo_consent_recorded_at) {
    warnings.push(
      'Replacing this photo will immediately clear the recorded photo consent and hide the photo from the public website until consent is recorded again.'
    );
    return warnings;
  }

  if (after.action === 'remove_photo' && before.photo_path) {
    warnings.push(
      before.photo_consent_recorded_at
        ? 'Removing this photo also clears the recorded photo consent and removes it from the public website.'
        : 'This photo will be removed permanently.'
    );
    return warnings;
  }

  if (after.action === 'revoke_consent' && before.photo_consent_recorded_at) {
    warnings.push('Removing consent hides this pharmacist photo from the public website immediately.');
    return warnings;
  }

  if (after.action === 'unverify_qualifications' && before.qualifications_verified) {
    warnings.push('Removing verification hides the qualifications text from the public website immediately.');
    return warnings;
  }

  const losingPublicVisibility =
    before.is_active &&
    before.is_published &&
    (after.action === 'delete' || after.is_active === false || after.is_published === false);

  if (losingPublicVisibility) {
    if (after.action === 'delete') {
      warnings.push(`Deleting "${before.full_name}" removes them from the public website immediately.`);
    } else if (after.is_active === false) {
      warnings.push(`Deactivating "${before.full_name}" also hides them from the public website immediately.`);
    } else {
      warnings.push(`Unpublishing "${before.full_name}" hides them from the public website immediately.`);
    }

    if (totalPublishedActiveCount <= 1) {
      warnings.push(
        'This is the last published active pharmacist. Public pages will show "Information not yet published".'
      );
    }
  }

  if (
    before.is_published &&
    Object.prototype.hasOwnProperty.call(after, 'registration_number') &&
    !isBlank(before.registration_number) &&
    isBlank(after.registration_number)
  ) {
    warnings.push('Removing the registration number will show "Information not yet published" on public pages.');
  }

  if (
    before.is_published &&
    Object.prototype.hasOwnProperty.call(after, 'registration_council') &&
    !isBlank(before.registration_council) &&
    isBlank(after.registration_council)
  ) {
    warnings.push('Removing the registration council will show "Information not yet published" on public pages.');
  }

  if (before.qualifications_verified && Object.prototype.hasOwnProperty.call(after, 'qualifications')) {
    const oldQual = (before.qualifications ?? '').trim();
    const newQual = (after.qualifications ?? '').trim();
    if (oldQual !== newQual) {
      warnings.push(
        'Changing the qualifications text clears its verification and hides it from the public website until the owner verifies it again.'
      );
    }
  }

  return warnings;
}

export function normalizeOperatingHoursForForm(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const day of OPERATING_DAY_KEYS) {
    out[day.key] = '';
  }
  if (!raw) return out;
  if (typeof raw === 'string') {
    for (const day of OPERATING_DAY_KEYS) {
      out[day.key] = raw;
    }
    return out;
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.summary === 'string' && Object.keys(rec).length === 1) {
      out.mon = rec.summary;
      return out;
    }
    for (const day of OPERATING_DAY_KEYS) {
      const value = rec[day.key] ?? rec[day.label.toLowerCase()];
      if (typeof value === 'string') out[day.key] = value;
    }
  }
  return out;
}
