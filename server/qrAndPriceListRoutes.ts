/**
 * Protected Express routes for:
 *   1. QR code preview & A4 counter poster configuration (/admin/pharmacies/:pharmacyId/qr)
 *   2. Price list document management (/admin/pharmacies/:pharmacyId/price-lists*)
 *
 * Security model:
 * - Every route requires a verified session via requireAuthenticatedActor.
 * - Every mutation verifies server-side RBAC + pharmacy scope via authz.ts and writes
 *   an entry to activity_logs.
 * - File upload authorization runs BEFORE express.raw() buffers the 10 MB body.
 * - Uploaded documents are verified strictly by magic bytes/content checks, stored under
 *   server-generated UUID paths in private Supabase Storage bucket `price-list-docs`.
 * - Online publishing (`status`, `published_at`, `published_by`) and physical counter display
 *   confirmation (`premises_confirmed_at`, `premises_confirmed_by`, `premises_notes`) are
 *   strictly separated into independent endpoints and never mutate each other.
 */

import crypto from 'node:crypto';
import express, { type Response, type Router } from 'express';
import {
  MAX_PRICE_LIST_BYTES,
  buildPosterQrConfig,
  canPublishPriceList,
  detectPriceListMimeType,
  extensionForPriceListMime,
  sanitizeDisplayFileName,
  validatePriceListCreateInput,
  validatePriceListPatchInput,
  type PriceListStatus,
} from '../shared/qrAndPriceListHelpers.js';
import { authorizeCapability } from './authz.js';
import {
  requireAuthenticatedActor,
  type AuthenticatedRequest,
} from './authMiddleware.js';
import { resolveRequestSiteUrl } from './env.js';
import { MAX_PUBLIC_SIGNED_URL_SECONDS, validateTenantStoragePath } from './mediaAccess.js';
import { syncConfirmedPriceListItemsToCatalogue } from './priceListImportRoutes.js';
import { isValidUuid, sanitizeSupabaseErrorMessage } from './routeHelpers.js';
import { getSupabaseAdminClient } from './supabase.js';

const PRICE_LIST_BUCKET = 'price-list-docs';

const PRICE_LIST_SELECT =
  'id, pharmacy_id, title, source_name, file_path, file_original_name, file_mime_type, file_size_bytes, effective_date, notes, status, published_at, published_by, premises_confirmed_at, premises_confirmed_by, premises_notes, created_by, created_at, updated_at';

interface PriceListDbRow {
  id: string;
  pharmacy_id: string;
  title: string;
  source_name: string | null;
  file_path: string | null;
  file_original_name: string | null;
  file_mime_type: string | null;
  file_size_bytes: number | null;
  effective_date: string | null;
  notes: string | null;
  status: PriceListStatus;
  published_at: string | null;
  published_by: string | null;
  premises_confirmed_at: string | null;
  premises_confirmed_by: string | null;
  premises_notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const rawDocumentParser = express.raw({
  type: [
    'application/pdf',
    'text/csv',
    'application/csv',
    'text/plain',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'application/octet-stream',
  ],
  limit: MAX_PRICE_LIST_BYTES,
});

function logRouteFailure(route: string, step: string, err: unknown): void {
  const rec = err && typeof err === 'object' ? (err as Record<string, unknown>) : {};
  console.error('[qrAndPriceListRoutes]', {
    route,
    step,
    code: typeof rec.code === 'string' ? rec.code : undefined,
    statusCode:
      typeof rec.statusCode === 'string' || typeof rec.statusCode === 'number'
        ? rec.statusCode
        : undefined,
    message: typeof rec.message === 'string' ? rec.message.slice(0, 240) : 'Unknown error',
  });
}

async function resolveProfileNames(
  admin: NonNullable<ReturnType<typeof getSupabaseAdminClient>>,
  userIds: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(userIds.filter((id): id is string => Boolean(id))));
  const map = new Map<string, string>();
  if (uniqueIds.length === 0) return map;

  const { data } = await admin
    .from('profiles')
    .select('id, full_name, email')
    .in('id', uniqueIds);

  for (const row of (data ?? []) as Array<{
    id: string;
    full_name: string | null;
    email: string | null;
  }>) {
    map.set(row.id, row.full_name?.trim() || row.email?.trim() || 'Staff member');
  }
  return map;
}

function enrichPriceListRow(row: PriceListDbRow, names: Map<string, string>) {
  return {
    ...row,
    has_document: Boolean(row.file_path),
    published_by_name: row.published_by ? names.get(row.published_by) ?? 'Staff member' : null,
    premises_confirmed_by_name: row.premises_confirmed_by
      ? names.get(row.premises_confirmed_by) ?? 'Staff member'
      : null,
  };
}

function requireValidPharmacyAndCapability(
  capability:
    | 'pharmacy:view'
    | 'qr:download'
    | 'qr:generate'
    | 'price_list:draft'
    | 'price_list:publish'
    | 'price_list:delete'
) {
  return (req: AuthenticatedRequest, res: Response, next: express.NextFunction) => {
    const pharmacyId = req.params.pharmacyId ?? '';
    if (!isValidUuid(pharmacyId)) {
      res.status(400).json({ error: 'Invalid pharmacy identifier.' });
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

export function registerQrAndPriceListRoutes(router: Router): void {
  // ---------------------------------------------------------------------------
  // QR code preview & A4 counter poster configuration
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/pharmacies/:pharmacyId/qr',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('qr:download'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const actor = req.actor!;
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Database is not configured.' });
        return;
      }

      const { data: pharmacy, error } = await admin
        .from('pharmacies')
        .select(
          'id, name, slug, qr_code, pharmacy_type, address_line1, address_line2, locality, city, district, state, postal_code, phone, is_published, is_demo'
        )
        .eq('id', pharmacyId)
        .maybeSingle<{
          id: string;
          name: string;
          slug: string;
          qr_code: string | null;
          pharmacy_type: 'retail' | 'hospital';
          address_line1: string | null;
          address_line2: string | null;
          locality: string | null;
          city: string;
          district: string | null;
          state: string;
          postal_code: string | null;
          phone: string | null;
          is_published: boolean;
          is_demo: boolean;
        }>();

      if (error || !pharmacy) {
        if (error) logRouteFailure('GET /qr', 'select_pharmacy', error);
        res.status(error ? 500 : 404).json({
          error: error ? 'Unable to load pharmacy QR details.' : 'Pharmacy not found.',
        });
        return;
      }

      const site = resolveRequestSiteUrl(req.headers);
      const fallbackHost =
        typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host'].split(',')[0]?.trim()
          : typeof req.headers.host === 'string'
            ? req.headers.host.trim()
            : '';
      const fallbackProto =
        typeof req.headers['x-forwarded-proto'] === 'string'
          ? req.headers['x-forwarded-proto'].split(',')[0]?.trim()
          : 'https';
      const resolvedSiteOrigin =
        site.url ?? (fallbackHost ? `${fallbackProto === 'http' ? 'http' : 'https'}://${fallbackHost}` : 'http://localhost:3000');

      const poster = buildPosterQrConfig({
        qrCode: pharmacy.qr_code,
        slug: pharmacy.slug,
        siteOrigin: resolvedSiteOrigin,
        isProductionReady: site.isProductionReady && Boolean(site.url),
      });

      const canGenerate = authorizeCapability(actor, 'qr:generate', { pharmacyId }).allowed;

      res.json({
        pharmacy,
        poster,
        site: {
          url: site.url,
          source: site.source,
          isProductionReady: site.isProductionReady,
          warning: site.warning,
        },
        canGenerate,
      });
    }
  );

  // ---------------------------------------------------------------------------
  // Price lists: list
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/pharmacies/:pharmacyId/price-lists',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('pharmacy:view'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Database is not configured.' });
        return;
      }

      const { data, error } = await admin
        .from('price_lists')
        .select(PRICE_LIST_SELECT)
        .eq('pharmacy_id', pharmacyId)
        .order('effective_date', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false });

      if (error) {
        logRouteFailure('GET /price-lists', 'select', error);
        res.status(500).json({ error: sanitizeSupabaseErrorMessage(error, 'Failed to load price lists.') });
        return;
      }

      const rows = (data ?? []) as PriceListDbRow[];
      const names = await resolveProfileNames(
        admin,
        rows.flatMap((r) => [r.published_by, r.premises_confirmed_by])
      );

      // Load optional import-review summary counts (gracefully null if Migration 0008 not applied yet)
      const importCounts = new Map<
        string,
        { total: number; pending: number; confirmed: number; skipped: number }
      >();
      let importMigrationReady = true;
      if (rows.length > 0) {
        const { data: itemRows, error: itemErr } = await admin
          .from('price_list_items')
          .select('price_list_id, review_status')
          .eq('pharmacy_id', pharmacyId)
          .in(
            'price_list_id',
            rows.map((r) => r.id)
          );
        if (itemErr) {
          importMigrationReady = false;
        } else {
          for (const item of (itemRows ?? []) as Array<{
            price_list_id: string;
            review_status: 'pending' | 'confirmed' | 'skipped';
          }>) {
            const cur = importCounts.get(item.price_list_id) ?? {
              total: 0,
              pending: 0,
              confirmed: 0,
              skipped: 0,
            };
            cur.total += 1;
            cur[item.review_status] += 1;
            importCounts.set(item.price_list_id, cur);
          }
        }
      }

      res.json({
        importMigrationReady,
        priceLists: rows.map((row) => ({
          ...enrichPriceListRow(row, names),
          import_summary: importMigrationReady
            ? importCounts.get(row.id) ?? { total: 0, pending: 0, confirmed: 0, skipped: 0 }
            : null,
        })),
      });
    }
  );

  // ---------------------------------------------------------------------------
  // Price lists: create draft metadata record
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/price-lists',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('price_list:draft'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const actor = req.actor!;
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Database is not configured.' });
        return;
      }

      const validated = validatePriceListCreateInput(
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {}
      );
      if (!validated.ok) {
        res.status(400).json({ error: validated.error });
        return;
      }

      const { data: inserted, error } = await admin
        .from('price_lists')
        .insert({
          pharmacy_id: pharmacyId,
          title: validated.data.title,
          source_name: validated.data.source_name,
          effective_date: validated.data.effective_date,
          notes: validated.data.notes,
          status: 'draft',
          created_by: actor.userId,
        })
        .select(PRICE_LIST_SELECT)
        .single<PriceListDbRow>();

      if (error || !inserted) {
        logRouteFailure('POST /price-lists', 'insert', error);
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(error, 'Could not create price list draft.'),
        });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action: 'price_list_created',
        entity_type: 'price_list',
        entity_id: inserted.id,
        after_data: {
          title: inserted.title,
          source_name: inserted.source_name,
          effective_date: inserted.effective_date,
          status: inserted.status,
        },
      });

      res.status(201).json({ priceList: enrichPriceListRow(inserted, new Map()) });
    }
  );

  // ---------------------------------------------------------------------------
  // Price lists: upload/replace private document (PDF, XLSX, XLS, CSV, max 10 MB)
  // Authorization strictly precedes express.raw() buffering.
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/price-lists/:id/file',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('price_list:draft'),
    (req: AuthenticatedRequest, res: Response, next: express.NextFunction) => {
      const id = req.params.id ?? '';
      if (!isValidUuid(id)) {
        res.status(400).json({ error: 'Invalid price list identifier.' });
        return;
      }
      rawDocumentParser(req, res, (err: unknown) => {
        if (err) {
          const status = (err as { status?: number }).status;
          if (status === 413) {
            res.status(413).json({ error: 'File must be 10 MB or smaller.' });
            return;
          }
          res.status(400).json({
            error: 'Upload a valid PDF, XLSX, XLS, or CSV file (max 10 MB).',
          });
          return;
        }
        next();
      });
    },
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const id = req.params.id!;
      const actor = req.actor!;
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Storage service is not configured.' });
        return;
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Upload a PDF, XLSX, XLS, or CSV file (max 10 MB).' });
        return;
      }
      if (req.body.length > MAX_PRICE_LIST_BYTES) {
        res.status(413).json({ error: 'File must be 10 MB or smaller.' });
        return;
      }

      const rawHeaderName =
        typeof req.headers['x-file-name'] === 'string' ? req.headers['x-file-name'] : '';
      let decodedFileName = rawHeaderName;
      try {
        decodedFileName = rawHeaderName ? decodeURIComponent(rawHeaderName) : '';
      } catch {
        decodedFileName = rawHeaderName;
      }
      const displayFileName = sanitizeDisplayFileName(decodedFileName);
      const declaredMime =
        typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : '';

      const detectedMime = detectPriceListMimeType(req.body, declaredMime, displayFileName);
      if (!detectedMime) {
        res.status(400).json({
          error:
            'Only genuine PDF, XLSX, XLS, or CSV files are allowed. HTML, SVG, scripts, and disguised files are rejected.',
        });
        return;
      }

      const { data: existing, error: fetchError } = await admin
        .from('price_lists')
        .select(PRICE_LIST_SELECT)
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle<PriceListDbRow>();

      if (fetchError || !existing) {
        res.status(fetchError ? 500 : 404).json({
          error: fetchError ? 'Could not verify price list record.' : 'Price list not found.',
        });
        return;
      }

      const ext = extensionForPriceListMime(detectedMime);
      const objectPath = `${pharmacyId}/${crypto.randomUUID()}.${ext}`;

      const { error: uploadError } = await admin.storage
        .from(PRICE_LIST_BUCKET)
        .upload(objectPath, req.body, {
          contentType: detectedMime,
          upsert: false,
        });

      if (uploadError) {
        logRouteFailure('POST /price-lists/:id/file', 'storage_upload', uploadError);
        res.status(500).json({ error: 'Failed to store the document privately.' });
        return;
      }

      const { data: updated, error: updateError } = await admin
        .from('price_lists')
        .update({
          file_path: objectPath,
          file_original_name: displayFileName,
          file_mime_type: detectedMime,
          file_size_bytes: req.body.length,
        })
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .select(PRICE_LIST_SELECT)
        .single<PriceListDbRow>();

      if (updateError || !updated) {
        // Roll back newly uploaded object so we do not leave orphan files in Storage
        await admin.storage.from(PRICE_LIST_BUCKET).remove([objectPath]).catch(() => undefined);
        logRouteFailure('POST /price-lists/:id/file', 'db_update', updateError);
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Failed to save uploaded document metadata.'),
        });
        return;
      }

      // Remove previous private file after DB update succeeds
      if (existing.file_path && existing.file_path !== objectPath) {
        const oldCheck = validateTenantStoragePath(PRICE_LIST_BUCKET, pharmacyId, existing.file_path, {
          isPublicRequest: false,
        });
        if (oldCheck.valid) {
          await admin.storage.from(PRICE_LIST_BUCKET).remove([existing.file_path]).catch(() => undefined);
        }
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action: 'price_list_file_uploaded',
        entity_type: 'price_list',
        entity_id: id,
        before_data: {
          file_original_name: existing.file_original_name,
          file_mime_type: existing.file_mime_type,
        },
        after_data: {
          file_original_name: updated.file_original_name,
          file_mime_type: updated.file_mime_type,
          file_size_bytes: updated.file_size_bytes,
        },
      });

      const names = await resolveProfileNames(admin, [
        updated.published_by,
        updated.premises_confirmed_by,
      ]);

      res.json({ priceList: enrichPriceListRow(updated, names) });
    }
  );

  // ---------------------------------------------------------------------------
  // Price lists: direct-to-Storage signed upload flow (supports up to 10 MB
  // even behind Vercel's 4.5 MB serverless request body limit).
  // Step 1: issue a signed upload URL for a server-generated UUID path.
  // Step 2: verify real bytes/magic header/size from Storage before saving DB row.
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/price-lists/:id/file/upload-url',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('price_list:draft'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const id = req.params.id ?? '';
      if (!isValidUuid(id)) {
        res.status(400).json({ error: 'Invalid price list identifier.' });
        return;
      }
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Storage service is not configured.' });
        return;
      }

      const body =
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const fileName = sanitizeDisplayFileName(
        typeof body.fileName === 'string' ? body.fileName : ''
      );
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
      const sizeBytes = typeof body.sizeBytes === 'number' ? body.sizeBytes : NaN;

      if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_PRICE_LIST_BYTES) {
        res.status(400).json({ error: 'File must be between 1 byte and 10 MB.' });
        return;
      }

      const allowedExts: Record<string, 'pdf' | 'csv' | 'xlsx' | 'xls'> = {
        'application/pdf': 'pdf',
        'text/csv': 'csv',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
        'application/vnd.ms-excel': 'xls',
      };
      const lowerName = fileName.toLowerCase();
      const ext =
        allowedExts[mimeType] ??
        (lowerName.endsWith('.pdf')
          ? 'pdf'
          : lowerName.endsWith('.csv')
            ? 'csv'
            : lowerName.endsWith('.xlsx')
              ? 'xlsx'
              : lowerName.endsWith('.xls')
                ? 'xls'
                : null);

      if (!ext) {
        res.status(400).json({
          error: 'Only PDF, XLSX, XLS, or CSV files are allowed.',
        });
        return;
      }

      const { data: existing, error: fetchError } = await admin
        .from('price_lists')
        .select('id')
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle<{ id: string }>();

      if (fetchError || !existing) {
        res.status(fetchError ? 500 : 404).json({
          error: fetchError ? 'Could not verify price list record.' : 'Price list not found.',
        });
        return;
      }

      const objectPath = `${pharmacyId}/${crypto.randomUUID()}.${ext}`;
      const { data: signed, error: signErr } = await admin.storage
        .from(PRICE_LIST_BUCKET)
        .createSignedUploadUrl(objectPath);

      if (signErr || !signed?.signedUrl) {
        logRouteFailure('POST /price-lists/:id/file/upload-url', 'create_signed_upload_url', signErr);
        res.status(500).json({ error: 'Could not prepare secure upload link.' });
        return;
      }

      res.json({
        path: objectPath,
        signedUrl: signed.signedUrl,
        token: signed.token,
        displayFileName: fileName,
      });
    }
  );

  router.post(
    '/admin/pharmacies/:pharmacyId/price-lists/:id/file/confirm',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('price_list:draft'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const id = req.params.id ?? '';
      if (!isValidUuid(id)) {
        res.status(400).json({ error: 'Invalid price list identifier.' });
        return;
      }
      const actor = req.actor!;
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Storage service is not configured.' });
        return;
      }

      const body =
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const objectPath = typeof body.path === 'string' ? body.path.trim() : '';
      const displayFileName = sanitizeDisplayFileName(
        typeof body.fileName === 'string' ? body.fileName : ''
      );
      const declaredMime = typeof body.mimeType === 'string' ? body.mimeType : '';

      const pathCheck = validateTenantStoragePath(PRICE_LIST_BUCKET, pharmacyId, objectPath, {
        isPublicRequest: false,
      });
      if (!pathCheck.valid) {
        res.status(400).json({ error: pathCheck.reason ?? 'Invalid upload path.' });
        return;
      }

      const { data: existing, error: fetchError } = await admin
        .from('price_lists')
        .select(PRICE_LIST_SELECT)
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle<PriceListDbRow>();

      if (fetchError || !existing) {
        await admin.storage.from(PRICE_LIST_BUCKET).remove([objectPath]).catch(() => undefined);
        res.status(fetchError ? 500 : 404).json({
          error: fetchError ? 'Could not verify price list record.' : 'Price list not found.',
        });
        return;
      }

      const { data: blob, error: dlErr } = await admin.storage
        .from(PRICE_LIST_BUCKET)
        .download(objectPath);

      if (dlErr || !blob) {
        res.status(400).json({ error: 'Uploaded file could not be verified in private storage.' });
        return;
      }

      const fileBuffer = Buffer.from(await blob.arrayBuffer());
      if (fileBuffer.length === 0 || fileBuffer.length > MAX_PRICE_LIST_BYTES) {
        await admin.storage.from(PRICE_LIST_BUCKET).remove([objectPath]).catch(() => undefined);
        res.status(400).json({ error: 'File must be between 1 byte and 10 MB.' });
        return;
      }

      const detectedMime = detectPriceListMimeType(fileBuffer, declaredMime, displayFileName);
      if (!detectedMime) {
        await admin.storage.from(PRICE_LIST_BUCKET).remove([objectPath]).catch(() => undefined);
        res.status(400).json({
          error:
            'Only genuine PDF, XLSX, XLS, or CSV files are allowed. HTML, SVG, scripts, and disguised files are rejected.',
        });
        return;
      }

      const { data: updated, error: updateError } = await admin
        .from('price_lists')
        .update({
          file_path: objectPath,
          file_original_name: displayFileName,
          file_mime_type: detectedMime,
          file_size_bytes: fileBuffer.length,
        })
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .select(PRICE_LIST_SELECT)
        .single<PriceListDbRow>();

      if (updateError || !updated) {
        await admin.storage.from(PRICE_LIST_BUCKET).remove([objectPath]).catch(() => undefined);
        logRouteFailure('POST /price-lists/:id/file/confirm', 'db_update', updateError);
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Failed to save uploaded document metadata.'),
        });
        return;
      }

      if (existing.file_path && existing.file_path !== objectPath) {
        const oldCheck = validateTenantStoragePath(PRICE_LIST_BUCKET, pharmacyId, existing.file_path, {
          isPublicRequest: false,
        });
        if (oldCheck.valid) {
          await admin.storage.from(PRICE_LIST_BUCKET).remove([existing.file_path]).catch(() => undefined);
        }
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action: 'price_list_file_uploaded',
        entity_type: 'price_list',
        entity_id: id,
        before_data: {
          file_original_name: existing.file_original_name,
          file_mime_type: existing.file_mime_type,
        },
        after_data: {
          file_original_name: updated.file_original_name,
          file_mime_type: updated.file_mime_type,
          file_size_bytes: updated.file_size_bytes,
          upload_mode: 'signed_direct',
        },
      });

      const names = await resolveProfileNames(admin, [
        updated.published_by,
        updated.premises_confirmed_by,
      ]);

      res.json({ priceList: enrichPriceListRow(updated, names) });
    }
  );

  // ---------------------------------------------------------------------------
  // Price lists: staff private download (60s signed URL)
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/pharmacies/:pharmacyId/price-lists/:id/download',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('pharmacy:view'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const id = req.params.id ?? '';
      if (!isValidUuid(id)) {
        res.status(400).json({ error: 'Invalid price list identifier.' });
        return;
      }
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Storage service is not configured.' });
        return;
      }

      const { data: row, error } = await admin
        .from('price_lists')
        .select('id, pharmacy_id, title, file_path, file_original_name')
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle<{
          id: string;
          pharmacy_id: string;
          title: string;
          file_path: string | null;
          file_original_name: string | null;
        }>();

      if (error || !row || !row.file_path) {
        res.status(error ? 500 : 404).json({
          error: error ? 'Could not prepare download.' : 'No file is attached to this price list.',
        });
        return;
      }

      const pathCheck = validateTenantStoragePath(PRICE_LIST_BUCKET, pharmacyId, row.file_path, {
        isPublicRequest: false,
      });
      if (!pathCheck.valid) {
        res.status(403).json({ error: pathCheck.reason ?? 'Invalid file path.' });
        return;
      }

      const { data: signed, error: signError } = await admin.storage
        .from(PRICE_LIST_BUCKET)
        .createSignedUrl(row.file_path, MAX_PUBLIC_SIGNED_URL_SECONDS, {
          download: row.file_original_name || true,
        });

      if (signError || !signed?.signedUrl) {
        logRouteFailure('GET /price-lists/:id/download', 'sign_url', signError);
        res.status(500).json({ error: 'Could not generate a temporary download link.' });
        return;
      }

      res.json({
        signedUrl: signed.signedUrl,
        expiresIn: MAX_PUBLIC_SIGNED_URL_SECONDS,
        title: row.title,
      });
    }
  );

  // ---------------------------------------------------------------------------
  // Price lists: update metadata ONLY (never status / publish / counter display)
  // ---------------------------------------------------------------------------
  router.patch(
    '/admin/pharmacies/:pharmacyId/price-lists/:id',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('price_list:draft'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const id = req.params.id ?? '';
      if (!isValidUuid(id)) {
        res.status(400).json({ error: 'Invalid price list identifier.' });
        return;
      }
      const actor = req.actor!;
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Database is not configured.' });
        return;
      }

      const validated = validatePriceListPatchInput(
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {}
      );
      if (!validated.ok) {
        res.status(400).json({ error: validated.error });
        return;
      }

      const { data: existing, error: fetchError } = await admin
        .from('price_lists')
        .select(PRICE_LIST_SELECT)
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle<PriceListDbRow>();

      if (fetchError || !existing) {
        res.status(fetchError ? 500 : 404).json({
          error: fetchError ? 'Could not load price list.' : 'Price list not found.',
        });
        return;
      }

      const { data: updated, error: updateError } = await admin
        .from('price_lists')
        .update(validated.data)
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .select(PRICE_LIST_SELECT)
        .single<PriceListDbRow>();

      if (updateError || !updated) {
        logRouteFailure('PATCH /price-lists/:id', 'update', updateError);
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Failed to update price list details.'),
        });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action: 'price_list_updated',
        entity_type: 'price_list',
        entity_id: id,
        before_data: {
          title: existing.title,
          source_name: existing.source_name,
          effective_date: existing.effective_date,
        },
        after_data: validated.data,
      });

      const names = await resolveProfileNames(admin, [
        updated.published_by,
        updated.premises_confirmed_by,
      ]);
      res.json({ priceList: enrichPriceListRow(updated, names) });
    }
  );

  // ---------------------------------------------------------------------------
  // Price lists: online publication status ONLY (Owner / Super Admin)
  // NEVER touches premises_confirmed_at / premises_confirmed_by / premises_notes.
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/price-lists/:id/status',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('price_list:publish'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const id = req.params.id ?? '';
      if (!isValidUuid(id)) {
        res.status(400).json({ error: 'Invalid price list identifier.' });
        return;
      }
      const actor = req.actor!;
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Database is not configured.' });
        return;
      }

      const bodyObj =
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const nextStatus = bodyObj.status ?? null;
      if (nextStatus !== 'draft' && nextStatus !== 'published' && nextStatus !== 'archived') {
        res.status(400).json({ error: 'Status must be draft, published, or archived.' });
        return;
      }

      const { data: existing, error: fetchError } = await admin
        .from('price_lists')
        .select(PRICE_LIST_SELECT)
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle<PriceListDbRow>();

      if (fetchError || !existing) {
        res.status(fetchError ? 500 : 404).json({
          error: fetchError ? 'Could not load price list.' : 'Price list not found.',
        });
        return;
      }

      if (nextStatus === 'published') {
        if (existing.status !== 'published' && bodyObj.confirmPublicDownload !== true) {
          res.status(400).json({
            error:
              'Confirm that the entire file contains no purchase prices, supplier details, or private data before publishing it as publicly downloadable.',
            code: 'public_download_confirmation_required',
          });
          return;
        }
        const pubCheck = canPublishPriceList(existing);
        if (!pubCheck.ok) {
          res.status(400).json({ error: pubCheck.error });
          return;
        }
      }

      const statusPayload: {
        status: PriceListStatus;
        published_at?: string;
        published_by?: string;
      } = { status: nextStatus };
      if (nextStatus === 'published') {
        statusPayload.published_at = new Date().toISOString();
        statusPayload.published_by = actor.userId;
      }

      const { data: updated, error: updateError } = await admin
        .from('price_lists')
        .update(statusPayload)
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .select(PRICE_LIST_SELECT)
        .single<PriceListDbRow>();

      if (updateError || !updated) {
        logRouteFailure('POST /price-lists/:id/status', 'update', updateError);
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(updateError, 'Failed to change price list status.'),
        });
        return;
      }

      let catalogueSync: Awaited<ReturnType<typeof syncConfirmedPriceListItemsToCatalogue>> | null =
        null;
      if (nextStatus === 'published') {
        try {
          catalogueSync = await syncConfirmedPriceListItemsToCatalogue({
            admin,
            pharmacyId,
            priceListId: id,
            actorUserId: actor.userId,
          });
        } catch (syncErr) {
          logRouteFailure('POST /price-lists/:id/status', 'catalogue_sync', syncErr);
          res.status(500).json({
            error:
              'Price list status was updated, but syncing confirmed medicine entries failed. Please retry publishing.',
          });
          return;
        }
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action:
          nextStatus === 'published'
            ? 'price_list_published'
            : nextStatus === 'archived'
              ? 'price_list_archived'
              : 'price_list_moved_to_draft',
        entity_type: 'price_list',
        entity_id: id,
        before_data: { status: existing.status },
        after_data: {
          status: updated.status,
          title: updated.title,
          public_download_confirmed: nextStatus === 'published' ? true : undefined,
          public_download_confirmed_at:
            nextStatus === 'published' ? new Date().toISOString() : undefined,
          catalogueSync: catalogueSync
            ? {
                created: catalogueSync.created,
                linked: catalogueSync.linked,
                skipped: catalogueSync.skipped,
              }
            : undefined,
        },
      });

      const names = await resolveProfileNames(admin, [
        updated.published_by,
        updated.premises_confirmed_by,
      ]);
      res.json({
        priceList: enrichPriceListRow(updated, names),
        catalogueSync,
      });
    }
  );

  // ---------------------------------------------------------------------------
  // Price lists: "displayed at the pharmacy counter" confirmation ONLY (Owner / Super Admin)
  // NEVER touches status / published_at / published_by.
  // ---------------------------------------------------------------------------
  router.post(
    '/admin/pharmacies/:pharmacyId/price-lists/:id/premises-display',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('price_list:publish'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const id = req.params.id ?? '';
      if (!isValidUuid(id)) {
        res.status(400).json({ error: 'Invalid price list identifier.' });
        return;
      }
      const actor = req.actor!;
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Database is not configured.' });
        return;
      }

      const body =
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      if (typeof body.displayed !== 'boolean') {
        res.status(400).json({ error: 'Specify whether this price list is displayed at the counter.' });
        return;
      }
      const rawNotes = typeof body.notes === 'string' ? body.notes.trim() : '';
      if (rawNotes.length > 500) {
        res.status(400).json({ error: 'Counter display note must be 500 characters or fewer.' });
        return;
      }

      const { data: existing, error: fetchError } = await admin
        .from('price_lists')
        .select(PRICE_LIST_SELECT)
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle<PriceListDbRow>();

      if (fetchError || !existing) {
        res.status(fetchError ? 500 : 404).json({
          error: fetchError ? 'Could not load price list.' : 'Price list not found.',
        });
        return;
      }

      const premisesPayload = body.displayed
        ? {
            premises_confirmed_at: new Date().toISOString(),
            premises_confirmed_by: actor.userId,
            premises_notes: rawNotes || null,
          }
        : {
            premises_confirmed_at: null,
            premises_confirmed_by: null,
            premises_notes: null,
          };

      const { data: updated, error: updateError } = await admin
        .from('price_lists')
        .update(premisesPayload)
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .select(PRICE_LIST_SELECT)
        .single<PriceListDbRow>();

      if (updateError || !updated) {
        logRouteFailure('POST /price-lists/:id/premises-display', 'update', updateError);
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(
            updateError,
            'Failed to update counter display confirmation.'
          ),
        });
        return;
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action: body.displayed
          ? 'price_list_premises_confirmed'
          : 'price_list_premises_cleared',
        entity_type: 'price_list',
        entity_id: id,
        before_data: {
          premises_confirmed_at: existing.premises_confirmed_at,
        },
        after_data: {
          title: updated.title,
          premises_confirmed_at: updated.premises_confirmed_at,
          premises_notes: updated.premises_notes,
        },
      });

      const names = await resolveProfileNames(admin, [
        updated.published_by,
        updated.premises_confirmed_by,
      ]);
      res.json({ priceList: enrichPriceListRow(updated, names) });
    }
  );

  // ---------------------------------------------------------------------------
  // Price lists: delete (Owner / Super Admin only)
  // ---------------------------------------------------------------------------
  router.delete(
    '/admin/pharmacies/:pharmacyId/price-lists/:id',
    requireAuthenticatedActor,
    requireValidPharmacyAndCapability('price_list:delete'),
    async (req: AuthenticatedRequest, res: Response) => {
      const pharmacyId = req.params.pharmacyId!;
      const id = req.params.id ?? '';
      if (!isValidUuid(id)) {
        res.status(400).json({ error: 'Invalid price list identifier.' });
        return;
      }
      const actor = req.actor!;
      const admin = getSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Database is not configured.' });
        return;
      }

      const { data: existing, error: fetchError } = await admin
        .from('price_lists')
        .select('id, pharmacy_id, title, file_path, status')
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId)
        .maybeSingle<{
          id: string;
          pharmacy_id: string;
          title: string;
          file_path: string | null;
          status: PriceListStatus;
        }>();

      if (fetchError || !existing) {
        res.status(fetchError ? 500 : 404).json({
          error: fetchError ? 'Could not load price list.' : 'Price list not found.',
        });
        return;
      }

      const { error: deleteError } = await admin
        .from('price_lists')
        .delete()
        .eq('id', id)
        .eq('pharmacy_id', pharmacyId);

      if (deleteError) {
        logRouteFailure('DELETE /price-lists/:id', 'delete', deleteError);
        res.status(500).json({
          error: sanitizeSupabaseErrorMessage(deleteError, 'Failed to delete price list.'),
        });
        return;
      }

      if (existing.file_path) {
        const pathCheck = validateTenantStoragePath(PRICE_LIST_BUCKET, pharmacyId, existing.file_path, {
          isPublicRequest: false,
        });
        if (pathCheck.valid) {
          await admin.storage.from(PRICE_LIST_BUCKET).remove([existing.file_path]).catch(() => undefined);
        }
      }

      await admin.from('activity_logs').insert({
        pharmacy_id: pharmacyId,
        user_id: actor.userId,
        action: 'price_list_deleted',
        entity_type: 'price_list',
        entity_id: id,
        before_data: {
          title: existing.title,
          status: existing.status,
        },
      });

      res.json({ deleted: true, id });
    }
  );
}
