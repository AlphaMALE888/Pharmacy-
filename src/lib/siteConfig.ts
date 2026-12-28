/**
 * Frontend environment & site URL configuration for the Vite client.
 *
 * Security notes:
 * - Uses ONLY VITE_-prefixed public variables.
 * - Never references SUPABASE_SERVICE_ROLE_KEY or any server-only secret.
 * - VITE_SITE_URL is optional during local development; falls back to window.location.origin
 *   (actual browser origin) or http://localhost:5173.
 * - Permanent QR code printing and canonical URLs stay blocked on local/preview origins.
 */

import {
  DEV_FALLBACK_FRONTEND_URL,
  buildCanonicalUrl,
  buildSafeRedirectUrl,
  canPrintQrForUrl,
  resolveSiteUrl,
  type ResolvedSiteUrl,
} from '../../shared/siteUrl';

export interface ClientPublicConfig {
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  isSupabaseClientConfigured: boolean;
  site: ResolvedSiteUrl;
}

function cleanValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getClientSiteUrl(): ResolvedSiteUrl {
  const configuredSiteUrl = cleanValue(import.meta.env.VITE_SITE_URL);
  const browserOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : null;

  return resolveSiteUrl({
    configuredSiteUrl,
    requestOrigin: browserOrigin,
    isProduction: Boolean(import.meta.env.PROD),
    devFallbackUrl: DEV_FALLBACK_FRONTEND_URL,
  });
}

export function getClientPublicConfig(): ClientPublicConfig {
  const supabaseUrl = cleanValue(import.meta.env.VITE_SUPABASE_URL);
  const supabaseAnonKey = cleanValue(import.meta.env.VITE_SUPABASE_ANON_KEY);

  return {
    supabaseUrl,
    supabaseAnonKey,
    isSupabaseClientConfigured: Boolean(supabaseUrl && supabaseAnonKey),
    site: getClientSiteUrl(),
  };
}

export { buildCanonicalUrl, buildSafeRedirectUrl, canPrintQrForUrl, DEV_FALLBACK_FRONTEND_URL };
