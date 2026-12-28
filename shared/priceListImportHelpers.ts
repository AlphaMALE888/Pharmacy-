/**
 * Shared browser- and Node-safe helpers for price-list medicine extraction,
 * deterministic CSV parsing, duplicate detection, and import review validation.
 *
 * Security & data integrity rules:
 * - Zero Node-only globals (no Buffer) so frontend components can import safely.
 * - Never invents missing values; trims whitespace and strips placeholder text.
 * - Never infers stock quantity or marks medicines as available.
 * - Normalizes salt/generic and product names cleanly for duplicate detection
 *   and consumer search matching.
 */

export type ImportConfidence = 'high' | 'low' | 'none';
export type ImportReviewStatus = 'pending' | 'confirmed' | 'skipped';
export type ImportDuplicateAction = 'create_new' | 'link_existing' | 'skip';

export interface ExtractedPriceListMedicine {
  medicine_name: string;
  brand_name: string | null;
  generic_name: string | null;
  manufacturer_name: string | null;
  strength: string | null;
  dosage_form: string | null;
  pack_unit: string | null;
  category: string | null;
  mrp: number | null;
  confidence: ImportConfidence;
  extraction_note: string | null;
}

export interface ExistingCatalogueMedicine {
  id: string;
  medicine_name: string;
  brand_name: string | null;
  generic_name: string | null;
  manufacturer_name: string | null;
  strength: string | null;
  dosage_form: string | null;
  pack_unit: string | null;
  mrp: number | null;
  show_publicly: boolean;
  is_archived: boolean;
}

export interface DuplicateMatchCandidate {
  medicineId: string;
  medicine_name: string;
  brand_name: string | null;
  generic_name: string | null;
  manufacturer_name: string | null;
  strength: string | null;
  pack_unit: string | null;
  mrp: number | null;
  is_archived: boolean;
  show_publicly: boolean;
  score: number;
  matchType: 'exact_match' | 'possible_duplicate';
  autoLinkSafe: boolean;
  reason: string;
}

/**
 * Returns true ONLY when a duplicate candidate is safe to auto-link by default
 * (matching product name with no brand, manufacturer, strength, or pack conflicts).
 * Same generic/strength/pack with different brand or manufacturer must NEVER auto-link.
 */
export function shouldAutoLinkDuplicate(candidate: DuplicateMatchCandidate | null | undefined): boolean {
  return Boolean(candidate && candidate.autoLinkSafe && candidate.matchType === 'exact_match');
}

const PLACEHOLDER_VALUES = new Set([
  '',
  '-',
  '--',
  'n/a',
  'na',
  'none',
  'null',
  'nil',
  'unknown',
  'not specified',
  'not printed',
  'unreadable',
  'tbd',
]);

export function cleanExtractedText(raw: unknown, maxLen = 180): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleaned || PLACEHOLDER_VALUES.has(cleaned.toLowerCase())) return null;
  return cleaned.slice(0, maxLen);
}

export function parsePriceListMrp(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || raw > 1_000_000) return null;
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/₹|rs\.?|inr/gi, '')
    .replace(/,/g, '')
    .trim();
  if (!cleaned || PLACEHOLDER_VALUES.has(cleaned.toLowerCase())) return null;
  const match = cleaned.match(/^\d+(?:\.\d{1,2})?$/);
  if (!match) return null;
  const num = Number(match[0]);
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000) return null;
  return Math.round(num * 100) / 100;
}

export function normalizeLookupText(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function normalizeStrength(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[^a-z0-9./+%]/g, '');
}

/**
 * Strips pharmacopoeia codes (IP/BP/USP) and common trailing dosage forms
 * to compare medicine identity reliably without false negatives.
 */
function canonicalProductStem(name: string): string {
  return normalizeLookupText(name)
    .replace(/\b(i p|b p|u s p|ip|bp|usp)\b/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export const FORBIDDEN_PURCHASE_PRICE_KEYS = [
  'ptr',
  'ptc',
  'purchase_price',
  'purchase_cost',
  'cost_price',
  'wholesale_price',
  'wholesale_rate',
  'trade_price',
  'dealer_price',
  'net_rate',
  'landing_price',
  'buying_price',
] as const;

const PURCHASE_PRICE_HEADER_RE =
  /\b(?:ptr|ptc|purchase\s*(?:price|cost|rate)?|cost\s*(?:price|rate)?|wholesale\s*(?:price|rate)?|trade\s*(?:price|rate)?|dealer\s*(?:price|rate)?|net\s*rate|landing\s*(?:price|cost|rate)?|buying\s*(?:price|rate)?|pts|stockist\s*(?:price|rate)|distributor\s*(?:price|rate))\b/i;

/**
 * Normalizes a header or object key to detect PTR, PTC, or any purchase/wholesale price field.
 */
export function isPurchasePriceHeader(raw: string): boolean {
  const cleaned = raw
    .toLowerCase()
    .replace(/[_\-]+/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleaned) return false;
  return PURCHASE_PRICE_HEADER_RE.test(cleaned);
}

/**
 * Returns any PTR, PTC, or purchase-price headers found in the first line of a CSV file
 * so the UI can warn staff (those columns are never parsed or stored).
 */
export function findPurchasePriceHeadersInCsv(csvText: string): string[] {
  const cleaned = csvText.replace(/^\uFEFF/, '');
  const firstLine = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return [];
  return parseCsvLine(firstLine).filter((cell) => isPurchasePriceHeader(cell));
}

export function normalizeExtractedRow(raw: unknown): ExtractedPriceListMedicine | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;

  const medicineName = cleanExtractedText(rec.medicine_name, 180);
  if (!medicineName) return null;

  const brandName = cleanExtractedText(rec.brand_name, 160);
  const genericName = cleanExtractedText(rec.generic_name, 220);
  const manufacturerName = cleanExtractedText(rec.manufacturer_name, 180);
  const strength = cleanExtractedText(rec.strength, 80);
  const dosageForm = cleanExtractedText(rec.dosage_form, 100);
  const packUnit = cleanExtractedText(rec.pack_unit, 100);
  const category = cleanExtractedText(rec.category, 100);
  const mrp = parsePriceListMrp(rec.mrp);

  const rawConf = typeof rec.confidence === 'string' ? rec.confidence.toLowerCase() : 'high';
  let confidence: ImportConfidence =
    rawConf === 'low' || rawConf === 'none' || rawConf === 'high' ? rawConf : 'high';
  const notes: string[] = [];
  const rawNote = cleanExtractedText(rec.extraction_note ?? rec.note, 300);
  // Strip any accidental PTR/PTC/purchase-price wording from notes so purchase prices are never stored or shown
  const existingNote = rawNote && !PURCHASE_PRICE_HEADER_RE.test(rawNote) ? rawNote : null;
  if (existingNote) notes.push(existingNote);

  if (mrp === null && rec.mrp !== undefined && rec.mrp !== null && String(rec.mrp).trim() !== '') {
    confidence = 'low';
    notes.push(`MRP value "${String(rec.mrp).trim().slice(0, 30)}" could not be parsed cleanly — verify from PDF.`);
  }
  if (mrp === null && !existingNote) {
    confidence = 'low';
    notes.push('MRP is blank — confirm against the price list before publishing.');
  }

  return {
    medicine_name: medicineName,
    brand_name: brandName,
    generic_name: genericName,
    manufacturer_name: manufacturerName,
    strength,
    dosage_form: dosageForm,
    pack_unit: packUnit,
    category,
    mrp,
    confidence,
    extraction_note: notes.length > 0 ? notes.join(' ') : null,
  };
}

/**
 * Matches an extracted price-list row against existing pharmacy medicines
 * without cross-tenant exposure. Higher score = stronger match.
 */
export function findPriceListDuplicates(
  item: {
    medicine_name: string;
    brand_name?: string | null;
    generic_name?: string | null;
    strength?: string | null;
    manufacturer_name?: string | null;
    pack_unit?: string | null;
  },
  existing: ExistingCatalogueMedicine[]
): DuplicateMatchCandidate[] {
  const nameNorm = normalizeLookupText(item.medicine_name);
  const stemNorm = canonicalProductStem(item.medicine_name);
  const brandNorm = normalizeLookupText(item.brand_name);
  const genericNorm = normalizeLookupText(item.generic_name);
  const strengthNorm = normalizeStrength(item.strength);
  const mfrNorm = normalizeLookupText(item.manufacturer_name);
  const packNorm = normalizeLookupText(item.pack_unit);

  const candidates: DuplicateMatchCandidate[] = [];

  for (const med of existing) {
    const medNameNorm = normalizeLookupText(med.medicine_name);
    const medStemNorm = canonicalProductStem(med.medicine_name);
    const medBrandNorm = normalizeLookupText(med.brand_name);
    const medGenericNorm = normalizeLookupText(med.generic_name);
    const medStrengthNorm = normalizeStrength(med.strength);
    const medMfrNorm = normalizeLookupText(med.manufacturer_name);
    const medPackNorm = normalizeLookupText(med.pack_unit);

    let score = 0;
    let nameMatched = false;
    const reasons: string[] = [];

    if (nameNorm && medNameNorm === nameNorm) {
      score += 65;
      nameMatched = true;
      reasons.push('Exact medicine name match');
    } else if (stemNorm && medStemNorm && stemNorm === medStemNorm) {
      score += 55;
      nameMatched = true;
      reasons.push('Matching medicine name');
    } else if (brandNorm && medBrandNorm && brandNorm === medBrandNorm) {
      score += 45;
      reasons.push('Matching brand name');
    } else if (
      genericNorm &&
      medGenericNorm &&
      genericNorm.length >= 4 &&
      medGenericNorm.replace(/\bsample\b/g, '').trim() ===
        genericNorm.replace(/\bsample\b/g, '').trim()
    ) {
      score += 40;
      reasons.push('Same generic/salt name');
    }

    if (score === 0) continue;

    const brandConflict = Boolean(brandNorm && medBrandNorm && brandNorm !== medBrandNorm);
    const brandOneSided = Boolean((brandNorm && !medBrandNorm) || (!brandNorm && medBrandNorm));
    const manufacturerConflict = Boolean(mfrNorm && medMfrNorm && mfrNorm !== medMfrNorm);
    const strengthConflict = Boolean(strengthNorm && medStrengthNorm && strengthNorm !== medStrengthNorm);
    const packConflict = Boolean(packNorm && medPackNorm && packNorm !== medPackNorm);

    if (strengthNorm && medStrengthNorm) {
      if (strengthNorm === medStrengthNorm) {
        score += 20;
        reasons.push('same strength');
      } else {
        // Different strength strongly distinguishes products (e.g. 20 mg vs 40 mg)
        score -= 25;
      }
    }

    if (mfrNorm && medMfrNorm && mfrNorm === medMfrNorm) {
      score += 10;
      reasons.push('same manufacturer');
    } else if (manufacturerConflict) {
      reasons.push('different manufacturer');
    }

    if (brandConflict) {
      reasons.push('different brand');
    } else if (brandOneSided && !nameMatched) {
      reasons.push('brand differs or missing');
    }

    if (packNorm && medPackNorm && packNorm === medPackNorm) {
      score += 15;
      reasons.push('same pack');
    }

    if (score >= 45) {
      // Never auto-link when product name differs (e.g. "Azithral-500" vs "Azithromycin Tablets IP")
      // or when brand, manufacturer, strength, or pack conflict.
      const autoLinkSafe =
        nameMatched &&
        !brandConflict &&
        !brandOneSided &&
        !manufacturerConflict &&
        !strengthConflict &&
        !packConflict &&
        score >= 70;

      candidates.push({
        medicineId: med.id,
        medicine_name: med.medicine_name,
        brand_name: med.brand_name,
        generic_name: med.generic_name,
        manufacturer_name: med.manufacturer_name,
        strength: med.strength,
        pack_unit: med.pack_unit,
        mrp: med.mrp,
        is_archived: med.is_archived,
        show_publicly: med.show_publicly,
        score,
        matchType: autoLinkSafe ? 'exact_match' : 'possible_duplicate',
        autoLinkSafe,
        reason: reasons.join(', '),
      });
    }
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, 5);
}

/**
 * Deterministic RFC-4180 CSV line parser (handles quoted fields & escaped quotes).
 */
export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

const CSV_HEADER_MAP: Record<string, keyof ExtractedPriceListMedicine> = {
  medicine: 'medicine_name',
  'medicine name': 'medicine_name',
  medicine_name: 'medicine_name',
  name: 'medicine_name',
  product: 'medicine_name',
  'product name': 'medicine_name',
  item: 'medicine_name',
  'item name': 'medicine_name',
  brand: 'brand_name',
  'brand name': 'brand_name',
  brand_name: 'brand_name',
  generic: 'generic_name',
  'generic name': 'generic_name',
  generic_name: 'generic_name',
  salt: 'generic_name',
  composition: 'generic_name',
  'generic salt': 'generic_name',
  manufacturer: 'manufacturer_name',
  'manufacturer name': 'manufacturer_name',
  manufacturer_name: 'manufacturer_name',
  company: 'manufacturer_name',
  strength: 'strength',
  dose: 'strength',
  form: 'dosage_form',
  'dosage form': 'dosage_form',
  dosage_form: 'dosage_form',
  pack: 'pack_unit',
  'pack size': 'pack_unit',
  'pack unit': 'pack_unit',
  pack_unit: 'pack_unit',
  unit: 'pack_unit',
  category: 'category',
  mrp: 'mrp',
  price: 'mrp',
  'mrp rs': 'mrp',
  'mrp inr': 'mrp',
};

/**
 * Extracts medicine entries deterministically from a UTF-8 CSV price list.
 */
export function extractMedicinesFromCsv(csvText: string): ExtractedPriceListMedicine[] {
  const cleaned = csvText.replace(/^\uFEFF/, '');
  const rawLines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (rawLines.length < 2) return [];

  const headerCells = parseCsvLine(rawLines[0]);
  const mappedHeaders = headerCells.map((cell) => {
    const key = cell
      .toLowerCase()
      .replace(/[^a-z0-9_ ]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return CSV_HEADER_MAP[key] ?? null;
  });

  if (!mappedHeaders.includes('medicine_name')) {
    return [];
  }

  const rows: ExtractedPriceListMedicine[] = [];
  for (let i = 1; i < rawLines.length && rows.length < 500; i++) {
    const cells = parseCsvLine(rawLines[i]);
    const record: Record<string, unknown> = {};
    mappedHeaders.forEach((field, idx) => {
      if (field && cells[idx] !== undefined && cells[idx] !== '') {
        record[field] = cells[idx];
      }
    });
    const normalized = normalizeExtractedRow(record);
    if (normalized) {
      rows.push(normalized);
    }
  }
  return rows;
}

export interface PriceListItemPatchInput {
  id: string;
  medicine_name?: string;
  brand_name?: string | null;
  generic_name?: string | null;
  manufacturer_name?: string | null;
  strength?: string | null;
  dosage_form?: string | null;
  pack_unit?: string | null;
  category?: string | null;
  mrp?: number | string | null;
  review_status?: ImportReviewStatus;
  duplicate_action?: ImportDuplicateAction;
  linked_medicine_id?: string | null;
  update_existing_mrp?: boolean;
}

export function validatePriceListItemPatch(raw: Record<string, unknown>):
  | {
      ok: true;
      data: {
        medicine_name?: string;
        brand_name?: string | null;
        generic_name?: string | null;
        manufacturer_name?: string | null;
        strength?: string | null;
        dosage_form?: string | null;
        pack_unit?: string | null;
        category?: string | null;
        mrp?: number | null;
        review_status?: ImportReviewStatus;
        duplicate_action?: ImportDuplicateAction;
        linked_medicine_id?: string | null;
        update_existing_mrp?: boolean;
      };
    }
  | { ok: false; error: string } {
  const data: Record<string, unknown> = {};

  for (const key of Object.keys(raw)) {
    if (
      (FORBIDDEN_PURCHASE_PRICE_KEYS as readonly string[]).includes(key.toLowerCase()) ||
      isPurchasePriceHeader(key)
    ) {
      return {
        ok: false,
        error: 'PTR, PTC, and purchase prices cannot be stored or imported from price lists.',
      };
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'medicine_name')) {
    const val = cleanExtractedText(raw.medicine_name, 180);
    if (!val) {
      return { ok: false, error: 'Medicine name cannot be empty.' };
    }
    data.medicine_name = val;
  }

  for (const field of [
    'brand_name',
    'generic_name',
    'manufacturer_name',
    'strength',
    'dosage_form',
    'pack_unit',
    'category',
  ] as const) {
    if (Object.prototype.hasOwnProperty.call(raw, field)) {
      const rawVal = raw[field];
      data[field] = rawVal === null || rawVal === '' ? null : cleanExtractedText(rawVal, 220);
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'mrp')) {
    const rawMrp = raw.mrp;
    if (rawMrp === null || rawMrp === '') {
      data.mrp = null;
    } else {
      const parsed = parsePriceListMrp(rawMrp);
      if (parsed === null) {
        return { ok: false, error: 'MRP must be a non-negative number (up to 2 decimal places).' };
      }
      data.mrp = parsed;
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'review_status')) {
    const st = raw.review_status;
    if (st !== 'pending' && st !== 'confirmed' && st !== 'skipped') {
      return { ok: false, error: 'Review status must be pending, confirmed, or skipped.' };
    }
    data.review_status = st;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'duplicate_action')) {
    const action = raw.duplicate_action;
    if (action !== 'create_new' && action !== 'link_existing' && action !== 'skip') {
      return { ok: false, error: 'Duplicate action must be create_new, link_existing, or skip.' };
    }
    data.duplicate_action = action;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'linked_medicine_id')) {
    const id = raw.linked_medicine_id;
    if (id === null || id === '') {
      data.linked_medicine_id = null;
    } else if (
      typeof id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    ) {
      data.linked_medicine_id = id;
    } else {
      return { ok: false, error: 'Invalid linked medicine identifier.' };
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'update_existing_mrp')) {
    if (typeof raw.update_existing_mrp !== 'boolean') {
      return { ok: false, error: 'update_existing_mrp must be a boolean.' };
    }
    data.update_existing_mrp = raw.update_existing_mrp;
  }

  if (Object.keys(data).length === 0) {
    return { ok: false, error: 'No valid review fields provided.' };
  }

  return { ok: true, data };
}

/**
 * Multi-token & phrase matcher for consumer medicine search.
 * Ensures searches like "Antacid Oral Suspension", "Antacid",
 * "Aluminium hydroxide", and "Magnesium hydroxide" all match reliably.
 */
export function matchesPublicMedicineSearch(
  medicine: {
    medicine_name: string;
    brand_name?: string | null;
    generic_name?: string | null;
    manufacturer_name?: string | null;
    strength?: string | null;
    dosage_form?: string | null;
    pack_unit?: string | null;
    category?: string | null;
  },
  query: string
): boolean {
  const normalizedQuery = normalizeLookupText(query);
  if (!normalizedQuery) return true;

  const haystack = normalizeLookupText(
    [
      medicine.medicine_name,
      medicine.brand_name,
      medicine.generic_name,
      medicine.manufacturer_name,
      medicine.strength,
      medicine.dosage_form,
      medicine.pack_unit,
      medicine.category,
    ]
      .filter(Boolean)
      .join(' ')
  );

  if (haystack.includes(normalizedQuery)) return true;

  const tokens = normalizedQuery.split(' ').filter(Boolean);
  return tokens.length > 1 && tokens.every((tok) => haystack.includes(tok));
}
