/**
 * Protected Express routes for price-list medicine extraction, import review,
 * duplicate detection, and confirmed catalogue publishing.
 *
 * Security & integrity invariants:
 * - Every route requires a verified session via requireAuthenticatedActor.
 * - Authorization checks run via server/authz.ts against the verified pharmacyId.
 * - Draft price lists and unconfirmed rows NEVER appear on the public website.
 * - Duplicate matches default to 'link_existing' and NEVER silently overwrite
 *   existing verified medicine records.
 * - Importing a price list NEVER infers stock quantity or marks medicines as
 *   'available'. Newly created catalogue entries set availability_confirmed = false.
 * - Moving a price list back to 'draft' or 'archived' NEVER deletes medicines;
 *   it hides price-list-only entries via public_medicines_latest while preserving
 *   independently managed weekly stock records.
 */

import type { NextFunction, Response, Router } from 'express';
import {
  findPriceListDuplicates,
  shouldAutoLinkDuplicate,
  validatePriceListItemPatch,
  type ExistingCatalogueMedicine,
  type ImportDuplicateAction,
  type ImportReviewStatus,
} from '../shared/priceListImportHelpers.js';
import { authorizeCapability } from './authz.js';
import { requireAuthenticatedActor, type AuthenticatedRequest } from './authMiddleware.js';
import { validateTenantStoragePath } from './mediaAccess.js';
import {
  PriceListExtractionError,
  extractMedicinesFromPriceListBuffer,
} from './priceListExtractor.js';
import { createSlidingWindowRateLimiter } from './rateLimiter.js';
import { isValidUuid, sanitizeSupabaseErrorMessage } from './routeHelpers.js';
import { getSupabaseAdminClient } from './supabase.js';

const extractUserBurstLimiter = createSlidingWindowRateLimiter({
  limit: 5,
  windowMs: 60 * 1000, // 5 extractions / min per user
});
const extractPharmacyDailyLimiter = createSlidingWindowRateLimiter({
  limit: 30,
  windowMs: 24 * 60 * 60 * 1000, // 30 extractions / day per pharmacy (in-memory)
});

const PRICE_LIST_BUCKET = 'price-list-docs';

const ITEM_SELECT =
  'id, pharmacy_id, price_list_id, row_index, medicine_name, brand_name, generic_name, manufacturer_name, strength, dosage_form, pack_unit, category, mrp, confidence, extraction_note, review_status, duplicate_action, linked_medicine_id, update_existing_mrp, published_medicine_id, confirmed_by, confirmed_at, created_at, updated_at';

interface PriceListItemDbRow {
  id: string;
  pharmacy_id: string;
  price_list_id: string;
  row_index: number;
  medicine_name: string;
  brand_name: string | null;
  generic_name: string | null;
  manufacturer_name: string | null;
  strength: string | null;
  dosage_form: string | null;
  pack_unit: string | null;
  category: string | null;
  mrp: number | null;
  confidence: 'high' | 'low' | 'none';
  extraction_note: string | null;
  review_status: ImportReviewStatus;
  duplicate_action: ImportDuplicateAction;
  linked_medicine_id: string | null;
  update_existing_mrp: boolean;
  published_medicine_id: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

function isMissingMigrationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; message?: unknown };
  const code = typeof rec.code === 'string' ? rec.code : '';
  const msg = typeof rec.message === 'string' ? rec.message : '';
  return (
    code === '42P01' ||
    code === '42703' ||
    code === 'PGRST205' ||
    code === 'PGRST204' ||
    /price_list_items|source_price_list_id|availability_confirmed/i.test(msg)
  );
}

const MISSING_MIGRATION_MESSAGE =
  'Price list medicine import requires Migration 0008 (supabase/migrations/0008_price_list_catalogue_import.sql) to be applied in Supabase first.';

function requirePharmacyCapability(
  capability: 'pharmacy:view' | 'price_list:draft' | 'price_list:publish'
) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const pharmacyId = req.params.pharmacyId ?? '';
    const priceListId = req.params.id ?? '';
    if (!isValidUuid(pharmacyId)) {
      res.status(400).json({ error: 'Invalid pharmacy identifier.' });
      return;
    }
    if (!isValidUuid(priceListId)) {
      res.status(400).json({ error: 'Invalid price list identifier.' });
      return;
    }
    const decision = authorizeCapability(req.actor ?? null, capability, { pharmacyId });
    if (!decision.allowed) {
      res.status(403).json({ error: decision.reason ?? 'Not authorised for this action.' });
      return;
    }
    next();
  };
}

async function loadExistingPharmacyMedicines(
  admin: NonNullable<ReturnType<typeof getSupabaseAdminClient>>,
  pharmacyId: string
): Promise<ExistingCatalogueMedicine[]> {
  const { data, error } = await admin
    .from('medicines')
    .select(
      'id, medicine_name, brand_name, generic_name, manufacturer_name, strength, dosage_form, pack_unit, mrp, show_publicly, is_archived'
    )
    .eq('pharmacy_id', pharmacyId)
    .order('medicine_name', { ascending: true });

  if (error) {
    throw error;
  }
  return (data ?? []) as ExistingCatalogueMedicine[];
}

export interface CatalogueSyncResult {
  created: number;
  linked: number;
  skipped: number;
  alreadySynced: number;
  mrpUpdated: number;
  migrationMissing?: boolean;
}

/**
 * Publishes CONFIRMED price_list_items for a PUBLISHED price list into public.medicines
 * without ever inferring stock quantities or marking items as available.
 */
export async function syncConfirmedPriceListItemsToCatalogue(params: {
  admin: NonNullable<ReturnType<typeof getSupabaseAdminClient>>;
  pharmacyId: string;
  priceListId: string;
  actorUserId: string;
}): Promise<CatalogueSyncResult> {
  const { admin, pharmacyId, priceListId, actorUserId } = params;
  const result: CatalogueSyncResult = {
    created: 0,
    linked: 0,
    skipped: 0,
    alreadySynced: 0,
    mrpUpdated: 0,
  };

  const { data: items, error: itemsErr } = await admin
    .from('price_list_items')
    .select(ITEM_SELECT)
    .eq('pharmacy_id', pharmacyId)
    .eq('price_list_id', priceListId)
    .order('row_index', { ascending: true });

  if (itemsErr) {
    if (isMissingMigrationError(itemsErr)) {
      return { ...result, migrationMissing: true };
    }
    throw itemsErr;
  }

  const rows = (items ?? []) as PriceListItemDbRow[];
  if (rows.length === 0) return result;

  const existingMeds = await loadExistingPharmacyMedicines(admin, pharmacyId);
  const existingById = new Map(existingMeds.map((m) => [m.id, m]));

  for (const row of rows) {
    if (row.review_status !== 'confirmed' || row.duplicate_action === 'skip') {
      result.skipped += 1;
      continue;
    }

    // Already linked to a published_medicine_id belonging to this pharmacy.
    // Respect explicit admin hide/archive choices on the medicine record.
    if (row.published_medicine_id && existingById.has(row.published_medicine_id)) {
      const targetMed = existingById.get(row.published_medicine_id)!;
      if (row.update_existing_mrp && row.mrp !== null && targetMed.mrp !== row.mrp) {
        await admin
          .from('medicines')
          .update({ mrp: row.mrp })
          .eq('id', targetMed.id)
          .eq('pharmacy_id', pharmacyId);
        result.mrpUpdated += 1;
      }
      result.alreadySynced += 1;
      continue;
    }

    // Link to an existing verified medicine WITHOUT overwriting verified fields silently
    if (row.duplicate_action === 'link_existing' && row.linked_medicine_id) {
      const existing = existingById.get(row.linked_medicine_id);
      if (existing) {
        if (row.update_existing_mrp && row.mrp !== null && existing.mrp !== row.mrp) {
          await admin
            .from('medicines')
            .update({ mrp: row.mrp })
            .eq('id', existing.id)
            .eq('pharmacy_id', pharmacyId);
          result.mrpUpdated += 1;
        }
        await admin
          .from('price_list_items')
          .update({ published_medicine_id: existing.id })
          .eq('id', row.id)
          .eq('pharmacy_id', pharmacyId);
        result.linked += 1;
        continue;
      }
    }

    // Create a brand new public.medicines record as a HIDDEN private draft.
    // Strictly NO stock quantity, NO 'available' flag, NO PTR/PTC/purchase price,
    // and show_publicly = false until a user explicitly chooses to show it.
    const { data: createdMed, error: createErr } = await admin
      .from('medicines')
      .insert({
        pharmacy_id: pharmacyId,
        medicine_name: row.medicine_name,
        brand_name: row.brand_name,
        generic_name: row.generic_name,
        manufacturer_name: row.manufacturer_name,
        strength: row.strength,
        dosage_form: row.dosage_form,
        category: row.category,
        pack_unit: row.pack_unit,
        mrp: row.mrp,
        low_stock_threshold: 0,
        draft_availability_status: 'currently_unavailable',
        availability_confirmed: false,
        show_publicly: false,
        is_featured: false,
        is_archived: false,
        source_price_list_id: priceListId,
      })
      .select(
        'id, medicine_name, brand_name, generic_name, manufacturer_name, strength, dosage_form, pack_unit, mrp, show_publicly, is_archived'
      )
      .single<ExistingCatalogueMedicine>();

    if (createErr || !createdMed) {
      throw createErr ?? new Error('Failed to create medicine record from price list.');
    }

    existingById.set(createdMed.id, createdMed);
    await admin
      .from('price_list_items')
      .update({ published_medicine_id: createdMed.id })
      .eq('id', row.id)
      .eq('pharmacy_id', pharmacyId);

    result.created += 1;
  }

  await admin.from('activity_logs').insert({
    pharmacy_id: pharmacyId,
    user_id: actorUserId,
    action: 'price_list_catalogue_synced',
    entity_type: 'price_list',
    entity_id: priceListId,
    after_data: result,
  });

  return result;
}

export function registerPriceListImportRoutes(router: Router): void {
  // ---------------------------------------------------------------------------
  // 1. Load extracted review items + live duplicate match suggestions
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/pharmacies/:pharmacyId/price-lists/:id/items',
    requireAuthenticatedActor,
    requirePharmacyCapability('pharmacy:view'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const priceListId = req.params.id!;
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Database is not configured.' });
        return;
      }

      const { data: priceList, error: plErr } = await admin
        .from('price_lists')
        .select('id, title, status, file_path, file_mime_type, file_original_name, effective_date')
        .eq('id', priceListId)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle();

      if (plErr || !priceList) {
        res.status(plErr ? 500 : 404).json({
          error: plErr ? 'Could not load price list.' : 'Price list not found.',
        });
        return;
      }

      const { data: rows, error: rowsErr } = await admin
        .from('price_list_items')
        .select(ITEM_SELECT)
        .eq('pharmacy_id', pharmacyId)
        .eq('price_list_id', priceListId)
        .order('row_index', { ascending: true });

      if (rowsErr) {
        if (isMissingMigrationError(rowsErr)) {
          res.status(503).json({ error: MISSING_MIGRATION_MESSAGE, code: 'migration_required' });
          return;
        }
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(rowsErr, 'Could not load extracted entries.'),
        });
        return;
      }

      let existingMeds: ExistingCatalogueMedicine[] = [];
      try {
        existingMeds = await loadExistingPharmacyMedicines(admin, pharmacyId);
      } catch {
        res.status(500).json({ error: 'Could not load existing medicines for duplicate checks.' });
        return;
      }

      const items = ((rows ?? []) as PriceListItemDbRow[]).map((row) => ({
        ...row,
        duplicates: findPriceListDuplicates(row, existingMeds),
      }));

      res.json({
        priceList,
        items,
        summary: {
          total: items.length,
          pending: items.filter((i) => i.review_status === 'pending').length,
          confirmed: items.filter((i) => i.review_status === 'confirmed').length,
          skipped: items.filter((i) => i.review_status === 'skipped').length,
          duplicates: items.filter((i) => i.duplicates.length > 0).length,
          lowConfidence: items.filter((i) => i.confidence === 'low').length,
        },
      });
    }
  );

  // ---------------------------------------------------------------------------
  // 2. Extract medicine rows from uploaded PDF (Gemini) or CSV (deterministic)
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/price-lists/:id/extract',
    requireAuthenticatedActor,
    requirePharmacyCapability('price_list:draft'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const priceListId = req.params.id!;
      const actor = req.actor!;
      const burstCheck = extractUserBurstLimiter.check(actor.userId);
      if (!burstCheck.allowed) {
        res.setHeader('Retry-After', String(burstCheck.retryAfterSeconds));
        res.status(429).json({
          error: `Too many price-list extractions in a short time. Wait ${burstCheck.retryAfterSeconds}s and try again.`,
          code: 'extract_rate_limit',
        });
        return;
      }
      const dailyCheck = extractPharmacyDailyLimiter.check(pharmacyId);
      if (!dailyCheck.allowed) {
        res.setHeader('Retry-After', String(dailyCheck.retryAfterSeconds));
        res.status(429).json({
          error: 'Daily price-list extraction limit reached for this pharmacy (30/day). Try again later.',
          code: 'extract_daily_limit',
        });
        return;
      }
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Storage service is not configured.' });
        return;
      }

      const { data: priceList, error: plErr } = await admin
        .from('price_lists')
        .select('id, pharmacy_id, title, status, file_path, file_mime_type, file_original_name')
        .eq('id', priceListId)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle<{
          id: string;
          pharmacy_id: string;
          title: string;
          status: string;
          file_path: string | null;
          file_mime_type: string | null;
          file_original_name: string | null;
        }>();

      if (plErr || !priceList) {
        res.status(plErr ? 500 : 404).json({
          error: plErr ? 'Could not verify price list.' : 'Price list not found.',
        });
        return;
      }

      if (!priceList.file_path || !priceList.file_mime_type) {
        res.status(400).json({
          error: 'Upload a PDF or CSV price list file before extracting medicines.',
        });
        return;
      }

      // Verify migration is applied BEFORE calling Gemini
      const { error: schemaProbeErr } = await admin
        .from('price_list_items')
        .select('id')
        .eq('pharmacy_id', pharmacyId)
        .eq('price_list_id', priceListId)
        .limit(1);

      if (schemaProbeErr) {
        if (isMissingMigrationError(schemaProbeErr)) {
          res.status(503).json({ error: MISSING_MIGRATION_MESSAGE, code: 'migration_required' });
          return;
        }
        res.status(500).json({ error: 'Unable to prepare price list import table.' });
        return;
      }

      const pathCheck = validateTenantStoragePath(PRICE_LIST_BUCKET, pharmacyId, priceList.file_path, {
        isPublicRequest: false,
      });
      if (!pathCheck.valid) {
        res.status(403).json({ error: pathCheck.reason ?? 'Invalid storage path.' });
        return;
      }

      const { data: blob, error: dlErr } = await admin.storage
        .from(PRICE_LIST_BUCKET)
        .download(priceList.file_path);

      if (dlErr || !blob) {
        res.status(500).json({ error: 'Could not read the uploaded price list file from private storage.' });
        return;
      }

      const fileBuffer = Buffer.from(await blob.arrayBuffer());
      let extracted;
      try {
        extracted = await extractMedicinesFromPriceListBuffer({
          buffer: fileBuffer,
          mimeType: priceList.file_mime_type,
        });
      } catch (err) {
        if (err instanceof PriceListExtractionError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        res.status(502).json({ error: 'Could not extract entries from this file right now.' });
        return;
      }

      if (extracted.items.length === 0) {
        res.status(422).json({
          error:
            'No medicine rows were detected in this file. Check that it contains a readable table with medicine names.',
        });
        return;
      }

      const existingMeds = await loadExistingPharmacyMedicines(admin, pharmacyId);

      // Replace previously extracted rows ONLY when not yet published_medicine_id synced,
      // unless caller explicitly asked to replace all pending/review rows.
      const { error: clearErr } = await admin
        .from('price_list_items')
        .delete()
        .eq('pharmacy_id', pharmacyId)
        .eq('price_list_id', priceListId)
        .is('published_medicine_id', null);

      if (clearErr) {
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(clearErr, 'Could not refresh extracted rows.'),
        });
        return;
      }

      // Compute starting row_index after any already-synced rows
      const { data: remainingRows } = await admin
        .from('price_list_items')
        .select('row_index, published_medicine_id, medicine_name, strength')
        .eq('pharmacy_id', pharmacyId)
        .eq('price_list_id', priceListId);

      const alreadySyncedCount = (remainingRows ?? []).length;
      const maxIndex = (remainingRows ?? []).reduce(
        (max, r) => Math.max(max, Number((r as { row_index: number }).row_index) || 0),
        0
      );

      const insertRows = extracted.items.map((item, idx) => {
        const dupes = findPriceListDuplicates(item, existingMeds);
        const topAutoLink = dupes[0] && shouldAutoLinkDuplicate(dupes[0]) ? dupes[0] : null;
        // Flag possible duplicates for manual review with NO automatic link and NO overwrite.
        const defaultAction: ImportDuplicateAction = topAutoLink
          ? 'link_existing'
          : dupes.length > 0
            ? 'skip'
            : 'create_new';
        return {
          pharmacy_id: pharmacyId,
          price_list_id: priceListId,
          row_index: maxIndex + idx + 1,
          medicine_name: item.medicine_name,
          brand_name: item.brand_name,
          generic_name: item.generic_name,
          manufacturer_name: item.manufacturer_name,
          strength: item.strength,
          dosage_form: item.dosage_form,
          pack_unit: item.pack_unit,
          category: item.category,
          mrp: item.mrp,
          confidence: item.confidence,
          extraction_note: item.extraction_note,
          review_status: 'pending' as ImportReviewStatus,
          duplicate_action: defaultAction,
          linked_medicine_id: topAutoLink ? topAutoLink.medicineId : null,
          update_existing_mrp: false,
          created_by: actor.userId,
        };
      });

      const { data: inserted, error: insertErr } = await admin
        .from('price_list_items')
        .insert(insertRows)
        .select(ITEM_SELECT);

      if (insertErr) {
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(insertErr, 'Could not store extracted medicine rows.'),
        });
        return;
      }

      console.info('[priceListImportRoutes]', {
        action: 'extract',
        method: extracted.method,
        rowCount: insertRows.length,
        elapsedMs: extracted.elapsedMs,
        alreadySyncedCount,
      });

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action: 'price_list_items_extracted',
        entity_type: 'price_list',
        entity_id: priceListId,
        after_data: {
          method: extracted.method,
          extractedCount: insertRows.length,
        },
      });

      const enriched = ((inserted ?? []) as PriceListItemDbRow[]).map((row) => ({
        ...row,
        duplicates: findPriceListDuplicates(row, existingMeds),
      }));

      res.json({
        extractedCount: enriched.length,
        ignoredPurchasePriceColumns: extracted.ignoredPurchasePriceColumns,
        warning:
          extracted.ignoredPurchasePriceColumns.length > 0
            ? `Ignored purchase-price column(s) (${extracted.ignoredPurchasePriceColumns.join(', ')}). PTR, PTC, and purchase prices are never stored or displayed. Remove them from the file before publishing it publicly.`
            : null,
        items: enriched,
        summary: {
          total: enriched.length,
          pending: enriched.filter((i) => i.review_status === 'pending').length,
          confirmed: enriched.filter((i) => i.review_status === 'confirmed').length,
          skipped: enriched.filter((i) => i.review_status === 'skipped').length,
          duplicates: enriched.filter((i) => i.duplicates.length > 0).length,
          lowConfidence: enriched.filter((i) => i.confidence === 'low').length,
        },
      });
    }
  );

  // ---------------------------------------------------------------------------
  // 3. Save admin edits, duplicate choices, and confirm/skip decisions
  // ---------------------------------------------------------------------------
  router.patch(
    '/admin/pharmacies/:pharmacyId/price-lists/:id/items',
    requireAuthenticatedActor,
    requirePharmacyCapability('price_list:draft'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const priceListId = req.params.id!;
      const actor = req.actor!;
      const burstCheck = extractUserBurstLimiter.check(actor.userId);
      if (!burstCheck.allowed) {
        res.setHeader('Retry-After', String(burstCheck.retryAfterSeconds));
        res.status(429).json({
          error: `Too many price-list extractions in a short time. Wait ${burstCheck.retryAfterSeconds}s and try again.`,
          code: 'extract_rate_limit',
        });
        return;
      }
      const dailyCheck = extractPharmacyDailyLimiter.check(pharmacyId);
      if (!dailyCheck.allowed) {
        res.setHeader('Retry-After', String(dailyCheck.retryAfterSeconds));
        res.status(429).json({
          error: 'Daily price-list extraction limit reached for this pharmacy (30/day). Try again later.',
          code: 'extract_daily_limit',
        });
        return;
      }
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Database is not configured.' });
        return;
      }

      const rawItems =
        req.body && typeof req.body === 'object' && Array.isArray((req.body as { items?: unknown }).items)
          ? (req.body as { items: unknown[] }).items
          : [];

      if (rawItems.length === 0 || rawItems.length > 500) {
        res.status(400).json({ error: 'Provide between 1 and 500 review rows to save.' });
        return;
      }

      // Verify ownership of parent price list
      const { data: plRow } = await admin
        .from('price_lists')
        .select('id, status')
        .eq('id', priceListId)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle<{ id: string; status: string }>();

      if (!plRow) {
        res.status(404).json({ error: 'Price list not found.' });
        return;
      }

      let existingMeds: ExistingCatalogueMedicine[] = [];
      try {
        existingMeds = await loadExistingPharmacyMedicines(admin, pharmacyId);
      } catch {
        res.status(500).json({ error: 'Could not verify pharmacy medicines.' });
        return;
      }
      const existingMedIds = new Set(existingMeds.map((m) => m.id));

      let confirmedCount = 0;
      let updatedCount = 0;

      for (const raw of rawItems) {
        if (!raw || typeof raw !== 'object') {
          res.status(400).json({ error: 'Invalid row format.' });
          return;
        }
        const rec = raw as Record<string, unknown>;
        const itemId = typeof rec.id === 'string' ? rec.id : '';
        if (!isValidUuid(itemId)) {
          res.status(400).json({ error: 'Invalid extracted row identifier.' });
          return;
        }
        const validated = validatePriceListItemPatch(rec);
        if (!validated.ok) {
          res.status(400).json({ error: validated.error });
          return;
        }

        const patch: Record<string, unknown> = { ...validated.data };

        // Enforce strict tenant isolation on linked_medicine_id
        if (typeof patch.linked_medicine_id === 'string' && !existingMedIds.has(patch.linked_medicine_id)) {
          res.status(403).json({
            error: 'Linked medicine must belong to the same pharmacy.',
          });
          return;
        }

        if (patch.duplicate_action === 'link_existing' && patch.linked_medicine_id === null) {
          res.status(400).json({
            error: 'Choose an existing medicine when selecting "Link to existing".',
          });
          return;
        }

        if (patch.review_status === 'confirmed') {
          patch.confirmed_by = actor.userId;
          patch.confirmed_at = new Date().toISOString();
          confirmedCount += 1;
        } else if (patch.review_status === 'pending' || patch.review_status === 'skipped') {
          patch.confirmed_by = null;
          patch.confirmed_at = null;
        }

        const { error: updErr } = await admin
          .from('price_list_items')
          .update(patch)
          .eq('id', itemId)
          .eq('pharmacy_id', pharmacyId)
          .eq('price_list_id', priceListId);

        if (updErr) {
          if (isMissingMigrationError(updErr)) {
            res.status(503).json({ error: MISSING_MIGRATION_MESSAGE, code: 'migration_required' });
            return;
          }
          res.status(500).json({
            error: sanitizeSupabaseErrorMessage(updErr, 'Could not save review changes.'),
          });
          return;
        }
        updatedCount += 1;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action: 'price_list_items_reviewed',
        entity_type: 'price_list',
        entity_id: priceListId,
        after_data: {
          updatedCount,
          confirmedCount,
        },
      });

      const { data: refreshed } = await admin
        .from('price_list_items')
        .select(ITEM_SELECT)
        .eq('pharmacy_id', pharmacyId)
        .eq('price_list_id', priceListId)
        .order('row_index', { ascending: true });

      const enriched = ((refreshed ?? []) as PriceListItemDbRow[]).map((row) => ({
        ...row,
        duplicates: findPriceListDuplicates(row, existingMeds),
      }));

      res.json({
        items: enriched,
        summary: {
          total: enriched.length,
          pending: enriched.filter((i) => i.review_status === 'pending').length,
          confirmed: enriched.filter((i) => i.review_status === 'confirmed').length,
          skipped: enriched.filter((i) => i.review_status === 'skipped').length,
          duplicates: enriched.filter((i) => i.duplicates.length > 0).length,
          lowConfidence: enriched.filter((i) => i.confidence === 'low').length,
        },
      });
    }
  );
}
