import { type FormEvent, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Layers,
  Pencil,
  Plus,
  ScanLine,
  Search,
  Star,
  X,
} from 'lucide-react';
import { ApiError, apiRequest, formatAvailabilityLabel } from '../lib/api';
import type { AdminMedicineListResponse, AdminMedicineRow } from '../types/portal';
import { AdminBatchesDrawer } from './AdminBatchesDrawer';
import { AdminMedicineScanModal } from './AdminMedicineScanModal';
import { ConfirmDialog } from './ConfirmDialog';

interface AdminMedicinesPanelProps {
  pharmacyId: string;
  accessToken?: string;
  canWrite: boolean;
  onDataChanged: () => void;
}

interface MedicineFormState {
  medicine_name: string;
  brand_name: string;
  generic_name: string;
  manufacturer_name: string;
  strength: string;
  dosage_form: string;
  category: string;
  pack_unit: string;
  mrp: string;
  low_stock_threshold: string;
  draft_availability_status: 'available' | 'limited_stock' | 'currently_unavailable';
  show_publicly: boolean;
  is_featured: boolean;
}

const EMPTY_FORM: MedicineFormState = {
  medicine_name: '',
  brand_name: '',
  generic_name: '',
  manufacturer_name: '',
  strength: '',
  dosage_form: '',
  category: '',
  pack_unit: '',
  mrp: '',
  low_stock_threshold: '5',
  draft_availability_status: 'currently_unavailable',
  show_publicly: true,
  is_featured: false,
};

function formatRupees(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const num = Number(value);
  return `₹${num.toFixed(2).replace(/\.00$/, '')}`;
}

export function AdminMedicinesPanel({
  pharmacyId,
  accessToken,
  canWrite,
  onDataChanged,
}: AdminMedicinesPanelProps) {
  const [items, setItems] = useState<AdminMedicineRow[]>([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Filters
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [archivedFilter, setArchivedFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'public' | 'hidden'>('all');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'expiring' | 'expired'>('all');
  const [page, setPage] = useState(1);

  // Add / edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [editingMedicine, setEditingMedicine] = useState<AdminMedicineRow | null>(null);
  const [form, setForm] = useState<MedicineFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Batches drawer
  const [batchMedicine, setBatchMedicine] = useState<AdminMedicineRow | null>(null);

  // Confirmation dialogs
  const [pendingArchive, setPendingArchive] = useState<AdminMedicineRow | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const loadMedicines = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      archived: archivedFilter,
      visibility: visibilityFilter,
      stock: stockFilter,
      page: String(page),
      pageSize: '20',
    });
    if (query.trim()) params.set('q', query.trim());

    try {
      const res = await apiRequest<AdminMedicineListResponse>(
        `/api/admin/pharmacies/${pharmacyId}/medicines?${params.toString()}`,
        { accessToken }
      );
      setItems(res.items);
      setPagination(res.pagination);
      // Keep batch drawer reference fresh
      setBatchMedicine((prev) =>
        prev ? res.items.find((row) => row.id === prev.id) ?? prev : null
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load medicines.');
    } finally {
      setLoading(false);
    }
  }, [pharmacyId, accessToken, archivedFilter, visibilityFilter, stockFilter, page, query]);

  useEffect(() => {
    loadMedicines();
  }, [loadMedicines]);

  // Reset page when pharmacy changes
  useEffect(() => {
    setPage(1);
    setBatchMedicine(null);
  }, [pharmacyId]);

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setQuery(searchInput.trim());
  }

  function openAddModal() {
    setEditingMedicine(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setModalOpen(true);
  }

  function openEditModal(med: AdminMedicineRow) {
    setEditingMedicine(med);
    setForm({
      medicine_name: med.medicine_name,
      brand_name: med.brand_name ?? '',
      generic_name: med.generic_name ?? '',
      manufacturer_name: med.manufacturer_name ?? '',
      strength: med.strength ?? '',
      dosage_form: med.dosage_form ?? '',
      category: med.category ?? '',
      pack_unit: med.pack_unit ?? '',
      mrp: med.mrp === null || med.mrp === undefined ? '' : String(med.mrp),
      low_stock_threshold: String(med.low_stock_threshold ?? 0),
      draft_availability_status: med.draft_availability_status,
      show_publicly: med.show_publicly,
      is_featured: med.is_featured,
    });
    setFormError(null);
    setModalOpen(true);
  }

  async function handleSaveMedicine(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setMessage(null);

    if (!form.medicine_name.trim()) {
      setFormError('Medicine name is required.');
      return;
    }

    const mrpTrimmed = form.mrp.trim();
    if (mrpTrimmed !== '' && (!Number.isFinite(Number(mrpTrimmed)) || Number(mrpTrimmed) < 0)) {
      setFormError('MRP must be 0 or higher, or left blank.');
      return;
    }

    const thr = Number(form.low_stock_threshold);
    if (!Number.isInteger(thr) || thr < 0) {
      setFormError('Low-stock threshold must be a whole number of 0 or more.');
      return;
    }

    const payload = {
      medicine_name: form.medicine_name.trim(),
      brand_name: form.brand_name.trim() || null,
      generic_name: form.generic_name.trim() || null,
      manufacturer_name: form.manufacturer_name.trim() || null,
      strength: form.strength.trim() || null,
      dosage_form: form.dosage_form.trim() || null,
      category: form.category.trim() || null,
      pack_unit: form.pack_unit.trim() || null,
      mrp: mrpTrimmed === '' ? null : Number(mrpTrimmed),
      low_stock_threshold: thr,
      draft_availability_status: form.draft_availability_status,
      show_publicly: form.show_publicly,
      is_featured: form.is_featured,
    };

    setSaving(true);
    try {
      if (editingMedicine) {
        await apiRequest(`/api/admin/medicines/${editingMedicine.id}`, {
          method: 'PATCH',
          accessToken,
          body: payload,
        });
        setMessage(
          `Saved "${payload.medicine_name}". Draft edits stay private until you publish a weekly update${
            !payload.show_publicly && editingMedicine.show_publicly
              ? '; hiding takes effect immediately'
              : ''
          }.`
        );
      } else {
        await apiRequest(`/api/admin/pharmacies/${pharmacyId}/medicines`, {
          method: 'POST',
          accessToken,
          body: payload,
        });
        setMessage(
          `Added "${payload.medicine_name}". Publish a weekly update to display it on the website.`
        );
      }
      setModalOpen(false);
      setEditingMedicine(null);
      await loadMedicines();
      onDataChanged();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Unable to save medicine.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleVisibility(med: AdminMedicineRow) {
    setTogglingId(med.id);
    setError(null);
    setMessage(null);
    try {
      const next = !med.show_publicly;
      await apiRequest(`/api/admin/medicines/${med.id}`, {
        method: 'PATCH',
        accessToken,
        body: { show_publicly: next },
      });
      setMessage(
        next
          ? `"${med.medicine_name}" marked to show publicly. It will appear on the website after the next weekly update.`
          : `"${med.medicine_name}" is now hidden from the website immediately.`
      );
      await loadMedicines();
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update visibility.');
    } finally {
      setTogglingId(null);
    }
  }

  async function handleRestore(med: AdminMedicineRow) {
    setTogglingId(med.id);
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/api/admin/medicines/${med.id}`, {
        method: 'PATCH',
        accessToken,
        body: { is_archived: false },
      });
      setMessage(`Restored "${med.medicine_name}".`);
      await loadMedicines();
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not restore medicine.');
    } finally {
      setTogglingId(null);
    }
  }

  async function handleConfirmArchive() {
    if (!pendingArchive) return;
    setArchiving(true);
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/api/admin/medicines/${pendingArchive.id}`, {
        method: 'PATCH',
        accessToken,
        body: { is_archived: true },
      });
      setMessage(`Archived "${pendingArchive.medicine_name}". It is hidden from the website immediately.`);
      setPendingArchive(null);
      await loadMedicines();
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not archive medicine.');
      setPendingArchive(null);
    } finally {
      setArchiving(false);
    }
  }

  function statusTone(status: AdminMedicineRow['effectiveStatus']) {
    if (status === 'available') return 'text-[#14532D]';
    if (status === 'limited_stock') return 'text-[#92400E]';
    return 'text-[#991B1B]';
  }

  return (
    <section>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-semibold text-[#17211C]">Medicines & batches</h2>
          <p className="mt-1 text-sm text-[#43524A]">
            Draft edits stay private until you publish a weekly update. Hiding or archiving takes effect immediately.
          </p>
        </div>
        {canWrite && (
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setMessage(null);
                setScanModalOpen(true);
              }}
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#0E6F56] bg-white px-3.5 py-2 text-xs font-medium text-[#0E6F56] transition-colors hover:bg-[#EEF4F1]"
            >
              <ScanLine className="h-3.5 w-3.5" aria-hidden="true" />
              Scan medicine
            </button>
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0E2B22]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add medicine
            </button>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="mt-5 rounded-xl border border-[#E2E0D6] bg-white p-3.5 sm:p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <form onSubmit={handleSearchSubmit} className="flex flex-1 gap-2">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#606F66]"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search medicines"
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  if (e.target.value === '' && query !== '') {
                    setQuery('');
                    setPage(1);
                  }
                }}
                placeholder="Search name, brand, generic, manufacturer…"
                className="w-full rounded-lg border border-[#CBC8BC] bg-white py-2 pl-9 pr-3 text-xs text-[#17211C] placeholder:text-[#7A8880] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
              />
            </div>
            <button
              type="submit"
              className="whitespace-nowrap rounded-lg border border-[#CBC8BC] bg-[#F3F1EA] px-3 py-2 text-xs font-medium text-[#17211C] hover:bg-[#E8E5DA]"
            >
              Search
            </button>
          </form>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:flex lg:items-center">
            <select
              aria-label="Filter by archive state"
              value={archivedFilter}
              onChange={(e) => {
                setArchivedFilter(e.target.value as 'active' | 'archived' | 'all');
                setPage(1);
              }}
              className="rounded-lg border border-[#CBC8BC] bg-white px-2.5 py-2 text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
            >
              <option value="active">Active medicines</option>
              <option value="archived">Archived</option>
              <option value="all">All records</option>
            </select>

            <select
              aria-label="Filter by website visibility"
              value={visibilityFilter}
              onChange={(e) => {
                setVisibilityFilter(e.target.value as 'all' | 'public' | 'hidden');
                setPage(1);
              }}
              className="rounded-lg border border-[#CBC8BC] bg-white px-2.5 py-2 text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
            >
              <option value="all">All visibility</option>
              <option value="public">Shown publicly</option>
              <option value="hidden">Hidden</option>
            </select>

            <select
              aria-label="Filter by stock alerts"
              value={stockFilter}
              onChange={(e) => {
                setStockFilter(e.target.value as 'all' | 'low' | 'expiring' | 'expired');
                setPage(1);
              }}
              className="rounded-lg border border-[#CBC8BC] bg-white px-2.5 py-2 text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
            >
              <option value="all">All stock states</option>
              <option value="low">Low / unavailable</option>
              <option value="expiring">Expiring ≤ 90 days</option>
              <option value="expired">Has expired batch</option>
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          <span>{error}</span>
          <button
            type="button"
            onClick={loadMedicines}
            className="whitespace-nowrap rounded-md border border-[#FCA5A5] bg-white px-2.5 py-1 text-xs font-medium text-[#991B1B] hover:bg-[#FEE2E2]"
          >
            Retry
          </button>
        </div>
      )}
      {message && (
        <div className="mt-4 rounded-lg border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 text-sm text-[#14532D]">
          {message}
        </div>
      )}

      {loading ? (
        <div className="mt-5 space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="mt-5 rounded-xl border border-[#E2E0D6] bg-white p-10 text-center">
          <p className="font-display text-lg font-semibold text-[#17211C]">No matching medicines</p>
          <p className="mt-1 text-sm text-[#606F66]">
            {query || archivedFilter !== 'active' || visibilityFilter !== 'all' || stockFilter !== 'all'
              ? 'Try clearing your search or filters.'
              : 'Add your first medicine to begin tracking stock and batches.'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile stacked cards (360px friendly) */}
          <div className="mt-5 space-y-3 md:hidden">
            {items.map((med) => (
              <div
                key={med.id}
                className={`rounded-xl border p-4 ${
                  med.is_archived ? 'border-[#E2E0D6] bg-[#F3F1EA]/70' : 'border-[#E2E0D6] bg-white'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-sm font-semibold text-[#17211C]">{med.medicine_name}</h3>
                      {med.is_featured && (
                        <Star className="h-3.5 w-3.5 fill-[#0E6F56] text-[#0E6F56]" aria-label="Featured" />
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-[#606F66]">
                      {[med.brand_name, med.strength, med.dosage_form].filter(Boolean).join(' · ') ||
                        med.generic_name ||
                        'No extra details'}
                    </p>
                  </div>
                  <span className={`shrink-0 text-[11px] font-semibold ${statusTone(med.effectiveStatus)}`}>
                    {formatAvailabilityLabel(med.effectiveStatus)}
                  </span>
                </div>

                <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-[#E2E0D6] pt-3 text-xs">
                  <div>
                    <dt className="text-[#606F66]">Qty (valid)</dt>
                    <dd className="font-mono font-semibold tabular-nums text-[#17211C]">
                      {med.batchSummary.hasBatches ? med.batchSummary.totalQuantity : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#606F66]">MRP</dt>
                    <dd className="font-mono font-semibold tabular-nums text-[#17211C]">
                      {formatRupees(med.effectiveMrp)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#606F66]">Website</dt>
                    <dd className="font-medium text-[#17211C]">
                      {med.is_archived ? 'Archived' : med.show_publicly ? 'Shown' : 'Hidden'}
                    </dd>
                  </div>
                </dl>

                {(med.batchSummary.expiredBatchCount > 0 || med.batchSummary.expiringSoonBatchCount > 0) && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium">
                    {med.batchSummary.expiredBatchCount > 0 && (
                      <span className="inline-flex items-center gap-1 text-[#991B1B]">
                        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                        {med.batchSummary.expiredBatchCount} expired
                      </span>
                    )}
                    {med.batchSummary.expiringSoonBatchCount > 0 && (
                      <span className="inline-flex items-center gap-1 text-[#92400E]">
                        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                        {med.batchSummary.expiringSoonBatchCount} expiring ≤90d
                      </span>
                    )}
                  </div>
                )}

                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#E2E0D6] pt-3">
                  <button
                    type="button"
                    onClick={() => setBatchMedicine(med)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#CBC8BC] bg-white px-2.5 py-2 text-xs font-medium text-[#143A2E] hover:bg-[#EEF4F1]"
                  >
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    Batches ({med.batchSummary.batchCount})
                  </button>
                  {canWrite && !med.is_archived && (
                    <>
                      <button
                        type="button"
                        onClick={() => openEditModal(med)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#CBC8BC] bg-white px-2.5 py-2 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={togglingId === med.id}
                        onClick={() => handleToggleVisibility(med)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#CBC8BC] bg-white px-2.5 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA] disabled:opacity-50"
                      >
                        {med.show_publicly ? (
                          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {med.show_publicly ? 'Hide' : 'Show'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingArchive(med)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#FECACA] bg-white px-2.5 py-2 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                      >
                        <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                        Archive
                      </button>
                    </>
                  )}
                  {canWrite && med.is_archived && (
                    <button
                      type="button"
                      disabled={togglingId === med.id}
                      onClick={() => handleRestore(med)}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#0E6F56] bg-white px-2.5 py-2 text-xs font-medium text-[#0E6F56] hover:bg-[#EEF4F1] disabled:opacity-50"
                    >
                      <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                      Restore
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Desktop table */}
          <div className="mt-5 hidden overflow-x-auto rounded-xl border border-[#E2E0D6] bg-white md:block">
            <table className="w-full min-w-[780px] border-collapse text-left text-sm">
              <thead className="border-b border-[#E2E0D6] bg-[#F3F1EA] text-xs font-medium text-[#43524A]">
                <tr>
                  <th className="px-4 py-3">Medicine</th>
                  <th className="px-4 py-3">Status (draft)</th>
                  <th className="px-4 py-3">Batches (private)</th>
                  <th className="px-4 py-3">MRP</th>
                  <th className="px-4 py-3">Website</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E0D6]">
                {items.map((med) => (
                  <tr key={med.id} className={med.is_archived ? 'bg-[#F3F1EA]/50' : 'hover:bg-[#FAF9F6]'}>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-[#17211C]">{med.medicine_name}</span>
                        {med.is_featured && (
                          <Star className="h-3.5 w-3.5 fill-[#0E6F56] text-[#0E6F56]" aria-label="Featured" />
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-[#606F66]">
                        {[med.brand_name, med.generic_name, med.strength, med.pack_unit]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </p>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <span className={`text-xs font-semibold ${statusTone(med.effectiveStatus)}`}>
                        {formatAvailabilityLabel(med.effectiveStatus)}
                      </span>
                      <p className="mt-0.5 text-[11px] text-[#606F66]">
                        Low stock ≤ {med.low_stock_threshold}
                      </p>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setBatchMedicine(med)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1 text-xs font-medium text-[#143A2E] hover:bg-[#EEF4F1]"
                      >
                        <Layers className="h-3 w-3" aria-hidden="true" />
                        {med.batchSummary.hasBatches
                          ? `${med.batchSummary.totalQuantity} valid (${med.batchSummary.batchCount})`
                          : 'No batches'}
                      </button>
                      {(med.batchSummary.expiredBatchCount > 0 ||
                        med.batchSummary.expiringSoonBatchCount > 0) && (
                        <div className="mt-1 flex flex-wrap gap-2 text-[11px] font-medium">
                          {med.batchSummary.expiredBatchCount > 0 && (
                            <span className="text-[#991B1B]">
                              {med.batchSummary.expiredBatchCount} expired
                            </span>
                          )}
                          {med.batchSummary.expiringSoonBatchCount > 0 && (
                            <span className="text-[#92400E]">
                              {med.batchSummary.expiringSoonBatchCount} ≤90d
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap font-mono text-xs tabular-nums text-[#17211C]">
                      {formatRupees(med.effectiveMrp)}
                      {med.batchSummary.activeBatchMaxMrp !== null && (
                        <p className="text-[10px] font-sans text-[#606F66]">From active batch</p>
                      )}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap text-xs">
                      {med.is_archived ? (
                        <span className="font-medium text-[#606F66]">Archived</span>
                      ) : med.show_publicly ? (
                        <span className="font-medium text-[#14532D]">Shown</span>
                      ) : (
                        <span className="font-medium text-[#606F66]">Hidden</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap text-right">
                      {canWrite && !med.is_archived ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(med)}
                            className="rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={togglingId === med.id}
                            onClick={() => handleToggleVisibility(med)}
                            className="rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA] disabled:opacity-50"
                          >
                            {med.show_publicly ? 'Hide' : 'Show'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingArchive(med)}
                            className="rounded-md border border-[#FECACA] bg-white px-2.5 py-1 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                          >
                            Archive
                          </button>
                        </div>
                      ) : canWrite && med.is_archived ? (
                        <button
                          type="button"
                          disabled={togglingId === med.id}
                          onClick={() => handleRestore(med)}
                          className="rounded-md border border-[#0E6F56] bg-white px-2.5 py-1 text-xs font-medium text-[#0E6F56] hover:bg-[#EEF4F1] disabled:opacity-50"
                        >
                          Restore
                        </button>
                      ) : (
                        <span className="text-xs text-[#606F66]">View only</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {pagination.totalPages > 1 && (
            <div className="mt-5 flex flex-col items-center justify-between gap-3 border-t border-[#E2E0D6] pt-4 text-xs text-[#606F66] sm:flex-row">
              <span>
                Showing page {pagination.page} of {pagination.totalPages} ({pagination.total} medicines)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={pagination.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#CBC8BC] bg-white px-3 py-1.5 font-medium text-[#17211C] hover:bg-[#F3F1EA] disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Previous
                </button>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#CBC8BC] bg-white px-3 py-1.5 font-medium text-[#17211C] hover:bg-[#F3F1EA] disabled:opacity-40"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Add / Edit Medicine Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="medicine-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#17211C]/45 p-3 sm:p-4"
        >
          <div className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded-xl border border-[#E2E0D6] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#E2E0D6] px-5 py-4">
              <div>
                <h3 id="medicine-modal-title" className="font-display text-lg font-semibold text-[#17211C]">
                  {editingMedicine ? 'Edit medicine' : 'Add medicine'}
                </h3>
                <p className="mt-0.5 text-xs text-[#606F66]">
                  Changes stay private until the next weekly update. Turning off Show publicly hides it immediately.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close medicine form"
                onClick={() => setModalOpen(false)}
                className="rounded-md p-1 text-[#606F66] hover:bg-[#F3F1EA]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSaveMedicine} className="overflow-y-auto px-5 py-4 space-y-4">
              {formError && (
                <div role="alert" className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#991B1B]">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label htmlFor="med-name" className="block text-xs font-medium text-[#17211C]">
                    Medicine name *
                  </label>
                  <input
                    id="med-name"
                    type="text"
                    required
                    value={form.medicine_name}
                    onChange={(e) => setForm((f) => ({ ...f, medicine_name: e.target.value }))}
                    placeholder="e.g. Paracetamol 500 mg Tablet"
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                  />
                </div>

                <div>
                  <label htmlFor="med-brand" className="block text-xs font-medium text-[#17211C]">
                    Brand name
                  </label>
                  <input
                    id="med-brand"
                    type="text"
                    value={form.brand_name}
                    onChange={(e) => setForm((f) => ({ ...f, brand_name: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="med-generic" className="block text-xs font-medium text-[#17211C]">
                    Generic name
                  </label>
                  <input
                    id="med-generic"
                    type="text"
                    value={form.generic_name}
                    onChange={(e) => setForm((f) => ({ ...f, generic_name: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="med-mfr" className="block text-xs font-medium text-[#17211C]">
                    Manufacturer
                  </label>
                  <input
                    id="med-mfr"
                    type="text"
                    value={form.manufacturer_name}
                    onChange={(e) => setForm((f) => ({ ...f, manufacturer_name: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="med-strength" className="block text-xs font-medium text-[#17211C]">
                    Strength
                  </label>
                  <input
                    id="med-strength"
                    type="text"
                    value={form.strength}
                    onChange={(e) => setForm((f) => ({ ...f, strength: e.target.value }))}
                    placeholder="e.g. 500 mg"
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="med-form" className="block text-xs font-medium text-[#17211C]">
                    Dosage form
                  </label>
                  <input
                    id="med-form"
                    type="text"
                    value={form.dosage_form}
                    onChange={(e) => setForm((f) => ({ ...f, dosage_form: e.target.value }))}
                    placeholder="e.g. Tablet, Syrup"
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="med-category" className="block text-xs font-medium text-[#17211C]">
                    Category
                  </label>
                  <input
                    id="med-category"
                    type="text"
                    value={form.category}
                    onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                    placeholder="e.g. Fever & Pain"
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="med-pack" className="block text-xs font-medium text-[#17211C]">
                    Pack unit
                  </label>
                  <input
                    id="med-pack"
                    type="text"
                    value={form.pack_unit}
                    onChange={(e) => setForm((f) => ({ ...f, pack_unit: e.target.value }))}
                    placeholder="e.g. Strip of 10"
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="med-mrp" className="block text-xs font-medium text-[#17211C]">
                    MRP (₹, fallback)
                  </label>
                  <input
                    id="med-mrp"
                    type="number"
                    min={0}
                    step="0.01"
                    value={form.mrp}
                    onChange={(e) => setForm((f) => ({ ...f, mrp: e.target.value }))}
                    placeholder="Used if no active batch has MRP"
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 font-mono text-sm tabular-nums text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="med-threshold" className="block text-xs font-medium text-[#17211C]">
                    Low-stock threshold
                  </label>
                  <input
                    id="med-threshold"
                    type="number"
                    min={0}
                    step={1}
                    required
                    value={form.low_stock_threshold}
                    onChange={(e) => setForm((f) => ({ ...f, low_stock_threshold: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 font-mono text-sm tabular-nums text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="med-status" className="block text-xs font-medium text-[#17211C]">
                    Availability (when no batches)
                  </label>
                  <select
                    id="med-status"
                    value={form.draft_availability_status}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        draft_availability_status: e.target.value as MedicineFormState['draft_availability_status'],
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  >
                    <option value="available">Available</option>
                    <option value="limited_stock">Limited stock</option>
                    <option value="currently_unavailable">Currently unavailable</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-col gap-2.5 rounded-lg border border-[#E2E0D6] bg-[#FAF9F6] p-3.5 sm:flex-row sm:items-center sm:gap-6">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#17211C]">
                  <input
                    type="checkbox"
                    checked={form.show_publicly}
                    onChange={(e) => setForm((f) => ({ ...f, show_publicly: e.target.checked }))}
                    className="h-4 w-4 rounded border-[#CBC8BC] text-[#143A2E] focus:ring-[#0E6F56]"
                  />
                  Show publicly on website
                </label>

                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#17211C]">
                  <input
                    type="checkbox"
                    checked={form.is_featured}
                    onChange={(e) => setForm((f) => ({ ...f, is_featured: e.target.checked }))}
                    className="h-4 w-4 rounded border-[#CBC8BC] text-[#143A2E] focus:ring-[#0E6F56]"
                  />
                  Featured on Home page
                </label>
              </div>

              <div className="flex flex-col-reverse gap-2 border-t border-[#E2E0D6] pt-4 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg border border-[#CBC8BC] bg-white px-4 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-[#143A2E] px-5 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:opacity-60"
                >
                  {saving ? 'Saving…' : editingMedicine ? 'Save changes' : 'Add medicine'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Private Batches Drawer */}
      <AdminBatchesDrawer
        medicine={batchMedicine}
        accessToken={accessToken}
        canWrite={canWrite}
        onClose={() => setBatchMedicine(null)}
        onBatchesChanged={() => {
          loadMedicines();
          onDataChanged();
        }}
      />

      {/* AI Medicine Pack Scanner */}
      <AdminMedicineScanModal
        open={scanModalOpen}
        pharmacyId={pharmacyId}
        accessToken={accessToken}
        onClose={() => setScanModalOpen(false)}
        onSaved={async (msg) => {
          setMessage(msg);
          await loadMedicines();
          onDataChanged();
        }}
      />

      {/* Archive confirmation */}
      <ConfirmDialog
        open={Boolean(pendingArchive)}
        title="Archive medicine?"
        description={
          pendingArchive
            ? `Archiving "${pendingArchive.medicine_name}" hides it from the public website immediately. You can restore it later from the Archived filter.`
            : ''
        }
        confirmLabel="Archive medicine"
        tone="danger"
        busy={archiving}
        onCancel={() => !archiving && setPendingArchive(null)}
        onConfirm={handleConfirmArchive}
      />
    </section>
  );
}
