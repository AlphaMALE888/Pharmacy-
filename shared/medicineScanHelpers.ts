/**
 * Pure medicine-pack scan validation, date conversion, barcode check-digit,
 * extraction normalization, and duplicate detection helpers.
 * Zero framework or database dependencies — shared across server, client, and tests.
 */

import { classifyBatchExpiry, getTodayIstDateString, isValidIsoDate } from './stockHelpers.js';

export const MAX_SCAN_PHOTOS = 5;
export const MAX_SCAN_PHOTO_BYTES = 5 * 1024 * 1024;
export const ALLOWED_SCAN_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AllowedScanMimeType = (typeof ALLOWED_SCAN_MIME_TYPES)[number];

export type ConfidenceLevel = 'high' | 'medium' | 'low' | 'none';
export type ValidationStatus = 'valid' | 'warning' | 'invalid' | 'unchecked';

export const SCANNED_FIELD_KEYS = [
  'medicine_name',
  'brand_name',
  'generic_name',
  'salt_composition',
  'manufacturer_name',
  'strength',
  'dosage_form',
  'pack_size',
  'mrp',
  'batch_number',
  'manufacturing_date',
  'expiry_date',
  'barcode',
] as const;

export type ScannedFieldKey = (typeof SCANNED_FIELD_KEYS)[number];

export interface ConflictValueEntry {
  value: string;
  sourceImage: string | null;
}

export interface ScannedFieldResult {
  value: string;
  rawPrinted: string;
  exactPrintedText: string;
  confidence: ConfidenceLevel;
  sourceImage: string | null;
  validationStatus: ValidationStatus;
  validationMessage: string | null;
  derivedFromMonthYear?: boolean;
  conflictDetected: boolean;
  conflictValues: ConflictValueEntry[];
  note: string | null;
}

export interface PhotoQualityMetrics {
  width: number;
  height: number;
  blurVariance: number;
  contrastStdDev: number;
}

export interface RequestedExtraPhoto {
  field: ScannedFieldKey | 'general';
  label: string;
  reason: string;
}

export interface MedicineScanExtraction {
  fields: Record<ScannedFieldKey, ScannedFieldResult>;
  warnings: string[];
  hasVisibleText: boolean;
  hasConflicts: boolean;
  conflictKeys: ScannedFieldKey[];
  requestedExtraPhotos: RequestedExtraPhoto[];
  expiryConversionNote: string | null;
  manufacturingConversionNote: string | null;
  barcodeCheck: BarcodeCheckResult | null;
  strengthCheck: StrengthCheckResult | null;
  mrpValid: boolean;
}

export interface StrengthCheckResult {
  valid: boolean;
  status: ValidationStatus;
  message: string;
}

export interface ParsedPrintedDate {
  ok: boolean;
  isoDate: string;
  displayDate: string;
  isMonthYearOnly: boolean;
  raw: string;
  explanation: string | null;
}

export const BARCODE_CHECK_DIGIT_ERROR_MESSAGE =
  'Barcode digits do not pass check-digit validation. Please verify the printed digits.';

export interface BarcodeCheckResult {
  digits: string;
  format: 'EAN-13' | 'EAN-8' | 'UPC-A' | 'GTIN-14' | 'unknown';
  valid: boolean;
  expectedCheckDigit: number | null;
  actualCheckDigit: number | null;
  message: string;
  detail?: string | null;
}

export interface ExistingMedicineForMatch {
  id: string;
  medicine_name: string;
  brand_name: string | null;
  generic_name: string | null;
  manufacturer_name: string | null;
  strength: string | null;
  dosage_form: string | null;
  pack_unit: string | null;
  mrp: number | null;
  barcode_gtin?: string | null;
  is_archived: boolean;
  show_publicly: boolean;
}

export interface ExistingBatchForMatch {
  id: string;
  medicine_id: string;
  batch_number: string;
  expiry_date: string;
  quantity: number;
  mrp: number | null;
}

export interface ScanDuplicateMatch {
  medicineId: string;
  medicineName: string;
  brandName: string | null;
  genericName: string | null;
  manufacturerName: string | null;
  strength: string | null;
  dosageForm: string | null;
  packUnit: string | null;
  mrp: number | null;
  barcodeGtin: string | null;
  isArchived: boolean;
  isStrongDuplicate: boolean;
  score: number;
  reasons: string[];
  matchingBatch: {
    id: string;
    batchNumber: string;
    expiryDate: string;
    quantity: number;
    mrp: number | null;
  } | null;
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const MONTH_SHORT_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const PLACEHOLDER_EMPTY_VALUES = new Set([
  'n/a',
  'na',
  'none',
  'null',
  'undefined',
  'unknown',
  'unreadable',
  'illegible',
  'not visible',
  'not printed',
  'not found',
  'not available',
  'blank',
  '-',
  '--',
  '—',
]);

export function sanitizeExtractedText(raw: unknown, maxLength: number): string {
  if (typeof raw !== 'string') return '';
  // Strip ASCII control characters (except spaces) and collapse whitespace
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (PLACEHOLDER_EMPTY_VALUES.has(cleaned.toLowerCase())) return '';
  return cleaned.slice(0, maxLength);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function expandTwoDigitYear(yy: number): number {
  // Pharmaceutical packs: 00-79 -> 2000-2079, 80-99 -> 1980-1999
  return yy >= 80 ? 1900 + yy : 2000 + yy;
}

function formatDdMmYyyy(year: number, month: number, day: number): string {
  return `${pad2(day)}-${pad2(month)}-${year}`;
}

/**
 * Formats an ISO YYYY-MM-DD date as DD-MM-YYYY for clear, locale-independent display.
 */
export function formatIsoToDdMmYyyy(isoDate: string | null | undefined): string {
  const trimmed = (isoDate ?? '').trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return trimmed;
  return `${match[3]}-${match[2]}-${match[1]}`;
}

/**
 * Parses a printed manufacturing or expiry date string into YYYY-MM-DD.
 * Rules for month-and-year-only dates:
 *  - expiry: converted to the LAST calendar day of that month (e.g., MAY 2027 -> 2027-05-31 / 31-05-2027)
 *  - manufacturing: converted to the FIRST calendar day of that month (e.g., JUN 2025 -> 2025-06-01 / 01-06-2025)
 */
export function parsePrintedDate(
  raw: string,
  kind: 'expiry' | 'manufacturing'
): ParsedPrintedDate {
  const cleaned = sanitizeExtractedText(raw, 60);
  if (!cleaned) {
    return { ok: false, isoDate: '', displayDate: '', isMonthYearOnly: false, raw: '', explanation: null };
  }

  // Strip common prefixes like "EXP.", "MFG:", "BEST BEFORE"
  const stripped = cleaned
    .replace(/^(exp(?:iry)?|mfg|mfd|best\s*before|use\s*by|dom|doe)\.?\s*[:\-]?\s*/i, '')
    .trim();

  // 1. Exact ISO YYYY-MM-DD
  if (isValidIsoDate(stripped as unknown)) {
    return {
      ok: true,
      isoDate: stripped,
      displayDate: formatIsoToDdMmYyyy(stripped),
      isMonthYearOnly: false,
      raw: cleaned,
      explanation: null,
    };
  }

  // 2. Full DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY (or 2-digit year)
  const dmy = stripped.match(/^(\d{1,2})[\/.\-\s](\d{1,2})[\/.\-\s](\d{2}|\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = dmy[3].length === 2 ? expandTwoDigitYear(Number(dmy[3])) : Number(dmy[3]);
    if (year >= 1990 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)) {
      return {
        ok: true,
        isoDate: `${year}-${pad2(month)}-${pad2(day)}`,
        displayDate: formatDdMmYyyy(year, month, day),
        isMonthYearOnly: false,
        raw: cleaned,
        explanation: null,
      };
    }
  }

  // 3. Full DD MMM YYYY (e.g. "15 AUG 2027" or "15-Aug-27")
  const dMonY = stripped.match(/^(\d{1,2})[\/.\-\s]+([a-z]{3,9})[\/.\-\s,]+(\d{2}|\d{4})$/i);
  if (dMonY) {
    const month = MONTH_NAME_MAP[dMonY[2].toLowerCase()];
    const day = Number(dMonY[1]);
    const year = dMonY[3].length === 2 ? expandTwoDigitYear(Number(dMonY[3])) : Number(dMonY[3]);
    if (month && year >= 1990 && year <= 2100 && day >= 1 && day <= daysInMonth(year, month)) {
      return {
        ok: true,
        isoDate: `${year}-${pad2(month)}-${pad2(day)}`,
        displayDate: formatDdMmYyyy(year, month, day),
        isMonthYearOnly: false,
        raw: cleaned,
        explanation: null,
      };
    }
  }

  // Helper for month+year-only conversion
  const buildMonthYear = (year: number, month: number): ParsedPrintedDate => {
    const day = kind === 'expiry' ? daysInMonth(year, month) : 1;
    const isoDate = `${year}-${pad2(month)}-${pad2(day)}`;
    const displayDate = formatDdMmYyyy(year, month, day);
    const monthLabel = `${MONTH_SHORT_NAMES[month - 1]} ${year}`;
    const explanation =
      kind === 'expiry'
        ? `Month/year-derived date (not an exact printed date): "${cleaned}" → ${displayDate} (last day of ${monthLabel}).`
        : `Month/year-derived date (not an exact printed date): "${cleaned}" → ${displayDate} (first day of ${monthLabel}).`;
    return {
      ok: true,
      isoDate,
      displayDate,
      isMonthYearOnly: true,
      raw: cleaned,
      explanation,
    };
  };

  // 4. YYYY-MM or YYYY/MM
  const ym = stripped.match(/^(\d{4})[\/.\-\s](\d{1,2})$/);
  if (ym) {
    const year = Number(ym[1]);
    const month = Number(ym[2]);
    if (year >= 1990 && year <= 2100 && month >= 1 && month <= 12) {
      return buildMonthYear(year, month);
    }
  }

  // 5. MM/YYYY, MM-YY, MM.YYYY
  const my = stripped.match(/^(\d{1,2})[\/.\-\s](\d{2}|\d{4})$/);
  if (my) {
    const month = Number(my[1]);
    const year = my[2].length === 2 ? expandTwoDigitYear(Number(my[2])) : Number(my[2]);
    if (year >= 1990 && year <= 2100 && month >= 1 && month <= 12) {
      return buildMonthYear(year, month);
    }
  }

  // 6. MMM YYYY, MMM-YY, MMM/27, "AUG2027"
  const monY = stripped.match(/^([a-z]{3,9})[\/.\-\s,']*(\d{2}|\d{4})$/i);
  if (monY) {
    const month = MONTH_NAME_MAP[monY[1].toLowerCase()];
    const year = monY[2].length === 2 ? expandTwoDigitYear(Number(monY[2])) : Number(monY[2]);
    if (month && year >= 1990 && year <= 2100) {
      return buildMonthYear(year, month);
    }
  }

  return { ok: false, isoDate: '', displayDate: '', isMonthYearOnly: false, raw: cleaned, explanation: null };
}

export function validateDateOrder(
  manufacturingDate: string | null | undefined,
  expiryDate: string | null | undefined,
  todayIst: string = getTodayIstDateString()
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  const mfg = (manufacturingDate ?? '').trim();
  const exp = (expiryDate ?? '').trim();

  if (mfg && !isValidIsoDate(mfg)) {
    errors.push('Manufacturing date must be a valid date (YYYY-MM-DD).');
  }
  if (exp && !isValidIsoDate(exp)) {
    errors.push('Expiry date must be a valid date (YYYY-MM-DD).');
  }

  if (mfg && exp && isValidIsoDate(mfg) && isValidIsoDate(exp) && mfg > exp) {
    errors.push('Manufacturing date cannot be later than expiry date.');
  }

  if (exp && isValidIsoDate(exp)) {
    const cls = classifyBatchExpiry(exp, todayIst);
    if (cls.status === 'expired') {
      warnings.push('This batch is already expired and will not count toward public availability.');
    } else if (cls.status === 'expiring_soon') {
      warnings.push(`This batch expires in ${cls.daysUntilExpiry} day${cls.daysUntilExpiry === 1 ? '' : 's'} (within 90 days).`);
    }
  }

  return { errors, warnings };
}

export function parseMrpValue(raw: string): { ok: boolean; value: number | null; formatted: string; error: string | null } {
  const cleaned = sanitizeExtractedText(raw, 40);
  if (!cleaned) {
    return { ok: true, value: null, formatted: '', error: null };
  }
  // Remove currency prefixes/symbols, commas, and trailing "incl. of all taxes"
  const stripped = cleaned
    .replace(/^(mrp|rs\.?|inr|₹)\s*/i, '')
    .replace(/₹/g, '')
    .replace(/\s*(per\s+.*|incl\.?.*|\/.*)$/i, '')
    .replace(/,/g, '')
    .trim();

  if (!/^\d+(?:\.\d{1,2})?$/.test(stripped)) {
    return {
      ok: false,
      value: null,
      formatted: stripped,
      error: 'Enter a valid MRP amount (numbers with up to 2 decimal places, e.g. 125.50).',
    };
  }
  const num = Number(stripped);
  if (!Number.isFinite(num) || num < 0 || num > 9_999_999.99) {
    return {
      ok: false,
      value: null,
      formatted: stripped,
      error: 'MRP must be between ₹0 and ₹99,99,999.99.',
    };
  }
  return { ok: true, value: Math.round(num * 100) / 100, formatted: String(Math.round(num * 100) / 100), error: null };
}

/**
 * Validates GS1 Mod-10 check digit for EAN-8, UPC-A (12), EAN-13, and GTIN-14 barcodes.
 */
export function validateBarcodeCheckDigit(raw: string): BarcodeCheckResult | null {
  const cleaned = sanitizeExtractedText(raw, 64);
  if (!cleaned) return null;

  const digits = cleaned.replace(/[\s\-]/g, '');
  if (!/^\d+$/.test(digits)) {
    return {
      digits,
      format: 'unknown',
      valid: false,
      expectedCheckDigit: null,
      actualCheckDigit: null,
      message: 'Barcode contains non-digit characters. Please check against the printed pack.',
    };
  }

  let format: BarcodeCheckResult['format'] = 'unknown';
  if (digits.length === 8) format = 'EAN-8';
  else if (digits.length === 12) format = 'UPC-A';
  else if (digits.length === 13) format = 'EAN-13';
  else if (digits.length === 14) format = 'GTIN-14';
  else {
    return {
      digits,
      format: 'unknown',
      valid: false,
      expectedCheckDigit: null,
      actualCheckDigit: null,
      message: `Unusual barcode length (${digits.length} digits). Standard retail packs use 8, 12, 13, or 14 digits.`,
    };
  }

  const body = digits.slice(0, -1);
  const actualCheckDigit = Number(digits[digits.length - 1]);
  let sum = 0;
  // Standard GS1 weighting: starting from the rightmost digit before check digit, alternate ×3, ×1
  for (let i = body.length - 1, pos = 0; i >= 0; i -= 1, pos += 1) {
    const d = Number(body[i]);
    sum += pos % 2 === 0 ? d * 3 : d;
  }
  const expectedCheckDigit = (10 - (sum % 10)) % 10;
  const valid = expectedCheckDigit === actualCheckDigit;

  return {
    digits,
    format,
    valid,
    expectedCheckDigit,
    actualCheckDigit,
    message: valid
      ? `Valid ${format} barcode (check digit verified).`
      : BARCODE_CHECK_DIGIT_ERROR_MESSAGE,
    detail: valid
      ? null
      : `${format}: expected check digit ${expectedCheckDigit}, got ${actualCheckDigit}.`,
  };
}

/**
 * Normalizes a barcode/GTIN string strictly for the PostgreSQL check constraint:
 *   barcode_gtin IS NULL OR barcode_gtin ~ '^[0-9]{8,14}$'
 * Returns null when blank; rejects non-digit or out-of-range lengths.
 */
export function normalizeBarcodeGtinForDb(
  raw: string | null | undefined
): { ok: true; value: string | null } | { ok: false; error: string } {
  const cleaned = sanitizeExtractedText(raw ?? '', 64);
  if (!cleaned) {
    return { ok: true, value: null };
  }
  const compact = cleaned.replace(/[\s\-]/g, '');
  if (!/^[0-9]{8,14}$/.test(compact)) {
    return {
      ok: false,
      error: 'Barcode / GTIN must contain 8 to 14 digits only (or leave it blank if unreadable).',
    };
  }
  return { ok: true, value: compact };
}

function normalizeConfidence(raw: unknown, value: string): ConfidenceLevel {
  if (!value) return 'none';
  if (raw === 'high' || raw === 'medium' || raw === 'low') return raw;
  return 'low';
}

function emptyField(): ScannedFieldResult {
  return {
    value: '',
    rawPrinted: '',
    exactPrintedText: '',
    confidence: 'none',
    sourceImage: null,
    validationStatus: 'unchecked',
    validationMessage: null,
    derivedFromMonthYear: false,
    conflictDetected: false,
    conflictValues: [],
    note: null,
  };
}

/**
 * Evaluates image quality, text readability, and photo label relevance without
 * relying solely on the shortest image dimension (so crisp cropped/wide images
 * such as 707×467 and 710×215 do not trigger false warnings).
 * Always non-blocking and never triggers batch/expiry warnings on Side photos.
 */
export function evaluatePhotoQualityWarning(
  metrics: PhotoQualityMetrics,
  label?: string | null,
  options?: { batchOrExpiryUnreadable?: boolean }
): string | null {
  const { width, height, blurVariance, contrastStdDev } = metrics;
  if (!width || !height || width <= 0 || height <= 0) return null;

  const normLabel = (label ?? '').trim().toLowerCase();
  const isSide = /\bside\b/.test(normLabel);
  const isFront = /\bfront\b/.test(normLabel);
  const isBatchExpiryArea = /\b(?:back|blister|close[\s\-]*up|label)\b/.test(normLabel);

  const longest = Math.max(width, height);
  const shortest = Math.min(width, height);
  const area = width * height;

  const isTinyThumbnail = (longest < 320 && area < 60_000) || (shortest < 140 && longest < 500);
  const isVeryBlurry = blurVariance < 38;
  const isSoftAndLowContrast = blurVariance < 60 && contrastStdDev < 32;
  const isVeryLowContrast = contrastStdDev < 18;
  const isSmallAndSoft =
    (longest < 600 && blurVariance < 55) || (area < 120_000 && blurVariance < 45);

  if (isSide) {
    if (isTinyThumbnail) {
      return `Small image (${width}×${height}px). Take a closer photo only if text on this side looks unreadable.`;
    }
    if (isVeryBlurry || isSoftAndLowContrast) {
      return 'This Side photo looks blurry or soft. Retake in steadier lighting only if needed text is unclear.';
    }
    if (isVeryLowContrast) {
      return 'Low contrast or heavy glare detected on this Side photo. Retake in even lighting only if text is hard to read.';
    }
    // Side images never trigger batch/expiry readability warnings.
    return null;
  }

  if (isFront) {
    if (isTinyThumbnail) {
      return `Small image (${width}×${height}px). Take a closer Front photo if the medicine name or strength looks unreadable.`;
    }
    if (isVeryBlurry || isSoftAndLowContrast) {
      return 'This Front photo looks blurry or soft. Retake in brighter, steadier light if product text is hard to read.';
    }
    if (isVeryLowContrast) {
      return 'Low contrast or heavy glare detected on this Front photo. Retake in even lighting if text is washed out.';
    }
    return null;
  }

  // Back / Blister / Close-up / Label (where batch, expiry, or MRP may appear)
  if (isTinyThumbnail) {
    return `Small image (${width}×${height}px). Take a closer photo of the batch/expiry print if it looks unreadable.`;
  }
  if (isVeryBlurry || isSoftAndLowContrast) {
    return 'This photo looks blurry or soft. Take a closer, steadier photo if batch/expiry print is hard to read.';
  }
  if (isSmallAndSoft) {
    return `This photo is small and soft (${width}×${height}px). Take a closer, sharper photo if batch/expiry print is hard to read.`;
  }
  if (isVeryLowContrast) {
    return 'Low contrast or heavy glare detected. Retake in even lighting without flash so fine print stays legible.';
  }
  if (
    isBatchExpiryArea &&
    options?.batchOrExpiryUnreadable &&
    (longest < 720 || shortest < 260 || blurVariance < 85)
  ) {
    return 'Fine print may be hard to read in this photo. Take a closer, well-lit shot of the batch/expiry area.';
  }

  return null;
}

/**
 * Removes AI-suggested extra photo requests that duplicate fields already flagged
 * by the missing close-up prompt (or repeated earlier in the list).
 */
export function deduplicateExtraPhotoRequests(
  requests: RequestedExtraPhoto[],
  missingCloseUpFields: readonly ScannedFieldKey[]
): RequestedExtraPhoto[] {
  const missingSet = new Set<string>(missingCloseUpFields);
  const seen = new Set<string>();
  const result: RequestedExtraPhoto[] = [];

  for (const req of requests) {
    if (req.field !== 'general' && missingSet.has(req.field)) continue;
    const key = `${req.field}:${req.label.trim().toLowerCase()}:${req.reason.trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(req);
  }
  return result;
}

const VALID_STRENGTH_UNIT = '(?:mg|g|gm|gms|mcg|µg|ug|kg|ml|l|iu|u|units?|meq|mmol|%(?:\\s*(?:w\\/v|w\\/w|v\\/v))?|w\\/v|w\\/w|v\\/v|mg\\/5\\s*ml|mcg\\/5\\s*ml|mg\\/ml|mcg\\/ml|iu\\/ml|mg\\/g|mcg\\/g|mg\\/actuation|mcg\\/actuation|mg\\/tablet|mg\\/cap(?:sule)?|mg\\/vial|mg\\/patch)';
const STRENGTH_PART_RE = new RegExp(`^\\d+(?:\\.\\d+)?\\s*${VALID_STRENGTH_UNIT}(?:\\s*\\/\\s*\\d*(?:\\.\\d+)?\\s*${VALID_STRENGTH_UNIT})?$`, 'i');

/**
 * Validates printed strength & unit format without mutating the extracted string.
 * Supports single and combination strengths like "500 mg", "10 mg/5 ml", "500 mg + 125 mg", "0.1% w/w".
 */
export function validateStrengthFormat(raw: string): StrengthCheckResult | null {
  const cleaned = sanitizeExtractedText(raw, 100);
  if (!cleaned) return null;

  // Split common combination separators (+, /, and, ,) only when surrounded by valid unit expressions
  const comboParts = cleaned
    .split(/\s*(?:\+|,|&|\band\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);

  if (comboParts.length === 0) {
    return {
      valid: false,
      status: 'warning',
      message: 'Strength format looks unusual. Verify the number and unit against the pack (e.g. 500 mg, 10 mg/5 ml).',
    };
  }

  const allValid = comboParts.every((part) => STRENGTH_PART_RE.test(part));
  if (allValid) {
    return {
      valid: true,
      status: 'valid',
      message: 'Strength and unit format verified.',
    };
  }

  // Flag bare numbers without units or unrecognized units
  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    return {
      valid: false,
      status: 'warning',
      message: `Strength "${cleaned}" is missing a unit (e.g. mg, g, mcg, ml, IU, %). Verify against the pack.`,
    };
  }

  return {
    valid: false,
    status: 'warning',
    message: `Strength "${cleaned}" uses an unusual format or unit. Check the pack (e.g. 500 mg, 10 mg/5 ml, 1% w/w).`,
  };
}

/**
 * Checks that both a Front and Back pack photograph are attached before AI scanning.
 */
export function validateRequiredFrontBackPhotos(
  photos: Array<{ label?: string | null }>
): { ok: true } | { ok: false; error: string; missing: Array<'front' | 'back'> } {
  const labels = photos.map((p) => (p.label ?? '').trim().toLowerCase());
  const hasFront = labels.some((l) => /\bfront\b/.test(l));
  const hasBack = labels.some((l) => /\bback\b/.test(l));
  const missing: Array<'front' | 'back'> = [];
  if (!hasFront) missing.push('front');
  if (!hasBack) missing.push('back');
  if (missing.length > 0) {
    const human =
      missing.length === 2
        ? 'Both Front and Back photos are required before reading with AI.'
        : missing[0] === 'front'
          ? 'Add a Front photo (labeled "Front") before reading with AI.'
          : 'Add a Back photo (labeled "Back") before reading with AI.';
    return { ok: false, error: human, missing };
  }
  return { ok: true };
}

const PHARMACOPOEIA_TAIL_RE = /\s+(?:i\.?p\.?|b\.?p\.?|u\.?s\.?p\.?|ph\.?\s*eur\.?)\.?$/i;

const RELEASE_MODIFIER_LIST = [
  'gastro[-\\s]+resistant',
  'delayed[-\\s]+release',
  'extended[-\\s]+release',
  'sustained[-\\s]+release',
  'modified[-\\s]+release',
  'controlled[-\\s]+release',
  'prolonged[-\\s]+release',
  'immediate[-\\s]+release',
  'enteric[-\\s]+coated',
  'film[-\\s]+coated',
  'sugar[-\\s]+coated',
  'orally[-\\s]+disintegrating',
  'mouth[-\\s]+dissolving',
  'dispersible',
  'chewable',
  'effervescent',
  'sublingual',
  'soluble',
  'hard\\s+gelatin',
  'soft\\s+gelatin',
  'oral',
  'topical',
  'ophthalmic',
  'nasal',
  'sterile',
  'dry',
].join('|');

const DOSAGE_FORM_LIST = [
  'tablets?',
  'capsules?',
  'caplets?',
  'softgels?',
  'syrups?',
  'suspensions?',
  'solutions?',
  'injections?',
  'infusions?',
  'drops?',
  'ointments?',
  'creams?',
  'gels?',
  'lotions?',
  'powders?',
  'granules?',
  'inhalers?',
  'sprays?',
  'respules?',
  'sachets?',
  'lozenges?',
  'suppositor(?:y|ies)',
  'emulsions?',
  'elixirs?',
  'liniments?',
  'shampoos?',
].join('|');

const RELEASE_AND_FORM_TAIL_RE = new RegExp(
  `\\s+((?:(?:${RELEASE_MODIFIER_LIST})\\s+)*(?:${DOSAGE_FORM_LIST})(?:\\s+(?:sr|er|dr|xr|cr|pr|mr|md|dt|ec|od))?)$`,
  'i'
);

const RELEASE_ONLY_TAIL_RE = new RegExp(
  `\\s+(${RELEASE_MODIFIER_LIST})$`,
  'i'
);

const FORM_ABBR_TAIL_RE = /\s+(?:sr|er|dr|xr|cr|pr|mr|md|dt|ec)$/i;

/**
 * Splits a medicine description like "Omeprazole Gastro-resistant Capsules IP"
 * into salt-only generic name ("Omeprazole") and dosage form with release type
 * ("Gastro-resistant Capsules"), removing pharmacopoeia codes (IP/BP/USP).
 */
export function splitGenericAndDosageForm(
  rawGeneric: string,
  rawDosageForm: string
): {
  genericName: string;
  dosageForm: string;
  extractedDosageForm: string;
  wasCleaned: boolean;
} {
  let working = rawGeneric.replace(/\s+/g, ' ').trim();
  const original = working;
  let extractedForm = '';

  if (!working) {
    return {
      genericName: '',
      dosageForm: rawDosageForm.trim(),
      extractedDosageForm: '',
      wasCleaned: false,
    };
  }

  // Strip trailing pharmacopoeia codes first (IP, BP, USP)
  let prev = '';
  while (working !== prev) {
    prev = working;
    working = working.replace(PHARMACOPOEIA_TAIL_RE, '').trim();
  }

  // Peel trailing release type + dosage form phrase (e.g. "Gastro-resistant Capsules")
  const formMatch = working.match(RELEASE_AND_FORM_TAIL_RE);
  if (formMatch && formMatch.index !== undefined && formMatch.index > 0) {
    const candidateSalt = working.slice(0, formMatch.index).trim().replace(/[\s,;:\-]+$/, '');
    if (candidateSalt.length >= 2) {
      extractedForm = formMatch[1].replace(/\s+/g, ' ').trim();
      working = candidateSalt;
    }
  }

  // Also strip any leftover trailing pharmacopoeia code or bare release modifier
  prev = '';
  while (working !== prev) {
    prev = working;
    working = working.replace(PHARMACOPOEIA_TAIL_RE, '').trim();
    const relMatch = working.match(RELEASE_ONLY_TAIL_RE);
    if (relMatch && relMatch.index !== undefined && relMatch.index > 0) {
      const candidateSalt = working.slice(0, relMatch.index).trim().replace(/[\s,;:\-]+$/, '');
      if (candidateSalt.length >= 2) {
        extractedForm = extractedForm ? `${relMatch[1]} ${extractedForm}` : relMatch[1];
        working = candidateSalt;
      }
    }
    const abbrMatch = working.match(FORM_ABBR_TAIL_RE);
    if (abbrMatch && abbrMatch.index !== undefined && abbrMatch.index > 0) {
      const candidateSalt = working.slice(0, abbrMatch.index).trim();
      if (candidateSalt.length >= 2) {
        working = candidateSalt;
      }
    }
  }

  // Also strip pharmacopoeia suffixes if attached right before commas (e.g. "Omeprazole IP, Domperidone IP")
  const cleanedSalt = working
    .replace(/\b(?:i\.?p\.?|b\.?p\.?|u\.?s\.?p\.?)\b(?=\s*[,+&/]|$)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/[\s,;:\-]+$/, '')
    .trim();

  const finalGeneric = cleanedSalt.length >= 2 ? cleanedSalt : original;
  const existingForm = rawDosageForm.trim();

  // Promote extracted dosage form if existing form is empty or lacks the release modifier
  let finalForm = existingForm;
  if (extractedForm) {
    if (!existingForm) {
      finalForm = extractedForm;
    } else if (
      extractedForm.length > existingForm.length &&
      extractedForm.toLowerCase().includes(existingForm.toLowerCase())
    ) {
      finalForm = extractedForm;
    }
  }

  return {
    genericName: finalGeneric,
    dosageForm: finalForm,
    extractedDosageForm: extractedForm,
    wasCleaned: finalGeneric !== original,
  };
}

export const CLOSE_UP_REQUIRED_KEYS = ['batch_number', 'expiry_date', 'mrp'] as const;
export type CloseUpRequiredKey = (typeof CLOSE_UP_REQUIRED_KEYS)[number];

/**
 * Returns which of batch_number, expiry_date, or mrp are still blank/unreadable
 * so the UI can guide the user to capture a close-up photo where they are printed.
 */
export function getMissingCloseUpFields(
  values: Partial<Record<ScannedFieldKey, string | { value: string }>>
): CloseUpRequiredKey[] {
  return CLOSE_UP_REQUIRED_KEYS.filter((key) => {
    const entry = values[key];
    const str = typeof entry === 'string' ? entry : entry?.value ?? '';
    return str.trim().length === 0;
  });
}

const COMPANY_SUFFIX_RE =
  /\b(?:pharmaceuticals?|pharma|laboratories|laboratries|labs?|ltd\.?|limited|pvt\.?|private|healthcare|health\s*care|lifesciences?|life\s*sciences?|biotech|biosciences?|remedies|formulations|india\s+ltd|co\.?)\b/i;

/**
 * Ensures brand_name holds a trade name (e.g. Azithral, Omez), never the
 * pharmaceutical company/manufacturer (e.g. Alembic, Cipla).
 */
export function sanitizeBrandAgainstManufacturer(
  brandName: string,
  manufacturerName: string,
  medicineName: string
): { brandName: string; clearedReason: string | null } {
  const brand = brandName.trim();
  if (!brand) return { brandName: '', clearedReason: null };

  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const bNorm = norm(brand);
  const mNorm = norm(manufacturerName);
  const medNorm = norm(medicineName);

  if (!bNorm) return { brandName: '', clearedReason: null };

  // 1. Exact match with manufacturer name
  if (mNorm && bNorm === mNorm) {
    return {
      brandName: '',
      clearedReason: 'Removed company name from Brand. Enter the trade name printed on the pack (e.g. Azithral, Omez).',
    };
  }

  // 2. Leading word/prefix of manufacturer (e.g. brand "Alembic" vs mfr "Alembic Pharmaceuticals Ltd.")
  //    when that word is NOT part of the medicine name itself
  const medMatchesBrand = medNorm && (medNorm.includes(bNorm) || bNorm.includes(medNorm));
  if (mNorm && bNorm.length >= 3 && !medMatchesBrand) {
    if (mNorm.startsWith(`${bNorm} `) || mNorm === bNorm) {
      return {
        brandName: '',
        clearedReason: `"${brand}" looks like the company name, not the trade name. Enter the trade name (e.g. Azithral, Omez) or leave blank.`,
      };
    }
  }

  // 3. Explicit corporate suffix (e.g. "Cipla Ltd.", "Alkem Laboratories")
  if (COMPANY_SUFFIX_RE.test(brand) && !medMatchesBrand) {
    return {
      brandName: '',
      clearedReason: `"${brand}" looks like a company name. Put the company in Manufacturer and the trade name in Brand.`,
    };
  }

  return { brandName: brand, clearedReason: null };
}

/**
 * Safely normalizes untrusted JSON returned by Gemini.
 * - Never invents values for missing/unreadable fields.
 * - Never includes or estimates quantity.
 * - Marks ambiguous, converted, or check-digit-failed fields as low confidence.
 */
export function normalizeScanExtraction(
  rawInput: unknown,
  todayIst: string = getTodayIstDateString()
): MedicineScanExtraction {
  const fields: Record<ScannedFieldKey, ScannedFieldResult> = {
    medicine_name: emptyField(),
    brand_name: emptyField(),
    generic_name: emptyField(),
    salt_composition: emptyField(),
    manufacturer_name: emptyField(),
    strength: emptyField(),
    dosage_form: emptyField(),
    pack_size: emptyField(),
    mrp: emptyField(),
    batch_number: emptyField(),
    manufacturing_date: emptyField(),
    expiry_date: emptyField(),
    barcode: emptyField(),
  };

  const warnings: string[] = [];
  const obj = rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {};
  const rawFields =
    obj.fields && typeof obj.fields === 'object'
      ? (obj.fields as Record<string, unknown>)
      : obj;

  const textLimits: Record<ScannedFieldKey, number> = {
    medicine_name: 200,
    brand_name: 160,
    generic_name: 200,
    salt_composition: 240,
    manufacturer_name: 200,
    strength: 100,
    dosage_form: 100,
    pack_size: 80,
    mrp: 40,
    batch_number: 100,
    manufacturing_date: 60,
    expiry_date: 60,
    barcode: 64,
  };

  const conflictKeys: ScannedFieldKey[] = [];

  for (const key of SCANNED_FIELD_KEYS) {
    // Support alternate alias keys (e.g. manufacturer_marketer, barcode_gtin) cleanly
    const entry =
      rawFields[key] ??
      (key === 'manufacturer_name' ? rawFields.manufacturer_marketer : undefined) ??
      (key === 'barcode' ? rawFields.barcode_gtin : undefined);
    let rawVal: unknown = null;
    let rawExact: unknown = null;
    let rawConf: unknown = null;
    let rawSource: unknown = null;
    let rawNote: unknown = null;
    let rawConflictFlag = false;
    let rawConflictValues: unknown[] = [];

    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      rawVal = rec.value;
      rawExact = rec.exact_printed_text ?? rec.exactPrintedText ?? rec.raw_printed;
      rawConf = rec.confidence;
      rawSource = rec.source_image ?? rec.sourceImage;
      rawNote = rec.note;
      rawConflictFlag = rec.conflict_detected === true || rec.conflictDetected === true;
      if (Array.isArray(rec.conflict_values)) rawConflictValues = rec.conflict_values;
      else if (Array.isArray(rec.conflictValues)) rawConflictValues = rec.conflictValues;
    } else if (typeof entry === 'string' || typeof entry === 'number') {
      rawVal = String(entry);
      rawConf = 'low';
    }

    const cleaned = sanitizeExtractedText(rawVal, textLimits[key]);
    const exactPrinted = sanitizeExtractedText(rawExact, textLimits[key]) || cleaned;
    const sourceImage = sanitizeExtractedText(rawSource, 60) || null;

    const conflictValues: ConflictValueEntry[] = [];
    for (const cv of rawConflictValues) {
      if (cv && typeof cv === 'object') {
        const cvRec = cv as Record<string, unknown>;
        const cvVal = sanitizeExtractedText(cvRec.value, textLimits[key]);
        if (cvVal) {
          conflictValues.push({
            value: cvVal,
            sourceImage: sanitizeExtractedText(cvRec.source_image ?? cvRec.sourceImage, 60) || null,
          });
        }
      }
    }

    // Check if conflict_values truly disagree (more than 1 distinct normalized value)
    const distinctConflictVals = new Set(conflictValues.map((cv) => cv.value.toLowerCase()));
    const hasConflict = rawConflictFlag || distinctConflictVals.size >= 2;
    if (hasConflict) {
      conflictKeys.push(key);
    }

    fields[key] = {
      value: hasConflict ? '' : cleaned,
      rawPrinted: exactPrinted,
      exactPrintedText: exactPrinted,
      confidence: hasConflict ? 'low' : normalizeConfidence(rawConf, cleaned),
      sourceImage,
      validationStatus: hasConflict ? 'warning' : cleaned ? 'unchecked' : 'unchecked',
      validationMessage: hasConflict
        ? 'Conflicting values appeared across pack photos. Check both images and choose the correct value.'
        : null,
      conflictDetected: hasConflict,
      conflictValues,
      note: sanitizeExtractedText(rawNote, 180) || null,
    };

    if (hasConflict) {
      warnings.push(`Conflicting readings detected for ${FIELD_LABELS[key]}. Choose the verified value from the pack.`);
    }
  }

  // Guard Brand field: trade name only (never the manufacturer/company)
  if (fields.brand_name.value) {
    const brandCheck = sanitizeBrandAgainstManufacturer(
      fields.brand_name.value,
      fields.manufacturer_name.value,
      fields.medicine_name.value
    );
    if (brandCheck.clearedReason) {
      fields.brand_name.value = '';
      fields.brand_name.confidence = 'low';
      fields.brand_name.validationStatus = 'warning';
      fields.brand_name.validationMessage = brandCheck.clearedReason;
      fields.brand_name.note = brandCheck.clearedReason;
    }
  }

  // Normalize generic_name to salt name(s) only, moving dosage form / release type to dosage_form
  if (fields.generic_name.value) {
    const split = splitGenericAndDosageForm(fields.generic_name.value, fields.dosage_form.value);
    if (split.wasCleaned) {
      fields.generic_name.value = split.genericName;
      if (!fields.generic_name.note) {
        fields.generic_name.note = split.extractedDosageForm
          ? `Kept salt name only. Moved "${split.extractedDosageForm}" to Dosage form.`
          : 'Removed pharmacopoeia suffix (IP/BP/USP) to keep salt name only.';
      }
      if (split.dosageForm && split.dosageForm !== fields.dosage_form.value) {
        fields.dosage_form.value = split.dosageForm;
        if (fields.dosage_form.confidence === 'none') {
          fields.dosage_form.confidence = fields.generic_name.confidence === 'high' ? 'high' : 'low';
        }
      }
    }
  }

  // Also clean salt_composition lightly without losing salt ratios
  if (fields.salt_composition.value) {
    const splitSalt = splitGenericAndDosageForm(fields.salt_composition.value, fields.dosage_form.value);
    if (splitSalt.wasCleaned && splitSalt.genericName) {
      fields.salt_composition.value = splitSalt.genericName;
      if (!fields.salt_composition.note) {
        fields.salt_composition.note = 'Cleaned dosage form / pharmacopoeia suffix from salt composition.';
      }
    }
  }

  // Strength & unit validation (never auto-modifies extracted strength)
  let strengthCheck: StrengthCheckResult | null = null;
  if (fields.strength.value) {
    strengthCheck = validateStrengthFormat(fields.strength.value);
    if (strengthCheck) {
      fields.strength.validationStatus = strengthCheck.status;
      fields.strength.validationMessage = strengthCheck.message;
      if (!strengthCheck.valid) {
        fields.strength.confidence = 'low';
        warnings.push(strengthCheck.message);
      }
    }
  }

  // MRP normalization
  let mrpValid = true;
  if (fields.mrp.value) {
    const parsedMrp = parseMrpValue(fields.mrp.value);
    if (parsedMrp.ok && parsedMrp.value !== null) {
      fields.mrp.value = parsedMrp.formatted;
      fields.mrp.validationStatus = 'valid';
      fields.mrp.validationMessage = 'Valid numeric MRP.';
    } else {
      mrpValid = false;
      fields.mrp.confidence = 'low';
      fields.mrp.validationStatus = 'invalid';
      fields.mrp.validationMessage = parsedMrp.error;
      fields.mrp.note = parsedMrp.error;
      warnings.push(parsedMrp.error ?? 'MRP format needs review.');
    }
  }

  // Manufacturing & expiry date parsing (with explicit month/year-derived rules).
  // Do NOT downgrade extraction confidence merely because the day is not printed.
  let manufacturingConversionNote: string | null = null;
  if (fields.manufacturing_date.value) {
    const parsedMfg = parsePrintedDate(fields.manufacturing_date.value, 'manufacturing');
    if (parsedMfg.ok) {
      fields.manufacturing_date.value = parsedMfg.isoDate;
      fields.manufacturing_date.derivedFromMonthYear = parsedMfg.isMonthYearOnly;
      fields.manufacturing_date.validationStatus = 'valid';
      fields.manufacturing_date.validationMessage = parsedMfg.explanation ?? 'Valid manufacturing date.';
      if (parsedMfg.isMonthYearOnly && parsedMfg.explanation) {
        manufacturingConversionNote = parsedMfg.explanation;
        fields.manufacturing_date.note = null;
      }
    } else {
      fields.manufacturing_date.confidence = 'low';
      fields.manufacturing_date.derivedFromMonthYear = false;
      fields.manufacturing_date.validationStatus = 'invalid';
      fields.manufacturing_date.validationMessage = `Could not parse printed date "${fields.manufacturing_date.rawPrinted}". Enter YYYY-MM-DD.`;
      fields.manufacturing_date.note = null;
      fields.manufacturing_date.value = '';
      warnings.push(`Manufacturing date "${fields.manufacturing_date.rawPrinted}" could not be parsed cleanly.`);
    }
  }

  let expiryConversionNote: string | null = null;
  if (fields.expiry_date.value) {
    const parsedExp = parsePrintedDate(fields.expiry_date.value, 'expiry');
    if (parsedExp.ok) {
      fields.expiry_date.value = parsedExp.isoDate;
      fields.expiry_date.derivedFromMonthYear = parsedExp.isMonthYearOnly;
      fields.expiry_date.validationStatus = 'valid';
      fields.expiry_date.validationMessage = parsedExp.explanation ?? 'Valid expiry date.';
      if (parsedExp.isMonthYearOnly && parsedExp.explanation) {
        expiryConversionNote = parsedExp.explanation;
        fields.expiry_date.note = null;
      }
    } else {
      fields.expiry_date.confidence = 'low';
      fields.expiry_date.derivedFromMonthYear = false;
      fields.expiry_date.validationStatus = 'invalid';
      fields.expiry_date.validationMessage = `Could not parse printed date "${fields.expiry_date.rawPrinted}". Enter YYYY-MM-DD.`;
      fields.expiry_date.note = null;
      fields.expiry_date.value = '';
      warnings.push(`Expiry date "${fields.expiry_date.rawPrinted}" could not be parsed cleanly.`);
    }
  }

  const dateCheck = validateDateOrder(
    fields.manufacturing_date.value,
    fields.expiry_date.value,
    todayIst
  );
  warnings.push(...dateCheck.errors, ...dateCheck.warnings);
  if (dateCheck.errors.length > 0) {
    if (fields.manufacturing_date.value) {
      fields.manufacturing_date.confidence = 'low';
      fields.manufacturing_date.validationStatus = 'invalid';
      fields.manufacturing_date.validationMessage = dateCheck.errors[0];
    }
    if (fields.expiry_date.value) {
      fields.expiry_date.confidence = 'low';
      fields.expiry_date.validationStatus = 'invalid';
      fields.expiry_date.validationMessage = dateCheck.errors[0];
    }
  }

  // Barcode check-digit validation
  let barcodeCheck: BarcodeCheckResult | null = null;
  if (fields.barcode.value) {
    barcodeCheck = validateBarcodeCheckDigit(fields.barcode.value);
    if (barcodeCheck) {
      fields.barcode.value = barcodeCheck.digits;
      fields.barcode.validationStatus = barcodeCheck.valid ? 'valid' : 'invalid';
      fields.barcode.validationMessage = barcodeCheck.message;
      if (!barcodeCheck.valid) {
        fields.barcode.confidence = 'low';
        fields.barcode.note = barcodeCheck.detail ?? null;
        warnings.push(barcodeCheck.message);
      } else {
        fields.barcode.note = null;
      }
    }
  }

  // Requested extra photos from model (safe Allowlist normalization)
  const requestedExtraPhotos: RequestedExtraPhoto[] = [];
  const rawExtra = Array.isArray(obj.requested_extra_photos) ? obj.requested_extra_photos : [];
  for (const item of rawExtra) {
    if (!item || typeof item !== 'object' || requestedExtraPhotos.length >= 4) continue;
    const rec = item as Record<string, unknown>;
    const fieldRaw = typeof rec.field === 'string' ? rec.field.trim() : 'general';
    const field = (SCANNED_FIELD_KEYS as readonly string[]).includes(fieldRaw)
      ? (fieldRaw as ScannedFieldKey)
      : 'general';
    const label = sanitizeExtractedText(rec.label, 50) || 'Close-up photo';
    const reason = sanitizeExtractedText(rec.reason, 180);
    if (reason) {
      requestedExtraPhotos.push({ field, label, reason });
    }
  }

  const hasVisibleText = SCANNED_FIELD_KEYS.some(
    (key) => Boolean(fields[key].value || fields[key].rawPrinted || fields[key].conflictValues.length > 0)
  );

  return {
    fields,
    warnings: Array.from(new Set(warnings)),
    hasVisibleText,
    hasConflicts: conflictKeys.length > 0,
    conflictKeys,
    requestedExtraPhotos,
    expiryConversionNote,
    manufacturingConversionNote,
    barcodeCheck,
    strengthCheck,
    mrpValid,
  };
}

function normMatchKey(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normStrength(value: string | null | undefined): string {
  if (!value) return '';
  return value.toLowerCase().replace(/\s+/g, '');
}

function normDigits(value: string | null | undefined): string {
  if (!value) return '';
  return value.replace(/[^0-9]+/g, '');
}

/**
 * Finds likely duplicate medicines (and exact matching batch numbers) in the pharmacy.
 * Priority: GTIN/barcode first, then normalized name + brand + generic + strength + form + pack + manufacturer.
 */
export function findDuplicateMedicineMatches(
  draft: {
    medicine_name?: string | null;
    brand_name?: string | null;
    generic_name?: string | null;
    manufacturer_name?: string | null;
    strength?: string | null;
    dosage_form?: string | null;
    pack_size?: string | null;
    barcode?: string | null;
    batch_number?: string | null;
  },
  medicines: ExistingMedicineForMatch[],
  batches: ExistingBatchForMatch[]
): ScanDuplicateMatch[] {
  const nameKey = normMatchKey(draft.medicine_name);
  const brandKey = normMatchKey(draft.brand_name);
  const genericKey = normMatchKey(draft.generic_name);
  const mfrKey = normMatchKey(draft.manufacturer_name);
  const strengthKey = normStrength(draft.strength);
  const formKey = normMatchKey(draft.dosage_form);
  const packKey = normMatchKey(draft.pack_size);
  const gtinKey = normDigits(draft.barcode);
  const batchKey = normMatchKey(draft.batch_number);

  if (!nameKey && !brandKey && !genericKey && !gtinKey) return [];

  const batchesByMed = new Map<string, ExistingBatchForMatch[]>();
  for (const b of batches) {
    const list = batchesByMed.get(b.medicine_id) ?? [];
    list.push(b);
    batchesByMed.set(b.medicine_id, list);
  }

  const matches: ScanDuplicateMatch[] = [];

  for (const med of medicines) {
    const mName = normMatchKey(med.medicine_name);
    const mBrand = normMatchKey(med.brand_name);
    const mGeneric = normMatchKey(med.generic_name);
    const mMfr = normMatchKey(med.manufacturer_name);
    const mStrength = normStrength(med.strength);
    const mForm = normMatchKey(med.dosage_form);
    const mPack = normMatchKey(med.pack_unit);
    const mGtin = normDigits(med.barcode_gtin);

    let score = 0;
    const reasons: string[] = [];
    let exactGtin = false;

    if (gtinKey && mGtin && gtinKey.length >= 8 && gtinKey === mGtin) {
      score += 100;
      exactGtin = true;
      reasons.push('Exact GTIN / barcode match');
    }
    if (nameKey && mName && (nameKey === mName || mName.includes(nameKey) || nameKey.includes(mName))) {
      score += nameKey === mName ? 60 : 40;
      reasons.push(nameKey === mName ? 'Exact medicine name match' : 'Similar medicine name');
    }
    if (brandKey && mBrand && brandKey === mBrand) {
      score += 35;
      reasons.push('Same brand');
    } else if (brandKey && mName && mName.includes(brandKey)) {
      score += 25;
      reasons.push('Brand matches existing medicine name');
    }
    if (genericKey && mGeneric && genericKey === mGeneric) {
      score += 25;
      reasons.push('Same generic');
    }
    if (strengthKey && mStrength && strengthKey === mStrength) {
      score += 20;
      reasons.push('Same strength');
    }
    if (formKey && mForm && formKey === mForm) {
      score += 10;
      reasons.push('Same dosage form');
    }
    if (packKey && mPack && packKey === mPack) {
      score += 10;
      reasons.push('Same pack size');
    }
    if (mfrKey && mMfr && mfrKey === mMfr) {
      score += 15;
      reasons.push('Same manufacturer');
    }

    if (score < 40) continue;

    const medBatches = batchesByMed.get(med.id) ?? [];
    const exactBatch = batchKey
      ? medBatches.find((b) => normMatchKey(b.batch_number) === batchKey) ?? null
      : null;

    if (exactBatch) {
      score += 20;
      reasons.push(`Batch "${exactBatch.batch_number}" already exists`);
    }

    matches.push({
      medicineId: med.id,
      medicineName: med.medicine_name,
      brandName: med.brand_name,
      genericName: med.generic_name,
      manufacturerName: med.manufacturer_name,
      strength: med.strength,
      dosageForm: med.dosage_form,
      packUnit: med.pack_unit,
      mrp: med.mrp === null || med.mrp === undefined ? null : Number(med.mrp),
      barcodeGtin: med.barcode_gtin ?? null,
      isArchived: med.is_archived,
      isStrongDuplicate: exactGtin || score >= 60,
      score,
      reasons,
      matchingBatch: exactBatch
        ? {
            id: exactBatch.id,
            batchNumber: exactBatch.batch_number,
            expiryDate: exactBatch.expiry_date,
            quantity: exactBatch.quantity,
            mrp: exactBatch.mrp === null || exactBatch.mrp === undefined ? null : Number(exactBatch.mrp),
          }
        : null,
    });
  }

  return matches.sort((a, b) => b.score - a.score).slice(0, 5);
}

/**
 * Merges a new re-scan extraction with current form values without ever silently
 * overwriting manually edited fields.
 */
export function mergeRescanValues(params: {
  currentValues: Record<ScannedFieldKey, string>;
  manuallyEditedKeys: Iterable<ScannedFieldKey>;
  newExtraction: MedicineScanExtraction;
}): {
  mergedValues: Record<ScannedFieldKey, string>;
  preservedEdits: ScannedFieldKey[];
  pendingDiffs: Partial<Record<ScannedFieldKey, { current: string; scanned: string }>>;
  autoFilledKeys: ScannedFieldKey[];
} {
  const editedSet = new Set(params.manuallyEditedKeys);
  const mergedValues = { ...params.currentValues };
  const preservedEdits: ScannedFieldKey[] = [];
  const pendingDiffs: Partial<Record<ScannedFieldKey, { current: string; scanned: string }>> = {};
  const autoFilledKeys: ScannedFieldKey[] = [];

  for (const key of SCANNED_FIELD_KEYS) {
    const curr = (params.currentValues[key] ?? '').trim();
    const scanned = (params.newExtraction.fields[key].value ?? '').trim();

    if (editedSet.has(key)) {
      // NEVER overwrite a manually edited field silently
      preservedEdits.push(key);
      if (scanned && scanned !== curr) {
        pendingDiffs[key] = { current: curr, scanned };
      }
      continue;
    }

    if (!curr && scanned) {
      mergedValues[key] = scanned;
      autoFilledKeys.push(key);
    } else if (scanned && scanned !== curr) {
      mergedValues[key] = scanned;
    }
  }

  return { mergedValues, preservedEdits, pendingDiffs, autoFilledKeys };
}

/**
 * Returns field keys that are marked low-confidence (or conflicting) and not yet confirmed by the user.
 */
export function getUnconfirmedLowConfidenceFields(
  lowConfidenceKeys: ScannedFieldKey[],
  confirmedKeys: Iterable<ScannedFieldKey>
): ScannedFieldKey[] {
  const confirmedSet = new Set(confirmedKeys);
  return lowConfidenceKeys.filter((k) => !confirmedSet.has(k));
}

export const FIELD_LABELS: Record<ScannedFieldKey, string> = {
  medicine_name: 'Medicine name',
  brand_name: 'Brand name',
  generic_name: 'Generic name',
  salt_composition: 'Salt composition',
  manufacturer_name: 'Manufacturer / marketer',
  strength: 'Strength',
  dosage_form: 'Dosage form',
  pack_size: 'Pack size',
  mrp: 'MRP (₹)',
  batch_number: 'Batch number',
  manufacturing_date: 'Manufacturing date',
  expiry_date: 'Expiry date',
  barcode: 'Barcode / GTIN',
};
