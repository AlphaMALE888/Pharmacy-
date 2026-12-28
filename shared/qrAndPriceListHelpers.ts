/**
 * Shared validation, MIME/magic-byte inspection, and QR poster helpers
 * for QR Code management and Price Lists (PDF, XLSX, XLS, CSV).
 *
 * Pure TypeScript so both Express routes and unit tests share identical logic.
 */

export const MAX_PRICE_LIST_BYTES = 10 * 1024 * 1024; // 10 MB (matches Migration 0003 bucket limit)

export type PriceListStatus = 'draft' | 'published' | 'archived';

export type AllowedPriceListMime =
  | 'application/pdf'
  | 'text/csv'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  | 'application/vnd.ms-excel';

export const ALLOWED_PRICE_LIST_MIME_TYPES: readonly AllowedPriceListMime[] = [
  'application/pdf',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
] as const;

export const PRICE_LIST_ACCEPT_ATTR =
  '.pdf,.xlsx,.xls,.csv,application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZIP_LOCAL_HEADER = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
const OLE2_HEADER = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const PDF_HEADER = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // '%PDF-'

function startsWithBytes(data: Uint8Array, prefix: Uint8Array): boolean {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (data[i] !== prefix[i]) return false;
  }
  return true;
}

function indexOfBytes(data: Uint8Array, pattern: Uint8Array, maxOffset: number): number {
  const limit = Math.min(data.length - pattern.length, maxOffset);
  for (let i = 0; i <= limit; i++) {
    let match = true;
    for (let j = 0; j < pattern.length; j++) {
      if (data[i + j] !== pattern[j]) {
        match = false;
        break;
      }
    }
    if (match) return i;
  }
  return -1;
}

function decodeAsciiOrLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * Detects and validates a price-list document strictly from actual file bytes.
 * Uses pure Uint8Array/TextDecoder so the shared module is 100% browser- and Node-safe.
 * Rejects HTML, SVG, scripts, executables, non-XLSX zips, and binary CSV spoofs.
 */
export function detectPriceListMimeType(
  buffer: Uint8Array,
  declaredMime?: string | null,
  originalFileName?: string | null
): AllowedPriceListMime | null {
  if (!buffer || buffer.length === 0 || buffer.length > MAX_PRICE_LIST_BYTES) {
    return null;
  }

  const buf = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

  // 1. PDF (%PDF- header, allowing rare leading whitespace/BOM)
  if (indexOfBytes(buf, PDF_HEADER, 16) !== -1) {
    return 'application/pdf';
  }

  // 2. XLSX (ZIP container containing Office Open XML workbook markers)
  if (buf.length >= 22 && startsWithBytes(buf, ZIP_LOCAL_HEADER)) {
    const asLatin1 = decodeAsciiOrLatin1(buf.subarray(0, Math.min(buf.length, 256 * 1024)));
    const tailLatin1 =
      buf.length > 256 * 1024
        ? decodeAsciiOrLatin1(buf.subarray(Math.max(0, buf.length - 64 * 1024)))
        : '';
    const hasContentTypes =
      asLatin1.includes('[Content_Types].xml') || tailLatin1.includes('[Content_Types].xml');
    const hasExcelFolder = asLatin1.includes('xl/') || tailLatin1.includes('xl/');
    if (hasContentTypes && hasExcelFolder) {
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    }
    return null;
  }

  // 3. Legacy XLS (OLE2 Compound File Binary Format)
  if (buf.length >= 8 && startsWithBytes(buf, OLE2_HEADER)) {
    const declaredLower = (declaredMime ?? '').toLowerCase();
    const extLower = (originalFileName ?? '').toLowerCase();
    if (
      extLower.endsWith('.xls') ||
      declaredLower === 'application/vnd.ms-excel' ||
      declaredLower === 'application/msexcel'
    ) {
      return 'application/vnd.ms-excel';
    }
    const marker = new TextDecoder('utf-16le', { fatal: false }).decode(buf);
    if (marker.includes('Workbook') || marker.includes('Book')) {
      return 'application/vnd.ms-excel';
    }
    return null;
  }

  // 4. Plain-text CSV (reject executables, null bytes, HTML/SVG/XML/script content)
  const declaredLower = (declaredMime ?? '').split(';')[0].trim().toLowerCase();
  const extLower = (originalFileName ?? '').trim().toLowerCase();
  const looksDeclaredCsv =
    extLower.endsWith('.csv') ||
    declaredLower === 'text/csv' ||
    declaredLower === 'application/csv' ||
    declaredLower === 'text/plain';

  if (!looksDeclaredCsv) {
    return null;
  }

  // Reject binary null bytes
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0) return null;
  }

  // Reject dangerous magic headers (MZ/ELF)
  if (
    (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) ||
    (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46)
  ) {
    return null;
  }

  const textSample = new TextDecoder('utf-8', { fatal: false }).decode(
    buf.subarray(0, Math.min(buf.length, 16 * 1024))
  );
  const trimmedStart = textSample.replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (!trimmedStart) {
    return null;
  }

  // Reject HTML, SVG, XML, or script payloads disguised with .csv extension
  const dangerousStartPrefixes = ['<!doctype', '<html', '<svg', '<?xml', '<script', '<head', '<body'];
  if (dangerousStartPrefixes.some((p) => trimmedStart.startsWith(p))) {
    return null;
  }
  const dangerousPatterns = /<\s*(script|svg|iframe|object|embed|html|body)\b|javascript:/i;
  if (dangerousPatterns.test(textSample)) {
    return null;
  }

  // Reject excessive control characters (non-text binary payload)
  for (let i = 0; i < Math.min(textSample.length, 4096); i++) {
    const code = textSample.charCodeAt(i);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
      return null;
    }
  }

  return 'text/csv';
}

export function extensionForPriceListMime(mime: AllowedPriceListMime): 'pdf' | 'csv' | 'xlsx' | 'xls' {
  switch (mime) {
    case 'application/pdf':
      return 'pdf';
    case 'text/csv':
      return 'csv';
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      return 'xlsx';
    case 'application/vnd.ms-excel':
      return 'xls';
  }
}

export function formatPriceListFileType(mime: string | null | undefined): string {
  switch (mime) {
    case 'application/pdf':
      return 'PDF';
    case 'text/csv':
      return 'CSV';
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      return 'XLSX';
    case 'application/vnd.ms-excel':
      return 'XLS';
    default:
      return 'Document';
  }
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function sanitizeDisplayFileName(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return 'price-list';
  const base = raw.split(/[\\/]/).pop() ?? 'price-list';
  const cleaned = base
    .replace(/[\r\n\0<>:"|?*]/g, '')
    .trim()
    .slice(0, 120);
  return cleaned || 'price-list';
}

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_REGEX.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

export interface PriceListMetadataInput {
  title: string;
  source_name: string | null;
  effective_date: string | null;
  notes: string | null;
}

export function validatePriceListCreateInput(
  raw: Record<string, unknown>
): { ok: true; data: PriceListMetadataInput } | { ok: false; error: string } {
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (title.length < 2) {
    return { ok: false, error: 'Title must be at least 2 characters.' };
  }
  if (title.length > 160) {
    return { ok: false, error: 'Title must be 160 characters or fewer.' };
  }

  const sourceRaw =
    raw.source_name === null || raw.source_name === undefined
      ? ''
      : typeof raw.source_name === 'string'
        ? raw.source_name.trim()
        : null;
  if (sourceRaw === null) {
    return { ok: false, error: 'Source must be text.' };
  }
  if (sourceRaw.length > 160) {
    return { ok: false, error: 'Source must be 160 characters or fewer.' };
  }

  let effectiveDate: string | null = null;
  if (raw.effective_date !== null && raw.effective_date !== undefined && raw.effective_date !== '') {
    if (typeof raw.effective_date !== 'string' || !isValidIsoDate(raw.effective_date.trim())) {
      return { ok: false, error: 'Effective date must be a valid YYYY-MM-DD date.' };
    }
    effectiveDate = raw.effective_date.trim();
  }

  const notesRaw =
    raw.notes === null || raw.notes === undefined
      ? ''
      : typeof raw.notes === 'string'
        ? raw.notes.trim()
        : null;
  if (notesRaw === null) {
    return { ok: false, error: 'Notes must be text.' };
  }
  if (notesRaw.length > 1000) {
    return { ok: false, error: 'Notes must be 1000 characters or fewer.' };
  }

  return {
    ok: true,
    data: {
      title,
      source_name: sourceRaw || null,
      effective_date: effectiveDate,
      notes: notesRaw || null,
    },
  };
}

export function validatePriceListPatchInput(
  raw: Record<string, unknown>
): { ok: true; data: Partial<PriceListMetadataInput> } | { ok: false; error: string } {
  // Never allow status, publish timestamps, file paths, or premises display fields via metadata patch
  const forbiddenKeys = [
    'status',
    'published_at',
    'published_by',
    'premises_confirmed_at',
    'premises_confirmed_by',
    'premises_notes',
    'file_path',
    'file_mime_type',
    'file_size_bytes',
    'pharmacy_id',
  ];
  for (const key of forbiddenKeys) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      return { ok: false, error: `Field "${key}" cannot be updated through this action.` };
    }
  }

  const data: Partial<PriceListMetadataInput> = {};

  if (Object.prototype.hasOwnProperty.call(raw, 'title')) {
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (title.length < 2 || title.length > 160) {
      return { ok: false, error: 'Title must be between 2 and 160 characters.' };
    }
    data.title = title;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'source_name')) {
    if (raw.source_name === null || raw.source_name === '') {
      data.source_name = null;
    } else if (typeof raw.source_name === 'string') {
      const trimmed = raw.source_name.trim();
      if (trimmed.length > 160) {
        return { ok: false, error: 'Source must be 160 characters or fewer.' };
      }
      data.source_name = trimmed || null;
    } else {
      return { ok: false, error: 'Source must be text.' };
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'effective_date')) {
    if (raw.effective_date === null || raw.effective_date === '') {
      data.effective_date = null;
    } else if (typeof raw.effective_date === 'string' && isValidIsoDate(raw.effective_date.trim())) {
      data.effective_date = raw.effective_date.trim();
    } else {
      return { ok: false, error: 'Effective date must be a valid YYYY-MM-DD date.' };
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'notes')) {
    if (raw.notes === null || raw.notes === '') {
      data.notes = null;
    } else if (typeof raw.notes === 'string') {
      const trimmed = raw.notes.trim();
      if (trimmed.length > 1000) {
        return { ok: false, error: 'Notes must be 1000 characters or fewer.' };
      }
      data.notes = trimmed || null;
    } else {
      return { ok: false, error: 'Notes must be text.' };
    }
  }

  if (Object.keys(data).length === 0) {
    return { ok: false, error: 'No valid fields provided to update.' };
  }

  return { ok: true, data };
}

export function canPublishPriceList(row: {
  file_path: string | null | undefined;
}): { ok: true } | { ok: false; error: string } {
  if (!row.file_path || !row.file_path.trim()) {
    return {
      ok: false,
      error: 'Upload a PDF, XLSX, XLS, or CSV file before publishing this price list online.',
    };
  }
  return { ok: true };
}

export function isSafeUuidPathSegment(value: string): boolean {
  return UUID_REGEX.test(value);
}

export function escapeSvgText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface PosterQrConfig {
  targetUrl: string;
  shortPath: string;
  headline: string;
  canPrint: boolean;
  isDemoPreview: boolean;
  demoWatermark: string | null;
}

/**
 * Builds the QR poster configuration ensuring preview/local URLs cannot be printed
 * as live counter posters and are clearly watermarked "DEMO, do not print".
 */
export function buildPosterQrConfig(params: {
  qrCode: string | null | undefined;
  slug: string;
  siteOrigin: string;
  isProductionReady: boolean;
}): PosterQrConfig {
  const cleanOrigin = params.siteOrigin.replace(/\/+$/, '');
  const code = params.qrCode?.trim() ?? '';
  const hasValidQr = /^[a-zA-Z0-9_-]{6,64}$/.test(code);
  const shortPath = hasValidQr
    ? `/q/${encodeURIComponent(code)}`
    : `/p/${encodeURIComponent(params.slug)}/disclosure`;
  const targetUrl = `${cleanOrigin}${shortPath}`;
  const canPrint = params.isProductionReady === true;

  return {
    targetUrl,
    shortPath,
    headline: 'Scan for pharmacy information',
    canPrint,
    isDemoPreview: !canPrint,
    demoWatermark: canPrint ? null : 'DEMO, do not print',
  };
}
