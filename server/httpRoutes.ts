/**
 * Phase 2 Express API routes for the Pharmacy Disclosure Portal.
 *
 * Security model:
 * - Public routes read strictly from explicit public_* views or gatekept signed URLs.
 * - Admin routes verify Supabase JWT via requireAuthenticatedActor and enforce
 *   server-side RBAC + field-level allowlists before touching service-role queries.
 * - Never exposes SUPABASE_SERVICE_ROLE_KEY, stack traces, or raw internal storage paths.
 */

import { Router, type Response } from 'express';
import {
  authorizeCapability,
  isSuperAdmin,
  validateComplianceItemPatch,
  validatePharmacyCreatePayload,
  validatePharmacyProfilePatch,
} from './authz.js';
import {
  loadActorFromToken,
  optionalAuthenticatedActor,
  refreshSupabaseSession,
  requireAuthenticatedActor,
  resolveAuthenticatedSession,
  type AuthenticatedRequest,
} from './authMiddleware.js';
import { getServerEnv, resolveRequestSiteUrl } from './env.js';
import {
  MAX_PUBLIC_SIGNED_URL_SECONDS,
  authorizePublicPriceListDownload,
  validateTenantStoragePath,
} from './mediaAccess.js';
import {
  computeCapabilitiesForPharmacy,
  extractBearerToken,
  isValidPharmacySlug,
  isValidPostalCode,
  isValidUuid,
  normalizePostalCode,
  normalizeSlug,
  pickPharmacyCreateFields,
  pickPharmacyPatchFields,
  sanitizeExternalUrl,
  sanitizeSupabaseErrorMessage,
  sanitizeText,
  summarizeComplianceStatuses,
} from './routeHelpers.js';
import {
  clearSessionCookies,
  ensureCsrfCookie,
  getSessionPayloadFromRequest,
  setSessionCookies,
  verifyCsrfForMutation,
} from './sessionCookies.js';
import {
  validateOperatingHours,
  validateOptionalEmail,
  validateOptionalPhone,
} from '../shared/pharmacyDetailsHelpers.js';
import { sortComplianceItems } from '../shared/stockHelpers.js';
import {
  checkSupabaseReachability,
  getSupabaseAdminClient,
  getSupabaseAnonClient,
  getSupabaseUserClient,
  isClientSupabaseEnvConfigured,
} from './supabase.js';
import { registerStockRoutes } from './stockRoutes.js';
import { registerMedicineScanRoutes } from './medicineScanRoutes.js';
import { registerDetailsRoutes } from './detailsRoutes.js';
import { registerQrAndPriceListRoutes } from './qrAndPriceListRoutes.js';
import { registerPriceListImportRoutes } from './priceListImportRoutes.js';
import { createSlidingWindowRateLimiter, getClientIpKey } from './rateLimiter.js';

const loginIpLimiter = createSlidingWindowRateLimiter({
  limit: 10,
  windowMs: 15 * 60 * 1000, // 10 attempts / 15 min per IP
});
const loginEmailLimiter = createSlidingWindowRateLimiter({
  limit: 10,
  windowMs: 15 * 60 * 1000, // 10 attempts / 15 min per email
});
const publicEndpointLimiter = createSlidingWindowRateLimiter({
  limit: 120,
  windowMs: 60 * 1000, // 120 req / min per IP
});

const PUBLIC_CACHE_CONTROL = 'public, max-age=15, s-maxage=30, stale-while-revalidate=120';
const PUBLIC_CACHE_TTL_MS = 15_000;

interface PublicCacheEntry<T> {
  expiresAt: number;
  value: T;
}

const publicReadCache = new Map<string, PublicCacheEntry<unknown>>();

function getCachedPublicValue<T>(key: string): T | null {
  const entry = publicReadCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    publicReadCache.delete(key);
    return null;
  }
  return entry.value as T;
}

function setCachedPublicValue<T>(key: string, value: T): T {
  if (publicReadCache.size > 100) {
    publicReadCache.clear();
  }
  publicReadCache.set(key, {
    expiresAt: Date.now() + PUBLIC_CACHE_TTL_MS,
    value,
  });
  return value;
}

type AdminSupabase = NonNullable<ReturnType<typeof getSupabaseAdminClient>>;

async function loadPublishedPharmacyDetailByProfile(
  admin: AdminSupabase,
  profile: Record<string, unknown>
) {
  const pharmacyId = profile.id as string;

  const [licencesRes, pharmacistsRes, medicinesRes, priceListsRes, hospitalRes] =
    await Promise.all([
      admin
        .from('public_drug_licences')
        .select('id, licence_number, licence_type, issuing_authority, issued_date, expiry_date')
        .eq('pharmacy_id', pharmacyId)
        .order('licence_type', { ascending: true }),
      admin
        .from('public_pharmacists')
        .select(
          'id, full_name, registration_number, registration_council, designation, qualifications, professional_bio, photo_path, photo_captured_at, has_photo_consent, qualifications_verified, appointment_date, display_order'
        )
        .eq('pharmacy_id', pharmacyId)
        .order('display_order', { ascending: true }),
      admin
        .from('public_medicines_latest')
        .select(
          'id, medicine_id, medicine_name, brand_name, generic_name, manufacturer_name, strength, dosage_form, category, pack_unit, mrp, availability_status, public_quantity, is_featured, image_path, stock_updated_at'
        )
        .eq('pharmacy_id', pharmacyId)
        .order('is_featured', { ascending: false })
        .order('medicine_name', { ascending: true }),
      admin
        .from('public_price_lists')
        .select(
          'id, title, source_name, has_document, file_mime_type, effective_date, published_at, premises_display_confirmed, premises_confirmed_at'
        )
        .eq('pharmacy_id', pharmacyId)
        .order('effective_date', { ascending: false }),
      profile.pharmacy_type === 'hospital' && profile.hospital_pricing_published === true
        ? admin
            .from('public_hospital_pricing')
            .select('id, manufacturer_name, brand_name, generic_name, pack_unit, ptr, ptc, effective_date')
            .eq('pharmacy_id', pharmacyId)
            .order('generic_name', { ascending: true })
        : Promise.resolve({ data: [], error: null }),
    ]);

  const subError =
    licencesRes.error ||
    pharmacistsRes.error ||
    medicinesRes.error ||
    priceListsRes.error ||
    hospitalRes.error;

  if (subError) {
    return null;
  }

  return {
    profile,
    licences: licencesRes.data ?? [],
    pharmacists: pharmacistsRes.data ?? [],
    medicines: medicinesRes.data ?? [],
    priceLists: priceListsRes.data ?? [],
    hospitalPricing: hospitalRes.data ?? [],
  };
}

export function createApiRouter(): Router {
  const router = Router();

  // Baseline security headers for API responses
  router.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Abuse protection for public directory, QR lookup, download, and media endpoints
  router.use(['/public', '/media'], (req, res, next) => {
    const decision = publicEndpointLimiter.check(getClientIpKey(req));
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
      });
      return;
    }
    next();
  });

  // ---------------------------------------------------------------------------
  // Health & configuration readiness (safe non-secret summary)
  // ---------------------------------------------------------------------------
  router.get('/health', async (req, res: Response) => {
    const env = getServerEnv();
    const site = resolveRequestSiteUrl(req.headers);
    const db = await checkSupabaseReachability();

    res.json({
      ok: true,
      serverTime: new Date().toISOString(),
      supabase: {
        backendConfigured: env.isSupabaseConfigured,
        clientConfigured: isClientSupabaseEnvConfigured(),
        reachable: db.reachable,
        schemaReady: db.schemaReady,
      },
      site: {
        source: site.source,
        isProductionReady: site.isProductionReady,
        canGeneratePermanentQr: site.canGeneratePermanentQr,
        warning: site.warning,
      },
    });
  });

  // ---------------------------------------------------------------------------
  // Server-managed HTTP-only cookie authentication + CSRF protection
  // ---------------------------------------------------------------------------
  async function buildSessionProfilePayload(
    actor: NonNullable<AuthenticatedRequest['actor']>,
    fullName: string | null,
    csrfToken: string
  ) {
    const admin = getSupabaseAdminClient();
    const superAdmin = isSuperAdmin(actor);
    const assignedPharmacyIds = actor.roles
      .filter((r) => r.isActive && r.pharmacyId)
      .map((r) => r.pharmacyId as string);

    let pharmacyRows: Array<{
      id: string;
      slug: string;
      name: string;
      pharmacy_type: 'retail' | 'hospital';
      city: string;
      state: string;
      is_published: boolean;
      published_at: string | null;
      hospital_pricing_published: boolean;
      is_demo: boolean;
    }> = [];

    if (admin && superAdmin) {
      const { data } = await admin
        .from('pharmacies')
        .select(
          'id, slug, name, pharmacy_type, city, state, is_published, published_at, hospital_pricing_published, is_demo'
        )
        .order('name', { ascending: true });
      pharmacyRows = (data ?? []) as typeof pharmacyRows;
    } else if (admin && assignedPharmacyIds.length > 0) {
      const { data } = await admin
        .from('pharmacies')
        .select(
          'id, slug, name, pharmacy_type, city, state, is_published, published_at, hospital_pricing_published, is_demo'
        )
        .in('id', assignedPharmacyIds)
        .order('name', { ascending: true });
      pharmacyRows = (data ?? []) as typeof pharmacyRows;
    }

    const capabilitiesByPharmacy: Record<string, string[]> = {};
    for (const pharmacy of pharmacyRows) {
      capabilitiesByPharmacy[pharmacy.id] = computeCapabilitiesForPharmacy(actor, pharmacy.id);
    }

    return {
      user: {
        id: actor.userId,
        email: actor.email,
        fullName: fullName ?? actor.email.split('@')[0],
        isActive: actor.isActive,
      },
      isSuperAdmin: superAdmin,
      roles: actor.roles,
      pharmacies: pharmacyRows,
      globalCapabilities: computeCapabilitiesForPharmacy(actor, null),
      capabilitiesByPharmacy,
      csrfToken,
    };
  }

  router.post('/auth/login', async (req: AuthenticatedRequest, res: Response) => {
    const csrfCheck = verifyCsrfForMutation(req, { requireToken: false });
    if (!csrfCheck.ok) {
      res.status(403).json({ error: csrfCheck.reason ?? 'CSRF verification failed.' });
      return;
    }

    const anon = getSupabaseAnonClient();
    const admin = getSupabaseAdminClient();
    if (!anon || !admin) {
      res.status(503).json({ error: 'Database sign-in credentials are not configured yet.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    const ipLimit = loginIpLimiter.check(`ip:${getClientIpKey(req)}`);
    if (!ipLimit.allowed) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSeconds));
      res.status(429).json({
        error: 'Too many sign-in attempts from this network. Please wait and try again.',
      });
      return;
    }

    if (!email || !email.includes('@') || email.length > 200) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    const emailLimit = loginEmailLimiter.check(`email:${email}`);
    if (!emailLimit.allowed) {
      res.setHeader('Retry-After', String(emailLimit.retryAfterSeconds));
      res.status(429).json({
        error: 'Too many sign-in attempts for this account. Please wait and try again.',
      });
      return;
    }
    if (!password || password.length > 512) {
      res.status(400).json({ error: 'Enter your password.' });
      return;
    }

    const { data, error } = await anon.auth.signInWithPassword({ email, password });
    if (error || !data?.session?.access_token || !data.session.refresh_token) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const resolved = await loadActorFromToken(data.session.access_token);
    if (!resolved.actor || resolved.status !== 200) {
      const userClient = getSupabaseUserClient(data.session.access_token);
      await userClient?.auth.signOut().catch(() => {});
      clearSessionCookies(res, req);
      res.status(resolved.status).json({ error: resolved.error ?? 'Account is not authorized.' });
      return;
    }

    const expiresAt =
      typeof data.session.expires_at === 'number' && Number.isFinite(data.session.expires_at)
        ? data.session.expires_at
        : Math.floor(Date.now() / 1000) + (data.session.expires_in ?? 3600);

    const csrfToken = setSessionCookies(res, req, {
      at: data.session.access_token,
      rt: data.session.refresh_token,
      exp: expiresAt,
      iat: Date.now(),
    });

    const payload = await buildSessionProfilePayload(resolved.actor, resolved.fullName, csrfToken);
    res.json(payload);
  });

  router.post('/auth/refresh', async (req: AuthenticatedRequest, res: Response) => {
    const csrfCheck = verifyCsrfForMutation(req, { requireToken: true });
    if (!csrfCheck.ok) {
      res.status(403).json({ error: csrfCheck.reason ?? 'CSRF verification failed.' });
      return;
    }

    const existing = getSessionPayloadFromRequest(req);
    if (!existing) {
      clearSessionCookies(res, req);
      res.status(401).json({ error: 'No active sign-in session found.' });
      return;
    }

    const refreshed = await refreshSupabaseSession(existing.rt);
    if (!refreshed) {
      clearSessionCookies(res, req);
      res.status(401).json({ error: 'Your sign-in session has expired. Please sign in again.' });
      return;
    }

    const resolved = await loadActorFromToken(refreshed.accessToken);
    if (!resolved.actor || resolved.status !== 200) {
      clearSessionCookies(res, req);
      res.status(resolved.status).json({ error: resolved.error ?? 'Authentication required.' });
      return;
    }

    const csrfToken = setSessionCookies(res, req, {
      at: refreshed.accessToken,
      rt: refreshed.refreshToken,
      exp: refreshed.expiresAt,
      iat: existing.iat,
    });

    const payload = await buildSessionProfilePayload(resolved.actor, resolved.fullName, csrfToken);
    res.json(payload);
  });

  router.post('/auth/logout', async (req: AuthenticatedRequest, res: Response) => {
    const hasBearer = Boolean(extractBearerToken(req.headers.authorization));
    const existing = getSessionPayloadFromRequest(req);

    if (!hasBearer && existing) {
      const csrfCheck = verifyCsrfForMutation(req, { requireToken: false });
      if (!csrfCheck.ok) {
        res.status(403).json({ error: csrfCheck.reason ?? 'CSRF verification failed.' });
        return;
      }
    }

    const tokenToRevoke = extractBearerToken(req.headers.authorization) ?? existing?.at ?? null;
    if (tokenToRevoke) {
      const userClient = getSupabaseUserClient(tokenToRevoke);
      await userClient?.auth.signOut().catch(() => {});
    }

    clearSessionCookies(res, req);
    res.json({ ok: true });
  });

  // Quiet session check for SPA boot on public pages (avoids noisy 401 console errors)
  router.get('/auth/session', async (req: AuthenticatedRequest, res: Response) => {
    const resolved = await resolveAuthenticatedSession(req, res);
    if (!resolved.actor || !resolved.accessToken || resolved.status !== 200) {
      res.json({ authenticated: false });
      return;
    }

    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.json({ authenticated: false });
      return;
    }

    const csrfToken = req.csrfToken ?? ensureCsrfCookie(res, req);
    const payload = await buildSessionProfilePayload(resolved.actor, resolved.fullName, csrfToken);
    res.json({ authenticated: true, ...payload });
  });

  router.get('/auth/me', async (req: AuthenticatedRequest, res: Response) => {
    const resolved = await resolveAuthenticatedSession(req, res);
    if (!resolved.actor || !resolved.accessToken || resolved.status !== 200) {
      res.status(resolved.status).json({ error: resolved.error ?? 'Authentication required.' });
      return;
    }

    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'Database connection is not configured.' });
      return;
    }

    const csrfToken = req.csrfToken ?? ensureCsrfCookie(res, req);
    const payload = await buildSessionProfilePayload(resolved.actor, resolved.fullName, csrfToken);
    res.json(payload);
  });

  // ---------------------------------------------------------------------------
  // Public Directory & Disclosure Views (ONLY published pharmacies via views)
  // ---------------------------------------------------------------------------
  router.get('/public/pharmacies', async (_req, res: Response) => {
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.json({ configured: false, pharmacies: [] });
      return;
    }

    const cached = getCachedPublicValue<unknown[]>('directory');
    if (cached) {
      res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL);
      res.json({ configured: true, pharmacies: cached });
      return;
    }

    const { data, error } = await admin
      .from('public_pharmacy_profile')
      .select(
        'id, slug, name, pharmacy_type, licence_holder_name, locality, city, district, state, postal_code, phone, introduction, operating_hours, logo_path, hospital_pricing_published, is_primary, is_published, published_at, is_demo, last_stock_published_at'
      )
      .order('is_primary', { ascending: false })
      .order('name', { ascending: true });

    if (error) {
      res.status(503).json({
        configured: true,
        error: 'Unable to load published pharmacies right now.',
        pharmacies: [],
      });
      return;
    }

    const pharmacies = data ?? [];
    setCachedPublicValue('directory', pharmacies);
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL);
    res.json({
      configured: true,
      pharmacies,
    });
  });

  router.get('/public/primary', async (_req, res: Response) => {
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.json({ configured: false, detail: null });
      return;
    }

    const cached = getCachedPublicValue<Record<string, unknown> | null>('primary_detail');
    if (cached !== null) {
      res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL);
      res.json({ configured: true, detail: cached });
      return;
    }

    const { data: profile, error: profileError } = await admin
      .from('public_pharmacy_profile')
      .select('*')
      .order('is_primary', { ascending: false })
      .order('name', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (profileError) {
      res.status(503).json({
        configured: true,
        error: 'Unable to load published pharmacy details right now.',
      });
      return;
    }

    if (!profile) {
      res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL);
      res.json({ configured: true, detail: null });
      return;
    }

    const detail = await loadPublishedPharmacyDetailByProfile(
      admin,
      profile as Record<string, unknown>
    );
    if (!detail) {
      res.status(503).json({
        error: 'Unable to load complete pharmacy disclosure right now. Please try again.',
      });
      return;
    }

    const slug = typeof profile.slug === 'string' ? profile.slug : '';
    setCachedPublicValue('primary_detail', detail);
    if (slug) {
      setCachedPublicValue(`slug:${slug}`, detail);
    }
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL);
    res.json({ configured: true, detail });
  });

  router.get('/public/qr/:code', async (req, res: Response) => {
    const rawCode = (req.params.code ?? '').trim();
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(rawCode)) {
      res.status(400).json({ error: 'Invalid QR code.' });
      return;
    }

    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'Database connection is not configured yet.' });
      return;
    }

    const { data, error } = await admin
      .from('public_pharmacy_profile')
      .select('slug, name, qr_code')
      .eq('qr_code', rawCode)
      .maybeSingle<{ slug: string; name: string; qr_code: string }>();

    if (error) {
      res.status(503).json({ error: 'Unable to look up this QR code right now. Please try again.' });
      return;
    }

    if (!data) {
      res.status(404).json({ error: 'No published pharmacy matches this QR code.' });
      return;
    }

    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL);
    res.json({
      slug: data.slug,
      name: data.name,
      qr_code: data.qr_code,
    });
  });

  router.get('/public/pharmacies/:slug', async (req, res: Response) => {
    const rawSlug = req.params.slug ?? '';
    if (!isValidPharmacySlug(rawSlug)) {
      res.status(400).json({ error: 'Invalid pharmacy URL slug.' });
      return;
    }

    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'Database connection is not configured yet.' });
      return;
    }

    const slug = normalizeSlug(rawSlug);
    const cached = getCachedPublicValue<Record<string, unknown>>(`slug:${slug}`);
    if (cached) {
      res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL);
      res.json(cached);
      return;
    }

    const { data: profile, error: profileError } = await admin
      .from('public_pharmacy_profile')
      .select('*')
      .eq('slug', slug)
      .maybeSingle();

    if (profileError) {
      res.status(503).json({ error: 'Unable to load pharmacy disclosure page.' });
      return;
    }

    if (!profile) {
      res.status(404).json({ error: 'Published pharmacy profile not found.' });
      return;
    }

    const detail = await loadPublishedPharmacyDetailByProfile(
      admin,
      profile as Record<string, unknown>
    );
    if (!detail) {
      res.status(503).json({
        error: 'Unable to load complete pharmacy disclosure right now. Please try again.',
      });
      return;
    }

    setCachedPublicValue(`slug:${slug}`, detail);
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL);
    res.json(detail);
  });

  // ---------------------------------------------------------------------------
  // Server-verified private price-list download gate (60s signed URL)
  // ---------------------------------------------------------------------------
  router.get('/public/price-lists/:id/download', async (req, res: Response) => {
    const id = req.params.id ?? '';
    if (!isValidUuid(id)) {
      res.status(400).json({ error: 'Invalid price-list identifier.' });
      return;
    }

    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'Storage service is not configured.' });
      return;
    }

    const { data: row, error } = await admin
      .from('price_lists')
      .select('id, pharmacy_id, status, file_path, title')
      .eq('id', id)
      .maybeSingle<{
        id: string;
        pharmacy_id: string;
        status: 'draft' | 'published' | 'archived';
        file_path: string | null;
        title: string;
      }>();

    if (error || !row) {
      res.status(404).json({ error: 'Price-list document not found.' });
      return;
    }

    const { data: pharmacy } = await admin
      .from('pharmacies')
      .select('id, is_published')
      .eq('id', row.pharmacy_id)
      .maybeSingle<{ id: string; is_published: boolean }>();

    const decision = authorizePublicPriceListDownload({
      pharmacyId: row.pharmacy_id,
      requestedPharmacyId: pharmacy?.id ?? row.pharmacy_id,
      pharmacyIsPublished: Boolean(pharmacy?.is_published),
      status: row.status,
      filePath: row.file_path,
      bucket: 'price-list-docs',
    });

    if (!decision.allowed || !row.file_path) {
      res.status(decision.status).json({ error: decision.reason ?? 'Download forbidden.' });
      return;
    }

    const { data: signed, error: signError } = await admin.storage
      .from('price-list-docs')
      .createSignedUrl(row.file_path, decision.signedUrlTtlSeconds, {
        download: true,
      });

    if (signError || !signed?.signedUrl) {
      res.status(503).json({ error: 'Unable to generate download link right now.' });
      return;
    }

    res.json({
      title: row.title,
      signedUrl: signed.signedUrl,
      expiresIn: decision.signedUrlTtlSeconds,
    });
  });

  // ---------------------------------------------------------------------------
  // Private-bucket media proxy (verifies publication OR authenticated membership)
  // ---------------------------------------------------------------------------
  router.get('/media/:bucket/:pharmacyId/:filename', async (req: AuthenticatedRequest, res: Response) => {
    const { bucket, pharmacyId, filename } = req.params;
    const storagePath = `${pharmacyId}/${filename}`;
    const isPrivateBucket = bucket === 'private-docs';

    const pathCheck = validateTenantStoragePath(bucket, pharmacyId, storagePath, {
      isPublicRequest: !isPrivateBucket,
    });
    if (!pathCheck.valid) {
      res.status(400).json({ error: pathCheck.reason ?? 'Invalid media path.' });
      return;
    }

    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'Storage service is not configured.' });
      return;
    }

    if (isPrivateBucket) {
      const actor = await optionalAuthenticatedActor(req, res);
      const auth = authorizeCapability(actor, 'licences:write', { pharmacyId });
      if (!auth.allowed) {
        res.status(auth.status).json({ error: auth.reason ?? 'Forbidden.' });
        return;
      }
    } else {
      let authorized = false;

      // Check published public record match first
      const { data: pharmacy } = await admin
        .from('pharmacies')
        .select('id, is_published, logo_path')
        .eq('id', pharmacyId)
        .maybeSingle<{ id: string; is_published: boolean; logo_path: string | null }>();

      if (pharmacy?.is_published) {
        if (bucket === 'pharmacy-logos' && pharmacy.logo_path === storagePath) {
          authorized = true;
        } else if (bucket === 'pharmacist-photos') {
          const { data: match } = await admin
            .from('pharmacists')
            .select('id')
            .eq('pharmacy_id', pharmacyId)
            .eq('photo_path', storagePath)
            .eq('is_active', true)
            .eq('is_published', true)
            .not('photo_consent_recorded_at', 'is', null)
            .maybeSingle();
          authorized = Boolean(match);
        } else if (bucket === 'medicine-images') {
          const { data: match } = await admin
            .from('medicines')
            .select('id')
            .eq('pharmacy_id', pharmacyId)
            .eq('image_path', storagePath)
            .eq('is_archived', false)
            .eq('show_publicly', true)
            .maybeSingle();
          authorized = Boolean(match);
        }
      }

      if (!authorized) {
        const actor = await optionalAuthenticatedActor(req, res);
        const memberAuth = authorizeCapability(actor, 'pharmacy:view', { pharmacyId });
        if (!memberAuth.allowed) {
          res.status(404).json({ error: 'Media asset not found.' });
          return;
        }
      }
    }

    const { data: signed, error: signError } = await admin.storage
      .from(bucket)
      .createSignedUrl(storagePath, MAX_PUBLIC_SIGNED_URL_SECONDS);

    if (signError || !signed?.signedUrl) {
      res.status(404).json({ error: 'Media asset not found.' });
      return;
    }

    res.setHeader('Cache-Control', 'private, max-age=30');
    res.redirect(302, signed.signedUrl);
  });

  // ---------------------------------------------------------------------------
  // Protected Admin Routes (require valid Supabase JWT + active account)
  // ---------------------------------------------------------------------------
  router.get('/admin/pharmacies', requireAuthenticatedActor, async (req: AuthenticatedRequest, res: Response) => {
    const actor = req.actor!;
    const admin = getSupabaseAdminClient()!;
    const superAdmin = isSuperAdmin(actor);

    const fields =
      'id, slug, name, pharmacy_type, licence_holder_name, address_line1, address_line2, locality, city, district, state, postal_code, phone, email, introduction, operating_hours, map_url, public_url, hospital_pricing_published, show_public_quantities, is_primary, is_published, published_at, published_by, is_demo, created_at, updated_at';

    if (superAdmin) {
      const { data, error } = await admin
        .from('pharmacies')
        .select(fields)
        .order('is_primary', { ascending: false })
        .order('name', { ascending: true });

      if (error) {
        res.status(500).json({ error: sanitizeSupabaseErrorMessage(error, 'Failed to load pharmacies.') });
        return;
      }
      res.json({ pharmacies: data ?? [] });
      return;
    }

    const pharmacyIds = actor.roles
      .filter((r) => r.isActive && r.pharmacyId)
      .map((r) => r.pharmacyId as string);

    if (pharmacyIds.length === 0) {
      res.json({ pharmacies: [] });
      return;
    }

    const { data, error } = await admin
      .from('pharmacies')
      .select(fields)
      .in('id', pharmacyIds)
      .order('name', { ascending: true });

    if (error) {
      res.status(500).json({ error: sanitizeSupabaseErrorMessage(error, 'Failed to load pharmacies.') });
      return;
    }

    res.json({ pharmacies: data ?? [] });
  });

  router.post('/admin/pharmacies', requireAuthenticatedActor, async (req: AuthenticatedRequest, res: Response) => {
    const actor = req.actor!;
    const admin = getSupabaseAdminClient()!;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const payload = pickPharmacyCreateFields(body);

    const validation = validatePharmacyCreatePayload(actor, payload);
    if (!validation.allowed) {
      res.status(validation.status).json({ error: validation.reason ?? 'Forbidden.' });
      return;
    }

    const name = sanitizeText(payload.name, 160);
    const rawSlug = typeof payload.slug === 'string' ? normalizeSlug(payload.slug) : '';
    const pharmacyType = payload.pharmacy_type === 'hospital' ? 'hospital' : 'retail';
    const city = sanitizeText(payload.city, 80) ?? 'Lucknow';
    const state = sanitizeText(payload.state, 80) ?? 'Uttar Pradesh';
    const district = sanitizeText(payload.district, 80);
    const addressLine1 = sanitizeText(payload.address_line1, 200);
    const postalCode = normalizePostalCode(payload.postal_code);
    const phone = sanitizeText(payload.phone, 40);
    const licenceHolderName = sanitizeText(payload.licence_holder_name, 160);

    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Pharmacy name is required (at least 2 characters).' });
      return;
    }
    if (!isValidPharmacySlug(rawSlug)) {
      res.status(400).json({ error: 'Slug must use lowercase letters, numbers, and hyphens only.' });
      return;
    }
    if (
      payload.postal_code !== undefined &&
      payload.postal_code !== null &&
      typeof payload.postal_code !== 'string'
    ) {
      res.status(400).json({ error: 'Postal code must be a 6-digit PIN string or empty.' });
      return;
    }
    if (postalCode !== null && !isValidPostalCode(postalCode)) {
      res.status(400).json({ error: 'Postal code (PIN) must be exactly 6 digits.' });
      return;
    }

    // New pharmacies are strictly unpublished on create (mirrors DB BEFORE INSERT guard)
    const insertRow = {
      name,
      slug: rawSlug,
      pharmacy_type: pharmacyType,
      licence_holder_name: licenceHolderName ?? null,
      address_line1: addressLine1 ?? null,
      city,
      district: district ?? city,
      state,
      postal_code: postalCode,
      phone: phone ?? null,
      is_published: false,
      published_at: null,
      published_by: null,
    };

    const { data: created, error } = await admin
      .from('pharmacies')
      .insert(insertRow)
      .select(
        'id, slug, name, pharmacy_type, city, district, state, is_published, published_at, hospital_pricing_published, is_demo, created_at'
      )
      .single();

    if (error || !created) {
      res.status(400).json({
        error: sanitizeSupabaseErrorMessage(error, 'Could not create pharmacy record.'),
      });
      return;
    }

    await admin.from('activity_logs').insert({
      pharmacy_id: created.id,
      user_id: actor.userId,
      action: 'pharmacy_created',
      entity_type: 'pharmacy',
      entity_id: created.id,
      after_data: { name: created.name, slug: created.slug, pharmacy_type: created.pharmacy_type, is_published: false },
    });

    res.status(201).json({ pharmacy: created });
  });

  router.patch('/admin/pharmacies/:id', requireAuthenticatedActor, async (req: AuthenticatedRequest, res: Response) => {
    const pharmacyId = req.params.id ?? '';
    if (!isValidUuid(pharmacyId)) {
      res.status(400).json({ error: 'Invalid pharmacy identifier.' });
      return;
    }

    const actor = req.actor!;
    const admin = getSupabaseAdminClient()!;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const patch = pickPharmacyPatchFields(body);

    const validation = validatePharmacyProfilePatch(actor, pharmacyId, patch);
    if (!validation.allowed) {
      res.status(validation.status).json({ error: validation.reason ?? 'Forbidden.' });
      return;
    }

    const { data: existing, error: fetchError } = await admin
      .from('pharmacies')
      .select(
        'id, name, licence_holder_name, address_line1, address_line2, locality, city, district, state, postal_code, phone, email, introduction, operating_hours, map_url, is_published, published_at, published_by'
      )
      .eq('id', pharmacyId)
      .maybeSingle<Record<string, unknown> & { id: string; name: string; postal_code: string | null; is_published: boolean }>();

    if (fetchError || !existing) {
      res.status(404).json({ error: 'Pharmacy not found.' });
      return;
    }

    const updateFields: Record<string, unknown> = {};
    for (const key of validation.allowedFields) {
      if (key === 'name') {
        const raw = typeof patch[key] === 'string' ? (patch[key] as string).trim() : '';
        if (raw.length < 2 || raw.length > 200) {
          res.status(400).json({ error: 'Pharmacy name must be between 2 and 200 characters.' });
          return;
        }
        updateFields.name = raw;
        continue;
      }
      if (key === 'map_url' || key === 'map_embed_url' || key === 'public_url') {
        const raw = patch[key];
        if (raw === null || raw === '') {
          updateFields[key] = null;
        } else {
          const safeUrl = sanitizeExternalUrl(raw);
          if (!safeUrl) {
            res.status(400).json({ error: `Invalid URL supplied for ${key}. Use http:// or https://.` });
            return;
          }
          updateFields[key] = safeUrl;
        }
        continue;
      }
      if (key === 'postal_code') {
        const raw = patch[key];
        if (raw !== null && raw !== undefined && typeof raw !== 'string') {
          res.status(400).json({ error: 'Postal code must be a 6-digit PIN string or empty.' });
          return;
        }
        const normalizedPin = normalizePostalCode(raw);
        if (normalizedPin !== null && !isValidPostalCode(normalizedPin)) {
          res.status(400).json({ error: 'Postal code (PIN) must be exactly 6 digits.' });
          return;
        }
        updateFields.postal_code = normalizedPin;
        continue;
      }
      if (key === 'pharmacy_type') {
        if (patch[key] !== 'retail' && patch[key] !== 'hospital') {
          res.status(400).json({ error: 'pharmacy_type must be retail or hospital.' });
          return;
        }
        updateFields[key] = patch[key];
        continue;
      }
      if (key === 'is_published' || key === 'hospital_pricing_published' || key === 'show_public_quantities') {
        if (typeof patch[key] !== 'boolean') {
          res.status(400).json({ error: `${key} must be a boolean.` });
          return;
        }
        updateFields[key] = patch[key];
        continue;
      }
      if (key === 'phone') {
        const phoneCheck = validateOptionalPhone(patch[key]);
        if (!phoneCheck.ok) {
          res.status(400).json({ error: phoneCheck.error ?? 'Invalid phone number.' });
          return;
        }
        updateFields.phone = phoneCheck.value;
        continue;
      }
      if (key === 'email') {
        const emailCheck = validateOptionalEmail(patch[key]);
        if (!emailCheck.ok) {
          res.status(400).json({ error: emailCheck.error ?? 'Invalid email address.' });
          return;
        }
        updateFields.email = emailCheck.value;
        continue;
      }
      if (key === 'operating_hours') {
        const hoursCheck = validateOperatingHours(patch[key]);
        if (!hoursCheck.ok) {
          res.status(400).json({ error: hoursCheck.error ?? 'Invalid opening hours.' });
          return;
        }
        updateFields.operating_hours = hoursCheck.value;
        continue;
      }
      if (key === 'introduction') {
        const raw = patch[key];
        if (raw === null || raw === '') {
          updateFields.introduction = null;
        } else if (typeof raw === 'string') {
          const trimmed = raw.trim();
          if (trimmed.length > 600) {
            res.status(400).json({ error: 'Introduction must be 600 characters or fewer.' });
            return;
          }
          updateFields.introduction = trimmed || null;
        } else {
          res.status(400).json({ error: 'Introduction must be text.' });
          return;
        }
        continue;
      }
      updateFields[key] =
        patch[key] === null || patch[key] === ''
          ? null
          : typeof patch[key] === 'string'
            ? (patch[key] as string).trim() || null
            : patch[key];
    }

    // D4 completeness gate: require a valid 6-digit postal code before publishing
    const effectivePublished =
      typeof updateFields.is_published === 'boolean'
        ? updateFields.is_published
        : existing.is_published;
    const effectivePostalCode = Object.prototype.hasOwnProperty.call(updateFields, 'postal_code')
      ? updateFields.postal_code
      : existing.postal_code;
    if (effectivePublished === true && !isValidPostalCode(effectivePostalCode)) {
      res.status(400).json({
        error: 'A valid 6-digit postal code (PIN) is required before publishing this pharmacy profile.',
      });
      return;
    }

    // Apply controlled publication metadata transition server-side (mirrors DB trigger)
    if (typeof updateFields.is_published === 'boolean') {
      if (updateFields.is_published === true && existing.is_published === false) {
        updateFields.published_at = new Date().toISOString();
        updateFields.published_by = actor.userId;
      } else if (updateFields.is_published === false && existing.is_published === true) {
        updateFields.published_at = null;
        updateFields.published_by = null;
      }
    }

    if (Object.keys(updateFields).length === 0) {
      res.status(400).json({ error: 'No valid fields provided for update.' });
      return;
    }

    const { data: updated, error: updateError } = await admin
      .from('pharmacies')
      .update(updateFields)
      .eq('id', pharmacyId)
      .select(
        'id, slug, name, pharmacy_type, licence_holder_name, address_line1, address_line2, locality, city, district, state, postal_code, phone, email, introduction, operating_hours, map_url, logo_path, public_url, is_published, published_at, published_by, hospital_pricing_published, show_public_quantities, updated_at'
      )
      .single();

    if (updateError || !updated) {
      res.status(400).json({
        error: sanitizeSupabaseErrorMessage(updateError, 'Could not update pharmacy profile.'),
      });
      return;
    }

    const action =
      typeof updateFields.is_published === 'boolean' && updateFields.is_published !== existing.is_published
        ? updateFields.is_published
          ? 'pharmacy_published'
          : 'pharmacy_unpublished'
        : 'pharmacy_updated';

    const beforeSnapshot: Record<string, unknown> = {};
    for (const key of Object.keys(updateFields)) {
      beforeSnapshot[key] = existing[key] ?? null;
    }

    await admin.from('activity_logs').insert({
      pharmacy_id: pharmacyId,
      user_id: actor.userId,
      action,
      entity_type: 'pharmacy',
      entity_id: pharmacyId,
      before_data: beforeSnapshot,
      after_data: updateFields,
    });

    res.json({
      pharmacy: {
        ...updated,
        logo_preview_url:
          (updated as { logo_path?: string | null }).logo_path
            ? `/api/media/pharmacy-logos/${(updated as { logo_path: string }).logo_path}`
            : null,
      },
    });
  });

  router.get('/admin/overview/:pharmacyId', requireAuthenticatedActor, async (req: AuthenticatedRequest, res: Response) => {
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
    const { data: pharmacy, error: phError } = await admin
      .from('pharmacies')
      .select('id, slug, name, pharmacy_type, is_published, published_at, hospital_pricing_published, public_url')
      .eq('id', pharmacyId)
      .maybeSingle<{
        id: string;
        slug: string;
        name: string;
        pharmacy_type: 'retail' | 'hospital';
        is_published: boolean;
        published_at: string | null;
        hospital_pricing_published: boolean;
        public_url: string | null;
      }>();

    if (phError || !pharmacy) {
      res.status(404).json({ error: 'Pharmacy not found.' });
      return;
    }

    const [
      licencesTotalRes,
      licencesPubRes,
      pharmacistsTotalRes,
      pharmacistsPubRes,
      medicinesActiveRes,
      medicinesPubRes,
      priceListsPubRes,
      hospitalPubRes,
      complianceRes,
      stockStatusRes,
    ] = await Promise.all([
      admin.from('drug_licences').select('id', { head: true, count: 'exact' }).eq('pharmacy_id', pharmacyId),
      admin
        .from('drug_licences')
        .select('id', { head: true, count: 'exact' })
        .eq('pharmacy_id', pharmacyId)
        .eq('is_published', true),
      admin
        .from('pharmacists')
        .select('id', { head: true, count: 'exact' })
        .eq('pharmacy_id', pharmacyId)
        .eq('is_active', true),
      admin
        .from('pharmacists')
        .select('id', { head: true, count: 'exact' })
        .eq('pharmacy_id', pharmacyId)
        .eq('is_active', true)
        .eq('is_published', true),
      admin
        .from('medicines')
        .select('id', { head: true, count: 'exact' })
        .eq('pharmacy_id', pharmacyId)
        .eq('is_archived', false),
      admin
        .from('medicines')
        .select('id', { head: true, count: 'exact' })
        .eq('pharmacy_id', pharmacyId)
        .eq('is_archived', false)
        .eq('show_publicly', true),
      admin
        .from('price_lists')
        .select('id', { head: true, count: 'exact' })
        .eq('pharmacy_id', pharmacyId)
        .eq('status', 'published'),
      admin
        .from('hospital_pricing')
        .select('id', { head: true, count: 'exact' })
        .eq('pharmacy_id', pharmacyId)
        .eq('is_published', true),
      admin
        .from('compliance_items')
        .select('manual_status, is_hospital_only')
        .eq('pharmacy_id', pharmacyId),
      admin.rpc('get_stock_update_status', { p_pharmacy_id: pharmacyId }),
    ]);

    const complianceSummary = summarizeComplianceStatuses(
      (complianceRes.data ?? []) as Array<{ manual_status?: string | null; is_hospital_only?: boolean | null }>,
      pharmacy.pharmacy_type
    );

    const stockStatusRow = Array.isArray(stockStatusRes.data)
      ? stockStatusRes.data[0]
      : stockStatusRes.data;

    res.json({
      pharmacy,
      counts: {
        licencesTotal: licencesTotalRes.count ?? 0,
        licencesPublished: licencesPubRes.count ?? 0,
        pharmacistsTotal: pharmacistsTotalRes.count ?? 0,
        pharmacistsPublished: pharmacistsPubRes.count ?? 0,
        medicinesActive: medicinesActiveRes.count ?? 0,
        medicinesPublic: medicinesPubRes.count ?? 0,
        priceListsPublished: priceListsPubRes.count ?? 0,
        hospitalPricingPublished: hospitalPubRes.count ?? 0,
        complianceTotal: complianceSummary.total,
        complianceVerified: complianceSummary.verified,
        complianceNeedsReview: complianceSummary.needsReview,
        compliancePending: complianceSummary.pending,
      },
      stockUpdateStatus: stockStatusRow ?? {
        status: 'never_published',
        last_published_at: null,
        next_due_at: null,
        days_until_due: null,
      },
    });
  });

  // ---------------------------------------------------------------------------
  // Compliance Centre (read + field-level validated update + recompute RPC)
  // ---------------------------------------------------------------------------
  router.get('/admin/compliance/:pharmacyId', requireAuthenticatedActor, async (req: AuthenticatedRequest, res: Response) => {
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
    const { data: items, error } = await admin
      .from('compliance_items')
      .select(
        'id, pharmacy_id, requirement_id, is_hospital_only, is_manual_only, manual_status, verified_by, verified_at, internal_notes, auto_data_present, auto_check_message, auto_checked_at, updated_at'
      )
      .eq('pharmacy_id', pharmacyId)
      .order('requirement_id', { ascending: true });

    if (error) {
      res.status(500).json({ error: sanitizeSupabaseErrorMessage(error, 'Failed to load compliance checklist.') });
      return;
    }

    res.json({ items: sortComplianceItems(items ?? []) });
  });

  router.post(
    '/admin/compliance/:pharmacyId/recompute',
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
      const { error } = await admin.rpc('recompute_compliance_checks', {
        p_pharmacy_id: pharmacyId,
      });

      if (error) {
        res.status(500).json({ error: sanitizeSupabaseErrorMessage(error, 'Failed to recompute checks.') });
        return;
      }

      const { data: items } = await admin
        .from('compliance_items')
        .select(
          'id, pharmacy_id, requirement_id, is_hospital_only, is_manual_only, manual_status, verified_by, verified_at, internal_notes, auto_data_present, auto_check_message, auto_checked_at, updated_at'
        )
        .eq('pharmacy_id', pharmacyId)
        .order('requirement_id', { ascending: true });

      res.json({ items: sortComplianceItems(items ?? []) });
    }
  );

  router.patch('/admin/compliance/:id', requireAuthenticatedActor, async (req: AuthenticatedRequest, res: Response) => {
    const itemId = req.params.id ?? '';
    if (!isValidUuid(itemId)) {
      res.status(400).json({ error: 'Invalid compliance item identifier.' });
      return;
    }

    const actor = req.actor!;
    const admin = getSupabaseAdminClient()!;

    const { data: existing, error: fetchError } = await admin
      .from('compliance_items')
      .select('id, pharmacy_id, requirement_id, manual_status, internal_notes')
      .eq('id', itemId)
      .maybeSingle<{
        id: string;
        pharmacy_id: string;
        requirement_id: string;
        manual_status: string;
        internal_notes: string | null;
      }>();

    if (fetchError || !existing) {
      res.status(404).json({ error: 'Compliance item not found.' });
      return;
    }

    const patch = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const validation = validateComplianceItemPatch(actor, existing.pharmacy_id, patch);
    if (!validation.allowed) {
      res.status(validation.status).json({ error: validation.reason ?? 'Forbidden.' });
      return;
    }

    const updateFields: Record<string, unknown> = {};
    if (validation.allowedFields.includes('internal_notes')) {
      updateFields.internal_notes = sanitizeText(patch.internal_notes, 2000) ?? '';
    }
    if (validation.allowedFields.includes('manual_status')) {
      const nextStatus = patch.manual_status;
      if (nextStatus !== 'not_verified' && nextStatus !== 'verified' && nextStatus !== 'needs_review') {
        res.status(400).json({ error: 'manual_status must be not_verified, verified, or needs_review.' });
        return;
      }
      updateFields.manual_status = nextStatus;
      if (nextStatus === 'verified') {
        updateFields.verified_by = actor.userId;
        updateFields.verified_at = new Date().toISOString();
      } else {
        updateFields.verified_by = null;
        updateFields.verified_at = null;
      }
    }

    if (Object.keys(updateFields).length === 0) {
      res.status(400).json({ error: 'No permitted compliance fields provided.' });
      return;
    }

    const { data: updated, error: updateError } = await admin
      .from('compliance_items')
      .update(updateFields)
      .eq('id', itemId)
      .select(
        'id, pharmacy_id, requirement_id, is_hospital_only, is_manual_only, manual_status, verified_by, verified_at, internal_notes, auto_data_present, auto_check_message, auto_checked_at, updated_at'
      )
      .single();

    if (updateError || !updated) {
      res.status(400).json({
        error: sanitizeSupabaseErrorMessage(updateError, 'Failed to update compliance item.'),
      });
      return;
    }

    if (typeof updateFields.manual_status === 'string' && updateFields.manual_status !== existing.manual_status) {
      await admin.from('compliance_logs').insert({
        pharmacy_id: existing.pharmacy_id,
        compliance_item_id: existing.id,
        requirement_id: existing.requirement_id,
        old_status: existing.manual_status,
        new_status: updateFields.manual_status,
        note:
          typeof updateFields.internal_notes === 'string' && updateFields.internal_notes.length > 0
            ? updateFields.internal_notes
            : 'Status updated from Compliance Centre.',
        changed_by: actor.userId,
      });
    }

    await admin.from('activity_logs').insert({
      pharmacy_id: existing.pharmacy_id,
      user_id: actor.userId,
      action:
        typeof updateFields.manual_status === 'string' ? 'compliance_status_updated' : 'compliance_note_updated',
      entity_type: 'compliance_item',
      entity_id: existing.id,
      before_data: { manual_status: existing.manual_status },
      after_data: updateFields,
    });

    res.json({ item: updated });
  });

  // ---------------------------------------------------------------------------
  // Activity Logs (scoped: Super Admin/Owner = pharmacy, staff = own actions)
  // ---------------------------------------------------------------------------
  router.get('/admin/activity/:pharmacyId', requireAuthenticatedActor, async (req: AuthenticatedRequest, res: Response) => {
    const pharmacyId = req.params.pharmacyId ?? '';
    if (!isValidUuid(pharmacyId)) {
      res.status(400).json({ error: 'Invalid pharmacy identifier.' });
      return;
    }

    const actor = req.actor!;
    const canViewPharmacy = authorizeCapability(actor, 'activity:view_pharmacy', { pharmacyId }).allowed;
    const canViewOwn = authorizeCapability(actor, 'activity:view_own', { pharmacyId }).allowed;
    if (!canViewPharmacy && !canViewOwn) {
      res.status(403).json({ error: 'Not authorised to view activity logs for this pharmacy.' });
      return;
    }

    const admin = getSupabaseAdminClient()!;
    let query = admin
      .from('activity_logs')
      .select('id, pharmacy_id, user_id, action, entity_type, entity_id, created_at, after_data')
      .eq('pharmacy_id', pharmacyId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (!canViewPharmacy) {
      query = query.eq('user_id', actor.userId);
    }

    const { data, error } = await query;
    if (error) {
      res.status(500).json({ error: sanitizeSupabaseErrorMessage(error, 'Failed to load activity log.') });
      return;
    }

    res.json({ logs: data ?? [] });
  });

  // Stock management: medicines, private batches, weekly stock updates
  registerStockRoutes(router);

  // AI medicine-pack scanner inside Medicines (server-only Gemini, private in-memory processing)
  registerMedicineScanRoutes(router);

  // Pharmacy details, logo uploads, drug licences, pharmacists & owner controls
  registerDetailsRoutes(router);

  // QR code preview, A4 counter poster config & private price lists
  registerQrAndPriceListRoutes(router);

  // Price list PDF/CSV medicine extraction, review & confirmed catalogue import
  registerPriceListImportRoutes(router);

  // Return JSON 404 for unknown API paths (never swallow into index.html)
  router.use((_req, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  return router;
}
