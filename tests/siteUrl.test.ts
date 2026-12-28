import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEV_FALLBACK_FRONTEND_URL,
  buildCanonicalUrl,
  buildSafeRedirectUrl,
  canPrintQrForUrl,
  isLocalOrPreviewUrl,
  isProductionHttpsUrl,
  normalizeHttpUrl,
  resolveSiteUrl,
} from '../shared/siteUrl';
import {
  assertProductionSiteUrlIfRequired,
  resolveRequestSiteUrl,
} from '../server/env';

test('normalizeHttpUrl accepts valid HTTP/HTTPS URLs and strips trailing slashes', () => {
  assert.equal(normalizeHttpUrl('https://example.in/'), 'https://example.in');
  assert.equal(normalizeHttpUrl('http://localhost:5173///'), 'http://localhost:5173');
  assert.equal(normalizeHttpUrl('  https://pharmacy.example.in/p/demo/  '), 'https://pharmacy.example.in/p/demo');
  assert.equal(normalizeHttpUrl('javascript:alert(1)'), null);
  assert.equal(normalizeHttpUrl('data:text/html,<h1>hi</h1>'), null);
  assert.equal(normalizeHttpUrl(''), null);
  assert.equal(normalizeHttpUrl('not-a-url'), null);
});

test('isLocalOrPreviewUrl flags localhost, loopback, private LAN, and AI Studio preview URLs', () => {
  assert.equal(isLocalOrPreviewUrl('http://localhost:5173'), true);
  assert.equal(isLocalOrPreviewUrl('http://127.0.0.1:3000'), true);
  assert.equal(isLocalOrPreviewUrl('http://[::1]:5173'), true);
  assert.equal(isLocalOrPreviewUrl('https://192.168.1.25'), true);
  assert.equal(isLocalOrPreviewUrl('https://10.0.0.5'), true);
  assert.equal(isLocalOrPreviewUrl('https://172.16.0.10'), true);
  assert.equal(isLocalOrPreviewUrl('https://my-pharmacy.local'), true);
  assert.equal(isLocalOrPreviewUrl('https://ais-dev-lqa7w7uz4lwiezxfnjymga-186621187510.asia-east1.run.app'), true);
  assert.equal(isLocalOrPreviewUrl('https://ais-pre-lqa7w7uz4lwiezxfnjymga-186621187510.asia-east1.run.app'), true);

  assert.equal(isLocalOrPreviewUrl('https://examplepharmacy.in'), false);
  assert.equal(isProductionHttpsUrl('https://examplepharmacy.in'), true);
  assert.equal(isProductionHttpsUrl('http://examplepharmacy.in'), false);
  assert.equal(isProductionHttpsUrl('https://localhost:5173'), false);
});

test('dev mode with empty SITE_URL falls back to http://localhost:5173 and disables canonical/QR', () => {
  const resolved = resolveSiteUrl({
    configuredSiteUrl: '',
    requestOrigin: null,
    isProduction: false,
  });

  assert.equal(resolved.url, DEV_FALLBACK_FRONTEND_URL);
  assert.equal(resolved.origin, 'http://localhost:5173');
  assert.equal(resolved.source, 'dev_fallback');
  assert.equal(resolved.isProductionReady, false);
  assert.equal(resolved.canGeneratePermanentQr, false);
  assert.equal(resolved.canonicalUrl, null);
  assert.equal(buildCanonicalUrl(resolved, '/medicines'), null);
  assert.ok(resolved.warning);
});

test('dev mode prefers actual request/browser origin when SITE_URL is empty', () => {
  const resolved = resolveSiteUrl({
    configuredSiteUrl: '',
    requestOrigin: 'http://localhost:3000/some/path?x=1',
    isProduction: false,
  });

  assert.equal(resolved.url, 'http://localhost:3000');
  assert.equal(resolved.origin, 'http://localhost:3000');
  assert.equal(resolved.source, 'request_origin');
  assert.equal(resolved.isProductionReady, false);
  assert.equal(resolved.canGeneratePermanentQr, false);
  assert.equal(resolved.canonicalUrl, null);
});

test('dev mode with configured localhost or preview URL never enables permanent QR or canonical URLs', () => {
  const preview = resolveSiteUrl({
    configuredSiteUrl: 'https://ais-dev-abc-123.asia-east1.run.app',
    requestOrigin: null,
    isProduction: false,
  });
  assert.equal(preview.isProductionReady, false);
  assert.equal(preview.canGeneratePermanentQr, false);
  assert.equal(preview.canonicalUrl, null);
  assert.equal(canPrintQrForUrl(preview.url).allowed, false);
});

test('production mode requires a non-local HTTPS SITE_URL and ignores untrusted request Origin', () => {
  const missing = resolveSiteUrl({
    configuredSiteUrl: '',
    requestOrigin: 'https://evil.example.com',
    isProduction: true,
  });
  assert.equal(missing.url, null);
  assert.equal(missing.source, 'missing');
  assert.equal(missing.isProductionReady, false);
  assert.equal(missing.canGeneratePermanentQr, false);
  assert.equal(missing.canonicalUrl, null);

  const localInProd = resolveSiteUrl({
    configuredSiteUrl: 'http://localhost:5173',
    requestOrigin: null,
    isProduction: true,
  });
  assert.equal(localInProd.isProductionReady, false);
  assert.equal(localInProd.canGeneratePermanentQr, false);
  assert.equal(localInProd.canonicalUrl, null);

  const validProd = resolveSiteUrl({
    configuredSiteUrl: 'https://examplepharmacy.in/',
    requestOrigin: 'https://evil.example.com',
    isProduction: true,
  });
  assert.equal(validProd.url, 'https://examplepharmacy.in');
  assert.equal(validProd.origin, 'https://examplepharmacy.in');
  assert.equal(validProd.source, 'configured');
  assert.equal(validProd.isProductionReady, true);
  assert.equal(validProd.canGeneratePermanentQr, true);
  assert.equal(buildCanonicalUrl(validProd, '/medicines/'), 'https://examplepharmacy.in/medicines');
  assert.equal(buildCanonicalUrl(validProd, '/'), 'https://examplepharmacy.in');
  assert.equal(canPrintQrForUrl(validProd.url).allowed, true);
});

test('buildSafeRedirectUrl prevents open redirects and preserves valid same-origin paths', () => {
  const dev = resolveSiteUrl({
    configuredSiteUrl: '',
    requestOrigin: 'http://localhost:5173',
    isProduction: false,
  });

  assert.equal(buildSafeRedirectUrl(dev, '/admin/login?reset=1'), 'http://localhost:5173/admin/login?reset=1');
  assert.equal(buildSafeRedirectUrl(dev, '//evil.example.com/phish'), null);
  assert.equal(buildSafeRedirectUrl(dev, 'https://evil.example.com'), null);
  assert.equal(buildSafeRedirectUrl(dev, 'javascript:alert(1)'), null);
  assert.equal(buildSafeRedirectUrl(dev, '/\\evil.com'), null);
});

test('server env helpers allow blank SITE_URL in dev and enforce it in production', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevSiteUrl = process.env.SITE_URL;
  try {
    process.env.NODE_ENV = 'development';
    process.env.SITE_URL = '';

    const devResolved = resolveRequestSiteUrl({ origin: undefined });
    assert.equal(devResolved.url, 'http://localhost:5173');
    assert.equal(devResolved.canGeneratePermanentQr, false);

    const devWithOrigin = resolveRequestSiteUrl({ origin: 'http://127.0.0.1:5173' });
    assert.equal(devWithOrigin.url, 'http://127.0.0.1:5173');
    assert.equal(devWithOrigin.source, 'request_origin');

    assert.doesNotThrow(() => assertProductionSiteUrlIfRequired());

    process.env.NODE_ENV = 'production';
    process.env.SITE_URL = '';
    assert.throws(() => assertProductionSiteUrlIfRequired(), /SITE_URL is required/);

    process.env.SITE_URL = 'http://localhost:5173';
    assert.throws(() => assertProductionSiteUrlIfRequired(), /public HTTPS domain/);

    process.env.SITE_URL = 'https://examplepharmacy.in';
    const prodOk = assertProductionSiteUrlIfRequired();
    assert.equal(prodOk.isProductionReady, true);
    assert.equal(prodOk.canGeneratePermanentQr, true);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevSiteUrl === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = prevSiteUrl;
  }
});
