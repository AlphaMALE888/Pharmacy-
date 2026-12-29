/**
 * Server-only environment loader for Express (never import in src/ frontend files).
 *
 * Security notes:
 * - Reads ONLY unprefixed server variables (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SITE_URL).
 * - Never exposes SUPABASE_SERVICE_ROLE_KEY to browser bundles or API responses.
 * - SITE_URL is OPTIONAL during local development; mandatory only before production deployment.
 */

import {
  DEV_FALLBACK_FRONTEND_URL,
  resolveSiteUrl,
  type ResolvedSiteUrl,
} from '../shared/siteUrl.js';

export interface ServerEnv {
  isProduction: boolean;
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  supabaseServiceRoleKey: string | null;
  siteUrl: string | null;
  isSupabaseConfigured: boolean;
}

function cleanEnvValue(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getServerEnv(): ServerEnv {
  const isProduction = process.env.NODE_ENV === 'production';
  const supabaseUrl = cleanEnvValue(process.env.SUPABASE_URL) ?? cleanEnvValue(process.env.VITE_SUPABASE_URL);
  const supabaseAnonKey =
    cleanEnvValue(process.env.SUPABASE_ANON_KEY) ?? cleanEnvValue(process.env.VITE_SUPABASE_ANON_KEY);
  const supabaseServiceRoleKey = cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const siteUrl = cleanEnvValue(process.env.SITE_URL);

  return {
    isProduction,
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    siteUrl,
    isSupabaseConfigured: Boolean(supabaseUrl && supabaseServiceRoleKey),
  };
}

/**
 * Resolves the safe site URL for an incoming Express request.
 * In development, derives from request Origin (when valid HTTP/HTTPS) or falls back
 * to http://localhost:5173 if SITE_URL is empty.
 * In production, strictly enforces configured non-local HTTPS SITE_URL.
 */
export function resolveRequestSiteUrl(headers: {
  origin?: string | string[] | undefined;
}): ResolvedSiteUrl {
  const env = getServerEnv();
  const rawOrigin = Array.isArray(headers.origin) ? headers.origin[0] : headers.origin;

  return resolveSiteUrl({
    configuredSiteUrl: env.siteUrl,
    requestOrigin: env.isProduction ? null : rawOrigin ?? null,
    isProduction: env.isProduction,
    devFallbackUrl: DEV_FALLBACK_FRONTEND_URL,
  });
}

/**
 * Validates production-only SITE_URL readiness before deployment.
 * Throws in production if SITE_URL is missing, localhost, preview, or non-HTTPS.
 * Never blocks local development.
 */
export function assertProductionSiteUrlIfRequired(): ResolvedSiteUrl {
  const env = getServerEnv();
  const resolved = resolveSiteUrl({
    configuredSiteUrl: env.siteUrl,
    requestOrigin: null,
    isProduction: env.isProduction,
    devFallbackUrl: DEV_FALLBACK_FRONTEND_URL,
  });

  if (env.isProduction && !resolved.isProductionReady) {
    throw new Error(
      resolved.warning ??
        'SITE_URL must be configured as a public HTTPS URL before production deployment.'
    );
  }

  return resolved;
}
