import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  classifyBatchExpiry,
  computeEffectiveAvailability,
  computeEffectivePublicMrp,
  computeWeeklyStockDiff,
  isValidIsoDate,
  sortComplianceItems,
  summarizeMedicineBatches,
  validateBatchInput,
  validateMedicineInput,
  type BatchLike,
  type MedicineLike,
} from '../shared/stockHelpers';

test('sortComplianceItems sorts R1..R13 then H1..H6 in numeric order', () => {
  const shuffled = [
    { requirement_id: 'R10' },
    { requirement_id: 'H6' },
    { requirement_id: 'R2' },
    { requirement_id: 'R13' },
    { requirement_id: 'H1' },
    { requirement_id: 'R1' },
    { requirement_id: 'R11' },
    { requirement_id: 'R3' },
    { requirement_id: 'H2' },
    { requirement_id: 'R12' },
    { requirement_id: 'R9' },
  ];
  const sorted = sortComplianceItems(shuffled).map((r) => r.requirement_id);
  assert.deepEqual(sorted, [
    'R1',
    'R2',
    'R3',
    'R9',
    'R10',
    'R11',
    'R12',
    'R13',
    'H1',
    'H2',
    'H6',
  ]);
});

test('classifyBatchExpiry highlights expired, <=90 days expiring soon, and valid', () => {
  const today = '2026-12-27';
  assert.deepEqual(classifyBatchExpiry('2026-12-26', today), {
    status: 'expired',
    daysUntilExpiry: -1,
  });
  assert.deepEqual(classifyBatchExpiry('2026-12-27', today), {
    status: 'expiring_soon',
    daysUntilExpiry: 0,
  });
  assert.deepEqual(classifyBatchExpiry('2027-03-27', today), {
    status: 'expiring_soon',
    daysUntilExpiry: 90,
  });
  assert.deepEqual(classifyBatchExpiry('2027-03-28', today), {
    status: 'valid',
    daysUntilExpiry: 91,
  });
});

test('summarizeMedicineBatches excludes expired batches from quantity and max MRP', () => {
  const batches: BatchLike[] = [
    { id: 'b1', medicine_id: 'm1', batch_number: 'EXP1', expiry_date: '2026-12-01', quantity: 50, mrp: 200 },
    { id: 'b2', medicine_id: 'm1', batch_number: 'SOON1', expiry_date: '2027-01-15', quantity: 4, mrp: 45 },
    { id: 'b3', medicine_id: 'm1', batch_number: 'ZERO', expiry_date: '2027-08-01', quantity: 0, mrp: 99 },
    { id: 'b4', medicine_id: 'm1', batch_number: 'OK1', expiry_date: '2027-09-01', quantity: 10, mrp: 52.5 },
  ];

  const summary = summarizeMedicineBatches(batches, '2026-12-27');
  assert.equal(summary.batchCount, 4);
  assert.equal(summary.totalQuantity, 14);
  assert.equal(summary.expiredBatchCount, 1);
  assert.equal(summary.expiredQuantity, 50);
  assert.equal(summary.expiringSoonBatchCount, 1);
  assert.equal(summary.activeBatchMaxMrp, 52.5);
  assert.equal(summary.nearestExpiryDate, '2027-01-15');
});

test('computeEffectiveAvailability and computeEffectivePublicMrp mirror DB RPC logic', () => {
  const baseMed: MedicineLike = {
    id: 'm1',
    medicine_name: 'Paracetamol 500mg',
    brand_name: 'Calpol',
    generic_name: 'Paracetamol',
    manufacturer_name: 'GSK',
    strength: '500 mg',
    dosage_form: 'Tablet',
    category: 'Fever',
    pack_unit: 'Strip of 15',
    mrp: 30,
    low_stock_threshold: 5,
    draft_availability_status: 'available',
    show_publicly: true,
    is_featured: false,
    is_archived: false,
  };

  // No batches -> uses draft status and medicine MRP
  const noBatches = summarizeMedicineBatches([], '2026-12-27');
  assert.equal(computeEffectiveAvailability(baseMed, noBatches), 'available');
  assert.equal(computeEffectivePublicMrp(baseMed, noBatches), 30);

  // Only expired batches -> currently_unavailable and falls back to medicine MRP
  const onlyExpired = summarizeMedicineBatches(
    [{ id: 'b1', medicine_id: 'm1', batch_number: 'E1', expiry_date: '2026-01-01', quantity: 20, mrp: 90 }],
    '2026-12-27'
  );
  assert.equal(computeEffectiveAvailability(baseMed, onlyExpired), 'currently_unavailable');
  assert.equal(computeEffectivePublicMrp(baseMed, onlyExpired), 30);

  // Low stock non-expired batch -> limited_stock and uses active batch MRP
  const lowBatch = summarizeMedicineBatches(
    [{ id: 'b2', medicine_id: 'm1', batch_number: 'A1', expiry_date: '2027-06-01', quantity: 5, mrp: 35.5 }],
    '2026-12-27'
  );
  assert.equal(computeEffectiveAvailability(baseMed, lowBatch), 'limited_stock');
  assert.equal(computeEffectivePublicMrp(baseMed, lowBatch), 35.5);
});

test('computeWeeklyStockDiff accurately reports added, changed, removed, and unchanged items', () => {
  const medAdded: MedicineLike = {
    id: 'm-add',
    medicine_name: 'Cetirizine 10mg',
    brand_name: null,
    generic_name: 'Cetirizine',
    manufacturer_name: null,
    strength: '10 mg',
    dosage_form: 'Tablet',
    category: 'Allergy',
    pack_unit: 'Strip of 10',
    mrp: 22,
    low_stock_threshold: 3,
    draft_availability_status: 'available',
    show_publicly: true,
    is_featured: false,
    is_archived: false,
  };
  const medChanged: MedicineLike = {
    ...medAdded,
    id: 'm-chg',
    medicine_name: 'ORS Powder',
    mrp: 25,
    is_featured: true,
  };
  const medHidden: MedicineLike = {
    ...medAdded,
    id: 'm-rem',
    medicine_name: 'Hidden Syrup',
    show_publicly: false,
  };
  const medSame: MedicineLike = {
    ...medAdded,
    id: 'm-same',
    medicine_name: 'Vitamin C',
    mrp: 15,
  };

  const diff = computeWeeklyStockDiff({
    medicines: [medAdded, medChanged, medHidden, medSame],
    batchesByMedicineId: {
      'm-chg': [
        { id: 'b1', medicine_id: 'm-chg', batch_number: 'EXP', expiry_date: '2026-10-01', quantity: 10, mrp: 80 },
        { id: 'b2', medicine_id: 'm-chg', batch_number: 'NEW', expiry_date: '2027-08-01', quantity: 2, mrp: 28 },
      ],
    },
    publishedSnapshot: [
      {
        medicine_id: 'm-chg',
        medicine_name: 'ORS Powder',
        brand_name: null,
        generic_name: 'Cetirizine',
        manufacturer_name: null,
        strength: '10 mg',
        dosage_form: 'Tablet',
        category: 'Allergy',
        pack_unit: 'Strip of 10',
        mrp: 20,
        availability_status: 'available',
        public_quantity: null,
        is_featured: false,
      },
      {
        medicine_id: 'm-rem',
        medicine_name: 'Hidden Syrup',
        brand_name: null,
        generic_name: 'Cetirizine',
        manufacturer_name: null,
        strength: '10 mg',
        dosage_form: 'Tablet',
        category: 'Allergy',
        pack_unit: 'Strip of 10',
        mrp: 22,
        availability_status: 'available',
        public_quantity: null,
        is_featured: false,
      },
      {
        medicine_id: 'm-same',
        medicine_name: 'Vitamin C',
        brand_name: null,
        generic_name: 'Cetirizine',
        manufacturer_name: null,
        strength: '10 mg',
        dosage_form: 'Tablet',
        category: 'Allergy',
        pack_unit: 'Strip of 10',
        mrp: 15,
        availability_status: 'available',
        public_quantity: null,
        is_featured: false,
      },
    ],
    showPublicQuantities: false,
    todayIst: '2026-12-27',
  });

  assert.equal(diff.added.length, 1);
  assert.equal(diff.added[0].medicineName, 'Cetirizine 10mg');
  assert.equal(diff.changed.length, 1);
  assert.deepEqual(
    diff.changed[0].changes.map((c) => c.field),
    ['availability_status', 'mrp', 'is_featured']
  );
  assert.equal(diff.removed.length, 1);
  assert.match(diff.removed[0].reason ?? '', /Hidden from website/i);
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.summary.excludedExpiredBatchCount, 1);
  assert.equal(diff.summary.totalDraftPublic, 3);
});

test('validateMedicineInput and validateBatchInput enforce strict server-side rules', () => {
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('2027-02-28'), true);

  const blankName = validateMedicineInput({ medicine_name: '   ' }, { isCreate: true });
  assert.equal(blankName.ok, false);

  const validMed = validateMedicineInput(
    {
      medicine_name: '  Azithromycin 500mg  ',
      mrp: '',
      low_stock_threshold: 4,
      show_publicly: true,
      is_featured: false,
    },
    { isCreate: true }
  );
  assert.equal(validMed.ok, true);
  if (validMed.ok) {
    assert.equal(validMed.data.medicine_name, 'Azithromycin 500mg');
    assert.equal(validMed.data.mrp, null);
    assert.equal(validMed.data.low_stock_threshold, 4);
  }

  const badMrp = validateMedicineInput({ medicine_name: 'Test', mrp: -5 }, { isCreate: true });
  assert.equal(badMrp.ok, false);

  const badBatchDate = validateBatchInput(
    { batch_number: 'B1', expiry_date: '2026-02-30', quantity: 5 },
    { isCreate: true }
  );
  assert.equal(badBatchDate.ok, false);

  const fracQty = validateBatchInput(
    { batch_number: 'B1', expiry_date: '2027-05-01', quantity: 2.5 },
    { isCreate: true }
  );
  assert.equal(fracQty.ok, false);

  const okBatch = validateBatchInput(
    { batch_number: ' B-101 ', expiry_date: '2027-05-01', quantity: 12, mrp: '' },
    { isCreate: true }
  );
  assert.equal(okBatch.ok, true);
  if (okBatch.ok) {
    assert.equal(okBatch.data.batch_number, 'B-101');
    assert.equal(okBatch.data.mrp, null);
  }
});

test('stockRoutes invokes publish_weekly_stock_snapshot strictly via user-scoped JWT client', () => {
  const src = fs.readFileSync(path.resolve('server/stockRoutes.ts'), 'utf8');
  assert.match(src, /getSupabaseUserClient\(req\.accessToken/);
  assert.match(src, /userClient\.rpc\(\s*'publish_weekly_stock_snapshot'/);
  assert.doesNotMatch(src, /admin\.rpc\(\s*'publish_weekly_stock_snapshot'/);
  assert.doesNotMatch(src, /getSupabaseAdminClient\(\)!\.rpc\(\s*'publish_weekly_stock_snapshot'/);
});

test('AdminDashboardShell removes Next phases text and includes Medicines & Weekly update tabs', () => {
  const src = fs.readFileSync(path.resolve('src/components/AdminDashboardShell.tsx'), 'utf8');
  assert.doesNotMatch(src, /Next phases/i);
  assert.match(src, /label:\s*'Medicines'/);
  assert.match(src, /label:\s*'Weekly update'/);
});
