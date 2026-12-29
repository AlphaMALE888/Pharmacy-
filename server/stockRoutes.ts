/**
 * Stock management routes: medicines, private batches, and weekly stock updates.
 *
 * Security invariants:
 * - Every endpoint requires a verified Supabase JWT (requireAuthenticatedActor).
 * - Every tenant operation verifies capability via server/authz.ts against the
 *   server-resolved pharmacy_id (never trusting client-supplied pharmacy_id or role).
 * - All medicine and batch writes are validated strictly via shared/stockHelpers.ts
 *   and recorded in append-only activity_logs.
 * - Publishing weekly stock snapshots calls publish_weekly_stock_snapshot() strictly
 *   through a user-scoped Supabase JWT client (getSupabaseUserClient), NEVER service_role.
 */

import type { Router, Response } from 'express';
import {
  classifyBatchExpiry,
  computeEffectiveAvailability,
  computeEffectivePublicMrp,
  computeWeeklyStockDiff,
  getTodayIstDateString,
  summarizeMedicineBatches,
  validateBatchInput,
  validateMedicineInput,
  type BatchLike,
  type MedicineLike,
  type PublishedSnapshotRowLike,
} from '../shared/stockHelpers.js';
import { authorizeCapability } from './authz.js';
import { requireAuthenticatedActor, type AuthenticatedRequest } from './authMiddleware.js';
import {
  isValidUuid,
  sanitizeSupabaseErrorMessage,
  sanitizeText,
} from './routeHelpers.js';
import { getSupabaseAdminClient, getSupabaseUserClient } from './supabase.js';

const MEDICINE_SELECT_COLUMNS =
  'id, pharmacy_id, medicine_name, brand_name, generic_name, manufacturer_name, strength, dosage_form, category, pack_unit, mrp, low_stock_threshold, draft_availability_status, status_override_reason, show_publicly, is_featured, is_archived, archived_at, created_at, updated_at';

const BATCH_SELECT_COLUMNS =
  'id, pharmacy_id, medicine_id, batch_number, expiry_date, quantity, mrp, created_at, updated_at';

interface DbMedicineRow extends MedicineLike {
  pharmacy_id: string;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

interface DbBatchRow extends BatchLike {
  pharmacy_id: string;
  created_at: string;
  updated_at: string;
}

function parsePositiveInt(raw: unknown, fallback: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) return fallback;
  return Math.min(num, max);
}

/**
 * Marks a medicine's availability as staff-confirmed once Migration 0008 adds
 * the availability_confirmed column. Silently no-ops if the column is absent
 * so existing stock routes keep working prior to applying Migration 0008.
 */
async function markMedicineAvailabilityConfirmedIfSupported(
  admin: NonNullable<ReturnType<typeof getSupabaseAdminClient>>,
  medicineId: string,
  pharmacyId: string
): Promise<void> {
  const { error } = await admin
    .from('medicines')
    .update({ availability_confirmed: true })
    .eq('id', medicineId)
    .eq('pharmacy_id', pharmacyId);
  if (!error) return;
  const code = typeof error.code === 'string' ? error.code : '';
  const msg = typeof error.message === 'string' ? error.message : '';
  if (code === '42703' || code === 'PGRST204' || /availability_confirmed/i.test(msg)) {
    return;
  }
}

function matchesSearch(med: DbMedicineRow, q: string): boolean {
  if (!q) return true;
  const hay = [
    med.medicine_name,
    med.brand_name,
    med.generic_name,
    med.manufacturer_name,
    med.category,
    med.strength,
    med.dosage_form,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

export function registerStockRoutes(router: Router): void {
  // ---------------------------------------------------------------------------
  // 1. Medicines list (search, filters, pagination, enriched with private batch summary)
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/pharmacies/:pharmacyId/medicines',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      if (!isValidUuid(pharmacyId)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'pharmacy:view', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
      const archivedParam = typeof req.query.archived === 'string' ? req.query.archived : 'active';
      const visibilityParam = typeof req.query.visibility === 'string' ? req.query.visibility : 'all';
      const stockParam = typeof req.query.stock === 'string' ? req.query.stock : 'all';
      const page = parsePositiveInt(req.query.page, 1, 1000);
      const pageSize = parsePositiveInt(req.query.pageSize, 20, 100);

      let medQuery = admin
        .from('medicines')
        .select(MEDICINE_SELECT_COLUMNS)
        .eq('pharmacy_id', pharmacyId)
        .order('medicine_name', { ascending: true });

      if (archivedParam === 'active') medQuery = medQuery.eq('is_archived', false);
      else if (archivedParam === 'archived') medQuery = medQuery.eq('is_archived', true);

      if (visibilityParam === 'public') medQuery = medQuery.eq('show_publicly', true);
      else if (visibilityParam === 'hidden') medQuery = medQuery.eq('show_publicly', false);

      const [{ data: medRows, error: medError }, { data: batchRows, error: batchError }] =
        await Promise.all([
          medQuery,
          admin
            .from('medicine_batches')
            .select('id, medicine_id, batch_number, expiry_date, quantity, mrp')
            .eq('pharmacy_id', pharmacyId),
        ]);

      if (medError) {
        res.status(500).json({ error: sanitizeSupabaseErrorMessage(medError, 'Failed to load medicines.') });
        return;
      }
      if (batchError) {
        res.status(500).json({ error: sanitizeSupabaseErrorMessage(batchError, 'Failed to load batch summaries.') });
        return;
      }

      const todayIst = getTodayIstDateString();
      const batchesByMed: Record<string, BatchLike[]> = {};
      for (const b of (batchRows ?? []) as BatchLike[]) {
        if (!batchesByMed[b.medicine_id]) batchesByMed[b.medicine_id] = [];
        batchesByMed[b.medicine_id].push(b);
      }

      const enriched = ((medRows ?? []) as DbMedicineRow[]).map((med) => {
        const medBatches = batchesByMed[med.id] ?? [];
        const batchSummary = summarizeMedicineBatches(medBatches, todayIst);
        const effectiveStatus = computeEffectiveAvailability(med, batchSummary);
        const effectiveMrp = computeEffectivePublicMrp(med, batchSummary);
        return {
          ...med,
          mrp: med.mrp === null || med.mrp === undefined ? null : Number(med.mrp),
          batchSummary,
          effectiveStatus,
          effectiveMrp,
        };
      });

      const filtered = enriched.filter((med) => {
        if (!matchesSearch(med, q)) return false;
        if (stockParam === 'low') {
          return med.effectiveStatus === 'limited_stock' || med.effectiveStatus === 'currently_unavailable';
        }
        if (stockParam === 'expiring') {
          return med.batchSummary.expiringSoonBatchCount > 0;
        }
        if (stockParam === 'expired') {
          return med.batchSummary.expiredBatchCount > 0;
        }
        return true;
      });

      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const safePage = Math.min(page, totalPages);
      const start = (safePage - 1) * pageSize;
      const items = filtered.slice(start, start + pageSize);

      res.json({
        items,
        pagination: {
          page: safePage,
          pageSize,
          total,
          totalPages,
        },
        todayIst,
      });
    }
  );

  // ---------------------------------------------------------------------------
  // 2. Create medicine
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/medicines',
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
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const validation = validateMedicineInput(body, { isCreate: true });
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const insertPayload = {
        ...validation.data,
        pharmacy_id: pharmacyId,
        is_archived: false,
      };

      const { data: created, error } = await admin
        .from('medicines')
        .insert(insertPayload)
        .select(MEDICINE_SELECT_COLUMNS)
        .single();

      if (error || !created) {
        res.status(400).json({
          error: sanitizeSupabaseErrorMessage(error, 'Failed to add medicine.'),
        });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action: 'medicine_created',
        entity_type: 'medicine',
        entity_id: created.id,
        after_data: validation.data,
      });

      res.status(201).json({
        medicine: {
          ...created,
          mrp: created.mrp === null || created.mrp === undefined ? null : Number(created.mrp),
        },
      });
    }
  );

  // ---------------------------------------------------------------------------
  // 3. Edit / hide / show / archive / restore medicine
  // ---------------------------------------------------------------------------
  router.patch(
    '/admin/medicines/:id',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const medicineId = req.params.id ?? '';
      if (!isValidUuid(medicineId)) {
        res.status(400).json({ error: 'Invalid medicine identifier.' });
        return;
      }

      const actor = req.actor!;
      const admin = getSupabaseAdminClient()!;

      const { data: existing, error: fetchError } = await admin
        .from('medicines')
        .select(MEDICINE_SELECT_COLUMNS)
        .eq('id', medicineId)
        .maybeSingle<DbMedicineRow>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Medicine not found.' });
        return;
      }

      const auth = authorizeCapability(actor, 'medicines:write', {
        pharmacyId: existing.pharmacy_id,
      });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const validation = validateMedicineInput(body, { isCreate: false });
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }

      const updateFields: Record<string, unknown> = { ...validation.data };
      if (typeof validation.data.is_archived === 'boolean' && validation.data.is_archived !== existing.is_archived) {
        updateFields.archived_at = validation.data.is_archived ? new Date().toISOString() : null;
      }

      const { data: updated, error: updateError } = await admin
        .from('medicines')
        .update(updateFields)
        .eq('id', medicineId)
        .eq('pharmacy_id', existing.pharmacy_id)
        .select(MEDICINE_SELECT_COLUMNS)
        .single();

      if (updateError || !updated) {
        res.status(400).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Failed to update medicine.'),
        });
        return;
      }

      if (typeof validation.data.draft_availability_status === 'string') {
        await markMedicineAvailabilityConfirmedIfSupported(admin, medicineId, existing.pharmacy_id);
      }

      let action = 'medicine_updated';
      if (typeof validation.data.is_archived === 'boolean' && validation.data.is_archived !== existing.is_archived) {
        action = validation.data.is_archived ? 'medicine_archived' : 'medicine_restored';
      } else if (
        typeof validation.data.show_publicly === 'boolean' &&
        validation.data.show_publicly !== existing.show_publicly &&
        Object.keys(validation.data).length === 1
      ) {
        action = validation.data.show_publicly ? 'medicine_shown_publicly' : 'medicine_hidden_publicly';
      }

      const beforeData: Record<string, unknown> = {};
      for (const key of Object.keys(validation.data)) {
        beforeData[key] = (existing as unknown as Record<string, unknown>)[key];
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: actor.userId,
        action,
        entity_type: 'medicine',
        entity_id: medicineId,
        before_data: beforeData,
        after_data: validation.data,
      });

      res.json({
        medicine: {
          ...updated,
          mrp: updated.mrp === null || updated.mrp === undefined ? null : Number(updated.mrp),
        },
      });
    }
  );

  // ---------------------------------------------------------------------------
  // 4. Batches (STRICTLY PRIVATE — never exposed on public endpoints)
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/medicines/:medicineId/batches',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const medicineId = req.params.medicineId ?? '';
      if (!isValidUuid(medicineId)) {
        res.status(400).json({ error: 'Invalid medicine identifier.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: medicine, error: medError } = await admin
        .from('medicines')
        .select('id, pharmacy_id, medicine_name, pack_unit, mrp')
        .eq('id', medicineId)
        .maybeSingle<{ id: string; pharmacy_id: string; medicine_name: string; pack_unit: string | null; mrp: number | null }>();

      if (medError || !medicine) {
        res.status(404).json({ error: 'Medicine not found.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'pharmacy:view', {
        pharmacyId: medicine.pharmacy_id,
      });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const { data: batches, error: batchError } = await admin
        .from('medicine_batches')
        .select(BATCH_SELECT_COLUMNS)
        .eq('medicine_id', medicineId)
        .eq('pharmacy_id', medicine.pharmacy_id)
        .order('expiry_date', { ascending: true });

      if (batchError) {
        res.status(500).json({ error: sanitizeSupabaseErrorMessage(batchError, 'Failed to load batches.') });
        return;
      }

      const todayIst = getTodayIstDateString();
      const enriched = ((batches ?? []) as DbBatchRow[]).map((b) => {
        const cls = classifyBatchExpiry(b.expiry_date, todayIst);
        return {
          ...b,
          mrp: b.mrp === null || b.mrp === undefined ? null : Number(b.mrp),
          expiryStatus: cls.status,
          daysUntilExpiry: cls.daysUntilExpiry,
        };
      });

      res.json({
        medicine: {
          ...medicine,
          mrp: medicine.mrp === null || medicine.mrp === undefined ? null : Number(medicine.mrp),
        },
        batches: enriched,
        todayIst,
      });
    }
  );

  router.post(
    '/admin/medicines/:medicineId/batches',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const medicineId = req.params.medicineId ?? '';
      if (!isValidUuid(medicineId)) {
        res.status(400).json({ error: 'Invalid medicine identifier.' });
        return;
      }

      const actor = req.actor!;
      const admin = getSupabaseAdminClient()!;

      const { data: medicine, error: medError } = await admin
        .from('medicines')
        .select('id, pharmacy_id, medicine_name')
        .eq('id', medicineId)
        .maybeSingle<{ id: string; pharmacy_id: string; medicine_name: string }>();

      if (medError || !medicine) {
        res.status(404).json({ error: 'Medicine not found.' });
        return;
      }

      const auth = authorizeCapability(actor, 'medicines:write', {
        pharmacyId: medicine.pharmacy_id,
      });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const validation = validateBatchInput(body, { isCreate: true });
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }

      const { data: created, error } = await admin
        .from('medicine_batches')
        .insert({
          pharmacy_id: medicine.pharmacy_id,
          medicine_id: medicine.id,
          ...validation.data,
        })
        .select(BATCH_SELECT_COLUMNS)
        .single();

      if (error || !created) {
        const msg =
          error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === '23505'
            ? 'A batch with this batch number already exists for this medicine.'
            : sanitizeSupabaseErrorMessage(error, 'Failed to add batch.');
        res.status(error && (error as { code?: string }).code === '23505' ? 409 : 400).json({ error: msg });
        return;
      }

      await markMedicineAvailabilityConfirmedIfSupported(admin, medicine.id, medicine.pharmacy_id);

      await admin.from('activity_logs').insert({
        pharmacy_id: medicine.pharmacy_id,
        user_id: actor.userId,
        action: 'batch_created',
        entity_type: 'medicine_batch',
        entity_id: created.id,
        after_data: {
          medicine_id: medicine.id,
          medicine_name: medicine.medicine_name,
          ...validation.data,
        },
      });

      const todayIst = getTodayIstDateString();
      const cls = classifyBatchExpiry(created.expiry_date, todayIst);

      res.status(201).json({
        batch: {
          ...created,
          mrp: created.mrp === null || created.mrp === undefined ? null : Number(created.mrp),
          expiryStatus: cls.status,
          daysUntilExpiry: cls.daysUntilExpiry,
        },
      });
    }
  );

  router.patch(
    '/admin/batches/:id',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const batchId = req.params.id ?? '';
      if (!isValidUuid(batchId)) {
        res.status(400).json({ error: 'Invalid batch identifier.' });
        return;
      }

      const actor = req.actor!;
      const admin = getSupabaseAdminClient()!;

      const { data: existing, error: fetchError } = await admin
        .from('medicine_batches')
        .select(BATCH_SELECT_COLUMNS)
        .eq('id', batchId)
        .maybeSingle<DbBatchRow>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Batch not found.' });
        return;
      }

      const auth = authorizeCapability(actor, 'medicines:write', {
        pharmacyId: existing.pharmacy_id,
      });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const validation = validateBatchInput(body, { isCreate: false });
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }

      const { data: updated, error } = await admin
        .from('medicine_batches')
        .update(validation.data)
        .eq('id', batchId)
        .eq('pharmacy_id', existing.pharmacy_id)
        .select(BATCH_SELECT_COLUMNS)
        .single();

      if (error || !updated) {
        const isDup =
          error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === '23505';
        res.status(isDup ? 409 : 400).json({
          error: isDup
            ? 'A batch with this batch number already exists for this medicine.'
            : sanitizeSupabaseErrorMessage(error, 'Failed to update batch.'),
        });
        return;
      }

      await markMedicineAvailabilityConfirmedIfSupported(admin, existing.medicine_id, existing.pharmacy_id);

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: actor.userId,
        action: 'batch_updated',
        entity_type: 'medicine_batch',
        entity_id: batchId,
        before_data: {
          medicine_id: existing.medicine_id,
          batch_number: existing.batch_number,
          expiry_date: existing.expiry_date,
          quantity: existing.quantity,
          mrp: existing.mrp === null || existing.mrp === undefined ? null : Number(existing.mrp),
        },
        after_data: validation.data,
      });

      const todayIst = getTodayIstDateString();
      const cls = classifyBatchExpiry(updated.expiry_date, todayIst);

      res.json({
        batch: {
          ...updated,
          mrp: updated.mrp === null || updated.mrp === undefined ? null : Number(updated.mrp),
          expiryStatus: cls.status,
          daysUntilExpiry: cls.daysUntilExpiry,
        },
      });
    }
  );

  router.delete(
    '/admin/batches/:id',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const batchId = req.params.id ?? '';
      if (!isValidUuid(batchId)) {
        res.status(400).json({ error: 'Invalid batch identifier.' });
        return;
      }

      const actor = req.actor!;
      const admin = getSupabaseAdminClient()!;

      const { data: existing, error: fetchError } = await admin
        .from('medicine_batches')
        .select(BATCH_SELECT_COLUMNS)
        .eq('id', batchId)
        .maybeSingle<DbBatchRow>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Batch not found.' });
        return;
      }

      const auth = authorizeCapability(actor, 'medicines:write', {
        pharmacyId: existing.pharmacy_id,
      });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const { error: deleteError } = await admin
        .from('medicine_batches')
        .delete()
        .eq('id', batchId)
        .eq('pharmacy_id', existing.pharmacy_id);

      if (deleteError) {
        res.status(400).json({
          error: sanitizeSupabaseErrorMessage(deleteError, 'Failed to remove batch.'),
        });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: actor.userId,
        action: 'batch_deleted',
        entity_type: 'medicine_batch',
        entity_id: batchId,
        before_data: {
          medicine_id: existing.medicine_id,
          batch_number: existing.batch_number,
          expiry_date: existing.expiry_date,
          quantity: existing.quantity,
          mrp: existing.mrp === null || existing.mrp === undefined ? null : Number(existing.mrp),
        },
      });

      res.json({ deleted: true, id: batchId });
    }
  );

  // ---------------------------------------------------------------------------
  // 5. Weekly stock update preview (diff + status + publish history)
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/pharmacies/:pharmacyId/stock-update/preview',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      if (!isValidUuid(pharmacyId)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'pharmacy:view', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const [pharmacyRes, medsRes, batchesRes, historyRes, statusRes] = await Promise.all([
        admin
          .from('pharmacies')
          .select('id, name, is_published, show_public_quantities')
          .eq('id', pharmacyId)
          .maybeSingle<{ id: string; name: string; is_published: boolean; show_public_quantities: boolean }>(),
        admin
          .from('medicines')
          .select(MEDICINE_SELECT_COLUMNS)
          .eq('pharmacy_id', pharmacyId),
        admin
          .from('medicine_batches')
          .select('id, medicine_id, batch_number, expiry_date, quantity, mrp')
          .eq('pharmacy_id', pharmacyId),
        admin
          .from('inventory_updates')
          .select('id, confirm_no_changes, confirmed_checkbox, confirmed_by, published_at, due_at, change_summary, notes')
          .eq('pharmacy_id', pharmacyId)
          .eq('status', 'published')
          .order('published_at', { ascending: false })
          .limit(20),
        admin.rpc('get_stock_update_status', { p_pharmacy_id: pharmacyId }),
      ]);

      if (pharmacyRes.error || !pharmacyRes.data) {
        res.status(404).json({ error: 'Pharmacy not found.' });
        return;
      }
      if (medsRes.error || batchesRes.error || historyRes.error) {
        res.status(500).json({
          error: 'Failed to prepare weekly update preview.',
        });
        return;
      }

      const history = (historyRes.data ?? []) as Array<{
        id: string;
        confirm_no_changes: boolean;
        confirmed_checkbox: boolean;
        confirmed_by: string | null;
        published_at: string;
        due_at: string;
        change_summary: Record<string, unknown> | null;
        notes: string | null;
      }>;

      let publishedSnapshot: PublishedSnapshotRowLike[] = [];
      if (history.length > 0) {
        const latestUpdateId = history[0].id;
        const { data: snapRows, error: snapError } = await admin
          .from('published_stock')
          .select(
            'medicine_id, medicine_name, brand_name, generic_name, manufacturer_name, strength, dosage_form, category, pack_unit, mrp, availability_status, public_quantity, is_featured'
          )
          .eq('pharmacy_id', pharmacyId)
          .eq('inventory_update_id', latestUpdateId);

        if (snapError) {
          res.status(500).json({ error: sanitizeSupabaseErrorMessage(snapError, 'Failed to load latest published stock.') });
          return;
        }
        publishedSnapshot = (snapRows ?? []) as PublishedSnapshotRowLike[];
      }

      const batchesByMedicineId: Record<string, BatchLike[]> = {};
      for (const b of (batchesRes.data ?? []) as BatchLike[]) {
        if (!batchesByMedicineId[b.medicine_id]) batchesByMedicineId[b.medicine_id] = [];
        batchesByMedicineId[b.medicine_id].push(b);
      }

      const todayIst = getTodayIstDateString();
      const diff = computeWeeklyStockDiff({
        medicines: (medsRes.data ?? []) as MedicineLike[],
        batchesByMedicineId,
        publishedSnapshot,
        showPublicQuantities: Boolean(pharmacyRes.data.show_public_quantities),
        todayIst,
      });

      const statusRow = Array.isArray(statusRes.data) ? statusRes.data[0] : statusRes.data;

      res.json({
        pharmacyIsPublished: pharmacyRes.data.is_published,
        stockUpdateStatus: statusRow ?? {
          status: 'never_published',
          last_published_at: null,
          next_due_at: null,
          days_until_due: null,
        },
        diff,
        history,
        todayIst,
      });
    }
  );

  // ---------------------------------------------------------------------------
  // 6. Publish weekly stock snapshot (strictly caller JWT client, NEVER service_role)
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/stock-update/publish',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      if (!isValidUuid(pharmacyId)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }

      const actor = req.actor!;
      const auth = authorizeCapability(actor, 'stock:publish', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      if (body.confirmed !== true) {
        res.status(400).json({
          error: 'Please tick the confirmation checkbox before publishing.',
        });
        return;
      }

      const noChanges = body.noChanges === true;
      const notes = sanitizeText(body.notes, 1000);

      // CRITICAL: Invoke publish_weekly_stock_snapshot() with a Supabase client
      // scoped strictly to the signed-in caller's Bearer JWT — NEVER service_role.
      const userClient = getSupabaseUserClient(req.accessToken ?? '');
      if (!userClient) {
        res.status(503).json({
          error: 'User-scoped database client is not configured (missing anon key). Cannot publish weekly update safely.',
        });
        return;
      }

      const { data: updateId, error: rpcError } = await userClient.rpc(
        'publish_weekly_stock_snapshot',
        {
          p_pharmacy_id: pharmacyId,
          p_confirm_no_changes: noChanges,
          p_confirmed_checkbox: true,
          p_notes: notes,
        }
      );

      if (rpcError || !updateId) {
        res.status(400).json({
          error: sanitizeSupabaseErrorMessage(
            rpcError,
            'Could not publish the weekly stock update.'
          ),
        });
        return;
      }

      // Note: publish_weekly_stock_snapshot() already records the activity_logs row
      // as auth.uid() with action 'stock_published' or 'stock_confirmed_no_changes'.
      const [{ data: statusData }, { data: updateRow }] = await Promise.all([
        userClient.rpc('get_stock_update_status', { p_pharmacy_id: pharmacyId }),
        userClient
          .from('inventory_updates')
          .select('id, confirm_no_changes, confirmed_checkbox, confirmed_by, published_at, due_at, change_summary, notes')
          .eq('id', updateId)
          .maybeSingle(),
      ]);

      const statusRow = Array.isArray(statusData) ? statusData[0] : statusData;

      res.status(201).json({
        updateId,
        noChanges,
        update: updateRow ?? null,
        stockUpdateStatus: statusRow ?? null,
      });
    }
  );
}
