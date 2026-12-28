import assert from 'node:assert/strict';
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
import { shouldEnable3DShowcase, type SceneCapabilityInput } from '../src/lib/webglSupport';
import type { PublicPharmacySummary } from '../src/types/portal';

const capableDesktop: SceneCapabilityInput = {
  viewportWidth: 1366,
  prefersReducedMotion: false,
  saveData: false,
  hasWebGl: true,
  deviceMemoryGb: 8,
  hardwareConcurrency: 8,
};

test('enables 3D showcase on capable desktop viewports', () => {
  assert.equal(shouldEnable3DShowcase(capableDesktop), true);
  assert.equal(shouldEnable3DShowcase({ ...capableDesktop, viewportWidth: 640 }), true);
  assert.equal(
    shouldEnable3DShowcase({
      ...capableDesktop,
      deviceMemoryGb: null,
      hardwareConcurrency: null,
    }),
    true
  );
});

test('falls back to static illustration on narrow mobile viewports', () => {
  assert.equal(shouldEnable3DShowcase({ ...capableDesktop, viewportWidth: 360 }), false);
  assert.equal(shouldEnable3DShowcase({ ...capableDesktop, viewportWidth: 639 }), false);
});

test('falls back to static illustration when WebGL, motion, or data saver blocks 3D', () => {
  assert.equal(shouldEnable3DShowcase({ ...capableDesktop, hasWebGl: false }), false);
  assert.equal(shouldEnable3DShowcase({ ...capableDesktop, prefersReducedMotion: true }), false);
  assert.equal(shouldEnable3DShowcase({ ...capableDesktop, saveData: true }), false);
});

test('falls back to static illustration on low-memory or low-CPU devices', () => {
  assert.equal(shouldEnable3DShowcase({ ...capableDesktop, deviceMemoryGb: 2 }), false);
  assert.equal(shouldEnable3DShowcase({ ...capableDesktop, hardwareConcurrency: 2 }), false);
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
