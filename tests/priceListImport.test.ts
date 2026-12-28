import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  cleanExtractedText,
  extractMedicinesFromCsv,
  findPriceListDuplicates,
  findPurchasePriceHeadersInCsv,
  matchesPublicMedicineSearch,
  normalizeExtractedRow,
  parseCsvLine,
  parsePriceListMrp,
  shouldAutoLinkDuplicate,
  validatePriceListItemPatch,
  type ExistingCatalogueMedicine,
} from '../shared/priceListImportHelpers';

const ROOT = resolve(process.cwd());

const EXISTING_DEMO_MEDS: ExistingCatalogueMedicine[] = [
  {
    id: '11111111-1111-4111-8111-111111111101',
    medicine_name: 'Sample Paracetamol 500 mg',
    brand_name: 'Sample Brand',
    generic_name: 'Paracetamol',
    manufacturer_name: 'Sample Pharma',
    strength: '500 mg',
    dosage_form: 'Tablet',
    pack_unit: '10 tablets',
    mrp: 20,
    show_publicly: true,
    is_archived: false,
  },
  {
    id: '11111111-1111-4111-8111-111111111102',
    medicine_name: 'Sample Cetirizine 10 mg',
    brand_name: null,
    generic_name: 'Cetirizine',
    manufacturer_name: 'Sample Pharma',
    strength: '10 mg',
    dosage_form: 'Tablet',
    pack_unit: '10 tablets',
    mrp: 30,
    show_publicly: true,
    is_archived: false,
  },
  {
    id: '11111111-1111-4111-8111-111111111103',
    medicine_name: 'Sample ORS Hydration Sachet',
    brand_name: null,
    generic_name: 'Oral rehydration salts',
    manufacturer_name: 'Sample Labs',
    strength: '21 g',
    dosage_form: 'Powder',
    pack_unit: '1 sachet',
    mrp: 21,
    show_publicly: true,
    is_archived: false,
  },
  {
    id: '11111111-1111-4111-8111-111111111104',
    medicine_name: 'Sample Vitamin D3 Cholecalciferol',
    brand_name: null,
    generic_name: 'Cholecalciferol',
    manufacturer_name: 'Sample Labs',
    strength: '60000 IU',
    dosage_form: 'Sachet',
    pack_unit: '1 sachet',
    mrp: 35,
    show_publicly: true,
    is_archived: false,
  },
  {
    id: '11111111-1111-4111-8111-111111111105',
    medicine_name: 'Test Syrup',
    brand_name: null,
    generic_name: null,
    manufacturer_name: null,
    strength: '100 ml',
    dosage_form: 'Syrup',
    pack_unit: '1 bottle',
    mrp: 50,
    show_publicly: true,
    is_archived: false,
  },
];

const SIXTEEN_SAMPLE_ENTRIES = [
  {
    medicine_name: 'Paracetamol Tablets IP',
    generic_name: 'Paracetamol',
    strength: '500 mg',
    pack_unit: '10 tablets',
    manufacturer_name: 'Demo Pharma Ltd.',
    mrp: 24,
  },
  {
    medicine_name: 'Omeprazole Capsules IP',
    generic_name: 'Omeprazole',
    strength: '20 mg',
    pack_unit: '10 capsules',
    manufacturer_name: 'Northstar Remedies',
    mrp: 68,
  },
  {
    medicine_name: 'Cetirizine Tablets IP',
    generic_name: 'Cetirizine',
    strength: '10 mg',
    pack_unit: '10 tablets',
    manufacturer_name: 'Cedar Healthcare',
    mrp: 32,
  },
  {
    medicine_name: 'ORS Powder',
    generic_name: 'Oral rehydration salts',
    strength: '21 g',
    pack_unit: '1 sachet',
    manufacturer_name: 'Riverbend Labs',
    mrp: 22,
  },
  {
    medicine_name: 'Pantoprazole Tablets IP',
    generic_name: 'Pantoprazole',
    strength: '40 mg',
    pack_unit: '10 tablets',
    manufacturer_name: 'Asterion Pharma',
    mrp: 59,
  },
  {
    medicine_name: 'Azithromycin Tablets IP',
    generic_name: 'Azithromycin',
    strength: '500 mg',
    pack_unit: '3 tablets',
    manufacturer_name: 'Demo Pharma Ltd.',
    mrp: 96,
  },
  {
    medicine_name: 'Amoxicillin Capsules IP',
    generic_name: 'Amoxicillin',
    strength: '500 mg',
    pack_unit: '10 capsules',
    manufacturer_name: 'Northstar Remedies',
    mrp: 88,
  },
  {
    medicine_name: 'Ibuprofen Tablets IP',
    generic_name: 'Ibuprofen',
    strength: '200 mg',
    pack_unit: '10 tablets',
    manufacturer_name: 'Cedar Healthcare',
    mrp: 28,
  },
  {
    medicine_name: 'Antacid Oral Suspension',
    generic_name: 'Aluminium hydroxide + magnesium hydroxide',
    strength: null,
    pack_unit: '170 ml',
    manufacturer_name: 'Riverbend Labs',
    mrp: 112,
  },
  {
    medicine_name: 'Multivitamin Tablets',
    generic_name: 'Multivitamin preparation',
    strength: null,
    pack_unit: '10 tablets',
    manufacturer_name: 'Asterion Pharma',
    mrp: 75,
  },
  {
    medicine_name: 'Metformin Tablets IP',
    generic_name: 'Metformin',
    strength: '500 mg',
    pack_unit: '10 tablets',
    manufacturer_name: 'Demo Pharma Ltd.',
    mrp: 34,
  },
  {
    medicine_name: 'Atorvastatin Tablets IP',
    generic_name: 'Atorvastatin',
    strength: '10 mg',
    pack_unit: '10 tablets',
    manufacturer_name: 'Northstar Remedies',
    mrp: 54,
  },
  {
    medicine_name: 'Diclofenac Gel',
    generic_name: 'Diclofenac',
    strength: null,
    pack_unit: '30 g',
    manufacturer_name: 'Cedar Healthcare',
    mrp: 92,
  },
  {
    medicine_name: 'Cough Syrup',
    generic_name: 'Herbal cough preparation',
    strength: null,
    pack_unit: '100 ml',
    manufacturer_name: 'Riverbend Labs',
    mrp: 86,
  },
  {
    medicine_name: 'Vitamin C Tablets',
    generic_name: 'Ascorbic acid',
    strength: '500 mg',
    pack_unit: '10 tablets',
    manufacturer_name: 'Asterion Pharma',
    mrp: 48,
  },
  {
    medicine_name: 'Saline Nasal Spray',
    generic_name: 'Sodium chloride',
    strength: null,
    pack_unit: '20 ml',
    manufacturer_name: 'Demo Pharma Ltd.',
    mrp: 105,
  },
];

test('shared/priceListImportHelpers.ts is browser-safe (no Buffer usage)', () => {
  const src = readFileSync(resolve(ROOT, 'shared/priceListImportHelpers.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.equal(/\bBuffer\b/.test(src), false, 'shared helper must never reference Node Buffer');
});

test('cleanExtractedText & parsePriceListMrp sanitize placeholders and never invent data', () => {
  assert.equal(cleanExtractedText('N/A'), null);
  assert.equal(cleanExtractedText('  -- '), null);
  assert.equal(cleanExtractedText('Antacid\nOral  Suspension'), 'Antacid Oral Suspension');
  assert.equal(parsePriceListMrp('₹112.00'), 112);
  assert.equal(parsePriceListMrp('Rs. 1,245.50'), 1245.5);
  assert.equal(parsePriceListMrp('unreadable'), null);
  assert.equal(parsePriceListMrp(-10), null);
});

test('normalizeExtractedRow flags missing/invalid MRP as low confidence', () => {
  const missingMrp = normalizeExtractedRow({
    medicine_name: 'Antacid Oral Suspension',
    generic_name: 'Aluminium hydroxide + magnesium hydroxide',
    mrp: '',
  });
  assert.ok(missingMrp);
  assert.equal(missingMrp.mrp, null);
  assert.equal(missingMrp.confidence, 'low');

  const badMrp = normalizeExtractedRow({
    medicine_name: 'ORS Powder',
    mrp: 'abc',
  });
  assert.ok(badMrp);
  assert.equal(badMrp.mrp, null);
  assert.equal(badMrp.confidence, 'low');

  const ok = normalizeExtractedRow({
    medicine_name: 'Antacid Oral Suspension',
    generic_name: 'Aluminium hydroxide + magnesium hydroxide',
    pack_unit: '170 ml',
    manufacturer_name: 'Riverbend Labs',
    mrp: '112.00',
    confidence: 'high',
  });
  assert.ok(ok);
  assert.equal(ok.mrp, 112);
  assert.equal(ok.confidence, 'high');
  assert.equal('quantity' in ok, false, 'must never invent stock quantity');
  assert.equal('availability_status' in ok, false, 'must never infer availability');
});

test('extractMedicinesFromCsv parses BOM, quoted commas, and leaves missing fields null', () => {
  assert.deepEqual(parseCsvLine('"Antacid, Oral Suspension","Riverbend Labs",₹112.00'), [
    'Antacid, Oral Suspension',
    'Riverbend Labs',
    '₹112.00',
  ]);

  const csv = [
    '\uFEFFMedicine Name,Generic,Strength,Pack Size,Manufacturer,MRP',
    '"Antacid Oral Suspension","Aluminium hydroxide + magnesium hydroxide",,"170 ml","Riverbend Labs","₹112.00"',
    '"ORS Powder","Oral rehydration salts","21 g","1 sachet","Riverbend Labs",""',
    ',,,,,',
  ].join('\r\n');

  const rows = extractMedicinesFromCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].medicine_name, 'Antacid Oral Suspension');
  assert.equal(rows[0].generic_name, 'Aluminium hydroxide + magnesium hydroxide');
  assert.equal(rows[0].strength, null);
  assert.equal(rows[0].mrp, 112);
  assert.equal(rows[0].confidence, 'high');

  assert.equal(rows[1].medicine_name, 'ORS Powder');
  assert.equal(rows[1].mrp, null);
  assert.equal(rows[1].confidence, 'low');
});

test('findPriceListDuplicates detects exact/same-strength matches and avoids strength mismatches', () => {
  const paraMatch = findPriceListDuplicates(SIXTEEN_SAMPLE_ENTRIES[0], EXISTING_DEMO_MEDS);
  assert.ok(paraMatch.length >= 1, 'should detect Paracetamol 500 mg duplicate');
  assert.equal(paraMatch[0].medicineId, '11111111-1111-4111-8111-111111111101');
  assert.ok(paraMatch[0].score >= 55);

  const cetMatch = findPriceListDuplicates(SIXTEEN_SAMPLE_ENTRIES[2], EXISTING_DEMO_MEDS);
  assert.ok(cetMatch.length >= 1, 'should detect Cetirizine 10 mg duplicate');
  assert.equal(cetMatch[0].medicineId, '11111111-1111-4111-8111-111111111102');

  const orsMatch = findPriceListDuplicates(SIXTEEN_SAMPLE_ENTRIES[3], EXISTING_DEMO_MEDS);
  assert.ok(orsMatch.length >= 1, 'should detect ORS 21 g duplicate');
  assert.equal(orsMatch[0].medicineId, '11111111-1111-4111-8111-111111111103');

  // Different strength should drop below threshold
  const wrongStrength = findPriceListDuplicates(
    {
      medicine_name: 'Paracetamol Tablets IP',
      generic_name: 'Paracetamol',
      strength: '650 mg',
    },
    EXISTING_DEMO_MEDS
  );
  assert.equal(
    wrongStrength.length,
    0,
    'Paracetamol 650 mg must NOT auto-match existing Paracetamol 500 mg'
  );

  // Antacid should not match any existing demo medicine
  const antacidMatch = findPriceListDuplicates(SIXTEEN_SAMPLE_ENTRIES[8], EXISTING_DEMO_MEDS);
  assert.equal(antacidMatch.length, 0);
});

test('matchesPublicMedicineSearch matches all 16 entries and required salt/phrase queries', () => {
  for (const entry of SIXTEEN_SAMPLE_ENTRIES) {
    assert.equal(
      matchesPublicMedicineSearch(entry, entry.medicine_name),
      true,
      `Exact name should match: ${entry.medicine_name}`
    );
    if (entry.generic_name) {
      assert.equal(
        matchesPublicMedicineSearch(entry, entry.generic_name),
        true,
        `Generic name should match: ${entry.generic_name}`
      );
    }
  }

  const antacid = SIXTEEN_SAMPLE_ENTRIES[8];
  for (const q of [
    'Antacid Oral Suspension',
    'Antacid',
    'antacid suspension',
    'Aluminium hydroxide',
    'Magnesium hydroxide',
    'Riverbend Labs',
  ]) {
    assert.equal(matchesPublicMedicineSearch(antacid, q), true, `Query "${q}" must match Antacid`);
  }

  const matchedByOmeprazole = SIXTEEN_SAMPLE_ENTRIES.filter((m) =>
    matchesPublicMedicineSearch(m, 'Omeprazole')
  );
  assert.deepEqual(
    matchedByOmeprazole.map((m) => m.medicine_name),
    ['Omeprazole Capsules IP']
  );

  const matchedByParacetamol = SIXTEEN_SAMPLE_ENTRIES.filter((m) =>
    matchesPublicMedicineSearch(m, 'Paracetamol')
  );
  assert.deepEqual(
    matchedByParacetamol.map((m) => m.medicine_name),
    ['Paracetamol Tablets IP']
  );

  const matchedByAscorbic = SIXTEEN_SAMPLE_ENTRIES.filter((m) =>
    matchesPublicMedicineSearch(m, 'Ascorbic acid')
  );
  assert.deepEqual(
    matchedByAscorbic.map((m) => m.medicine_name),
    ['Vitamin C Tablets']
  );

  const matchedBySaline = SIXTEEN_SAMPLE_ENTRIES.filter((m) =>
    matchesPublicMedicineSearch(m, 'Sodium chloride')
  );
  assert.deepEqual(
    matchedBySaline.map((m) => m.medicine_name),
    ['Saline Nasal Spray']
  );
});

test('validatePriceListItemPatch rejects invalid values and accepts clean edits', () => {
  assert.equal(validatePriceListItemPatch({ medicine_name: '  ' }).ok, false);
  assert.equal(validatePriceListItemPatch({ mrp: -5 }).ok, false);
  assert.equal(validatePriceListItemPatch({ mrp: 'not-a-number' }).ok, false);
  assert.equal(validatePriceListItemPatch({ review_status: 'published' }).ok, false);
  assert.equal(validatePriceListItemPatch({ duplicate_action: 'overwrite' }).ok, false);
  assert.equal(validatePriceListItemPatch({ linked_medicine_id: 'not-a-uuid' }).ok, false);
  assert.equal(validatePriceListItemPatch({}).ok, false);

  const ok = validatePriceListItemPatch({
    medicine_name: 'Antacid Oral Suspension',
    generic_name: 'Aluminium hydroxide + magnesium hydroxide',
    mrp: '112.00',
    review_status: 'confirmed',
    duplicate_action: 'create_new',
    update_existing_mrp: false,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.data.mrp, 112);
    assert.equal(ok.data.review_status, 'confirmed');
    assert.equal(ok.data.duplicate_action, 'create_new');
  }
});

test('Migration 0008 enforces RLS, composite tenant-safe FKs, security_barrier view, and honest availability', () => {
  const sql = readFileSync(
    resolve(ROOT, 'supabase/migrations/0008_price_list_catalogue_import.sql'),
    'utf8'
  );
  assert.match(sql, /^begin;/m);
  assert.match(sql, /^commit;/m);
  assert.match(sql, /alter table public\.price_list_items enable row level security;/i);
  assert.match(sql, /revoke all on table public\.price_list_items from public, anon;/i);
  assert.match(sql, /foreign key \(price_list_id, pharmacy_id\)/i);
  assert.match(sql, /foreign key \(linked_medicine_id, pharmacy_id\)/i);
  assert.match(sql, /foreign key \(published_medicine_id, pharmacy_id\)/i);
  assert.match(sql, /with \(security_barrier = true\)/i);
  assert.match(sql, /revoke all on table public\.public_medicines_latest from public, anon, authenticated;/i);
  assert.match(sql, /grant select on table public\.public_medicines_latest to anon, authenticated;/i);
  assert.match(sql, /availability_not_confirmed/);
  assert.match(sql, /pl\.status = 'published'/);
  assert.match(sql, /pli\.review_status = 'confirmed'/);
  assert.match(sql, /availability_confirmed boolean not null default true/i);
  // Zero destructive SQL
  assert.equal(/\bdrop table\b/i.test(sql), false);
  assert.equal(/\btruncate\b/i.test(sql), false);
  assert.equal(/\bdelete from\b/i.test(sql), false);
});

test('priceListImportRoutes enforces authz, tenant isolation, and never invents stock or deletes medicines', () => {
  const routes = readFileSync(resolve(ROOT, 'server/priceListImportRoutes.ts'), 'utf8');
  assert.match(routes, /requireAuthenticatedActor/);
  assert.match(routes, /requirePharmacyCapability\('pharmacy:view'\)/);
  assert.match(routes, /requirePharmacyCapability\('price_list:draft'\)/);
  assert.match(routes, /validateTenantStoragePath/);
  assert.match(routes, /availability_confirmed:\s*false/);
  assert.match(routes, /show_publicly:\s*false/, 'Point 1: imported medicines must be saved as hidden private drafts');
  assert.equal(/show_publicly:\s*true/.test(routes), false, 'Point 1: must never auto-publish imported medicines');
  assert.match(routes, /Linked medicine must belong to the same pharmacy/);
  // Must never touch medicine_batches or published_stock
  assert.equal(/from\('medicine_batches'\)/.test(routes), false);
  assert.equal(/from\('published_stock'\)/.test(routes), false);
  // Must never delete medicines
  assert.equal(/from\('medicines'\)[\s\S]{0,120}\.delete\(/.test(routes), false);
});

test('Point 1: new medicines created from price lists are hidden private drafts until explicitly shown', () => {
  const routes = readFileSync(resolve(ROOT, 'server/priceListImportRoutes.ts'), 'utf8');
  const insertMatch = routes.match(/\.from\('medicines'\)\s*\.insert\(\{[\s\S]*?\}\)/);
  assert.ok(insertMatch, 'Expected medicines insert block in priceListImportRoutes.ts');
  assert.match(insertMatch[0], /show_publicly:\s*false/);
  assert.match(insertMatch[0], /availability_confirmed:\s*false/);
  assert.match(insertMatch[0], /is_featured:\s*false/);

  const sql = readFileSync(
    resolve(ROOT, 'supabase/migrations/0008_price_list_catalogue_import.sql'),
    'utf8'
  );
  const showPubliclyChecks = sql.match(/m\.show_publicly\s*=\s*true/g) ?? [];
  assert.equal(
    showPubliclyChecks.length,
    2,
    'public_medicines_latest must require show_publicly = true on both weekly_rows and price_list_rows'
  );
});

test('Point 2: matches duplicates across name, generic, strength, and pack and renders editable review table with row selection', () => {
  // Different product/brand name, but same generic + strength + pack -> strong duplicate (>= 60)
  const genericPackMatch = findPriceListDuplicates(
    {
      medicine_name: 'Crocin Advance',
      generic_name: 'Paracetamol',
      strength: '500 mg',
      pack_unit: '10 tablets',
    },
    EXISTING_DEMO_MEDS
  );
  assert.ok(genericPackMatch.length >= 1, 'must match on generic + strength + pack');
  assert.equal(genericPackMatch[0].medicineId, '11111111-1111-4111-8111-111111111101');
  assert.ok(
    genericPackMatch[0].score >= 60,
    `Expected strong duplicate score >= 60 for generic+strength+pack, got ${genericPackMatch[0].score}`
  );
  assert.match(genericPackMatch[0].reason, /generic/i);
  assert.match(genericPackMatch[0].reason, /strength/i);
  assert.match(genericPackMatch[0].reason, /pack/i);

  const routes = readFileSync(resolve(ROOT, 'server/priceListImportRoutes.ts'), 'utf8');
  assert.match(routes, /shouldAutoLinkDuplicate\(dupes\[0\]\)/);
  assert.match(routes, /dupes\.length > 0\s*\?\s*'skip'/);
  assert.equal(/dupes\[0\]\.score\s*>=\s*60/.test(routes), false, 'Must not auto-link on raw score >= 60');

  // Verify linking never overwrites existing medicine name, brand, or manufacturer
  const linkSection = routes.slice(
    routes.indexOf("row.duplicate_action === 'link_existing'"),
    routes.indexOf('// Create a brand new public.medicines record')
  );
  assert.doesNotMatch(linkSection, /medicine_name:|brand_name:|manufacturer_name:/);

  const modal = readFileSync(resolve(ROOT, 'src/components/AdminPriceListImportModal.tsx'), 'utf8');
  assert.match(modal, /<table\b/);
  assert.match(modal, /Select all visible rows/);
  assert.match(modal, /Confirm selected/);
  assert.match(modal, /Skip selected/);
  assert.match(modal, /Possible duplicate/);
  assert.match(modal, /Not auto-linked/);
  assert.match(modal, /hidden private draft/i);
});

test('Point 2 safety: same generic, strength, and pack with different brand or manufacturer must NOT auto-link', () => {
  const existingCatalogue: ExistingCatalogueMedicine[] = [
    {
      id: '22222222-2222-4222-8222-222222222201',
      medicine_name: 'Azithral-500',
      brand_name: 'Azithral',
      generic_name: 'Azithromycin',
      manufacturer_name: 'Alembic Pharmaceuticals Ltd.',
      strength: '500 mg',
      dosage_form: 'Tablets',
      pack_unit: '5 tablets',
      mrp: 132,
      show_publicly: true,
      is_archived: false,
    },
    {
      id: '22222222-2222-4222-8222-222222222202',
      medicine_name: 'Azithral-500',
      brand_name: null,
      generic_name: 'Azithromycin',
      manufacturer_name: 'Alembic Pharmaceuticals Ltd.',
      strength: '500 mg',
      dosage_form: 'Tablets',
      pack_unit: '5 tablets',
      mrp: 132,
      show_publicly: true,
      is_archived: false,
    },
  ];

  // 1. Azithral-500 vs Azithromycin Tablets IP (different manufacturer, missing brand)
  const genericVsBranded = findPriceListDuplicates(
    {
      medicine_name: 'Azithromycin Tablets IP',
      brand_name: null,
      generic_name: 'Azithromycin',
      manufacturer_name: 'Cipla Ltd.',
      strength: '500 mg',
      pack_unit: '5 tablets',
    },
    [existingCatalogue[0]]
  );
  assert.equal(genericVsBranded.length, 1, 'Must flag as possible duplicate');
  assert.equal(genericVsBranded[0].matchType, 'possible_duplicate');
  assert.equal(genericVsBranded[0].autoLinkSafe, false);
  assert.equal(shouldAutoLinkDuplicate(genericVsBranded[0]), false);
  assert.match(genericVsBranded[0].reason, /different manufacturer/i);

  // 2. Same generic, strength, pack, DIFFERENT brand AND manufacturer ("Azithral-500" vs "Azee 500")
  const differentBrandAndMfr = findPriceListDuplicates(
    {
      medicine_name: 'Azee 500',
      brand_name: 'Azee',
      generic_name: 'Azithromycin',
      manufacturer_name: 'Cipla Ltd.',
      strength: '500 mg',
      pack_unit: '5 tablets',
    },
    [existingCatalogue[0]]
  );
  assert.equal(differentBrandAndMfr.length, 1, 'Must flag as possible duplicate');
  assert.equal(differentBrandAndMfr[0].matchType, 'possible_duplicate');
  assert.equal(differentBrandAndMfr[0].autoLinkSafe, false);
  assert.equal(shouldAutoLinkDuplicate(differentBrandAndMfr[0]), false);
  assert.match(differentBrandAndMfr[0].reason, /different brand/i);
  assert.match(differentBrandAndMfr[0].reason, /different manufacturer/i);

  // 3. Same product name + generic + strength + pack, but DIFFERENT manufacturer -> must NOT auto-link
  const sameNameDiffMfr = findPriceListDuplicates(
    {
      medicine_name: 'Azithral-500',
      brand_name: 'Azithral',
      generic_name: 'Azithromycin',
      manufacturer_name: 'Other Pharma Ltd.',
      strength: '500 mg',
      pack_unit: '5 tablets',
    },
    [existingCatalogue[0]]
  );
  assert.equal(sameNameDiffMfr.length, 1);
  assert.equal(sameNameDiffMfr[0].matchType, 'possible_duplicate');
  assert.equal(sameNameDiffMfr[0].autoLinkSafe, false);
  assert.equal(shouldAutoLinkDuplicate(sameNameDiffMfr[0]), false);

  // 4. Same generic, strength, pack, and manufacturer, even with brand_name blank, but DIFFERENT name -> must NOT auto-link
  const diffNameSameMfr = findPriceListDuplicates(
    {
      medicine_name: 'Azithromycin Tablets IP',
      brand_name: null,
      generic_name: 'Azithromycin',
      manufacturer_name: 'Alembic Pharmaceuticals Ltd.',
      strength: '500 mg',
      pack_unit: '5 tablets',
    },
    [existingCatalogue[1]]
  );
  assert.equal(diffNameSameMfr.length, 1);
  assert.equal(diffNameSameMfr[0].matchType, 'possible_duplicate');
  assert.equal(diffNameSameMfr[0].autoLinkSafe, false);
  assert.equal(shouldAutoLinkDuplicate(diffNameSameMfr[0]), false);

  // 5. Generic-only row with omitted brand & manufacturer vs branded existing medicine -> must NOT auto-link
  const missingBrandAndMfr = findPriceListDuplicates(
    {
      medicine_name: 'Azithromycin Tablets IP',
      brand_name: null,
      generic_name: 'Azithromycin',
      manufacturer_name: null,
      strength: '500 mg',
      pack_unit: '5 tablets',
    },
    [existingCatalogue[0]]
  );
  assert.equal(missingBrandAndMfr.length, 1);
  assert.equal(missingBrandAndMfr[0].matchType, 'possible_duplicate');
  assert.equal(missingBrandAndMfr[0].autoLinkSafe, false);
  assert.equal(shouldAutoLinkDuplicate(missingBrandAndMfr[0]), false);

  // 6. True exact match (same name, brand, generic, manufacturer, strength, pack) -> safe to auto-link
  const exactSame = findPriceListDuplicates(
    {
      medicine_name: 'Azithral-500',
      brand_name: 'Azithral',
      generic_name: 'Azithromycin',
      manufacturer_name: 'Alembic Pharmaceuticals Ltd.',
      strength: '500 mg',
      pack_unit: '5 tablets',
    },
    [existingCatalogue[0]]
  );
  assert.equal(exactSame.length, 1);
  assert.equal(exactSame[0].matchType, 'exact_match');
  assert.equal(exactSame[0].autoLinkSafe, true);
  assert.equal(shouldAutoLinkDuplicate(exactSame[0]), true);
});

test('Point 3: rejects and strips PTR, PTC, and purchase prices from CSV, extraction, and patches', () => {
  const csvWithPurchaseCols = [
    'Medicine Name,Generic,Strength,Pack Size,MRP,PTR,PTC,Purchase Price,Wholesale Rate',
    '"Paracetamol Tablets IP","Paracetamol","500 mg","10 tablets","24.00","16.50","18.00","15.00","15.50"',
  ].join('\n');

  const flaggedHeaders = findPurchasePriceHeadersInCsv(csvWithPurchaseCols);
  assert.deepEqual(flaggedHeaders, ['PTR', 'PTC', 'Purchase Price', 'Wholesale Rate']);

  const parsed = extractMedicinesFromCsv(csvWithPurchaseCols);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].mrp, 24);
  for (const forbidden of ['ptr', 'ptc', 'purchase_price', 'wholesale_rate', 'cost_price']) {
    assert.equal(forbidden in parsed[0], false, `Must never extract ${forbidden}`);
  }

  const normalized = normalizeExtractedRow({
    medicine_name: 'ORS Powder',
    mrp: '22.00',
    ptr: '14.00',
    ptc: '16.00',
    purchase_price: '12.00',
    extraction_note: 'PTR 14.00 on sheet',
  });
  assert.ok(normalized);
  assert.equal('ptr' in normalized, false);
  assert.equal('ptc' in normalized, false);
  assert.equal('purchase_price' in normalized, false);
  assert.equal(normalized.extraction_note, null, 'Must strip PTR/PTC/purchase-price notes');

  for (const forbiddenKey of [
    'ptr',
    'ptc',
    'purchase_price',
    'purchase_cost',
    'cost_price',
    'wholesale_price',
    'dealer_price',
    'net_rate',
    'landing_price',
  ]) {
    assert.equal(
      validatePriceListItemPatch({ [forbiddenKey]: 10 }).ok,
      false,
      `Must reject forbidden key "${forbiddenKey}"`
    );
  }

  const extractor = readFileSync(resolve(ROOT, 'server/priceListExtractor.ts'), 'utf8');
  assert.match(extractor, /NEVER output.*PTR.*PTC.*purchase price/i);
  assert.match(extractor, /findPurchasePriceHeadersInCsv/);
});
