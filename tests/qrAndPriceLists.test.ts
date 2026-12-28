/**
 * Unit & security invariant tests for:
 *  1. Price-list document MIME & magic-byte validation (PDF, XLSX, XLS, CSV; rejects HTML/SVG/EXE/null bytes)
 *  2. Price-list create/patch validation & publish prerequisites
 *  3. QR counter poster configuration (preview URL printing locked + "DEMO, do not print")
 *  4. RBAC matrix for QR and Price Lists (qr:download, qr:generate, price_list:draft, price_list:publish, price_list:delete)
 *  5. Strict separation of online publishing vs physical counter display & retail-only hiding
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { authorizeCapability, type AuthenticatedActor } from '../server/authz';
import {
  MAX_PRICE_LIST_BYTES,
  buildPosterQrConfig,
  canPublishPriceList,
  detectPriceListMimeType,
  escapeSvgText,
  extensionForPriceListMime,
  formatFileSize,
  formatPriceListFileType,
  validatePriceListCreateInput,
  validatePriceListPatchInput,
} from '../shared/qrAndPriceListHelpers';

const ROOT = process.cwd();
const PHARM_A = '11111111-1111-4111-8111-111111111111';
const PHARM_B = '22222222-2222-4222-8222-222222222222';

function makeActor(
  role: 'super_admin' | 'pharmacy_owner' | 'pharmacist' | 'inventory_manager',
  pharmacyId: string | null = PHARM_A
): AuthenticatedActor {
  return {
    userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    email: 'staff@example.com',
    isActive: true,
    roles: [
      {
        pharmacyId,
        role,
        canPublishWeeklyStock: role === 'super_admin' || role === 'pharmacy_owner',
        isActive: true,
      },
    ],
  };
}

describe('Price list file validation & MIME magic-byte checks', () => {
  it('accepts genuine PDF, XLSX, XLS, and CSV payloads', () => {
    const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'ascii');
    assert.equal(detectPriceListMimeType(pdf, 'application/pdf', 'list.pdf'), 'application/pdf');
    assert.equal(extensionForPriceListMime('application/pdf'), 'pdf');

    const xlsx = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from('...[Content_Types].xml...xl/workbook.xml...', 'latin1'),
    ]);
    assert.equal(
      detectPriceListMimeType(xlsx, 'application/octet-stream', 'prices.xlsx'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );

    const xls = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.from('Workbook', 'utf16le'),
    ]);
    assert.equal(
      detectPriceListMimeType(xls, 'application/vnd.ms-excel', 'legacy.xls'),
      'application/vnd.ms-excel'
    );

    const csv = Buffer.from('Medicine,MRP\nParacetamol 500,15.00\n', 'utf8');
    assert.equal(detectPriceListMimeType(csv, 'text/csv', 'prices.csv'), 'text/csv');
    assert.equal(detectPriceListMimeType(csv, 'application/octet-stream', 'prices.csv'), 'text/csv');
  });

  it('rejects HTML, SVG, scripts, executables, non-XLSX zips, and binary CSV spoofs', () => {
    assert.equal(detectPriceListMimeType(Buffer.alloc(0), 'text/csv', 'empty.csv'), null);
    assert.equal(
      detectPriceListMimeType(Buffer.from('<html><body>x</body></html>'), 'text/csv', 'evil.csv'),
      null
    );
    assert.equal(
      detectPriceListMimeType(Buffer.from('<svg onload=alert(1)></svg>'), 'text/csv', 'evil.csv'),
      null
    );
    assert.equal(
      detectPriceListMimeType(
        Buffer.from('Medicine,MRP\n<script>alert(1)</script>,10'),
        'text/csv',
        'xss.csv'
      ),
      null
    );
    assert.equal(
      detectPriceListMimeType(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]), 'text/csv', 'bad.csv'),
      null
    );
    assert.equal(
      detectPriceListMimeType(Buffer.from('A,B\n1\0,2'), 'text/csv', 'nullbyte.csv'),
      null
    );
    const plainZip = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from('random.txt inside zip', 'latin1'),
    ]);
    assert.equal(detectPriceListMimeType(plainZip, 'application/octet-stream', 'fake.xlsx'), null);
  });

  it('validates metadata inputs and blocks status/premises mutation via PATCH', () => {
    const valid = validatePriceListCreateInput({
      title: 'April 2026 Retail MRP List',
      source_name: 'NPPA / Manufacturer circular',
      effective_date: '2026-04-01',
      notes: 'Printed binder kept at counter.',
    });
    assert.equal(valid.ok, true);

    assert.equal(validatePriceListCreateInput({ title: 'A' }).ok, false);
    assert.equal(
      validatePriceListCreateInput({ title: 'Valid Title', effective_date: '2026-02-31' }).ok,
      false
    );

    assert.equal(validatePriceListPatchInput({ status: 'published' }).ok, false);
    assert.equal(validatePriceListPatchInput({ premises_confirmed_at: '2026-04-01' }).ok, false);
    assert.equal(validatePriceListPatchInput({ file_path: 'other/file.pdf' }).ok, false);
    assert.equal(validatePriceListPatchInput({ title: 'Updated Title' }).ok, true);

    assert.equal(canPublishPriceList({ file_path: null }).ok, false);
    assert.equal(canPublishPriceList({ file_path: `${PHARM_A}/doc.pdf` }).ok, true);
    assert.equal(formatPriceListFileType('application/pdf'), 'PDF');
    assert.equal(formatFileSize(1536), '1.5 KB');
    assert.equal(MAX_PRICE_LIST_BYTES, 10 * 1024 * 1024);
  });
});

describe('QR poster safety & XML escaping', () => {
  it('disables printing and watermarks preview/local URLs as DEMO, do not print', () => {
    const preview = buildPosterQrConfig({
      qrCode: 'awadh-demo-01',
      slug: 'sample-awadh-pharmacy',
      siteOrigin: 'https://ais-dev-example.asia-east1.run.app',
      isProductionReady: false,
    });
    assert.equal(preview.canPrint, false);
    assert.equal(preview.isDemoPreview, true);
    assert.equal(preview.demoWatermark, 'DEMO, do not print');
    assert.equal(preview.headline, 'Scan for pharmacy information');
    assert.equal(preview.shortPath, '/q/awadh-demo-01');
    assert.equal(preview.targetUrl, 'https://ais-dev-example.asia-east1.run.app/q/awadh-demo-01');

    const prod = buildPosterQrConfig({
      qrCode: 'awadh-demo-01',
      slug: 'sample-awadh-pharmacy',
      siteOrigin: 'https://awadhcarepharmacy.in',
      isProductionReady: true,
    });
    assert.equal(prod.canPrint, true);
    assert.equal(prod.isDemoPreview, false);
    assert.equal(prod.demoWatermark, null);
    assert.equal(prod.targetUrl, 'https://awadhcarepharmacy.in/q/awadh-demo-01');
  });

  it('escapes SVG text safely', () => {
    assert.equal(
      escapeSvgText(`A & B <script>"test"</script>'`),
      'A &amp; B &lt;script&gt;&quot;test&quot;&lt;/script&gt;&#39;'
    );
  });
});

describe('QR & Price List RBAC, separation, and retail-only invariants', () => {
  it('enforces tenant-scoped capability matrix across roles', () => {
    const superAdmin = makeActor('super_admin', null);
    const ownerA = makeActor('pharmacy_owner', PHARM_A);
    const pharmA = makeActor('pharmacist', PHARM_A);
    const invA = makeActor('inventory_manager', PHARM_A);

    assert.equal(authorizeCapability(pharmA, 'qr:download', { pharmacyId: PHARM_A }).allowed, true);
    assert.equal(authorizeCapability(pharmA, 'qr:download', { pharmacyId: PHARM_B }).allowed, false);
    assert.equal(authorizeCapability(pharmA, 'qr:generate', { pharmacyId: PHARM_A }).allowed, false);
    assert.equal(authorizeCapability(ownerA, 'qr:generate', { pharmacyId: PHARM_A }).allowed, true);

    assert.equal(authorizeCapability(invA, 'price_list:draft', { pharmacyId: PHARM_A }).allowed, true);
    assert.equal(authorizeCapability(invA, 'price_list:publish', { pharmacyId: PHARM_A }).allowed, false);
    assert.equal(authorizeCapability(invA, 'price_list:delete', { pharmacyId: PHARM_A }).allowed, false);
    assert.equal(authorizeCapability(pharmA, 'price_list:publish', { pharmacyId: PHARM_A }).allowed, false);
    assert.equal(authorizeCapability(ownerA, 'price_list:publish', { pharmacyId: PHARM_A }).allowed, true);
    assert.equal(authorizeCapability(ownerA, 'price_list:publish', { pharmacyId: PHARM_B }).allowed, false);
    assert.equal(authorizeCapability(ownerA, 'price_list:delete', { pharmacyId: PHARM_A }).allowed, true);
    assert.equal(authorizeCapability(superAdmin, 'price_list:publish', { pharmacyId: PHARM_B }).allowed, true);
  });

  it('authorizes file upload BEFORE buffering raw body and keeps status & counter display strictly separate', () => {
    const routesSrc = fs.readFileSync(path.join(ROOT, 'server/qrAndPriceListRoutes.ts'), 'utf8');
    const authIdx = routesSrc.indexOf("requireValidPharmacyAndCapability('price_list:draft'),");
    const parserIdx = routesSrc.indexOf('rawDocumentParser(req, res');
    assert.ok(authIdx > 0 && parserIdx > authIdx, 'Auth middleware must run before rawDocumentParser');
    assert.match(routesSrc, /\/price-lists\/:id\/status/);
    assert.match(routesSrc, /\/price-lists\/:id\/premises-display/);

    // Verify status handler does not touch premises_confirmed_at and premises handler does not touch status
    const statusSection = routesSrc.slice(
      routesSrc.indexOf("'/admin/pharmacies/:pharmacyId/price-lists/:id/status'"),
      routesSrc.indexOf("'/admin/pharmacies/:pharmacyId/price-lists/:id/premises-display'")
    );
    assert.doesNotMatch(statusSection, /premisesPayload|premises_confirmed_at\s*:/);

    const premisesSection = routesSrc.slice(
      routesSrc.indexOf("'/admin/pharmacies/:pharmacyId/price-lists/:id/premises-display'"),
      routesSrc.indexOf("router.delete(")
    );
    assert.doesNotMatch(premisesSection, /statusPayload|status\s*:/);
  });

  it('hides hospital pricing and hospital pharmacy creation for retail pharmacies', () => {
    const shellSrc = fs.readFileSync(path.join(ROOT, 'src/components/AdminDashboardShell.tsx'), 'utf8');
    assert.match(shellSrc, /selectedPharmacy\.pharmacy_type === 'hospital'/);
    assert.match(shellSrc, /pharmacy_type:\s*'retail'/);
    assert.doesNotMatch(shellSrc, /<option value="hospital">/);

    const qrPanelSrc = fs.readFileSync(path.join(ROOT, 'src/components/AdminQrCodePanel.tsx'), 'utf8');
    assert.match(qrPanelSrc, /DEMO, do not print/);
    assert.match(qrPanelSrc, /disabled=\{!poster\.canPrint/);
    assert.match(qrPanelSrc, /Download PNG/);
    assert.match(qrPanelSrc, /Download SVG/);

    const sharedSrc = fs.readFileSync(path.join(ROOT, 'shared/qrAndPriceListHelpers.ts'), 'utf8');
    assert.doesNotMatch(sharedSrc, /\bBuffer\b/, 'shared/qrAndPriceListHelpers.ts must stay browser-safe');
  });

  it('Point 4 & 5: requires public-download confirmation before publishing and labels public price lists clearly', () => {
    const routesSrc = fs.readFileSync(path.join(ROOT, 'server/qrAndPriceListRoutes.ts'), 'utf8');
    assert.match(routesSrc, /confirmPublicDownload\s*!==\s*true/);
    assert.match(routesSrc, /public_download_confirmation_required/);
    assert.match(routesSrc, /public_download_confirmed:/);

    const panelSrc = fs.readFileSync(path.join(ROOT, 'src/components/AdminPriceListsPanel.tsx'), 'utf8');
    assert.match(panelSrc, /whole file becomes publicly downloadable/i);
    assert.match(panelSrc, /no purchase prices[\s\S]*?supplier\s+details, or private data/i);
    assert.match(panelSrc, /confirmPublicDownload:\s*publishConfirmed/);

    const importModalSrc = fs.readFileSync(path.join(ROOT, 'src/components/AdminPriceListImportModal.tsx'), 'utf8');
    assert.match(importModalSrc, /whole file becomes publicly downloadable/i);
    assert.match(importModalSrc, /no purchase prices[\s\S]*?supplier\s+details, or private data/i);
    assert.match(importModalSrc, /confirmPublicDownload:\s*Boolean\(options\?\.confirmPublicDownload\)/);

    for (const file of [
      'src/components/PharmacyHomeView.tsx',
      'src/components/PharmacyDisclosureView.tsx',
      'src/components/PublicPharmacyView.tsx',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
      assert.match(
        src,
        /Price reference only\. Availability not confirmed\./,
        `${file} must display the exact price-list disclaimer`
      );
    }
  });
});
