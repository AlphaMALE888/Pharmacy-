/**
 * Phase 5: Security hardening & display-bug regression tests.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createSlidingWindowRateLimiter, getClientIpKey } from '../server/rateLimiter';
import { assertProductionSessionSecretIfRequired } from '../server/sessionCookies';
import { formatMedicineHeading } from '../src/lib/pharmacyDisplay';

const ROOT = process.cwd();

describe('Phase 5 — production SESSION_SECRET startup guard', () => {
  it('refuses to start in production without a >=16 char SESSION_SECRET', () => {
    assert.throws(
      () =>
        assertProductionSessionSecretIfRequired({
          NODE_ENV: 'production',
          SESSION_SECRET: '',
        } as NodeJS.ProcessEnv),
      /SESSION_SECRET/
    );
    assert.throws(
      () =>
        assertProductionSessionSecretIfRequired({
          NODE_ENV: 'production',
          SESSION_SECRET: 'short-secret',
        } as NodeJS.ProcessEnv),
      /SESSION_SECRET/
    );
    assert.doesNotThrow(() =>
      assertProductionSessionSecretIfRequired({
        NODE_ENV: 'production',
        SESSION_SECRET: 'a-strong-16-plus-char-secret',
      } as NodeJS.ProcessEnv)
    );
    // Development remains unblocked without SESSION_SECRET
    assert.doesNotThrow(() =>
      assertProductionSessionSecretIfRequired({
        NODE_ENV: 'development',
        SESSION_SECRET: '',
      } as NodeJS.ProcessEnv)
    );
  });
});

describe('Phase 5 — sliding-window rate limiter', () => {
  it('enforces limit, reports retryAfterSeconds, isolates keys, and resets after window', () => {
    const limiter = createSlidingWindowRateLimiter({ limit: 3, windowMs: 10_000 });
    const t0 = 1_700_000_000_000;

    assert.equal(limiter.check('ip:1.2.3.4', t0).allowed, true);
    assert.equal(limiter.check('ip:1.2.3.4', t0 + 1000).allowed, true);
    assert.equal(limiter.check('ip:1.2.3.4', t0 + 2000).allowed, true);

    const blocked = limiter.check('ip:1.2.3.4', t0 + 3000);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
    assert.ok(blocked.retryAfterSeconds >= 1 && blocked.retryAfterSeconds <= 7);

    // Other key is independent
    assert.equal(limiter.check('ip:5.6.7.8', t0 + 3000).allowed, true);

    // Window expires
    assert.equal(limiter.check('ip:1.2.3.4', t0 + 10_001).allowed, true);
  });
});

describe('Phase 5 — server security hardening wiring', () => {
  it('calls SESSION_SECRET guard and sets baseline security headers in server/app.ts, server.ts, and api/index.ts', () => {
    const appSrc = fs.readFileSync(path.join(ROOT, 'server/app.ts'), 'utf8');
    assert.match(appSrc, /X-Content-Type-Options/);
    assert.match(appSrc, /Referrer-Policy/);
    assert.match(appSrc, /Cross-Origin-Opener-Policy/);
    assert.match(appSrc, /Permissions-Policy/);
    assert.match(appSrc, /Strict-Transport-Security/);
    assert.match(appSrc, /frame-ancestors 'self'/);

    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
    assert.match(serverSrc, /assertProductionSessionSecretIfRequired\(\)/);
    assert.match(serverSrc, /createApp\(\)/);

    const vercelEntrySrc = fs.readFileSync(path.join(ROOT, 'api/index.ts'), 'utf8');
    assert.match(vercelEntrySrc, /assertProductionSessionSecretIfRequired\(\)/);
    assert.match(vercelEntrySrc, /export default app;/);
  });

  it('configures Vercel deployment, SPA rewrites, 60s timeout budget, and client IP extraction', () => {
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')
    ) as {
      outputDirectory: string;
      functions: Record<string, { maxDuration: number }>;
      rewrites: Array<{ source: string; destination: string }>;
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    };
    assert.equal(vercelConfig.outputDirectory, 'dist');
    assert.equal(vercelConfig.functions['api/index.ts']?.maxDuration, 60);
    assert.ok(
      vercelConfig.rewrites.some((r) => r.source === '/api/(.*)' && r.destination === '/api/index')
    );
    assert.ok(
      vercelConfig.rewrites.some((r) => r.source === '/(.*)' && r.destination === '/index.html')
    );
    assert.ok(
      vercelConfig.headers
        .find((r) => r.source === '/(.*)')
        ?.headers.some((h) => h.key === 'X-Content-Type-Options')
    );

    // Client IP priority on Vercel
    assert.equal(
      getClientIpKey({
        ip: '10.0.0.1',
        headers: { 'x-vercel-forwarded-for': '203.0.113.5, 198.51.100.1', 'x-real-ip': '192.0.2.9' },
        socket: { remoteAddress: '127.0.0.1' },
      } as never),
      '203.0.113.5'
    );
    assert.equal(
      getClientIpKey({
        ip: '10.0.0.1',
        headers: { 'x-vercel-forwarded-for': 'not-an-ip', 'x-real-ip': '198.51.100.7' },
        socket: { remoteAddress: '127.0.0.1' },
      } as never),
      '198.51.100.7'
    );
    assert.equal(
      getClientIpKey({
        ip: '10.0.0.9',
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
      } as never),
      '10.0.0.9'
    );

    // Gemini retry budgets fit safely within Vercel 60s maxDuration
    const scanSrc = fs.readFileSync(path.join(ROOT, 'server/geminiScanner.ts'), 'utf8');
    const scanTimeout = Number(scanSrc.match(/SCAN_TIMEOUT_MS\s*=\s*([0-9_]+)/)?.[1]?.replace(/_/g, ''));
    assert.ok(scanTimeout > 0 && scanTimeout * 2 <= 55_000, `Unexpected scanTimeout: ${scanTimeout}`);

    const extractSrc = fs.readFileSync(path.join(ROOT, 'server/priceListExtractor.ts'), 'utf8');
    const extractTimeout = Number(
      extractSrc.match(/EXTRACT_TIMEOUT_MS\s*=\s*([0-9_]+)/)?.[1]?.replace(/_/g, '')
    );
    assert.ok(
      extractTimeout > 0 && extractTimeout * 2 <= 55_000,
      `Unexpected extractTimeout: ${extractTimeout}`
    );

    // Signed direct upload endpoints for price lists > 3.8 MB (up to 10 MB)
    const plRoutesSrc = fs.readFileSync(path.join(ROOT, 'server/qrAndPriceListRoutes.ts'), 'utf8');
    assert.match(plRoutesSrc, /\/price-lists\/:id\/file\/upload-url/);
    assert.match(plRoutesSrc, /\/price-lists\/:id\/file\/confirm/);
    assert.match(plRoutesSrc, /createSignedUploadUrl/);
    assert.match(plRoutesSrc, /detectPriceListMimeType\(fileBuffer/);

    const apiSrc = fs.readFileSync(path.join(ROOT, 'src/lib/api.ts'), 'utf8');
    assert.match(apiSrc, /compressImageIfOverLimit/);
    assert.match(apiSrc, /\/upload-url/);
    assert.match(apiSrc, /\/confirm/);

    const scanModalSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/AdminMedicineScanModal.tsx'),
      'utf8'
    );
    assert.match(scanModalSrc, /MAX_TOTAL_SCAN_PAYLOAD_BYTES/);
  });

  it('rate-limits login, public/media endpoints, and price-list extraction', () => {
    const httpSrc = fs.readFileSync(path.join(ROOT, 'server/httpRoutes.ts'), 'utf8');
    assert.match(httpSrc, /loginIpLimiter\.check/);
    assert.match(httpSrc, /loginEmailLimiter\.check/);
    assert.match(httpSrc, /router\.use\(\['\/public', '\/media'\]/);
    assert.match(httpSrc, /publicEndpointLimiter\.check/);

    const importSrc = fs.readFileSync(path.join(ROOT, 'server/priceListImportRoutes.ts'), 'utf8');
    assert.match(importSrc, /extractUserBurstLimiter\.check/);
    assert.match(importSrc, /extractPharmacyDailyLimiter\.check/);
  });

  it('authorizes logo and pharmacist photo uploads BEFORE rawImageParser buffers 5 MB', () => {
    const detailsSrc = fs.readFileSync(path.join(ROOT, 'server/detailsRoutes.ts'), 'utf8');

    const logoStart = detailsSrc.indexOf("'/admin/pharmacies/:pharmacyId/logo'");
    const logoSlice = detailsSrc.slice(logoStart, logoStart + 800);
    assert.ok(
      logoSlice.indexOf('authorizeCapability') > 0 &&
        logoSlice.indexOf('authorizeCapability') < logoSlice.indexOf('rawImageParser'),
      'Logo authz must run before rawImageParser'
    );

    const photoStart = detailsSrc.indexOf("'/admin/pharmacists/:id/photo'");
    const photoSlice = detailsSrc.slice(photoStart, photoStart + 1200);
    assert.ok(
      photoSlice.indexOf('authorizePharmacistPhotoWrite') > 0 &&
        photoSlice.indexOf('authorizePharmacistPhotoWrite') < photoSlice.indexOf('rawImageParser'),
      'Pharmacist photo authz must run before rawImageParser'
    );
  });
});

describe('Phase 5 — display bug fixes', () => {
  it('formatMedicineHeading avoids duplicating strength already present in medicine_name', () => {
    assert.equal(formatMedicineHeading('Paracetamol 500 mg', '500 mg'), 'Paracetamol 500 mg');
    assert.equal(formatMedicineHeading('Paracetamol 500mg', '500 mg'), 'Paracetamol 500mg');
    assert.equal(formatMedicineHeading('Amoxycillin 500 mg Tablet', '500 mg'), 'Amoxycillin 500 mg Tablet');
    assert.equal(formatMedicineHeading('Paracetamol Tablets IP', '500 mg'), 'Paracetamol Tablets IP 500 mg');
    assert.equal(formatMedicineHeading('Dolo 650', '650 mg'), 'Dolo 650 650 mg');
    assert.equal(formatMedicineHeading('ORS Powder', null), 'ORS Powder');
    assert.equal(formatMedicineHeading('ORS Powder', ''), 'ORS Powder');
  });

  it('uses formatMedicineHeading in public medicine displays and corrects import banner copy', () => {
    for (const rel of [
      'src/components/PharmacyHomeView.tsx',
      'src/components/PharmacyMedicinesView.tsx',
      'src/components/PharmacyDisclosureView.tsx',
      'src/components/PublicPharmacyView.tsx',
      'src/components/AdminWeeklyUpdatePanel.tsx',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.match(src, /formatMedicineHeading\(/, `${rel} must use formatMedicineHeading`);
    }

    const importModal = fs.readFileSync(
      path.join(ROOT, 'src/components/AdminPriceListImportModal.tsx'),
      'utf8'
    );
    assert.doesNotMatch(importModal, /duplicates default to linking existing records/i);
    assert.match(importModal, /only exact matches auto-link by default/i);
    assert.match(importModal, /possible duplicates are flagged and default to Skip/i);
  });
});

describe('Vercel ESM compatibility — explicit extensions on server-side relative imports', () => {
  function collectTsFiles(dir: string): string[] {
    const out: string[] = [];
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...collectTsFiles(full));
      else if (/\.(ts|mts|js|mjs)$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  it('uses explicit .js/.mjs/.cjs/.json extensions for every relative import/export in api/, server/, shared/, and server.ts', () => {
    const files = [
      ...collectTsFiles(path.join(ROOT, 'api')),
      ...collectTsFiles(path.join(ROOT, 'server')),
      ...collectTsFiles(path.join(ROOT, 'shared')),
      path.join(ROOT, 'server.ts'),
    ];
    const importRe = /(?:from\s+|import\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g;
    const violations: string[] = [];

    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      let match: RegExpExecArray | null;
      while ((match = importRe.exec(src)) !== null) {
        const spec = match[1];
        if (!/\.(js|mjs|cjs|json)$/.test(spec)) {
          const line = src.slice(0, match.index).split('\n').length;
          violations.push(`${path.relative(ROOT, file)}:${line} -> "${spec}"`);
        }
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Found server-side relative imports without explicit ESM file extension:\n${violations.join('\n')}`
    );
  });
});
