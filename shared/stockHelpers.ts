/**
 * Pure stock management, batch expiry, compliance sorting, and weekly diff helpers.
 * Zero framework or database dependencies — safe to import from server, client, and tests.
 */

export type AvailabilityStatus = 'available' | 'limited_stock' | 'currently_unavailable';
export type BatchExpiryStatus = 'expired' | 'expiring_soon' | 'valid';

export const EXPIRING_SOON_DAYS = 90;

export interface MedicineLike {
  id: string;
  medicine_name: string;
  brand_name: string | null;
  generic_name: string | null;
  manufacturer_name: string | null;
  strength: string | null;
  dosage_form: string | null;
  category: string | null;
  pack_unit: string | null;
  mrp: number | null;
  low_stock_threshold: number;
  draft_availability_status: AvailabilityStatus;
  status_override_reason?: string | null;
  show_publicly: boolean;
  is_featured: boolean;
  is_archived: boolean;
}

export interface BatchLike {
  id: string;
  medicine_id: string;
  batch_number: string;
  expiry_date: string; // YYYY-MM-DD
  quantity: number;
  mrp: number | null;
}

export interface PublishedSnapshotRowLike {
  medicine_id: string;
  medicine_name: string;
  brand_name: string | null;
  generic_name: string | null;
  manufacturer_name: string | null;
  strength: string | null;
  dosage_form: string | null;
  category: string | null;
  pack_unit: string | null;
  mrp: number | null;
  availability_status: AvailabilityStatus;
  public_quantity: number | null;
  is_featured: boolean;
}

export interface BatchSummary {
  batchCount: number;
  hasBatches: boolean;
  totalQuantity: number;
  expiredQuantity: number;
  expiredBatchCount: number;
  expiringSoonBatchCount: number;
  activeBatchMaxMrp: number | null;
  nearestExpiryDate: string | null;
}

export interface WeeklyDiffFieldChange {
  field: string;
  label: string;
  before: string | null;
  after: string | null;
}

export interface WeeklyDiffEntry {
  medicineId: string;
  medicineName: string;
  brandName: string | null;
  strength: string | null;
  packUnit: string | null;
  kind: 'added' | 'changed' | 'removed';
  reason?: string;
  afterStatus?: AvailabilityStatus;
  afterMrp?: number | null;
  beforeStatus?: AvailabilityStatus;
  beforeMrp?: number | null;
  changes: WeeklyDiffFieldChange[];
}

export interface WeeklyStockDiffResult {
  added: WeeklyDiffEntry[];
  changed: WeeklyDiffEntry[];
  removed: WeeklyDiffEntry[];
  unchangedCount: number;
  summary: {
    totalDraftPublic: number;
    available: number;
    limitedStock: number;
    currentlyUnavailable: number;
    excludedExpiredBatchCount: number;
  };
}

/**
 * Returns YYYY-MM-DD for the current date in Asia/Kolkata (IST),
 * matching ` (now() at time zone 'Asia/Kolkata')::date ` in PostgreSQL.
 */
export function getTodayIstDateString(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

function parseIsoDateUtcMs(dateStr: string): number | null {
  if (typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

export function isValidIsoDate(dateStr: unknown): dateStr is string {
  return typeof dateStr === 'string' && parseIsoDateUtcMs(dateStr) !== null;
}

/**
 * Classifies a batch expiry date against today (IST):
 *   - expired: expiry_date < todayIst (never counted in published stock/MRP)
 *   - expiring_soon: 0 <= daysUntilExpiry <= 90
 *   - valid: daysUntilExpiry > 90
 */
export function classifyBatchExpiry(
  expiryDate: string,
  todayIst: string = getTodayIstDateString()
): { status: BatchExpiryStatus; daysUntilExpiry: number } {
  const expiryMs = parseIsoDateUtcMs(expiryDate);
  const todayMs = parseIsoDateUtcMs(todayIst);
  if (expiryMs === null || todayMs === null) {
    return { status: 'expired', daysUntilExpiry: -1 };
  }
  const days = Math.round((expiryMs - todayMs) / 86_400_000);
  if (days < 0) return { status: 'expired', daysUntilExpiry: days };
  if (days <= EXPIRING_SOON_DAYS) return { status: 'expiring_soon', daysUntilExpiry: days };
  return { status: 'valid', daysUntilExpiry: days };
}

/**
 * Natural sort for compliance requirement IDs:
 * R1, R2, ..., R13, followed by H1, H2, ..., H6.
 */
export function sortComplianceItems<T extends { requirement_id: string }>(items: T[]): T[] {
  const groupRank = (prefix: string) => {
    if (prefix === 'R') return 0;
    if (prefix === 'H') return 1;
    return 2;
  };

  return [...items].sort((a, b) => {
    const matchA = a.requirement_id.trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
    const matchB = b.requirement_id.trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);

    if (matchA && matchB) {
      const rankDiff = groupRank(matchA[1]) - groupRank(matchB[1]);
      if (rankDiff !== 0) return rankDiff;
      if (matchA[1] !== matchB[1]) return matchA[1].localeCompare(matchB[1]);
      return Number(matchA[2]) - Number(matchB[2]);
    }

    return a.requirement_id.localeCompare(b.requirement_id, undefined, { numeric: true });
  });
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function summarizeMedicineBatches(
  batches: BatchLike[],
  todayIst: string = getTodayIstDateString()
): BatchSummary {
  let totalQuantity = 0;
  let expiredQuantity = 0;
  let expiredBatchCount = 0;
  let expiringSoonBatchCount = 0;
  let activeBatchMaxMrp: number | null = null;
  let nearestExpiryDate: string | null = null;

  for (const batch of batches) {
    const qty = Math.max(0, Math.trunc(Number(batch.quantity) || 0));
    const { status } = classifyBatchExpiry(batch.expiry_date, todayIst);

    if (status === 'expired') {
      expiredBatchCount += 1;
      expiredQuantity += qty;
      continue;
    }

    if (status === 'expiring_soon') {
      expiringSoonBatchCount += 1;
    }

    totalQuantity += qty;

    if (qty > 0) {
      const batchMrp = toNullableNumber(batch.mrp);
      if (batchMrp !== null && (activeBatchMaxMrp === null || batchMrp > activeBatchMaxMrp)) {
        activeBatchMaxMrp = batchMrp;
      }
      if (!nearestExpiryDate || batch.expiry_date < nearestExpiryDate) {
        nearestExpiryDate = batch.expiry_date;
      }
    }
  }

  return {
    batchCount: batches.length,
    hasBatches: batches.length > 0,
    totalQuantity,
    expiredQuantity,
    expiredBatchCount,
    expiringSoonBatchCount,
    activeBatchMaxMrp,
    nearestExpiryDate,
  };
}

/**
 * Mirrors `publish_weekly_stock_snapshot()` in Migration 0006:423-429.
 */
export function computeEffectiveAvailability(
  medicine: Pick<MedicineLike, 'draft_availability_status' | 'low_stock_threshold' | 'status_override_reason'>,
  batchSummary: Pick<BatchSummary, 'hasBatches' | 'totalQuantity'>
): AvailabilityStatus {
  if (batchSummary.hasBatches && batchSummary.totalQuantity === 0) {
    return 'currently_unavailable';
  }
  if (!batchSummary.hasBatches) {
    return medicine.draft_availability_status;
  }
  if (medicine.status_override_reason) {
    return medicine.draft_availability_status;
  }
  if (batchSummary.totalQuantity <= medicine.low_stock_threshold) {
    return 'limited_stock';
  }
  return 'available';
}

/**
 * Mirrors `coalesce(vs.active_batch_max_mrp, m.mrp)` in Migration 0006:422.
 */
export function computeEffectivePublicMrp(
  medicine: Pick<MedicineLike, 'mrp'>,
  batchSummary: Pick<BatchSummary, 'activeBatchMaxMrp'>
): number | null {
  if (batchSummary.activeBatchMaxMrp !== null) return batchSummary.activeBatchMaxMrp;
  return toNullableNumber(medicine.mrp);
}

function normText(v: string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const t = v.trim();
  return t.length === 0 ? null : t;
}

function formatStatusPlain(status: AvailabilityStatus | string | null | undefined): string {
  switch (status) {
    case 'available':
      return 'Available';
    case 'limited_stock':
      return 'Limited stock';
    case 'currently_unavailable':
      return 'Currently unavailable';
    default:
      return status ? String(status) : '—';
  }
}

function formatMrpPlain(value: number | null | undefined): string {
  const num = toNullableNumber(value);
  if (num === null) return 'Not listed';
  return `₹${num.toFixed(2).replace(/\.00$/, '')}`;
}

export function computeWeeklyStockDiff(params: {
  medicines: MedicineLike[];
  batchesByMedicineId: Record<string, BatchLike[]>;
  publishedSnapshot: PublishedSnapshotRowLike[];
  showPublicQuantities: boolean;
  todayIst?: string;
}): WeeklyStockDiffResult {
  const todayIst = params.todayIst ?? getTodayIstDateString();
  const publishedByMedId = new Map<string, PublishedSnapshotRowLike>();
  for (const row of params.publishedSnapshot) {
    publishedByMedId.set(row.medicine_id, row);
  }

  const allMedsById = new Map<string, MedicineLike>();
  for (const m of params.medicines) {
    allMedsById.set(m.id, m);
  }

  const added: WeeklyDiffEntry[] = [];
  const changed: WeeklyDiffEntry[] = [];
  const removed: WeeklyDiffEntry[] = [];
  let unchangedCount = 0;

  let available = 0;
  let limitedStock = 0;
  let currentlyUnavailable = 0;
  let excludedExpiredBatchCount = 0;

  const draftPublic = params.medicines.filter((m) => !m.is_archived && m.show_publicly);
  const draftPublicIds = new Set<string>();

  for (const med of draftPublic) {
    draftPublicIds.add(med.id);
    const batches = params.batchesByMedicineId[med.id] ?? [];
    const batchSummary = summarizeMedicineBatches(batches, todayIst);
    excludedExpiredBatchCount += batchSummary.expiredBatchCount;

    const afterStatus = computeEffectiveAvailability(med, batchSummary);
    const afterMrp = computeEffectivePublicMrp(med, batchSummary);
    const afterPublicQty =
      params.showPublicQuantities && batchSummary.hasBatches ? batchSummary.totalQuantity : null;

    if (afterStatus === 'available') available += 1;
    else if (afterStatus === 'limited_stock') limitedStock += 1;
    else currentlyUnavailable += 1;

    const prev = publishedByMedId.get(med.id);
    if (!prev) {
      added.push({
        medicineId: med.id,
        medicineName: med.medicine_name,
        brandName: med.brand_name,
        strength: med.strength,
        packUnit: med.pack_unit,
        kind: 'added',
        afterStatus,
        afterMrp,
        changes: [],
      });
      continue;
    }

    const fieldChanges: WeeklyDiffFieldChange[] = [];
    const pushIfChanged = (
      field: string,
      label: string,
      beforeVal: string | null,
      afterVal: string | null
    ) => {
      if (beforeVal !== afterVal) {
        fieldChanges.push({ field, label, before: beforeVal, after: afterVal });
      }
    };

    pushIfChanged(
      'availability_status',
      'Availability',
      formatStatusPlain(prev.availability_status),
      formatStatusPlain(afterStatus)
    );
    const prevMrpNum = toNullableNumber(prev.mrp);
    if (prevMrpNum !== afterMrp) {
      fieldChanges.push({
        field: 'mrp',
        label: 'MRP',
        before: formatMrpPlain(prevMrpNum),
        after: formatMrpPlain(afterMrp),
      });
    }
    pushIfChanged('medicine_name', 'Name', normText(prev.medicine_name), normText(med.medicine_name));
    pushIfChanged('brand_name', 'Brand', normText(prev.brand_name), normText(med.brand_name));
    pushIfChanged('generic_name', 'Generic', normText(prev.generic_name), normText(med.generic_name));
    pushIfChanged(
      'manufacturer_name',
      'Manufacturer',
      normText(prev.manufacturer_name),
      normText(med.manufacturer_name)
    );
    pushIfChanged('strength', 'Strength', normText(prev.strength), normText(med.strength));
    pushIfChanged('dosage_form', 'Form', normText(prev.dosage_form), normText(med.dosage_form));
    pushIfChanged('category', 'Category', normText(prev.category), normText(med.category));
    pushIfChanged('pack_unit', 'Pack unit', normText(prev.pack_unit), normText(med.pack_unit));

    if (Boolean(prev.is_featured) !== Boolean(med.is_featured)) {
      fieldChanges.push({
        field: 'is_featured',
        label: 'Featured',
        before: prev.is_featured ? 'Yes' : 'No',
        after: med.is_featured ? 'Yes' : 'No',
      });
    }

    if (params.showPublicQuantities) {
      const prevQty = toNullableNumber(prev.public_quantity);
      if (prevQty !== afterPublicQty) {
        fieldChanges.push({
          field: 'public_quantity',
          label: 'Public quantity',
          before: prevQty === null ? '—' : String(prevQty),
          after: afterPublicQty === null ? '—' : String(afterPublicQty),
        });
      }
    }

    if (fieldChanges.length > 0) {
      changed.push({
        medicineId: med.id,
        medicineName: med.medicine_name,
        brandName: med.brand_name,
        strength: med.strength,
        packUnit: med.pack_unit,
        kind: 'changed',
        beforeStatus: prev.availability_status,
        afterStatus,
        beforeMrp: prevMrpNum,
        afterMrp,
        changes: fieldChanges,
      });
    } else {
      unchangedCount += 1;
    }
  }

  for (const prev of params.publishedSnapshot) {
    if (!draftPublicIds.has(prev.medicine_id)) {
      const current = allMedsById.get(prev.medicine_id);
      const reason = !current
        ? 'Removed from catalogue'
        : current.is_archived
          ? 'Archived (already hidden on website)'
          : 'Hidden from website (already hidden)';
      removed.push({
        medicineId: prev.medicine_id,
        medicineName: prev.medicine_name,
        brandName: prev.brand_name,
        strength: prev.strength,
        packUnit: prev.pack_unit,
        kind: 'removed',
        reason,
        beforeStatus: prev.availability_status,
        beforeMrp: toNullableNumber(prev.mrp),
        changes: [],
      });
    }
  }

  const byName = (a: WeeklyDiffEntry, b: WeeklyDiffEntry) =>
    a.medicineName.localeCompare(b.medicineName);
  added.sort(byName);
  changed.sort(byName);
  removed.sort(byName);

  return {
    added,
    changed,
    removed,
    unchangedCount,
    summary: {
      totalDraftPublic: draftPublic.length,
      available,
      limitedStock,
      currentlyUnavailable,
      excludedExpiredBatchCount,
    },
  };
}

export interface ValidatedMedicinePatch {
  medicine_name?: string;
  brand_name?: string | null;
  generic_name?: string | null;
  manufacturer_name?: string | null;
  strength?: string | null;
  dosage_form?: string | null;
  category?: string | null;
  pack_unit?: string | null;
  mrp?: number | null;
  low_stock_threshold?: number;
  draft_availability_status?: AvailabilityStatus;
  show_publicly?: boolean;
  is_featured?: boolean;
  is_archived?: boolean;
}

export interface ValidatedBatchPatch {
  batch_number?: string;
  expiry_date?: string;
  quantity?: number;
  mrp?: number | null;
}

function parseOptionalText(raw: unknown, maxLength: number): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed.slice(0, maxLength);
}

function parseOptionalMoney(raw: unknown, label: string): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  if (typeof raw === 'string' && raw.trim() === '') return { ok: true, value: null };
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 9_999_999.99) {
    return { ok: false, error: `${label} must be a valid amount between 0 and 99,99,999.99.` };
  }
  return { ok: true, value: Math.round(num * 100) / 100 };
}

function parseNonNegativeInt(raw: unknown, label: string, max = 10_000_000): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof raw === 'string' && raw.trim() === '') {
    return { ok: false, error: `${label} is required.` };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > max) {
    return { ok: false, error: `${label} must be a whole number between 0 and ${max.toLocaleString('en-IN')}.` };
  }
  return { ok: true, value: num };
}

const VALID_AVAILABILITY = new Set<AvailabilityStatus>([
  'available',
  'limited_stock',
  'currently_unavailable',
]);

export function validateMedicineInput(
  raw: Record<string, unknown>,
  options: { isCreate: boolean }
): { ok: true; data: ValidatedMedicinePatch } | { ok: false; error: string } {
  const data: ValidatedMedicinePatch = {};

  if (options.isCreate || Object.prototype.hasOwnProperty.call(raw, 'medicine_name')) {
    if (typeof raw.medicine_name !== 'string' || raw.medicine_name.trim().length === 0) {
      return { ok: false, error: 'Medicine name is required.' };
    }
    const name = raw.medicine_name.trim();
    if (name.length > 200) {
      return { ok: false, error: 'Medicine name must be 200 characters or fewer.' };
    }
    data.medicine_name = name;
  }

  const optionalTextFields: Array<[keyof ValidatedMedicinePatch, number]> = [
    ['brand_name', 160],
    ['generic_name', 200],
    ['manufacturer_name', 200],
    ['strength', 100],
    ['dosage_form', 100],
    ['category', 100],
    ['pack_unit', 80],
  ];

  for (const [key, maxLen] of optionalTextFields) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      const parsed = parseOptionalText(raw[key], maxLen);
      if (raw[key] !== undefined && raw[key] !== null && typeof raw[key] !== 'string') {
        return { ok: false, error: `Invalid text value for ${key.replace(/_/g, ' ')}.` };
      }
      (data as Record<string, unknown>)[key] = parsed ?? null;
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'mrp')) {
    const parsedMrp = parseOptionalMoney(raw.mrp, 'MRP');
    if (!parsedMrp.ok) return parsedMrp;
    data.mrp = parsedMrp.value;
  } else if (options.isCreate) {
    data.mrp = null;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'low_stock_threshold')) {
    const parsedThr = parseNonNegativeInt(raw.low_stock_threshold, 'Low-stock threshold', 1_000_000);
    if (!parsedThr.ok) return parsedThr;
    data.low_stock_threshold = parsedThr.value;
  } else if (options.isCreate) {
    data.low_stock_threshold = 0;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'draft_availability_status')) {
    const val = raw.draft_availability_status;
    if (typeof val !== 'string' || !VALID_AVAILABILITY.has(val as AvailabilityStatus)) {
      return { ok: false, error: 'Availability must be Available, Limited stock, or Currently unavailable.' };
    }
    data.draft_availability_status = val as AvailabilityStatus;
  } else if (options.isCreate) {
    data.draft_availability_status = 'currently_unavailable';
  }

  for (const boolKey of ['show_publicly', 'is_featured', 'is_archived'] as const) {
    if (Object.prototype.hasOwnProperty.call(raw, boolKey)) {
      if (boolKey === 'is_archived' && options.isCreate) continue;
      if (typeof raw[boolKey] !== 'boolean') {
        return { ok: false, error: `${boolKey.replace(/_/g, ' ')} must be true or false.` };
      }
      data[boolKey] = raw[boolKey] as boolean;
    } else if (options.isCreate && boolKey !== 'is_archived') {
      data[boolKey] = false;
    }
  }

  if (Object.keys(data).length === 0) {
    return { ok: false, error: 'No valid medicine fields provided.' };
  }

  return { ok: true, data };
}

export function validateBatchInput(
  raw: Record<string, unknown>,
  options: { isCreate: boolean }
): { ok: true; data: ValidatedBatchPatch } | { ok: false; error: string } {
  const data: ValidatedBatchPatch = {};

  if (options.isCreate || Object.prototype.hasOwnProperty.call(raw, 'batch_number')) {
    if (typeof raw.batch_number !== 'string' || raw.batch_number.trim().length === 0) {
      return { ok: false, error: 'Batch number is required.' };
    }
    const bn = raw.batch_number.trim();
    if (bn.length > 100) {
      return { ok: false, error: 'Batch number must be 100 characters or fewer.' };
    }
    data.batch_number = bn;
  }

  if (options.isCreate || Object.prototype.hasOwnProperty.call(raw, 'expiry_date')) {
    if (!isValidIsoDate(raw.expiry_date)) {
      return { ok: false, error: 'Expiry date must be a valid date (YYYY-MM-DD).' };
    }
    data.expiry_date = raw.expiry_date.trim();
  }

  if (options.isCreate || Object.prototype.hasOwnProperty.call(raw, 'quantity')) {
    const parsedQty = parseNonNegativeInt(raw.quantity, 'Quantity');
    if (!parsedQty.ok) return parsedQty;
    data.quantity = parsedQty.value;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'mrp')) {
    const parsedMrp = parseOptionalMoney(raw.mrp, 'Batch MRP');
    if (!parsedMrp.ok) return parsedMrp;
    data.mrp = parsedMrp.value;
  } else if (options.isCreate) {
    data.mrp = null;
  }

  if (Object.keys(data).length === 0) {
    return { ok: false, error: 'No valid batch fields provided.' };
  }

  return { ok: true, data };
}
