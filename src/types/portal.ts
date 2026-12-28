/**
 * Shared TypeScript types for Phase 2 frontend views.
 */

export interface HealthResponse {
  ok: boolean;
  serverTime: string;
  supabase: {
    backendConfigured: boolean;
    clientConfigured: boolean;
    reachable: boolean;
    schemaReady: boolean;
  };
  site: {
    source: string;
    isProductionReady: boolean;
    canGeneratePermanentQr: boolean;
    warning: string | null;
  };
}

export interface PublicPharmacySummary {
  id: string;
  slug: string;
  name: string;
  pharmacy_type: 'retail' | 'hospital';
  licence_holder_name: string | null;
  locality: string | null;
  city: string;
  district: string | null;
  state: string;
  postal_code: string | null;
  phone: string | null;
  introduction: string | null;
  operating_hours: Record<string, string> | string | null;
  logo_path: string | null;
  hospital_pricing_published: boolean;
  is_primary?: boolean;
  is_published: boolean;
  published_at: string | null;
  is_demo: boolean;
  last_stock_published_at: string | null;
}

export interface PublicPharmacyDetail {
  profile: PublicPharmacySummary & {
    address_line1: string | null;
    address_line2: string | null;
    email: string | null;
    map_url: string | null;
    public_url: string | null;
    qr_code?: string | null;
    show_public_quantities: boolean;
    legal_citation_note: string | null;
  };
  licences: Array<{
    id: string;
    licence_number: string;
    licence_type: string;
    issuing_authority: string | null;
    issued_date: string | null;
    expiry_date: string | null;
  }>;
  pharmacists: Array<{
    id: string;
    full_name: string;
    registration_number: string | null;
    registration_council: string | null;
    designation: string | null;
    qualifications: string | null;
    professional_bio: string | null;
    photo_path: string | null;
    photo_captured_at: string | null;
    has_photo_consent?: boolean;
    qualifications_verified?: boolean;
    appointment_date: string | null;
  }>;
  medicines: Array<{
    id: string;
    medicine_id: string;
    medicine_name: string;
    brand_name: string | null;
    generic_name: string | null;
    manufacturer_name: string | null;
    strength: string | null;
    dosage_form: string | null;
    category: string | null;
    pack_unit?: string | null;
    mrp?: number | null;
    availability_status: string;
    public_quantity: number | null;
    is_featured: boolean;
    stock_updated_at: string | null;
  }>;
  priceLists: Array<{
    id: string;
    title: string;
    source_name: string | null;
    has_document: boolean;
    file_mime_type: string | null;
    effective_date: string | null;
    published_at: string | null;
    premises_display_confirmed: boolean;
    premises_confirmed_at: string | null;
  }>;
  hospitalPricing: Array<{
    id: string;
    manufacturer_name: string | null;
    brand_name: string | null;
    generic_name: string | null;
    pack_unit: string | null;
    ptr: number | null;
    ptc: number | null;
    effective_date: string | null;
  }>;
}

export interface RoleAssignment {
  pharmacyId: string | null;
  role: 'super_admin' | 'pharmacy_owner' | 'pharmacist' | 'inventory_manager';
  canPublishWeeklyStock: boolean;
  isActive: boolean;
}

export interface AdminPharmacySummary {
  id: string;
  slug: string;
  name: string;
  pharmacy_type: 'retail' | 'hospital';
  city: string;
  state: string;
  is_published: boolean;
  published_at: string | null;
  hospital_pricing_published: boolean;
  is_demo: boolean;
}

export interface AuthSessionProfile {
  user: {
    id: string;
    email: string;
    fullName: string;
    isActive: boolean;
  };
  isSuperAdmin: boolean;
  roles: RoleAssignment[];
  pharmacies: AdminPharmacySummary[];
  globalCapabilities: string[];
  capabilitiesByPharmacy: Record<string, string[]>;
  csrfToken?: string;
}

export interface AdminPharmacyDetail {
  id: string;
  slug: string;
  name: string;
  pharmacy_type: 'retail' | 'hospital';
  licence_holder_name: string | null;
  address_line1: string | null;
  address_line2: string | null;
  locality: string | null;
  city: string;
  district: string | null;
  state: string;
  postal_code: string | null;
  phone: string | null;
  email: string | null;
  introduction: string | null;
  operating_hours: Record<string, string> | string | null;
  map_url: string | null;
  logo_path: string | null;
  logo_preview_url: string | null;
  public_url: string | null;
  hospital_pricing_published: boolean;
  show_public_quantities: boolean;
  is_primary: boolean;
  is_published: boolean;
  published_at: string | null;
  is_demo: boolean;
  updated_at: string;
}

export interface AdminDrugLicence {
  id: string;
  pharmacy_id: string;
  licence_number: string;
  licence_type: string;
  issuing_authority: string | null;
  issued_date: string | null;
  expiry_date: string | null;
  is_published: boolean;
  created_at: string;
  updated_at: string;
}

export interface AdminPharmacist {
  id: string;
  pharmacy_id: string;
  linked_user_id: string | null;
  full_name: string;
  registration_number: string | null;
  registration_council: string | null;
  designation: string | null;
  qualifications: string | null;
  professional_bio: string | null;
  photo_path: string | null;
  photo_preview_url: string | null;
  photo_captured_at: string | null;
  photo_consent_recorded_at: string | null;
  photo_consent_recorded_by: string | null;
  photo_consent_by_name: string | null;
  qualifications_verified: boolean;
  qualifications_verified_at: string | null;
  qualifications_verified_by: string | null;
  qualifications_verified_by_name: string | null;
  appointment_date: string | null;
  is_active: boolean;
  is_published: boolean;
  display_order: number;
  created_at: string;
  updated_at: string;
}

export interface PharmacyOverviewResponse {
  pharmacy: {
    id: string;
    slug: string;
    name: string;
    pharmacy_type: 'retail' | 'hospital';
    is_published: boolean;
    published_at: string | null;
    hospital_pricing_published: boolean;
    public_url: string | null;
  };
  counts: {
    licencesTotal: number;
    licencesPublished: number;
    pharmacistsTotal: number;
    pharmacistsPublished: number;
    medicinesActive: number;
    medicinesPublic: number;
    priceListsPublished: number;
    hospitalPricingPublished: number;
    complianceTotal: number;
    complianceVerified: number;
    complianceNeedsReview: number;
    compliancePending: number;
  };
  stockUpdateStatus: {
    status: 'never_published' | 'up_to_date' | 'due_soon' | 'overdue';
    last_published_at: string | null;
    next_due_at: string | null;
    days_until_due: number | null;
  };
}

export interface ComplianceItem {
  id: string;
  pharmacy_id: string;
  requirement_id: string;
  is_hospital_only: boolean;
  is_manual_only: boolean;
  manual_status: 'not_verified' | 'verified' | 'needs_review';
  verified_by: string | null;
  verified_at: string | null;
  internal_notes: string | null;
  auto_data_present: boolean | null;
  auto_check_message: string | null;
  auto_checked_at: string | null;
  updated_at: string;
}

export interface ActivityLogRow {
  id: string;
  pharmacy_id: string | null;
  user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  created_at: string;
  after_data: Record<string, unknown> | null;
}

export interface AdminBatchSummary {
  batchCount: number;
  hasBatches: boolean;
  totalQuantity: number;
  expiredQuantity: number;
  expiredBatchCount: number;
  expiringSoonBatchCount: number;
  activeBatchMaxMrp: number | null;
  nearestExpiryDate: string | null;
}

export interface AdminMedicineRow {
  id: string;
  pharmacy_id: string;
  medicine_name: string;
  brand_name: string | null;
  generic_name: string | null;
  manufacturer_name: string | null;
  strength: string | null;
  dosage_form: string | null;
  category: string | null;
  pack_unit: string | null;
  mrp: number | null;
  low_stock_threshold: number;
  draft_availability_status: 'available' | 'limited_stock' | 'currently_unavailable';
  status_override_reason: string | null;
  show_publicly: boolean;
  is_featured: boolean;
  is_archived: boolean;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  batchSummary: AdminBatchSummary;
  effectiveStatus: 'available' | 'limited_stock' | 'currently_unavailable';
  effectiveMrp: number | null;
}

export interface AdminMedicineListResponse {
  items: AdminMedicineRow[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  todayIst: string;
}

export interface AdminBatchRow {
  id: string;
  pharmacy_id: string;
  medicine_id: string;
  batch_number: string;
  expiry_date: string;
  quantity: number;
  mrp: number | null;
  expiryStatus: 'expired' | 'expiring_soon' | 'valid';
  daysUntilExpiry: number;
  created_at: string;
  updated_at: string;
}

export interface AdminBatchListResponse {
  medicine: {
    id: string;
    pharmacy_id: string;
    medicine_name: string;
    pack_unit: string | null;
    mrp: number | null;
  };
  batches: AdminBatchRow[];
  todayIst: string;
}

export interface WeeklyDiffFieldChange {
  field: string;
  label: string;
  before: string | null;
  after: string | null;
}

export interface WeeklyDiffEntry {
  medicineId: string;
  medicineName: string;
  brandName: string | null;
  strength: string | null;
  packUnit: string | null;
  kind: 'added' | 'changed' | 'removed';
  reason?: string;
  afterStatus?: 'available' | 'limited_stock' | 'currently_unavailable';
  afterMrp?: number | null;
  beforeStatus?: 'available' | 'limited_stock' | 'currently_unavailable';
  beforeMrp?: number | null;
  changes: WeeklyDiffFieldChange[];
}

export interface InventoryUpdateHistoryRow {
  id: string;
  confirm_no_changes: boolean;
  confirmed_checkbox: boolean;
  confirmed_by: string | null;
  published_at: string;
  due_at: string;
  change_summary: {
    confirm_no_changes?: boolean;
    total_published?: number;
    available?: number;
    limited_stock?: number;
    currently_unavailable?: number;
  } | null;
  notes: string | null;
}

export interface StockUpdatePreviewResponse {
  pharmacyIsPublished: boolean;
  stockUpdateStatus: {
    status: 'never_published' | 'up_to_date' | 'due_soon' | 'overdue';
    last_published_at: string | null;
    next_due_at: string | null;
    days_until_due: number | null;
  };
  diff: {
    added: WeeklyDiffEntry[];
    changed: WeeklyDiffEntry[];
    removed: WeeklyDiffEntry[];
    unchangedCount: number;
    summary: {
      totalDraftPublic: number;
      available: number;
      limitedStock: number;
      currentlyUnavailable: number;
      excludedExpiredBatchCount: number;
    };
  };
  history: InventoryUpdateHistoryRow[];
  todayIst: string;
}

