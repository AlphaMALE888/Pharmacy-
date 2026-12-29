/**
 * Protected Express routes for pharmacy details, logo uploads, drug licences,
 * and pharmacist profiles (including private photo uploads, owner-only photo
 * consent, and owner-only qualification verification).
 *
 * Security model:
 * - Every route requires a verified session via requireAuthenticatedActor.
 * - Every mutation verifies server-side RBAC + tenant membership via authz.ts
 *   and writes an entry to activity_logs.
 * - Image uploads accept raw binary JPEG/PNG/WebP only (max 5 MB), verified by
 *   actual file magic bytes, stored under server-generated UUID paths in private
 *   Supabase Storage buckets (pharmacy-logos, pharmacist-photos).
 * - Owner-only consent & verification endpoints explicitly stamp who and when
 *   from req.actor.userId; changing/removing a photo ALWAYS clears consent;
 *   changing qualifications ALWAYS clears verification (mirroring DB triggers).
 */

import crypto from 'node:crypto';
import express, { type Router, type Response } from 'express';
import {
  MAX_IMAGE_UPLOAD_BYTES,
  detectImageMimeType,
  extensionForImageMime,
  validateLicenceInput,
  validatePharmacistInput,
} from '../shared/pharmacyDetailsHelpers.js';
import {
  authorizeCapability,
  isSuperAdmin,
  validatePharmacistProfilePatch,
  type AuthenticatedActor,
  type AuthzDecision,
} from './authz.js';
import {
  requireAuthenticatedActor,
  type AuthenticatedRequest,
} from './authMiddleware.js';
import { isValidUuid, sanitizeSupabaseErrorMessage } from './routeHelpers.js';
import { getSupabaseAdminClient } from './supabase.js';

const rawImageParser = express.raw({
  type: ['image/jpeg', 'image/png', 'image/webp'],
  limit: MAX_IMAGE_UPLOAD_BYTES,
});

interface PharmacistDbRow {
  id: string;
  pharmacy_id: string;
  linked_user_id: string | null;
  full_name: string;
  registration_number: string | null;
  registration_council: string | null;
  designation: string | null;
  qualifications: string | null;
  professional_bio: string | null;
  photo_path: string | null;
  photo_captured_at: string | null;
  photo_consent_recorded_at: string | null;
  photo_consent_recorded_by: string | null;
  qualifications_verified: boolean;
  qualifications_verified_at: string | null;
  qualifications_verified_by: string | null;
  appointment_date: string | null;
  is_active: boolean;
  is_published: boolean;
  display_order: number;
  created_at: string;
  updated_at: string;
}

const PHARMACIST_SELECT =
  'id, pharmacy_id, linked_user_id, full_name, registration_number, registration_council, designation, qualifications, professional_bio, photo_path, photo_captured_at, photo_consent_recorded_at, photo_consent_recorded_by, qualifications_verified, qualifications_verified_at, qualifications_verified_by, appointment_date, is_active, is_published, display_order, created_at, updated_at';

function logSupabaseFailure(route: string, step: string, err: unknown): void {
  const rec = err && typeof err === 'object' ? (err as Record<string, unknown>) : {};
  const code = typeof rec.code === 'string' ? rec.code : undefined;
  const statusCode =
    typeof rec.statusCode === 'string' || typeof rec.statusCode === 'number'
      ? rec.statusCode
      : typeof rec.status === 'number'
        ? rec.status
        : undefined;
  const message =
    typeof rec.message === 'string' ? rec.message.slice(0, 240) : 'Unknown error';
  console.error('[detailsRoutes]', { route, step, statusCode, code, message });
}

function isOwnerOrSuperAdmin(req: AuthenticatedRequest, pharmacyId: string): boolean {
  const actor = req.actor;
  if (!actor) return false;
  if (isSuperAdmin(actor)) return true;
  return actor.roles.some(
    (r) => r.isActive && r.pharmacyId === pharmacyId && r.role === 'pharmacy_owner'
  );
}

export function authorizePharmacistPhotoWrite(
  actor: AuthenticatedActor | null,
  pharmacyId: string,
  targetPharmacistLinkedUserId: string | null
): AuthzDecision {
  if (!actor) {
    return authorizeCapability(null, 'pharmacist:update_any', { pharmacyId });
  }
  const ownerOrSuper =
    isSuperAdmin(actor) ||
    actor.roles.some(
      (r) => r.isActive && r.pharmacyId === pharmacyId && r.role === 'pharmacy_owner'
    );
  return ownerOrSuper
    ? authorizeCapability(actor, 'pharmacist:update_any', { pharmacyId })
    : authorizeCapability(actor, 'pharmacist:update_self', {
        pharmacyId,
        targetPharmacistLinkedUserId,
      });
}

function toLogoPreviewUrl(logoPath: string | null): string | null {
  if (!logoPath || !logoPath.includes('/')) return null;
  return `/api/media/pharmacy-logos/${logoPath}`;
}

function toPhotoPreviewUrl(photoPath: string | null): string | null {
  if (!photoPath || !photoPath.includes('/')) return null;
  return `/api/media/pharmacist-photos/${photoPath}`;
}

function parseValidatedImageBuffer(req: AuthenticatedRequest): {
  ok: boolean;
  error?: string;
  buffer?: Buffer;
  mime?: 'image/jpeg' | 'image/png' | 'image/webp';
  ext?: 'jpg' | 'png' | 'webp';
} {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    return { ok: false, error: 'Upload a JPEG, PNG, or WebP image file (max 5 MB).' };
  }
  if (req.body.length > MAX_IMAGE_UPLOAD_BYTES) {
    return { ok: false, error: 'Image file must be 5 MB or smaller.' };
  }
  const detectedMime = detectImageMimeType(req.body);
  if (!detectedMime) {
    return {
      ok: false,
      error: 'Unsupported image format. Please upload a valid JPEG, PNG, or WebP file.',
    };
  }
  return {
    ok: true,
    buffer: req.body,
    mime: detectedMime,
    ext: extensionForImageMime(detectedMime),
  };
}

async function resolveUserDisplayNames(
  userIds: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(userIds.filter((id): id is string => Boolean(id))));
  const map = new Map<string, string>();
  if (uniqueIds.length === 0) return map;

  const admin = getSupabaseAdminClient();
  if (!admin) return map;

  const { data } = await admin
    .from('users')
    .select('id, full_name, email')
    .in('id', uniqueIds);

  for (const row of (data ?? []) as Array<{ id: string; full_name: string | null; email: string }>) {
    map.set(row.id, row.full_name?.trim() || row.email);
  }
  return map;
}

export function registerDetailsRoutes(router: Router): void {
  // ---------------------------------------------------------------------------
  // Pharmacy details & logo upload
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/pharmacies/:pharmacyId/details',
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
      const { data, error } = await admin
        .from('pharmacies')
        .select(
          'id, slug, name, pharmacy_type, licence_holder_name, address_line1, address_line2, locality, city, district, state, postal_code, phone, email, introduction, operating_hours, map_url, logo_path, public_url, hospital_pricing_published, show_public_quantities, is_primary, is_published, published_at, is_demo, updated_at'
        )
        .eq('id', pharmacyId)
        .maybeSingle<{ logo_path: string | null } & Record<string, unknown>>();

      if (error || !data) {
        res.status(404).json({ error: 'Pharmacy not found.' });
        return;
      }

      res.json({
        pharmacy: {
          ...data,
          logo_preview_url: toLogoPreviewUrl(data.logo_path),
        },
      });
    }
  );

  router.post(
    '/admin/pharmacies/:pharmacyId/logo',
    requireAuthenticatedActor,
    (req: AuthenticatedRequest, res: Response, next) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      if (!isValidUuid(pharmacyId)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }
      const auth = authorizeCapability(req.actor!, 'pharmacy:update', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }
      next();
    },
    rawImageParser,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId ?? '';

      const image = parseValidatedImageBuffer(req);
      if (!image.ok || !image.buffer || !image.mime || !image.ext) {
        res.status(400).json({ error: image.error ?? 'Invalid image upload.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('pharmacies')
        .select('id, logo_path')
        .eq('id', pharmacyId)
        .maybeSingle<{ id: string; logo_path: string | null }>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Pharmacy not found.' });
        return;
      }

      const storagePath = `${pharmacyId}/${crypto.randomUUID()}.${image.ext}`;
      const { error: uploadError } = await admin.storage
        .from('pharmacy-logos')
        .upload(storagePath, image.buffer, {
          contentType: image.mime,
          upsert: false,
        });

      if (uploadError) {
        logSupabaseFailure('POST /api/admin/pharmacies/:pharmacyId/logo', 'storage.upload', uploadError);
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(uploadError, 'Could not upload pharmacy logo.'),
        });
        return;
      }

      const { data: updated, error: updateError } = await admin
        .from('pharmacies')
        .update({ logo_path: storagePath })
        .eq('id', pharmacyId)
        .select('id, logo_path, updated_at')
        .single<{ id: string; logo_path: string | null; updated_at: string }>();

      if (updateError || !updated) {
        logSupabaseFailure('POST /api/admin/pharmacies/:pharmacyId/logo', 'pharmacies.update', updateError);
        await admin.storage.from('pharmacy-logos').remove([storagePath]).catch(() => {});
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Could not save logo reference.'),
        });
        return;
      }

      if (existing.logo_path && existing.logo_path !== storagePath) {
        await admin.storage.from('pharmacy-logos').remove([existing.logo_path]).catch(() => {});
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: req.actor!.userId,
        action: 'pharmacy_logo_updated',
        entity_type: 'pharmacy',
        entity_id: pharmacyId,
        before_data: { logo_path: existing.logo_path },
        after_data: { logo_path: storagePath },
      });

      res.json({
        logo_path: updated.logo_path,
        logo_preview_url: toLogoPreviewUrl(updated.logo_path),
      });
    }
  );

  router.delete(
    '/admin/pharmacies/:pharmacyId/logo',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      if (!isValidUuid(pharmacyId)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'pharmacy:update', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('pharmacies')
        .select('id, logo_path')
        .eq('id', pharmacyId)
        .maybeSingle<{ id: string; logo_path: string | null }>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Pharmacy not found.' });
        return;
      }

      const { error: updateError } = await admin
        .from('pharmacies')
        .update({ logo_path: null })
        .eq('id', pharmacyId);

      if (updateError) {
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Could not remove pharmacy logo.'),
        });
        return;
      }

      if (existing.logo_path) {
        await admin.storage.from('pharmacy-logos').remove([existing.logo_path]).catch(() => {});
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: req.actor!.userId,
        action: 'pharmacy_logo_removed',
        entity_type: 'pharmacy',
        entity_id: pharmacyId,
        before_data: { logo_path: existing.logo_path },
        after_data: { logo_path: null },
      });

      res.json({ ok: true, logo_path: null, logo_preview_url: null });
    }
  );

  // ---------------------------------------------------------------------------
  // Drug licences CRUD & publish toggle
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/pharmacies/:pharmacyId/licences',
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
      const { data, error } = await admin
        .from('drug_licences')
        .select(
          'id, pharmacy_id, licence_number, licence_type, issuing_authority, issued_date, expiry_date, is_published, created_at, updated_at'
        )
        .eq('pharmacy_id', pharmacyId)
        .order('is_published', { ascending: false })
        .order('licence_number', { ascending: true });

      if (error) {
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(error, 'Unable to load drug licences.'),
        });
        return;
      }

      res.json({ licences: data ?? [] });
    }
  );

  router.post(
    '/admin/pharmacies/:pharmacyId/licences',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      if (!isValidUuid(pharmacyId)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'licences:write', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const validation = validateLicenceInput(body, { isCreate: true });
      if (!validation.ok || !validation.values) {
        res.status(400).json({ error: validation.error ?? 'Invalid licence details.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: created, error } = await admin
        .from('drug_licences')
        .insert({
          pharmacy_id: pharmacyId,
          ...validation.values,
        })
        .select(
          'id, pharmacy_id, licence_number, licence_type, issuing_authority, issued_date, expiry_date, is_published, created_at, updated_at'
        )
        .single();

      if (error || !created) {
        res.status(error?.code === '23505' ? 409 : 400).json({
          error:
            error?.code === '23505'
              ? 'A licence with this number already exists for this pharmacy.'
              : sanitizeSupabaseErrorMessage(error, 'Could not add drug licence.'),
        });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: req.actor!.userId,
        action: 'licence_created',
        entity_type: 'drug_licence',
        entity_id: (created as { id: string }).id,
        after_data: validation.values,
      });

      res.status(201).json({ licence: created });
    }
  );

  router.patch(
    '/admin/licences/:id',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const licenceId = req.params.id ?? '';
      if (!isValidUuid(licenceId)) {
        res.status(400).json({ error: 'Invalid licence identifier.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('drug_licences')
        .select(
          'id, pharmacy_id, licence_number, licence_type, issuing_authority, issued_date, expiry_date, is_published'
        )
        .eq('id', licenceId)
        .maybeSingle<{
          id: string;
          pharmacy_id: string;
          licence_number: string;
          licence_type: string;
          issuing_authority: string | null;
          issued_date: string | null;
          expiry_date: string | null;
          is_published: boolean;
        }>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Drug licence not found.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'licences:write', {
        pharmacyId: existing.pharmacy_id,
      });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const validation = validateLicenceInput(body, {
        isCreate: false,
        existing: { issued_date: existing.issued_date, expiry_date: existing.expiry_date },
      });
      if (!validation.ok || !validation.values) {
        res.status(400).json({ error: validation.error ?? 'Invalid licence update.' });
        return;
      }

      const { data: updated, error } = await admin
        .from('drug_licences')
        .update(validation.values)
        .eq('id', licenceId)
        .select(
          'id, pharmacy_id, licence_number, licence_type, issuing_authority, issued_date, expiry_date, is_published, created_at, updated_at'
        )
        .single();

      if (error || !updated) {
        res.status(error?.code === '23505' ? 409 : 400).json({
          error:
            error?.code === '23505'
              ? 'Another licence already uses this number.'
              : sanitizeSupabaseErrorMessage(error, 'Could not update drug licence.'),
        });
        return;
      }

      const action =
        typeof validation.values.is_published === 'boolean' &&
        validation.values.is_published !== existing.is_published
          ? validation.values.is_published
            ? 'licence_published'
            : 'licence_hidden'
          : 'licence_updated';

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: req.actor!.userId,
        action,
        entity_type: 'drug_licence',
        entity_id: licenceId,
        before_data: existing,
        after_data: validation.values,
      });

      res.json({ licence: updated });
    }
  );

  router.delete(
    '/admin/licences/:id',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const licenceId = req.params.id ?? '';
      if (!isValidUuid(licenceId)) {
        res.status(400).json({ error: 'Invalid licence identifier.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('drug_licences')
        .select('id, pharmacy_id, licence_number, licence_type, is_published')
        .eq('id', licenceId)
        .maybeSingle<{
          id: string;
          pharmacy_id: string;
          licence_number: string;
          licence_type: string;
          is_published: boolean;
        }>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Drug licence not found.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'licences:write', {
        pharmacyId: existing.pharmacy_id,
      });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const { error } = await admin.from('drug_licences').delete().eq('id', licenceId);
      if (error) {
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(error, 'Could not remove drug licence.'),
        });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: req.actor!.userId,
        action: 'licence_deleted',
        entity_type: 'drug_licence',
        entity_id: licenceId,
        before_data: existing,
        after_data: { deleted: true },
      });

      res.json({ ok: true });
    }
  );

  // ---------------------------------------------------------------------------
  // Pharmacists CRUD, photo upload, owner-only consent & verification
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/pharmacies/:pharmacyId/pharmacists',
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
      const { data, error } = await admin
        .from('pharmacists')
        .select(PHARMACIST_SELECT)
        .eq('pharmacy_id', pharmacyId)
        .order('display_order', { ascending: true })
        .order('full_name', { ascending: true });

      if (error) {
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(error, 'Unable to load pharmacists.'),
        });
        return;
      }

      const rows = (data ?? []) as PharmacistDbRow[];
      const userMap = await resolveUserDisplayNames(
        rows.flatMap((r) => [r.photo_consent_recorded_by, r.qualifications_verified_by])
      );

      res.json({
        pharmacists: rows.map((row) => ({
          ...row,
          photo_preview_url: toPhotoPreviewUrl(row.photo_path),
          photo_consent_by_name: row.photo_consent_recorded_by
            ? userMap.get(row.photo_consent_recorded_by) ?? 'Recorded staff member'
            : null,
          qualifications_verified_by_name: row.qualifications_verified_by
            ? userMap.get(row.qualifications_verified_by) ?? 'Recorded staff member'
            : null,
        })),
      });
    }
  );

  router.post(
    '/admin/pharmacies/:pharmacyId/pharmacists',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId ?? '';
      if (!isValidUuid(pharmacyId)) {
        res.status(400).json({ error: 'Invalid pharmacy identifier.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'pharmacist:create', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const validation = validatePharmacistInput(body, { isCreate: true, isOwnerOrSuper: true });
      if (!validation.ok || !validation.values) {
        res.status(400).json({ error: validation.error ?? 'Invalid pharmacist details.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: created, error } = await admin
        .from('pharmacists')
        .insert({
          pharmacy_id: pharmacyId,
          ...validation.values,
          photo_consent_recorded_at: null,
          photo_consent_recorded_by: null,
          qualifications_verified: false,
          qualifications_verified_at: null,
          qualifications_verified_by: null,
        })
        .select(PHARMACIST_SELECT)
        .single<PharmacistDbRow>();

      if (error || !created) {
        res.status(400).json({
          error: sanitizeSupabaseErrorMessage(error, 'Could not add pharmacist.'),
        });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: req.actor!.userId,
        action: 'pharmacist_created',
        entity_type: 'pharmacist',
        entity_id: created.id,
        after_data: validation.values,
      });

      res.status(201).json({
        pharmacist: {
          ...created,
          photo_preview_url: null,
          photo_consent_by_name: null,
          qualifications_verified_by_name: null,
        },
      });
    }
  );

  router.patch(
    '/admin/pharmacists/:id',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacistId = req.params.id ?? '';
      if (!isValidUuid(pharmacistId)) {
        res.status(400).json({ error: 'Invalid pharmacist identifier.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('pharmacists')
        .select(PHARMACIST_SELECT)
        .eq('id', pharmacistId)
        .maybeSingle<PharmacistDbRow>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Pharmacist not found.' });
        return;
      }

      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const patchAuth = validatePharmacistProfilePatch(
        req.actor!,
        existing.pharmacy_id,
        existing.linked_user_id,
        body
      );
      if (!patchAuth.allowed) {
        res.status(patchAuth.status).json({ error: patchAuth.reason ?? 'Forbidden.' });
        return;
      }

      const ownerOrSuper = isOwnerOrSuperAdmin(req, existing.pharmacy_id);
      const validation = validatePharmacistInput(body, {
        isCreate: false,
        isOwnerOrSuper: ownerOrSuper,
      });
      if (!validation.ok || !validation.values) {
        res.status(400).json({ error: validation.error ?? 'Invalid pharmacist update.' });
        return;
      }

      const updates: Record<string, unknown> = { ...validation.values };

      // Changing or clearing qualifications ALWAYS clears verification (defense-in-depth alongside DB trigger)
      let clearedVerification = false;
      if (Object.prototype.hasOwnProperty.call(updates, 'qualifications')) {
        const oldQual = (existing.qualifications ?? '').trim();
        const newQual = typeof updates.qualifications === 'string' ? updates.qualifications.trim() : '';
        if (oldQual !== newQual && existing.qualifications_verified) {
          updates.qualifications_verified = false;
          updates.qualifications_verified_at = null;
          updates.qualifications_verified_by = null;
          clearedVerification = true;
        }
      }

      const { data: updated, error } = await admin
        .from('pharmacists')
        .update(updates)
        .eq('id', pharmacistId)
        .select(PHARMACIST_SELECT)
        .single<PharmacistDbRow>();

      if (error || !updated) {
        res.status(400).json({
          error: sanitizeSupabaseErrorMessage(error, 'Could not update pharmacist.'),
        });
        return;
      }

      const action =
        updates.is_active === false && existing.is_active
          ? 'pharmacist_deactivated'
          : updates.is_active === true && !existing.is_active
            ? 'pharmacist_activated'
            : typeof updates.is_published === 'boolean' && updates.is_published !== existing.is_published
              ? updates.is_published
                ? 'pharmacist_published'
                : 'pharmacist_unpublished'
              : 'pharmacist_updated';

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: req.actor!.userId,
        action,
        entity_type: 'pharmacist',
        entity_id: pharmacistId,
        before_data: {
          full_name: existing.full_name,
          registration_number: existing.registration_number,
          registration_council: existing.registration_council,
          designation: existing.designation,
          qualifications: existing.qualifications,
          qualifications_verified: existing.qualifications_verified,
          is_active: existing.is_active,
          is_published: existing.is_published,
        },
        after_data: {
          ...updates,
          qualifications_verification_cleared: clearedVerification || undefined,
        },
      });

      const userMap = await resolveUserDisplayNames([
        updated.photo_consent_recorded_by,
        updated.qualifications_verified_by,
      ]);

      res.json({
        pharmacist: {
          ...updated,
          photo_preview_url: toPhotoPreviewUrl(updated.photo_path),
          photo_consent_by_name: updated.photo_consent_recorded_by
            ? userMap.get(updated.photo_consent_recorded_by) ?? 'Recorded staff member'
            : null,
          qualifications_verified_by_name: updated.qualifications_verified_by
            ? userMap.get(updated.qualifications_verified_by) ?? 'Recorded staff member'
            : null,
        },
        clearedVerification,
      });
    }
  );

  router.delete(
    '/admin/pharmacists/:id',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacistId = req.params.id ?? '';
      if (!isValidUuid(pharmacistId)) {
        res.status(400).json({ error: 'Invalid pharmacist identifier.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('pharmacists')
        .select('id, pharmacy_id, full_name, registration_number, photo_path, is_published')
        .eq('id', pharmacistId)
        .maybeSingle<{
          id: string;
          pharmacy_id: string;
          full_name: string;
          registration_number: string | null;
          photo_path: string | null;
          is_published: boolean;
        }>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Pharmacist not found.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'pharmacist:delete', {
        pharmacyId: existing.pharmacy_id,
      });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const { error } = await admin.from('pharmacists').delete().eq('id', pharmacistId);
      if (error) {
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(error, 'Could not remove pharmacist.'),
        });
        return;
      }

      if (existing.photo_path) {
        await admin.storage.from('pharmacist-photos').remove([existing.photo_path]).catch(() => {});
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: req.actor!.userId,
        action: 'pharmacist_deleted',
        entity_type: 'pharmacist',
        entity_id: pharmacistId,
        before_data: existing,
        after_data: { deleted: true },
      });

      res.json({ ok: true });
    }
  );

  router.post(
    '/admin/pharmacists/:id/photo',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response, next) => {
      const pharmacistId = req.params.id ?? '';
      if (!isValidUuid(pharmacistId)) {
        res.status(400).json({ error: 'Invalid pharmacist identifier.' });
        return;
      }
      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('pharmacists')
        .select('id, pharmacy_id, linked_user_id')
        .eq('id', pharmacistId)
        .maybeSingle<{ id: string; pharmacy_id: string; linked_user_id: string | null }>();
      if (fetchError || !existing) {
        res.status(404).json({ error: 'Pharmacist not found.' });
        return;
      }
      const auth = authorizePharmacistPhotoWrite(
        req.actor ?? null,
        existing.pharmacy_id,
        existing.linked_user_id
      );
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }
      next();
    },
    rawImageParser,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacistId = req.params.id ?? '';
      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('pharmacists')
        .select(PHARMACIST_SELECT)
        .eq('id', pharmacistId)
        .maybeSingle<PharmacistDbRow>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Pharmacist not found.' });
        return;
      }

      const image = parseValidatedImageBuffer(req);
      if (!image.ok || !image.buffer || !image.mime || !image.ext) {
        res.status(400).json({ error: image.error ?? 'Invalid image upload.' });
        return;
      }

      const storagePath = `${existing.pharmacy_id}/${crypto.randomUUID()}.${image.ext}`;
      const { error: uploadError } = await admin.storage
        .from('pharmacist-photos')
        .upload(storagePath, image.buffer, {
          contentType: image.mime,
          upsert: false,
        });

      if (uploadError) {
        logSupabaseFailure('POST /api/admin/pharmacists/:id/photo', 'storage.upload', uploadError);
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(uploadError, 'Could not upload pharmacist photo.'),
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const consentWasPresent = Boolean(existing.photo_consent_recorded_at);

      // Changing a photo ALWAYS clears recorded consent until the owner re-records it
      const { data: updated, error: updateError } = await admin
        .from('pharmacists')
        .update({
          photo_path: storagePath,
          photo_captured_at: nowIso,
          photo_consent_recorded_at: null,
          photo_consent_recorded_by: null,
        })
        .eq('id', pharmacistId)
        .select(PHARMACIST_SELECT)
        .single<PharmacistDbRow>();

      if (updateError || !updated) {
        logSupabaseFailure('POST /api/admin/pharmacists/:id/photo', 'pharmacists.update', updateError);
        await admin.storage.from('pharmacist-photos').remove([storagePath]).catch(() => {});
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Could not save photo reference.'),
        });
        return;
      }

      if (existing.photo_path && existing.photo_path !== storagePath) {
        await admin.storage.from('pharmacist-photos').remove([existing.photo_path]).catch(() => {});
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: req.actor!.userId,
        action: 'pharmacist_photo_uploaded',
        entity_type: 'pharmacist',
        entity_id: pharmacistId,
        before_data: {
          photo_path: existing.photo_path,
          photo_consent_recorded_at: existing.photo_consent_recorded_at,
          photo_consent_recorded_by: existing.photo_consent_recorded_by,
        },
        after_data: {
          photo_path: storagePath,
          photo_captured_at: nowIso,
          photo_consent_cleared: consentWasPresent,
        },
      });

      res.json({
        pharmacist: {
          ...updated,
          photo_preview_url: toPhotoPreviewUrl(updated.photo_path),
          photo_consent_by_name: null,
          qualifications_verified_by_name: null,
        },
        consentCleared: consentWasPresent,
      });
    }
  );

  router.delete(
    '/admin/pharmacists/:id/photo',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacistId = req.params.id ?? '';
      if (!isValidUuid(pharmacistId)) {
        res.status(400).json({ error: 'Invalid pharmacist identifier.' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('pharmacists')
        .select(PHARMACIST_SELECT)
        .eq('id', pharmacistId)
        .maybeSingle<PharmacistDbRow>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Pharmacist not found.' });
        return;
      }

      const auth = authorizePharmacistPhotoWrite(
        req.actor ?? null,
        existing.pharmacy_id,
        existing.linked_user_id
      );
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }

      const { data: updated, error: updateError } = await admin
        .from('pharmacists')
        .update({
          photo_path: null,
          photo_captured_at: null,
          photo_consent_recorded_at: null,
          photo_consent_recorded_by: null,
        })
        .eq('id', pharmacistId)
        .select(PHARMACIST_SELECT)
        .single<PharmacistDbRow>();

      if (updateError || !updated) {
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Could not remove pharmacist photo.'),
        });
        return;
      }

      if (existing.photo_path) {
        await admin.storage.from('pharmacist-photos').remove([existing.photo_path]).catch(() => {});
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: req.actor!.userId,
        action: 'pharmacist_photo_removed',
        entity_type: 'pharmacist',
        entity_id: pharmacistId,
        before_data: {
          photo_path: existing.photo_path,
          photo_consent_recorded_at: existing.photo_consent_recorded_at,
        },
        after_data: { photo_path: null, photo_consent_recorded_at: null },
      });

      res.json({
        pharmacist: {
          ...updated,
          photo_preview_url: null,
          photo_consent_by_name: null,
          qualifications_verified_by_name: null,
        },
      });
    }
  );

  // Owner / Super Admin ONLY: record or revoke photo consent (stamps who & when server-side)
  router.post(
    '/admin/pharmacists/:id/photo-consent',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacistId = req.params.id ?? '';
      if (!isValidUuid(pharmacistId)) {
        res.status(400).json({ error: 'Invalid pharmacist identifier.' });
        return;
      }

      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      if (typeof body.granted !== 'boolean') {
        res.status(400).json({ error: 'Specify whether photo consent is granted (true or false).' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('pharmacists')
        .select(PHARMACIST_SELECT)
        .eq('id', pharmacistId)
        .maybeSingle<PharmacistDbRow>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Pharmacist not found.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'pharmacist:publish', {
        pharmacyId: existing.pharmacy_id,
      });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: 'Only a Pharmacy Owner or Super Admin can manage photo consent.' });
        return;
      }

      if (body.granted && !existing.photo_path) {
        res.status(400).json({ error: 'Upload a pharmacist photo before recording photo consent.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const updates = body.granted
        ? {
            photo_consent_recorded_at: nowIso,
            photo_consent_recorded_by: req.actor!.userId,
          }
        : {
            photo_consent_recorded_at: null,
            photo_consent_recorded_by: null,
          };

      const { data: updated, error: updateError } = await admin
        .from('pharmacists')
        .update(updates)
        .eq('id', pharmacistId)
        .select(PHARMACIST_SELECT)
        .single<PharmacistDbRow>();

      if (updateError || !updated) {
        logSupabaseFailure('POST /api/admin/pharmacists/:id/photo-consent', 'pharmacists.update', updateError);
        res.status(400).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Could not update photo consent.'),
        });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: req.actor!.userId,
        action: body.granted ? 'pharmacist_photo_consent_granted' : 'pharmacist_photo_consent_revoked',
        entity_type: 'pharmacist',
        entity_id: pharmacistId,
        before_data: {
          photo_consent_recorded_at: existing.photo_consent_recorded_at,
          photo_consent_recorded_by: existing.photo_consent_recorded_by,
        },
        after_data: updates,
      });

      const userMap = await resolveUserDisplayNames([
        updated.photo_consent_recorded_by,
        updated.qualifications_verified_by,
      ]);

      res.json({
        pharmacist: {
          ...updated,
          photo_preview_url: toPhotoPreviewUrl(updated.photo_path),
          photo_consent_by_name: updated.photo_consent_recorded_by
            ? userMap.get(updated.photo_consent_recorded_by) ?? 'Recorded staff member'
            : null,
          qualifications_verified_by_name: updated.qualifications_verified_by
            ? userMap.get(updated.qualifications_verified_by) ?? 'Recorded staff member'
            : null,
        },
      });
    }
  );

  // Owner / Super Admin ONLY: verify or unverify qualifications (stamps who & when server-side)
  router.post(
    '/admin/pharmacists/:id/verify-qualifications',
    requireAuthenticatedActor,
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacistId = req.params.id ?? '';
      if (!isValidUuid(pharmacistId)) {
        res.status(400).json({ error: 'Invalid pharmacist identifier.' });
        return;
      }

      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      if (typeof body.verified !== 'boolean') {
        res.status(400).json({ error: 'Specify whether qualifications are verified (true or false).' });
        return;
      }

      const admin = getSupabaseAdminClient()!;
      const { data: existing, error: fetchError } = await admin
        .from('pharmacists')
        .select(PHARMACIST_SELECT)
        .eq('id', pharmacistId)
        .maybeSingle<PharmacistDbRow>();

      if (fetchError || !existing) {
        res.status(404).json({ error: 'Pharmacist not found.' });
        return;
      }

      const auth = authorizeCapability(req.actor!, 'pharmacist:publish', {
        pharmacyId: existing.pharmacy_id,
      });
      if (!auth.allowed) {
        res.status(auth.status).json({
          error: 'Only a Pharmacy Owner or Super Admin can verify pharmacist qualifications.',
        });
        return;
      }

      if (body.verified && !(existing.qualifications ?? '').trim()) {
        res.status(400).json({ error: 'Enter the pharmacist qualifications before marking them verified.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const updates = body.verified
        ? {
            qualifications_verified: true,
            qualifications_verified_at: nowIso,
            qualifications_verified_by: req.actor!.userId,
          }
        : {
            qualifications_verified: false,
            qualifications_verified_at: null,
            qualifications_verified_by: null,
          };

      const { data: updated, error: updateError } = await admin
        .from('pharmacists')
        .update(updates)
        .eq('id', pharmacistId)
        .select(PHARMACIST_SELECT)
        .single<PharmacistDbRow>();

      if (updateError || !updated) {
        logSupabaseFailure('POST /api/admin/pharmacists/:id/verify-qualifications', 'pharmacists.update', updateError);
        res.status(400).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Could not update qualification verification.'),
        });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        user_id: req.actor!.userId,
        action: body.verified
          ? 'pharmacist_qualifications_verified'
          : 'pharmacist_qualifications_unverified',
        entity_type: 'pharmacist',
        entity_id: pharmacistId,
        before_data: {
          qualifications: existing.qualifications,
          qualifications_verified: existing.qualifications_verified,
          qualifications_verified_at: existing.qualifications_verified_at,
          qualifications_verified_by: existing.qualifications_verified_by,
        },
        after_data: updates,
      });

      const userMap = await resolveUserDisplayNames([
        updated.photo_consent_recorded_by,
        updated.qualifications_verified_by,
      ]);

      res.json({
        pharmacist: {
          ...updated,
          photo_preview_url: toPhotoPreviewUrl(updated.photo_path),
          photo_consent_by_name: updated.photo_consent_recorded_by
            ? userMap.get(updated.photo_consent_recorded_by) ?? 'Recorded staff member'
            : null,
          qualifications_verified_by_name: updated.qualifications_verified_by
            ? userMap.get(updated.qualifications_verified_by) ?? 'Recorded staff member'
            : null,
        },
      });
    }
  );
}
