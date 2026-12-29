/**
 * AI medicine-pack scanner routes (inside Medicines > "Scan medicine").
 *
 * Security & privacy invariants:
 * - Every endpoint requires a verified session (requireAuthenticatedActor) and
 *   medicines:write capability scoped strictly to the pharmacy_id in the URL.
 * - Images are validated by real magic bytes and stripped of EXIF/GPS/XMP/IPTC
 *   metadata in server memory before being sent to Gemini with store: false.
 * - Raw image bytes are NEVER stored in any Supabase Storage bucket, database
 *   table, or activity log.
 * - Gemini API key stays strictly server-side inside server/geminiScanner.ts.
 * - Saving requires explicit user confirmation of all low-confidence fields and
 *   a manually entered whole-number quantity (>= 0).
 * - New scanned medicines default to show_publicly = false (private draft) and
 *   never auto-publish to the public site.
 * - Migration 0009 columns (medicines.barcode_gtin, medicines.salt_composition,
 *   medicine_batches.manufacturing_date) are persisted directly and also logged
 *   in activity_logs.after_data.scan_metadata.
 */

import express, { type Router, type Response } from 'express';
import {
  BARCODE_CHECK_DIGIT_ERROR_MESSAGE,
  MAX_SCAN_PHOTO_BYTES,
  MAX_SCAN_PHOTOS,
  SCANNED_FIELD_KEYS,
  findDuplicateMedicineMatches,
  normalizeBarcodeGtinForDb,
  parseMrpValue,
  sanitizeExtractedText,
  validateBarcodeCheckDigit,
  validateDateOrder,
  validateRequiredFrontBackPhotos,
  validateStrengthFormat,
  type ExistingBatchForMatch,
  type ExistingMedicineForMatch,
  type ScannedFieldKey,
} from '../shared/medicineScanHelpers.js';
import {
  getTodayIstDateString,
  validateBatchInput,
  validateMedicineInput,
} from '../shared/stockHelpers.js';
import { authorizeCapability } from './authz.js';
import { requireAuthenticatedActor, type AuthenticatedRequest } from './authMiddleware.js';
import {
  GeminiScanError,
  SCANNER_MODEL,
  scanMedicinePhotosWithGemini,
  type PreparedScanPhoto,
} from './geminiScanner.js';
import { stripImageMetadata } from './imagePrivacy.js';
import {
  isValidUuid,
  sanitizeSupabaseErrorMessage,
  sanitizeText,
} from './routeHelpers.js';
import {
  checkAndRecordUserScanBurst,
  checkPharmacyDailyScanCap,
  computeFieldChanges,
  consumeScanSessionId,
  issueScanSessionToken,
  verifyScanSessionToken,
  type ScanSessionPayload,
} from './scanSecurity.js';
import { getSupabaseAdminClient } from './supabase.js';

const ADD_BATCH_CONFIRM_KEYS: ReadonlySet<ScannedFieldKey> = new Set<ScannedFieldKey>([
  'batch_number',
  'mrp',
  'manufacturing_date',
  'expiry_date',
]);

const MEDICINE_MATCH_COLUMNS =
  'id, medicine_name, brand_name, generic_name, salt_composition, manufacturer_name, strength, dosage_form, pack_unit, mrp, barcode_gtin, is_archived, show_publicly';

const BATCH_MATCH_COLUMNS =
  'id, medicine_id, batch_number, manufacturing_date, expiry_date, quantity, mrp';

const MEDICINE_SELECT_COLUMNS =
  'id, pharmacy_id, medicine_name, brand_name, generic_name, salt_composition, manufacturer_name, strength, dosage_form, category, pack_unit, mrp, barcode_gtin, low_stock_threshold, draft_availability_status, status_override_reason, show_publicly, is_featured, is_archived, archived_at, created_at, updated_at';

const BATCH_SELECT_COLUMNS =
  'id, pharmacy_id, medicine_id, batch_number, manufacturing_date, expiry_date, quantity, mrp, created_at, updated_at';

// Route-scoped JSON limit strictly for up to 5 base64-encoded 5 MB images (~33.3 MB)
const scanJsonParser = express.json({ limit: '35mb' });

function decodeBase64Image(raw: unknown): Buffer | null {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value) return null;

  // Support optional data URL prefix (e.g., data:image/jpeg;base64,...)
  const commaIdx = value.indexOf(',');
  if (value.startsWith('data:') && commaIdx !== -1) {
    value = value.slice(commaIdx + 1).trim();
  }

  // Reject whitespace/invalid chars before allocating buffer
  const compact = value.replace(/\s+/g, '');
  if (!compact || !/^[A-Za-z0-9+/=]+$/.test(compact)) {
    return null;
  }

  // Rough upper bound guard before decoding (~5 MB raw => ~6.9 MB base64)
  if (compact.length > Math.ceil((MAX_SCAN_PHOTO_BYTES * 4) / 3) + 64) {
    return Buffer.alloc(MAX_SCAN_PHOTO_BYTES + 1);
  }

  return Buffer.from(compact, 'base64');
}

function parseStrictManualQuantity(raw: unknown): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null || raw === undefined || typeof raw === 'boolean') {
    return { ok: false, error: 'Enter the exact stock quantity manually (whole number, 0 or more).' };
  }
  const str = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!str) {
    return { ok: false, error: 'Enter the exact stock quantity manually (whole number, 0 or more).' };
  }
  if (!/^\d+$/.test(str)) {
    return { ok: false, error: 'Quantity must be a whole number of 0 or more (no decimals or negatives).' };
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 0 || num > 1_000_000) {
    return { ok: false, error: 'Quantity must be between 0 and 1,000,000.' };
  }
  return { ok: true, value: num };
}

function cleanLabel(raw: unknown, index: number): string {
  const cleaned = sanitizeText(raw, 40);
  return cleaned || `Photo ${index + 1}`;
}

async function loadPharmacyMatchCatalog(
  pharmacyId: string
): Promise<{
  medicines: ExistingMedicineForMatch[];
  batches: ExistingBatchForMatch[];
  error: string | null;
}> {
  const admin = getSupabaseAdminClient()!;
  const [medRes, batchRes] = await Promise.all([
    admin
      .from('medicines')
      .select(MEDICINE_MATCH_COLUMNS)
      .eq('pharmacy_id', pharmacyId)
      .order('medicine_name', { ascending: true }),
    admin
      .from('medicine_batches')
      .select(BATCH_MATCH_COLUMNS)
      .eq('pharmacy_id', pharmacyId),
  ]);

  if (medRes.error || batchRes.error) {
    return {
      medicines: [],
      batches: [],
      error: sanitizeSupabaseErrorMessage(medRes.error ?? batchRes.error, 'Could not load existing medicines for duplicate check.'),
    };
  }

  return {
    medicines: (medRes.data ?? []) as unknown as ExistingMedicineForMatch[],
    batches: (batchRes.data ?? []) as unknown as ExistingBatchForMatch[],
    error: null,
  };
}

function logScanActivity(payload: {
  pharmacyId: string;
  userId: string;
  action: string;
  entityType: string;
  entityId: string | null;
  afterData: Record<string, unknown>;
}): void {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  void admin
    .from('activity_logs')
    .insert({
      pharmacy_id: payload.pharmacyId,
      user_id: payload.userId,
      action: payload.action,
      entity_type: payload.entityType,
      entity_id: payload.entityId,
      before_data: null,
      after_data: payload.afterData,
    })
    .then(({ error }) => {
      if (error) {
        console.error('[medicineScan] activity_log insert failed:', error.code ?? 'unknown');
      }
    });
}

export function registerMedicineScanRoutes(router: Router): void {
  // ---------------------------------------------------------------------------
  // 1. POST /admin/pharmacies/:pharmacyId/medicines/scan
  //    Validates real image bytes, strips EXIF/GPS/XMP, calls Gemini (store: false),
  //    returns structured extraction + duplicate matches. Never stores images.
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/medicines/scan',
    requireAuthenticatedActor,
    (req: AuthenticatedRequest, res: Response, next) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      if (!isValidUuid(pharmacyId)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }
      const auth = authorizeCapability(req.actor!, 'medicines:write', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({
          error: auth.reason ?? 'You do not have permission to scan medicines for this pharmacy.',
        });
        return;
      }
      next();
    },
    scanJsonParser,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      const actor = req.actor!;

      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const rawPhotos = Array.isArray(body.photos) ? body.photos : [];

      if (rawPhotos.length === 0) {
        res.status(400).json({ error: 'Add both Front and Back pack photos before scanning.' });
        return;
      }
      if (rawPhotos.length > MAX_SCAN_PHOTOS) {
        res.status(400).json({ error: `You can scan up to ${MAX_SCAN_PHOTOS} photos at a time.` });
        return;
      }

      // Require both Front and Back photo labels before spending AI quota
      const labelCheck = validateRequiredFrontBackPhotos(
        rawPhotos.map((item) => ({
          label:
            item && typeof item === 'object' && typeof (item as Record<string, unknown>).label === 'string'
              ? ((item as Record<string, unknown>).label as string)
              : '',
        }))
      );
      if (!labelCheck.ok) {
        res.status(400).json({ error: labelCheck.error, missingPhotos: labelCheck.missing });
        return;
      }

      // Server-side per-pharmacy daily cap (100/day IST, persisted in activity_logs)
      // Check persistent cap first so rejected daily-cap requests don't burn burst slots.
      const admin = getSupabaseAdminClient()!;
      const dailyCap = await checkPharmacyDailyScanCap(admin, pharmacyId);
      if (!dailyCap.allowed) {
        const retrySeconds = Math.max(
          60,
          Math.ceil((new Date(dailyCap.resetAtIso).getTime() - Date.now()) / 1000)
        );
        res.setHeader('Retry-After', String(retrySeconds));
        res.status(429).json({
          error:
            dailyCap.error ??
            `Daily AI scan limit reached (${dailyCap.limit} scans/day for this pharmacy). Your photos are kept — try again tomorrow or enter details manually.`,
          code: 'daily_rate_limit',
          rateLimit: {
            dailyLimit: dailyCap.limit,
            dailyUsed: dailyCap.used,
            dailyRemaining: 0,
            resetAtIso: dailyCap.resetAtIso,
          },
        });
        return;
      }

      // Server-side per-user burst rate limit (10 scans/min sliding window)
      const burst = checkAndRecordUserScanBurst(actor.userId);
      if (!burst.allowed) {
        res.setHeader('Retry-After', String(burst.retryAfterSeconds));
        res.status(429).json({
          error: `Too many scans in a short time (limit ${burst.limit}/minute). Your photos are kept — wait ${burst.retryAfterSeconds}s and try again, or enter details manually.`,
          code: 'burst_rate_limit',
          rateLimit: {
            burstLimit: burst.limit,
            burstRemaining: 0,
            retryAfterSeconds: burst.retryAfterSeconds,
          },
        });
        return;
      }

      const preparedPhotos: PreparedScanPhoto[] = [];
      let totalSegmentsRemoved = 0;

      for (let i = 0; i < rawPhotos.length; i += 1) {
        const item = rawPhotos[i];
        if (!item || typeof item !== 'object') {
          res.status(400).json({ error: `Photo ${i + 1} is invalid.` });
          return;
        }
        const rec = item as Record<string, unknown>;
        const decoded = decodeBase64Image(rec.dataBase64);
        if (!decoded || decoded.length === 0) {
          res.status(400).json({ error: `Photo ${i + 1} could not be read. Please re-upload it.` });
          return;
        }
        if (decoded.length > MAX_SCAN_PHOTO_BYTES) {
          res.status(400).json({ error: `Photo ${i + 1} is larger than 5 MB. Please upload a smaller image.` });
          return;
        }

        try {
          const stripped = stripImageMetadata(decoded);
          totalSegmentsRemoved += stripped.removedSegments;
          preparedPhotos.push({
            buffer: stripped.buffer,
            mimeType: stripped.mime,
            label: cleanLabel(rec.label, i),
          });
        } catch (err) {
          res.status(400).json({
            error:
              err instanceof Error
                ? `Photo ${i + 1}: ${err.message}`
                : `Photo ${i + 1} must be a valid JPEG, PNG, or WebP image.`,
          });
          return;
        }
      }

      const todayIst = getTodayIstDateString();
      const totalPhotoBytes = preparedPhotos.reduce((sum, p) => sum + p.buffer.length, 0);

      try {
        const scanResult = await scanMedicinePhotosWithGemini(preparedPhotos, todayIst);
        const { extraction } = scanResult;

        const catalog = await loadPharmacyMatchCatalog(pharmacyId);
        const duplicates = catalog.error
          ? []
          : findDuplicateMedicineMatches(
              {
                medicine_name: extraction.fields.medicine_name.value,
                brand_name: extraction.fields.brand_name.value,
                generic_name: extraction.fields.generic_name.value,
                manufacturer_name: extraction.fields.manufacturer_name.value,
                strength: extraction.fields.strength.value,
                dosage_form: extraction.fields.dosage_form.value,
                pack_size: extraction.fields.pack_size.value,
                barcode: extraction.fields.barcode.value,
                batch_number: extraction.fields.batch_number.value,
              },
              catalog.medicines,
              catalog.batches
            );

        // Bind server-extracted values, low-confidence keys, and conflict keys to actor + pharmacy
        const { token: scanSessionToken, payload: scanSession } = issueScanSessionToken({
          userId: actor.userId,
          pharmacyId,
          extraction,
        });

        console.info('[medicineScan] completed', {
          model: scanResult.model,
          elapsedMs: scanResult.elapsedMs,
          attempts: scanResult.attempts,
          photos: preparedPhotos.length,
          totalPhotoBytes,
          metadataSegmentsRemoved: totalSegmentsRemoved,
          hasVisibleText: extraction.hasVisibleText,
          hasConflicts: extraction.hasConflicts,
        });

        logScanActivity({
          pharmacyId,
          userId: actor.userId,
          action: 'medicine_scan_attempted',
          entityType: 'medicine_scan',
          entityId: null,
          afterData: {
            status: 'completed',
            scan_id: scanSession.scanId,
            model: scanResult.model,
            elapsed_ms: scanResult.elapsedMs,
            attempts: scanResult.attempts,
            total_photo_bytes: totalPhotoBytes,
            photos_processed: preparedPhotos.length,
            metadata_segments_removed: totalSegmentsRemoved,
            has_visible_text: extraction.hasVisibleText,
            has_conflicts: extraction.hasConflicts,
            conflict_fields: scanSession.conflictFields,
            low_confidence_fields: scanSession.lowConfidenceFields,
            derived_date_fields: scanSession.derivedDateFields ?? [],
            duplicate_candidates: duplicates.length,
          },
        });

        res.json({
          model: scanResult.model,
          elapsedMs: scanResult.elapsedMs,
          attempts: scanResult.attempts,
          retriedOnTimeout: scanResult.attempts > 1,
          scanId: scanSession.scanId,
          scanSessionToken,
          extraction,
          duplicates,
          duplicateCheckError: catalog.error,
          photosProcessed: preparedPhotos.length,
          metadataSegmentsRemoved: totalSegmentsRemoved,
          todayIst,
          rateLimit: {
            dailyLimit: dailyCap.limit,
            dailyUsed: dailyCap.used + 1,
            dailyRemaining: Math.max(0, dailyCap.limit - (dailyCap.used + 1)),
            burstLimit: burst.limit,
            burstRemaining: burst.remaining,
          },
        });
      } catch (err) {
        if (err instanceof GeminiScanError) {
          console.warn('[medicineScan] failed', {
            model: SCANNER_MODEL,
            code: err.code,
            elapsedMs: err.elapsedMs,
            attempts: err.attempts,
            photos: preparedPhotos.length,
            totalPhotoBytes,
          });

          logScanActivity({
            pharmacyId,
            userId: actor.userId,
            action: 'medicine_scan_attempted',
            entityType: 'medicine_scan',
            entityId: null,
            afterData: {
              status: 'failed',
              code: err.code,
              model: SCANNER_MODEL,
              elapsed_ms: err.elapsedMs ?? null,
              attempts: err.attempts ?? null,
              total_photo_bytes: totalPhotoBytes,
              photos_processed: preparedPhotos.length,
              metadata_segments_removed: totalSegmentsRemoved,
            },
          });

          res.status(err.status).json({
            error: err.message,
            code: err.code,
            elapsedMs: err.elapsedMs ?? null,
            attempts: err.attempts ?? null,
          });
          return;
        }

        console.error('[medicineScan] unexpected scan failure:', err instanceof Error ? err.message : 'unknown');
        res.status(502).json({
          error: 'Could not read the photos right now. Your photos are kept — please try again or enter the details manually.',
          code: 'upstream_error',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 2. POST /admin/pharmacies/:pharmacyId/medicines/scan/check-duplicates
  //    Re-checks live medicines and batches when user edits name/brand/strength/batch.
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/medicines/scan/check-duplicates',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      if (!isValidUuid(pharmacyId)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'medicines:write', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const catalog = await loadPharmacyMatchCatalog(pharmacyId);
      if (catalog.error) {
        res.status(500).json({ error: catalog.error });
        return;
      }

      const duplicates = findDuplicateMedicineMatches(
        {
          medicine_name: sanitizeText(body.medicine_name, 200),
          brand_name: sanitizeText(body.brand_name, 160),
          generic_name: sanitizeText(body.generic_name, 200),
          manufacturer_name: sanitizeText(body.manufacturer_name, 200),
          strength: sanitizeText(body.strength, 100),
          dosage_form: sanitizeText(body.dosage_form, 100),
          pack_size: sanitizeText(body.pack_size, 80),
          barcode: sanitizeText(body.barcode, 64),
          batch_number: sanitizeText(body.batch_number, 100),
        },
        catalog.medicines,
        catalog.batches
      );

      res.json({ duplicates });
    }
  );

  // ---------------------------------------------------------------------------
  // 3. POST /admin/pharmacies/:pharmacyId/medicines/scan/save
  //    Saves either:
  //      - mode = 'new_medicine_and_batch' (rolls back medicine insert if batch insert fails)
  //      - mode = 'add_batch' (adds a new private batch to an existing medicine in same pharmacy)
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/medicines/scan/save',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      if (!isValidUuid(pharmacyId)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }

      const actor = req.actor!;
      const auth = authorizeCapability(actor, 'medicines:write', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'You do not have permission to save medicines for this pharmacy.' });
        return;
      }

      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const mode = body.mode === 'add_batch' ? 'add_batch' : body.mode === 'new_medicine_and_batch' ? 'new_medicine_and_batch' : null;
      if (!mode) {
        res.status(400).json({ error: 'Select whether to create a new medicine or add a batch to an existing one.' });
        return;
      }

      const source = body.source === 'manual_after_scan' ? 'manual_after_scan' : 'scan';
      const validKeySet = new Set<string>(SCANNED_FIELD_KEYS);
      const confirmedFields = Array.isArray(body.confirmedFields)
        ? Array.from(
            new Set(
              body.confirmedFields.filter(
                (k): k is ScannedFieldKey => typeof k === 'string' && validKeySet.has(k)
              )
            )
          )
        : [];
      const confirmedConflictFields = Array.isArray(body.confirmedConflictFields)
        ? Array.from(
            new Set(
              body.confirmedConflictFields.filter(
                (k): k is ScannedFieldKey => typeof k === 'string' && validKeySet.has(k)
              )
            )
          )
        : [];
      const confirmedDerivedDateFields = Array.isArray(body.confirmedDerivedDateFields)
        ? Array.from(
            new Set(
              body.confirmedDerivedDateFields.filter(
                (k): k is ScannedFieldKey => typeof k === 'string' && validKeySet.has(k)
              )
            )
          )
        : [];

      // For AI scans, verify server-signed scanSessionToken (NEVER trust client low-confidence counts!)
      let verifiedToken: ScanSessionPayload | null = null;
      if (source === 'scan') {
        const tokenResult = verifyScanSessionToken({
          token: body.scanSessionToken,
          userId: actor.userId,
          pharmacyId,
        });
        if (!tokenResult.ok) {
          res.status(tokenResult.status).json({ error: tokenResult.error, code: tokenResult.code });
          return;
        }
        verifiedToken = tokenResult.payload;

        const requiredLow = verifiedToken.lowConfidenceFields.filter((k) =>
          mode === 'add_batch' ? ADD_BATCH_CONFIRM_KEYS.has(k) : true
        );
        const confirmedLowSet = new Set(confirmedFields);
        const missingLow = requiredLow.filter((k) => !confirmedLowSet.has(k));
        if (missingLow.length > 0) {
          res.status(400).json({
            error: 'Please review and confirm every highlighted low-confidence field before saving.',
            missingConfirmedFields: missingLow,
          });
          return;
        }

        const requiredConflicts = verifiedToken.conflictFields.filter((k) =>
          mode === 'add_batch' ? ADD_BATCH_CONFIRM_KEYS.has(k) : true
        );
        const confirmedConflictSet = new Set(confirmedConflictFields);
        const missingConflicts = requiredConflicts.filter((k) => !confirmedConflictSet.has(k));
        if (missingConflicts.length > 0) {
          res.status(400).json({
            error: 'Please resolve and confirm every conflicting field across the pack photos before saving.',
            missingConflictFields: missingConflicts,
          });
          return;
        }

        const requiredDerived = (verifiedToken.derivedDateFields ?? []).filter((k) =>
          mode === 'add_batch' ? ADD_BATCH_CONFIRM_KEYS.has(k) : true
        );
        const confirmedDerivedSet = new Set<ScannedFieldKey>([
          ...confirmedDerivedDateFields,
          ...confirmedFields,
        ]);
        const missingDerived = requiredDerived.filter((k) => !confirmedDerivedSet.has(k));
        if (missingDerived.length > 0) {
          res.status(400).json({
            error: 'Please review and confirm every month/year-derived date before saving.',
            missingDerivedDateFields: missingDerived,
          });
          return;
        }
      }

      // Strict manual quantity validation (never defaulted or estimated)
      const qtyCheck = parseStrictManualQuantity(body.quantity);
      if (!qtyCheck.ok) {
        res.status(400).json({ error: qtyCheck.error });
        return;
      }

      // Parse & validate MRP format if provided
      const rawMrpStr = typeof body.mrp === 'number' ? String(body.mrp) : typeof body.mrp === 'string' ? body.mrp : '';
      const parsedMrp = parseMrpValue(rawMrpStr);
      if (!parsedMrp.ok) {
        res.status(400).json({ error: parsedMrp.error ?? 'Enter a valid MRP amount.' });
        return;
      }

      // Migration 0009 columns: salt_composition, manufacturing_date, barcode_gtin
      const saltComposition = sanitizeExtractedText(body.salt_composition, 240);
      const manufacturingDate = sanitizeExtractedText(body.manufacturing_date, 20);
      const expiryDate = sanitizeExtractedText(body.expiry_date, 20);
      const batchNumber = sanitizeExtractedText(body.batch_number, 100);
      const barcode = sanitizeExtractedText(body.barcode, 64);
      const createNewReason = sanitizeText(body.createNewReason, 300) ?? '';
      const todayIst = getTodayIstDateString();

      // Validate barcode_gtin against DB CHECK constraint (^[0-9]{8,14}$) when creating new medicine
      const barcodeGtinCheck =
        mode === 'new_medicine_and_batch'
          ? normalizeBarcodeGtinForDb(barcode)
          : { ok: true as const, value: null };
      if (!barcodeGtinCheck.ok) {
        res.status(400).json({ error: barcodeGtinCheck.error });
        return;
      }
      const barcodeGtinForDb = barcodeGtinCheck.value;

      const dateOrder = validateDateOrder(manufacturingDate || null, expiryDate || null, todayIst);
      if (dateOrder.errors.length > 0) {
        res.status(400).json({ error: dateOrder.errors[0] });
        return;
      }

      // Validate batch fields using existing shared stock validator
      const batchValidation = validateBatchInput(
        {
          batch_number: batchNumber,
          expiry_date: expiryDate,
          quantity: qtyCheck.value,
          mrp: parsedMrp.value,
        },
        { isCreate: true }
      );
      if (!batchValidation.ok) {
        res.status(400).json({ error: batchValidation.error || 'Please check the batch details.' });
        return;
      }

      const barcodeCheck = barcode ? validateBarcodeCheckDigit(barcode) : null;
      const barcodeMismatchAcknowledged =
        body.barcodeMismatchAcknowledged === true || confirmedFields.includes('barcode');
      if (mode === 'new_medicine_and_batch' && barcodeCheck && !barcodeCheck.valid && !barcodeMismatchAcknowledged) {
        res.status(400).json({
          error: BARCODE_CHECK_DIGIT_ERROR_MESSAGE,
          code: 'barcode_check_digit_unconfirmed',
        });
        return;
      }
      const strengthStr = sanitizeExtractedText(body.strength, 100);
      const strengthCheck = strengthStr ? validateStrengthFormat(strengthStr) : null;
      const confirmedAtServer = new Date().toISOString();

      const savedCanonical: Record<ScannedFieldKey, string> = {
        medicine_name: sanitizeText(body.medicine_name, 200) ?? '',
        brand_name: sanitizeText(body.brand_name, 160) ?? '',
        generic_name: sanitizeText(body.generic_name, 200) ?? '',
        salt_composition: saltComposition,
        manufacturer_name: sanitizeText(body.manufacturer_name, 200) ?? '',
        strength: strengthStr,
        dosage_form: sanitizeText(body.dosage_form, 100) ?? '',
        pack_size: sanitizeText(body.pack_size ?? body.pack_unit, 80) ?? '',
        mrp: parsedMrp.value !== null ? String(parsedMrp.value) : '',
        batch_number: batchValidation.data.batch_number ?? '',
        manufacturing_date: manufacturingDate,
        expiry_date: batchValidation.data.expiry_date ?? '',
        barcode: barcodeCheck ? barcodeCheck.digits : barcode,
      };

      const editedFields = verifiedToken
        ? computeFieldChanges(verifiedToken.originalValues, savedCanonical)
        : [];

      const scanMetadata: Record<string, unknown> = {
        source,
        scan_id: verifiedToken?.scanId ?? null,
        model: source === 'scan' ? SCANNER_MODEL : null,
        salt_composition: saltComposition || null,
        manufacturing_date: manufacturingDate || null,
        barcode: barcodeCheck ? barcodeCheck.digits : barcode || null,
        barcode_valid: barcodeCheck ? barcodeCheck.valid : null,
        barcode_format: barcodeCheck ? barcodeCheck.format : null,
        barcode_mismatch_acknowledged:
          barcodeCheck && !barcodeCheck.valid ? barcodeMismatchAcknowledged : false,
        strength_validation: strengthCheck
          ? { valid: strengthCheck.valid, status: strengthCheck.status, message: strengthCheck.message }
          : null,
        original_extracted_values: verifiedToken?.originalValues ?? null,
        original_printed_dates: verifiedToken?.originalPrintedDates ?? null,
        derived_date_fields: verifiedToken?.derivedDateFields ?? [],
        saved_values: savedCanonical,
        edited_fields: editedFields,
        confirmed_low_confidence_fields: confirmedFields,
        confirmed_conflict_fields: confirmedConflictFields,
        confirmed_derived_date_fields: confirmedDerivedDateFields,
        confirming_user_id: actor.userId,
        confirmed_at_server: confirmedAtServer,
        create_new_reason: createNewReason || null,
      };

      const admin = getSupabaseAdminClient()!;

      if (mode === 'add_batch') {
        const medicineId = typeof body.medicineId === 'string' ? body.medicineId : '';
        if (!isValidUuid(medicineId)) {
          res.status(400).json({ error: 'Select a valid existing medicine to add this batch to.' });
          return;
        }

        const { data: existingMed, error: medErr } = await admin
          .from('medicines')
          .select('id, pharmacy_id, medicine_name, is_archived')
          .eq('id', medicineId)
          .eq('pharmacy_id', pharmacyId)
          .maybeSingle();

        if (medErr) {
          res.status(500).json({ error: sanitizeSupabaseErrorMessage(medErr, 'Could not verify existing medicine.') });
          return;
        }
        if (!existingMed) {
          res.status(404).json({ error: 'Selected medicine was not found in this pharmacy.' });
          return;
        }

        const { data: insertedBatch, error: batchErr } = await admin
          .from('medicine_batches')
          .insert({
            pharmacy_id: pharmacyId,
            medicine_id: existingMed.id,
            batch_number: batchValidation.data.batch_number,
            manufacturing_date: manufacturingDate || null,
            expiry_date: batchValidation.data.expiry_date,
            quantity: batchValidation.data.quantity,
            mrp: batchValidation.data.mrp,
          })
          .select(BATCH_SELECT_COLUMNS)
          .single();

        if (batchErr) {
          if (batchErr.code === '23505') {
            res.status(409).json({
              error: `Batch "${batchValidation.data.batch_number}" already exists for "${existingMed.medicine_name}". Open Batches to edit its quantity or expiry instead.`,
            });
            return;
          }
          if (batchErr.code === '23514' || batchErr.code === '22007') {
            res.status(400).json({ error: 'Check the batch dates and numeric values and try again.' });
            return;
          }
          res.status(500).json({ error: sanitizeSupabaseErrorMessage(batchErr, 'Could not save the new batch.') });
          return;
        }

        await admin.from('activity_logs').insert({
          pharmacy_id: pharmacyId,
          user_id: actor.userId,
          action: 'medicine_scan_batch_added',
          entity_type: 'medicine_batch',
          entity_id: insertedBatch.id,
          before_data: null,
          after_data: {
            medicine_id: existingMed.id,
            medicine_name: existingMed.medicine_name,
            batch_number: insertedBatch.batch_number,
            manufacturing_date: insertedBatch.manufacturing_date ?? null,
            expiry_date: insertedBatch.expiry_date,
            quantity: insertedBatch.quantity,
            mrp: insertedBatch.mrp,
            scan_metadata: scanMetadata,
          },
        });

        if (verifiedToken) {
          consumeScanSessionId(verifiedToken.scanId, verifiedToken.exp);
        }

        res.status(201).json({
          mode: 'add_batch',
          medicineId: existingMed.id,
          medicineName: existingMed.medicine_name,
          batch: insertedBatch,
          dateWarnings: dateOrder.warnings,
          strengthWarning: strengthCheck && !strengthCheck.valid ? strengthCheck.message : null,
          scanMetadata,
        });
        return;
      }

      // Mode: new_medicine_and_batch
      // Default to private draft (show_publicly = false) unless user explicitly opts in
      const includeInNextPublish = body.show_publicly === true;

      const medValidation = validateMedicineInput(
        {
          medicine_name: body.medicine_name,
          brand_name: body.brand_name,
          generic_name: body.generic_name,
          manufacturer_name: body.manufacturer_name,
          strength: body.strength,
          dosage_form: body.dosage_form,
          category: body.category ?? null,
          pack_unit: body.pack_size ?? body.pack_unit ?? null,
          mrp: parsedMrp.value,
          low_stock_threshold: body.low_stock_threshold ?? 5,
          draft_availability_status: qtyCheck.value > 0 ? 'available' : 'currently_unavailable',
          show_publicly: includeInNextPublish,
          is_featured: false,
        },
        { isCreate: true }
      );

      if (!medValidation.ok) {
        res.status(400).json({ error: medValidation.error || 'Please check the medicine details.' });
        return;
      }

      // Server-side duplicate check: require a written reason if creating new despite a strong match
      const dupCatalog = await loadPharmacyMatchCatalog(pharmacyId);
      if (!dupCatalog.error) {
        const strongMatches = findDuplicateMedicineMatches(
          {
            medicine_name: savedCanonical.medicine_name,
            brand_name: savedCanonical.brand_name,
            generic_name: savedCanonical.generic_name,
            manufacturer_name: savedCanonical.manufacturer_name,
            strength: savedCanonical.strength,
            dosage_form: savedCanonical.dosage_form,
            pack_size: savedCanonical.pack_size,
            barcode: savedCanonical.barcode,
            batch_number: savedCanonical.batch_number,
          },
          dupCatalog.medicines,
          dupCatalog.batches
        ).filter((m) => m.isStrongDuplicate);

        if (strongMatches.length > 0 && createNewReason.trim().length < 5) {
          res.status(409).json({
            error: `This looks like an existing medicine ("${strongMatches[0].medicineName}"). Choose "Add batch to this" or provide a brief reason (at least 5 characters) to create a new record.`,
            code: 'duplicate_reason_required',
            strongMatches,
          });
          return;
        }
      }

      const { data: insertedMed, error: medInsertErr } = await admin
        .from('medicines')
        .insert({
          pharmacy_id: pharmacyId,
          ...medValidation.data,
          barcode_gtin: barcodeGtinForDb,
          salt_composition: saltComposition || null,
          is_archived: false,
        })
        .select(MEDICINE_SELECT_COLUMNS)
        .single();

      if (medInsertErr) {
        if (medInsertErr.code === '23514') {
          res.status(400).json({
            error: 'Barcode / GTIN must contain 8 to 14 digits only (or leave it blank if unreadable).',
          });
          return;
        }
        res.status(500).json({ error: sanitizeSupabaseErrorMessage(medInsertErr, 'Could not save the medicine.') });
        return;
      }

      const { data: insertedBatch, error: batchInsertErr } = await admin
        .from('medicine_batches')
        .insert({
          pharmacy_id: pharmacyId,
          medicine_id: insertedMed.id,
          batch_number: batchValidation.data.batch_number,
          manufacturing_date: manufacturingDate || null,
          expiry_date: batchValidation.data.expiry_date,
          quantity: batchValidation.data.quantity,
          mrp: batchValidation.data.mrp,
        })
        .select(BATCH_SELECT_COLUMNS)
        .single();

      if (batchInsertErr) {
        // Compensating rollback so no orphan medicine row is left behind
        await admin.from('medicines').delete().eq('id', insertedMed.id).eq('pharmacy_id', pharmacyId);
        if (batchInsertErr.code === '23505') {
          res.status(409).json({ error: `Batch "${batchValidation.data.batch_number}" already exists.` });
          return;
        }
        if (batchInsertErr.code === '23514' || batchInsertErr.code === '22007') {
          res.status(400).json({ error: 'Check the batch dates and numeric values and try again.' });
          return;
        }
        res.status(500).json({ error: sanitizeSupabaseErrorMessage(batchInsertErr, 'Could not save the medicine batch.') });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action: 'medicine_scanned_saved',
        entity_type: 'medicine',
        entity_id: insertedMed.id,
        before_data: null,
        after_data: {
          medicine_name: insertedMed.medicine_name,
          barcode_gtin: insertedMed.barcode_gtin ?? null,
          salt_composition: insertedMed.salt_composition ?? null,
          show_publicly: insertedMed.show_publicly,
          batch_id: insertedBatch.id,
          batch_number: insertedBatch.batch_number,
          manufacturing_date: insertedBatch.manufacturing_date ?? null,
          expiry_date: insertedBatch.expiry_date,
          quantity: insertedBatch.quantity,
          mrp: insertedBatch.mrp,
          scan_metadata: scanMetadata,
        },
      });

      if (verifiedToken) {
        consumeScanSessionId(verifiedToken.scanId, verifiedToken.exp);
      }

      res.status(201).json({
        mode: 'new_medicine_and_batch',
        medicine: insertedMed,
        batch: insertedBatch,
        dateWarnings: dateOrder.warnings,
        strengthWarning: strengthCheck && !strengthCheck.valid ? strengthCheck.message : null,
        scanMetadata,
      });
    }
  );
}
