import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildDirectionsHref,
  buildPhoneHref,
  formatMrpLabel,
  formatOperatingHours,
  formatPharmacyAddress,
  formatPharmacyLocality,
  getMediaProxyPath,
  getShortHeroLine,
  pickPrimaryPharmacy,
} from '../src/lib/pharmacyDisplay';
import type { PublicPharmacySummary } from '../src/types/portal';

const ROOT = process.cwd();

test('3D hero model and Three.js dependencies are completely removed', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'src/components/CapsuleShowcase3D.tsx')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/components/CapsuleFallbackIllustration.tsx')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/lib/webglSupport.ts')), false);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(Boolean(pkg.dependencies?.three), false);
  assert.equal(Boolean(pkg.dependencies?.['@types/three']), false);
  assert.equal(Boolean(pkg.devDependencies?.['@types/three']), false);

  const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
  assert.equal(/three/i.test(viteCfg), false);
});

test('hero WebP image is saved locally under 250 KB and wired with required links & theme tokens', () => {
  const heroPath = path.join(ROOT, 'src/assets/images/hero-pharmacy.webp');
  assert.equal(fs.existsSync(heroPath), true, 'Expected optimized local hero-pharmacy.webp');
  const sizeBytes = fs.statSync(heroPath).size;
  assert.ok(sizeBytes > 0 && sizeBytes < 250 * 1024, `Hero WebP must be < 250 KB, got ${sizeBytes}`);

  const homeSrc = fs.readFileSync(path.join(ROOT, 'src/components/PharmacyHomeView.tsx'), 'utf8');
  assert.match(homeSrc, /hero-pharmacy\.webp/);
  assert.equal(/CapsuleShowcase3D|three|webglSupport/i.test(homeSrc), false);
  assert.match(homeSrc, /View medicines/);
  assert.match(homeSrc, /Call pharmacy/);
  for (const label of ['Medicines', 'Pharmacist', 'Licence', 'Price list', 'Contact']) {
    assert.match(homeSrc, new RegExp(`label:\\s*'${label}'`), `Missing quick card: ${label}`);
  }
  for (const banned of [
    /100%\s*genuine/i,
    /24\/7/i,
    /\badd to cart\b/i,
    /\bdiscount/i,
    /\bhome delivery\b/i,
    /\bonline payment\b/i,
    /\bprescription upload\b/i,
  ]) {
    assert.equal(banned.test(homeSrc), false, `Hero must not include banned claim: ${banned}`);
  }

  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  for (const token of ['--color-canvas', '--color-emerald', '--color-accent', '--color-footer', '--color-accent-soft']) {
    assert.ok(cssSrc.includes(token), `Missing CSS theme token: ${token}`);
  }
});

const samplePharmacy: PublicPharmacySummary = {
  id: '1',
  slug: 'sample-awadh-pharmacy',
  name: 'Awadh Care Pharmacy (Sample)',
  pharmacy_type: 'retail',
  licence_holder_name: 'Owner',
  locality: 'Hazratganj (Sample)',
  city: 'Lucknow',
  district: 'Lucknow',
  state: 'Uttar Pradesh',
  postal_code: '226001',
  phone: '+91 522 000 0000',
  introduction: 'First sentence. Second sentence with lots of extra details.',
  operating_hours: { mon_sat: '09:00 – 21:00', sun: 'Closed' },
  logo_path: null,
  hospital_pricing_published: false,
  is_primary: false,
  is_published: true,
  published_at: null,
  is_demo: false,
  last_stock_published_at: null,
};

test('pickPrimaryPharmacy prefers is_primary and falls back to first item', () => {
  const secondary = { ...samplePharmacy, id: '1', is_primary: false };
  const primary = { ...samplePharmacy, id: '2', is_primary: true };
  assert.equal(pickPrimaryPharmacy([secondary, primary])?.id, '2');
  assert.equal(pickPrimaryPharmacy([secondary])?.id, '1');
  assert.equal(pickPrimaryPharmacy([]), null);
});

test('formatPharmacyAddress and locality format UP premises cleanly with PIN', () => {
  assert.equal(
    formatPharmacyAddress({
      address_line1: '100 Station Road',
      locality: 'Hazratganj',
      city: 'Lucknow',
      district: 'Lucknow',
      state: 'Uttar Pradesh',
      postal_code: '226001',
    }),
    '100 Station Road, Hazratganj, Lucknow, Uttar Pradesh – 226001'
  );
  assert.equal(formatPharmacyLocality(samplePharmacy), 'Hazratganj (Sample), Lucknow');
});

test('formatOperatingHours handles object maps and string fallbacks', () => {
  assert.deepEqual(formatOperatingHours(samplePharmacy.operating_hours), [
    { label: 'Mon – Sat', value: '09:00 – 21:00' },
    { label: 'Sun', value: 'Closed' },
  ]);
  assert.deepEqual(formatOperatingHours('9 AM – 9 PM'), [{ label: 'Hours', value: '9 AM – 9 PM' }]);
  assert.deepEqual(formatOperatingHours(null), []);
});

test('safe phone, directions, MRP, hero copy, and media proxy helpers', () => {
  assert.equal(buildPhoneHref('+91 522 000 0000'), 'tel:+915220000000');
  assert.equal(buildPhoneHref('123'), null);
  assert.equal(
    buildDirectionsHref({ name: 'Care', map_url: 'javascript:alert(1)', city: 'Lucknow' })?.startsWith(
      'https://www.google.com/maps/search/?api=1&query='
    ),
    true
  );
  assert.equal(formatMrpLabel(20), 'MRP up to ₹20 (check the printed pack)');
  assert.equal(formatMrpLabel(22.5), 'MRP up to ₹22.50 (check the printed pack)');
  assert.equal(formatMrpLabel(null), null);
  assert.equal(getShortHeroLine(samplePharmacy), 'First sentence.');
  assert.equal(getMediaProxyPath('pharmacist-photos', '../secret'), null);
  assert.equal(
    getMediaProxyPath('pharmacist-photos', 'abc/photo 1.jpg'),
    '/api/media/pharmacist-photos/abc/photo%201.jpg'
  );
});
