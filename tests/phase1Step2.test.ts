import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildPharmacyNavLinks,
  buildQrTargetUrl,
  filterMedicines,
  getPharmacistPublicPhoto,
  getPharmacistPublicQualification,
  isValidQrCode,
  paginateItems,
} from '../src/lib/pharmacyDisplay';
import { parsePathname } from '../src/lib/router';
import type { PublicPharmacyDetail } from '../src/types/portal';

test('parsePathname routes all public pages and QR redirects cleanly', () => {
  assert.deepEqual(parsePathname('/'), {
    kind: 'home',
    slug: null,
    subPage: 'home',
    qrCode: null,
  });
  assert.deepEqual(parsePathname('/p/sample-awadh-pharmacy'), {
    kind: 'pharmacy',
    slug: 'sample-awadh-pharmacy',
    subPage: 'home',
    qrCode: null,
  });
  assert.deepEqual(parsePathname('/p/sample-awadh-pharmacy/medicines'), {
    kind: 'pharmacy',
    slug: 'sample-awadh-pharmacy',
    subPage: 'medicines',
    qrCode: null,
  });
  assert.deepEqual(parsePathname('/p/sample-awadh-pharmacy/pharmacist/'), {
    kind: 'pharmacy',
    slug: 'sample-awadh-pharmacy',
    subPage: 'pharmacist',
    qrCode: null,
  });
  assert.deepEqual(parsePathname('/p/sample-awadh-pharmacy/licence'), {
    kind: 'pharmacy',
    slug: 'sample-awadh-pharmacy',
    subPage: 'licence',
    qrCode: null,
  });
  assert.deepEqual(parsePathname('/p/sample-awadh-pharmacy/disclosure'), {
    kind: 'pharmacy',
    slug: 'sample-awadh-pharmacy',
    subPage: 'disclosure',
    qrCode: null,
  });
  assert.deepEqual(parsePathname('/q/ad8a864d63ba4d62'), {
    kind: 'qr',
    slug: null,
    subPage: 'disclosure',
    qrCode: 'ad8a864d63ba4d62',
  });
  assert.equal(parsePathname('/p/sample-awadh-pharmacy/unknown').kind, 'not_found');
  assert.equal(parsePathname('/admin/login').kind, 'admin_login');
});

test('buildQrTargetUrl points to /q/{code} using canonical origin when available', () => {
  assert.equal(isValidQrCode('ad8a864d63ba4d62'), true);
  assert.equal(isValidQrCode('bad'), false);
  assert.equal(isValidQrCode('../escape'), false);

  assert.equal(
    buildQrTargetUrl({
      slug: 'sample-awadh-pharmacy',
      public_url: 'https://care.example.in/p/sample-awadh-pharmacy',
      qr_code: 'ad8a864d63ba4d62',
    }),
    'https://care.example.in/q/ad8a864d63ba4d62'
  );
  assert.equal(
    buildQrTargetUrl({
      slug: 'sample-awadh-pharmacy',
      public_url: 'https://care.example.in/p/sample-awadh-pharmacy',
      qr_code: null,
    }),
    'https://care.example.in/p/sample-awadh-pharmacy/disclosure'
  );
});

test('pharmacist photo requires consent and qualification requires verification', () => {
  assert.equal(
    getPharmacistPublicPhoto({ has_photo_consent: false, photo_path: 'p1/avatar.jpg' }),
    null
  );
  assert.equal(
    getPharmacistPublicPhoto({ photo_path: 'p1/avatar.jpg' }),
    null
  );
  assert.equal(
    getPharmacistPublicPhoto({ has_photo_consent: true, photo_path: 'p1/avatar.jpg' }),
    '/api/media/pharmacist-photos/p1/avatar.jpg'
  );

  assert.equal(
    getPharmacistPublicQualification({ qualifications_verified: false, qualifications: 'B.Pharm' }),
    null
  );
  assert.equal(
    getPharmacistPublicQualification({ qualifications: 'B.Pharm' }),
    null
  );
  assert.equal(
    getPharmacistPublicQualification({ qualifications_verified: true, qualifications: 'B.Pharm' }),
    'B.Pharm'
  );
});

const sampleMeds: PublicPharmacyDetail['medicines'] = [
  {
    id: '1',
    medicine_id: 'm1',
    medicine_name: 'Sample Relief Tablet',
    brand_name: 'CareRel',
    generic_name: 'Paracetamol',
    manufacturer_name: 'Demo Labs',
    strength: '500 mg',
    dosage_form: 'Tablet',
    category: 'Analgesic',
    pack_unit: '10 tablets',
    mrp: 20,
    availability_status: 'available',
    public_quantity: null,
    is_featured: true,
    stock_updated_at: null,
  },
  {
    id: '2',
    medicine_id: 'm2',
    medicine_name: 'Sample Cough Syrup',
    brand_name: 'ClearAir',
    generic_name: 'Dextromethorphan',
    manufacturer_name: 'Demo Labs',
    strength: '100 ml',
    dosage_form: 'Syrup',
    category: 'Cough',
    pack_unit: '1 bottle',
    mrp: 95.5,
    availability_status: 'limited_stock',
    public_quantity: null,
    is_featured: false,
    stock_updated_at: null,
  },
];

test('filterMedicines and paginateItems handle search, availability filter, and bounds', () => {
  assert.equal(filterMedicines(sampleMeds, 'paracetamol', 'all').length, 1);
  assert.equal(filterMedicines(sampleMeds, '', 'limited_stock').length, 1);
  assert.equal(filterMedicines(sampleMeds, 'syrup', 'available').length, 0);

  const many = Array.from({ length: 26 }, (_, i) => i + 1);
  const p2 = paginateItems(many, 2, 12);
  assert.equal(p2.page, 2);
  assert.equal(p2.totalPages, 3);
  assert.equal(p2.startIndex, 12);
  assert.equal(p2.endIndex, 24);
  assert.equal(p2.items.length, 12);

  const pClamped = paginateItems(many, 99, 12);
  assert.equal(pClamped.page, 3);
  assert.deepEqual(pClamped.items, [25, 26]);
});

test('buildPharmacyNavLinks returns real page links', () => {
  const links = buildPharmacyNavLinks('sample-awadh-pharmacy', { isPrimary: true });
  assert.deepEqual(
    links.map((l) => l.href),
    [
      '/',
      '/p/sample-awadh-pharmacy/medicines',
      '/p/sample-awadh-pharmacy/pharmacist',
      '/p/sample-awadh-pharmacy/licence',
      '/#visit',
    ]
  );
});

test('new public pages contain no 3D on disclosure and no internal jargon copy', () => {
  const viewFiles = [
    'PharmacyMedicinesView.tsx',
    'PharmacyPharmacistView.tsx',
    'PharmacyLicenceView.tsx',
    'PharmacyDisclosureView.tsx',
    'PublicFooter.tsx',
  ];
  const disclosureSrc = fs.readFileSync(
    path.resolve('src/components/PharmacyDisclosureView.tsx'),
    'utf8'
  );
  assert.equal(/CapsuleShowcase3D|three/i.test(disclosureSrc), false);

  for (const file of viewFiles) {
    const src = fs.readFileSync(path.resolve('src/components', file), 'utf8');
    // Strip code comments and JS lines; check user-facing strings for banned terms
    assert.equal(src.includes('UP Pharmacy Registry'), false, `${file} mentions registry`);
    assert.equal(/\bsnapshot\b/i.test(src), false, `${file} mentions snapshot`);
    assert.equal(/\bD[1-9]\b|D10/.test(src), false, `${file} mentions D1-D10 codes`);
  }
});
