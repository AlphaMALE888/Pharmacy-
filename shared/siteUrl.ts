/**
 * Shared site URL resolution and validation utilities.
 *
 * Rules:
 * - SITE_URL (backend) and VITE_SITE_URL (frontend) are OPTIONAL during local development.
 * - Development falls back to the actual request/browser origin, or http://localhost:5173.
 * - Local, private-network, and preview URLs NEVER produce canonical URLs or permanent
 *   printable QR codes (requirements R10, R12, §5G).
 * - Production deployment strictly requires a non-local HTTPS SITE_URL.
 */

export const DEV_FALLBACK_FRONTEND_URL = 'http://localhost:5173';

export type SiteUrlSource = 'configured' | 'request_origin' | 'dev_fallback' | 'missing';

export interface ResolvedSiteUrl {
  /** Runtime base URL (origin + optional path) for development links and redirects. Null if production URL is missing/invalid. */
  url: string | null;
  /** Origin only (scheme + host + optional port), safe for CORS/redirect origin comparison. */
  origin: string | null;
  source: SiteUrlSource;
  /** True only when a configured non-local HTTPS URL is present. */
  isProductionReady: boolean;
  /** True only when isProductionReady is true; blocks permanent QR generation on localhost/preview. */
  canGeneratePermanentQr: boolean;
  /** Canonical base URL for <link rel="canonical">, sitemap.xml, and robots.txt. Null for dev/preview. */
  canonicalUrl: string | null;
  /** Human-readable warning shown in admin UI when URL is absent or not production-ready. */
  warning: string | null;
}

/**
 * Parses and normalises an HTTP/HTTPS URL string.
 * Rejects non-HTTP(S) schemes (javascript:, data:, file:, etc.) and malformed values.
 */
export function normalizeHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    // Strip trailing slashes from pathname while preserving non-root base paths if any
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

/**
 * Extracts a safe origin-only URL (scheme + hostname + optional port) from an HTTP/HTTPS string.
 */
export function extractSafeOrigin(raw?: string | null): string | null {
  const normalized = normalizeHttpUrl(raw);
  if (!normalized) return null;
  try {
    return new URL(normalized).origin;
  } catch {
    return null;
  }
}

/**
 * Returns true if the URL points to localhost, loopback, private LAN ranges,
 * mDNS (.local), or temporary AI Studio preview hosts (ais-dev-*, ais-pre-*).
 */
export function isLocalOrPreviewUrl(raw?: string | null): boolean {
  const normalized = normalizeHttpUrl(raw);
  if (!normalized) return true;

  let hostname: string;
  try {
    hostname = new URL(normalized).hostname.toLowerCase();
  } catch {
    return true;
  }

  // Strip IPv6 brackets if present
  const host = hostname.replace(/^\[|\]$/g, '');

  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // Temporary AI Studio dev/preview Cloud Run URLs (including region subdomains)
  if (/^ais-(dev|pre)-[a-z0-9-]+(?:\.[a-z0-9-]+)*\.run\.app$/i.test(host)) {
    return true;
  }

  // RFC 1918 private IPv4 ranges and link-local 169.254.0.0/16
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
  }

  return false;
}

/**
 * True only when the URL uses HTTPS and points to a public, non-preview production host.
 */
export function isProductionHttpsUrl(raw?: string | null): boolean {
  const normalized = normalizeHttpUrl(raw);
  if (!normalized) return false;
  if (!normalized.toLowerCase().startsWith('https://')) return false;
  return !isLocalOrPreviewUrl(normalized);
}

/**
 * Resolves the effective site URL safely for both development and production.
 *
 * Development (`isProduction === false`):
 *   1. Valid configured SITE_URL / VITE_SITE_URL (if set)
 *   2. Valid actual browser / request Origin (for dev redirects)
 *   3. Fallback to http://localhost:5173
 *   Never marks local/preview addresses as ready for permanent QR codes or canonical tags.
 *
 * Production (`isProduction === true`):
 *   Strictly requires a valid non-local HTTPS configured URL. Untrusted request origins
 *   are ignored in production to prevent host-header / open-redirect spoofing.
 */
export function resolveSiteUrl(options: {
  configuredSiteUrl?: string | null;
  requestOrigin?: string | null;
  isProduction: boolean;
  devFallbackUrl?: string;
}): ResolvedSiteUrl {
  const configuredNormalized = normalizeHttpUrl(options.configuredSiteUrl);
  const configuredIsProd = configuredNormalized !== null && isProductionHttpsUrl(configuredNormalized);
  const safeRequestOrigin = extractSafeOrigin(options.requestOrigin);
  const fallback = normalizeHttpUrl(options.devFallbackUrl) ?? DEV_FALLBACK_FRONTEND_URL;

  if (configuredIsProd && configuredNormalized) {
    return {
      url: configuredNormalized,
      origin: extractSafeOrigin(configuredNormalized),
      source: 'configured',
      isProductionReady: true,
      canGeneratePermanentQr: true,
      canonicalUrl: configuredNormalized,
      warning: null,
    };
  }

  if (options.isProduction) {
    const hasInvalidConfigured = Boolean(options.configuredSiteUrl && options.configuredSiteUrl.trim());
    return {
      url: null,
      origin: null,
      source: 'missing',
      isProductionReady: false,
      canGeneratePermanentQr: false,
      canonicalUrl: null,
      warning: hasInvalidConfigured
        ? 'SITE_URL must be a public HTTPS domain (not localhost or a preview URL) before production deployment.'
        : 'SITE_URL is required before production deployment to enable canonical URLs and printable QR codes.',
    };
  }

  // Development mode: allow optional SITE_URL / VITE_SITE_URL
  if (configuredNormalized) {
    return {
      url: configuredNormalized,
      origin: extractSafeOrigin(configuredNormalized),
      source: 'configured',
      isProductionReady: false,
      canGeneratePermanentQr: false,
      canonicalUrl: null,
      warning:
        'Using a development or preview URL. Permanent QR code printing and canonical SEO URLs are disabled until a production HTTPS domain is configured.',
    };
  }

  if (safeRequestOrigin) {
    return {
      url: safeRequestOrigin,
      origin: safeRequestOrigin,
      source: 'request_origin',
      isProductionReady: false,
      canGeneratePermanentQr: false,
      canonicalUrl: null,
      warning:
        'SITE_URL is not configured. Using the current development origin for redirects only; permanent QR codes and canonical URLs remain disabled.',
    };
  }

  return {
    url: fallback,
    origin: extractSafeOrigin(fallback),
    source: 'dev_fallback',
    isProductionReady: false,
    canGeneratePermanentQr: false,
    canonicalUrl: null,
    warning:
      `SITE_URL is not configured. Falling back to ${fallback} for local development; permanent QR codes and canonical URLs remain disabled.`,
  };
}

/**
 * Builds a canonical URL for SEO tags, sitemap.xml, and robots.txt.
 * Returns null if the resolved site URL is local, preview, or unconfigured.
 */
export function buildCanonicalUrl(resolved: ResolvedSiteUrl, pathname: string): string | null {
  if (!resolved.isProductionReady || !resolved.canonicalUrl) {
    return null;
  }
  const safePath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const normalizedPath = safePath === '/' ? '' : safePath.replace(/\/+$/, '');
  return `${resolved.canonicalUrl}${normalizedPath}`;
}

/**
 * Builds a safe redirect URL anchored strictly to the resolved base origin.
 * Rejects protocol-relative URLs (//evil.com), external hosts, and non-HTTP schemes.
 */
export function buildSafeRedirectUrl(resolved: ResolvedSiteUrl, targetPath: string): string | null {
  if (!resolved.origin) return null;
  const trimmed = targetPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return null;
  }
  try {
    const candidate = new URL(trimmed, resolved.origin);
    if (candidate.origin !== resolved.origin) {
      return null;
    }
    if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') {
      return null;
    }
    return candidate.toString();
  } catch {
    return null;
  }
}

/**
 * Validates whether a pharmacy's configured public URL can be printed as a permanent QR code.
 */
export function canPrintQrForUrl(url?: string | null): { allowed: boolean; reason: string | null } {
  if (!url || !url.trim()) {
    return {
      allowed: false,
      reason: 'Configure a production HTTPS public URL before generating or printing a permanent QR code.',
    };
  }
  const normalized = normalizeHttpUrl(url);
  if (!normalized) {
    return {
      allowed: false,
      reason: 'Public URL is not a valid HTTP/HTTPS address.',
    };
  }
  if (!normalized.toLowerCase().startsWith('https://')) {
    return {
      allowed: false,
      reason: 'Permanent printable QR codes require an HTTPS URL.',
    };
  }
  if (isLocalOrPreviewUrl(normalized)) {
    return {
      allowed: false,
      reason: 'Permanent QR code printing is blocked for localhost, private network, and preview addresses.',
    };
  }
  return { allowed: true, reason: null };
}
