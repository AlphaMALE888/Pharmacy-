import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  FileSearch,
  RefreshCw,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  DuplicateMatchCandidate,
  ImportDuplicateAction,
  ImportReviewStatus,
} from '../../shared/priceListImportHelpers';
import { ApiError, apiRequest } from '../lib/api';

interface ReviewItem {
  id: string;
  row_index: number;
  medicine_name: string;
  brand_name: string | null;
  generic_name: string | null;
  manufacturer_name: string | null;
  strength: string | null;
  dosage_form: string | null;
  pack_unit: string | null;
  category: string | null;
  mrp: number | null;
  confidence: 'high' | 'low' | 'none';
  extraction_note: string | null;
  review_status: ImportReviewStatus;
  duplicate_action: ImportDuplicateAction;
  linked_medicine_id: string | null;
  update_existing_mrp: boolean;
  published_medicine_id: string | null;
  duplicates: DuplicateMatchCandidate[];
}

interface EditableItemState {
  medicine_name: string;
  brand_name: string;
  generic_name: string;
  manufacturer_name: string;
  strength: string;
  dosage_form: string;
  pack_unit: string;
  category: string;
  mrp: string;
  review_status: ImportReviewStatus;
  duplicate_action: ImportDuplicateAction;
  linked_medicine_id: string;
  update_existing_mrp: boolean;
}

interface ImportItemsApiResponse {
  priceList: {
    id: string;
    title: string;
    status: 'draft' | 'published' | 'archived';
    file_mime_type: string | null;
    file_original_name: string | null;
  };
  items: ReviewItem[];
  summary: {
    total: number;
    pending: number;
    confirmed: number;
    skipped: number;
    duplicates: number;
    lowConfidence: number;
  };
}

interface AdminPriceListImportModalProps {
  open: boolean;
  pharmacyId: string;
  priceListId: string;
  priceListTitle: string;
  priceListStatus: 'draft' | 'published' | 'archived';
  canDraft: boolean;
  canPublish: boolean;
  onClose: () => void;
  onChanged: () => void;
}

function toEditable(item: ReviewItem): EditableItemState {
  return {
    medicine_name: item.medicine_name ?? '',
    brand_name: item.brand_name ?? '',
    generic_name: item.generic_name ?? '',
    manufacturer_name: item.manufacturer_name ?? '',
    strength: item.strength ?? '',
    dosage_form: item.dosage_form ?? '',
    pack_unit: item.pack_unit ?? '',
    category: item.category ?? '',
    mrp: item.mrp !== null && item.mrp !== undefined ? String(item.mrp) : '',
    review_status: item.review_status,
    duplicate_action: item.duplicate_action,
    linked_medicine_id: item.linked_medicine_id ?? '',
    update_existing_mrp: Boolean(item.update_existing_mrp),
  };
}

export function AdminPriceListImportModal({
  open,
  pharmacyId,
  priceListId,
  priceListTitle,
  priceListStatus,
  canDraft,
  canPublish,
  onClose,
  onChanged,
}: AdminPriceListImportModalProps) {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [edits, setEdits] = useState<Record<string, EditableItemState>>({});
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishConfirmOpen, setPublishConfirmOpen] = useState(false);
  const [publishConfirmed, setPublishConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extractWarning, setExtractWarning] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'pending' | 'confirmed' | 'duplicates' | 'skipped'>('all');

  const hydrate = useCallback((rows: ReviewItem[]) => {
    setItems(rows);
    const nextEdits: Record<string, EditableItemState> = {};
    for (const row of rows) {
      nextEdits[row.id] = toEditable(row);
    }
    setEdits(nextEdits);
    setSelectedIds([]);
  }, []);

  const loadItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<ImportItemsApiResponse>(
        `/api/admin/pharmacies/${pharmacyId}/price-lists/${priceListId}/items`
      );
      hydrate(res.items ?? []);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load extracted entries for this price list.'
      );
    } finally {
      setLoading(false);
    }
  }, [pharmacyId, priceListId, hydrate]);

  useEffect(() => {
    if (open) {
      setMessage(null);
      setExtractWarning(null);
      setPublishConfirmOpen(false);
      setPublishConfirmed(false);
      loadItems();
    }
  }, [open, loadItems]);

  const counts = useMemo(() => {
    let pending = 0;
    let confirmed = 0;
    let skipped = 0;
    let duplicates = 0;
    for (const item of items) {
      const st = edits[item.id]?.review_status ?? item.review_status;
      if (st === 'confirmed') confirmed += 1;
      else if (st === 'skipped') skipped += 1;
      else pending += 1;
      if (item.duplicates.length > 0) duplicates += 1;
    }
    return { total: items.length, pending, confirmed, skipped, duplicates };
  }, [items, edits]);

  const visibleItems = useMemo(() => {
    return items.filter((item) => {
      const st = edits[item.id]?.review_status ?? item.review_status;
      if (filter === 'pending') return st === 'pending';
      if (filter === 'confirmed') return st === 'confirmed';
      if (filter === 'skipped') return st === 'skipped';
      if (filter === 'duplicates') return item.duplicates.length > 0;
      return true;
    });
  }, [items, edits, filter]);

  function updateEdit(id: string, patch: Partial<EditableItemState>) {
    setEdits((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        ...patch,
      },
    }));
  }

  function confirmAllPending() {
    setEdits((prev) => {
      const next = { ...prev };
      for (const item of items) {
        const cur = next[item.id];
        if (cur && cur.review_status === 'pending' && cur.medicine_name.trim().length > 0) {
          next[item.id] = { ...cur, review_status: 'confirmed' };
        }
      }
      return next;
    });
    setMessage('Marked pending entries as Confirmed. Click Save review to store your confirmation.');
  }

  const allVisibleSelected =
    visibleItems.length > 0 && visibleItems.every((item) => selectedIds.includes(item.id));

  function toggleSelectRow(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((itemId) => itemId !== id) : [...prev, id]
    );
  }

  function toggleSelectAllVisible() {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleItems.map((i) => i.id));
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const item of visibleItems) next.add(item.id);
        return Array.from(next);
      });
    }
  }

  function applyBulkStatus(status: ImportReviewStatus) {
    if (selectedIds.length === 0) return;
    const selectedSet = new Set(selectedIds);
    setEdits((prev) => {
      const next = { ...prev };
      for (const item of items) {
        if (!selectedSet.has(item.id)) continue;
        const cur = next[item.id];
        if (!cur) continue;
        if (status === 'confirmed' && cur.medicine_name.trim().length === 0) continue;
        next[item.id] = { ...cur, review_status: status };
      }
      return next;
    });
    setMessage(
      `Marked ${selectedIds.length} selected row${selectedIds.length === 1 ? '' : 's'} as ${status}. Click Save review to save changes.`
    );
  }

  async function handleExtract() {
    setExtracting(true);
    setError(null);
    setExtractWarning(null);
    setMessage(null);
    try {
      const res = await apiRequest<{
        extractedCount: number;
        warning?: string | null;
        items: ReviewItem[];
      }>(`/api/admin/pharmacies/${pharmacyId}/price-lists/${priceListId}/extract`, {
        method: 'POST',
      });
      hydrate(res.items ?? []);
      setExtractWarning(res.warning ?? null);
      onChanged();
      setMessage(
        `Extracted ${res.extractedCount} medicine ${
          res.extractedCount === 1 ? 'entry' : 'entries'
        }. Review, edit, and select rows below — only exact matches auto-link by default; possible duplicates are flagged and default to Skip for your decision. Newly created medicines remain hidden private drafts.`
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Could not extract medicine entries from this file.'
      );
    } finally {
      setExtracting(false);
    }
  }

  async function saveAllEdits(): Promise<boolean> {
    if (items.length === 0) return true;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const payload = items.map((item) => {
        const ed = edits[item.id] ?? toEditable(item);
        return {
          id: item.id,
          medicine_name: ed.medicine_name.trim(),
          brand_name: ed.brand_name.trim() || null,
          generic_name: ed.generic_name.trim() || null,
          manufacturer_name: ed.manufacturer_name.trim() || null,
          strength: ed.strength.trim() || null,
          dosage_form: ed.dosage_form.trim() || null,
          pack_unit: ed.pack_unit.trim() || null,
          category: ed.category.trim() || null,
          mrp: ed.mrp.trim() === '' ? null : ed.mrp.trim(),
          review_status: ed.review_status,
          duplicate_action: ed.duplicate_action,
          linked_medicine_id:
            ed.duplicate_action === 'link_existing' ? ed.linked_medicine_id || null : null,
          update_existing_mrp:
            ed.duplicate_action === 'link_existing' ? ed.update_existing_mrp : false,
        };
      });

      const res = await apiRequest<{ items: ReviewItem[] }>(
        `/api/admin/pharmacies/${pharmacyId}/price-lists/${priceListId}/items`,
        {
          method: 'PATCH',
          body: { items: payload },
        }
      );
      hydrate(res.items ?? []);
      onChanged();
      setMessage('Saved review changes.');
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save review changes.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handlePublishWithConfirmed(options?: { confirmPublicDownload?: boolean }) {
    if (priceListStatus !== 'published' && !options?.confirmPublicDownload) {
      setPublishConfirmed(false);
      setPublishConfirmOpen(true);
      return;
    }
    const saved = await saveAllEdits();
    if (!saved) return;
    setPublishing(true);
    setError(null);
    try {
      const res = await apiRequest<{
        catalogueSync?: {
          created: number;
          linked: number;
          skipped: number;
          alreadySynced: number;
        } | null;
      }>(`/api/admin/pharmacies/${pharmacyId}/price-lists/${priceListId}/status`, {
        method: 'POST',
        body: {
          status: 'published',
          ...(priceListStatus !== 'published'
            ? { confirmPublicDownload: Boolean(options?.confirmPublicDownload) }
            : {}),
        },
      });
      setPublishConfirmOpen(false);
      setPublishConfirmed(false);
      await loadItems();
      onChanged();
      const s = res.catalogueSync;
      if (s) {
        setMessage(
          `Published "${priceListTitle}". Added ${s.created} new medicine${
            s.created === 1 ? '' : 's'
          } as hidden private drafts, linked ${s.linked} existing, kept ${s.alreadySynced} synced, skipped ${s.skipped}. Hidden drafts stay invisible publicly until you explicitly choose to show them.`
        );
      } else {
        setMessage(`Published "${priceListTitle}".`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to publish price list.');
    } finally {
      setPublishing(false);
    }
  }

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pl-import-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#17211C]/50 p-2 sm:p-4"
    >
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[#E2E0D6] bg-[#FAF9F6] shadow-2xl">
        {/* Header */}
        <header className="flex items-start justify-between gap-3 border-b border-[#E2E0D6] bg-white px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <h2
              id="pl-import-title"
              className="font-display text-lg font-semibold text-[#17211C] sm:text-xl"
            >
              Review extracted medicines
            </h2>
            <p className="mt-0.5 truncate text-xs text-[#43524A]">
              {priceListTitle} · Status:{' '}
              <span className="font-semibold capitalize text-[#143A2E]">{priceListStatus}</span>
            </p>
          </div>
          <button
            type="button"
            aria-label="Close review modal"
            onClick={onClose}
            className="rounded-md p-1.5 text-[#606F66] hover:bg-[#F3F1EA]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </header>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          {/* Safety & hidden-draft honesty banner */}
          <div className="rounded-lg border border-[#BBD9CB] bg-[#EEF4F1] px-3.5 py-2.5 text-xs leading-relaxed text-[#143A2E]">
            New medicines created from price-list extraction are saved as{' '}
            <span className="font-semibold">hidden private drafts</span> and never appear publicly
            until a user explicitly chooses to show them. PTR, PTC, and purchase prices are never
            stored, displayed, or imported here.
          </div>

          {extractWarning && (
            <div
              role="alert"
              className="mt-3 rounded-lg border border-[#F59E0B] bg-[#FFFBEB] px-3.5 py-2.5 text-xs text-[#92400E]"
            >
              {extractWarning}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mt-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#991B1B]"
            >
              {error}
            </div>
          )}
          {message && (
            <div
              role="status"
              className="mt-3 rounded-lg border border-[#BBD9CB] bg-white px-3.5 py-2.5 text-xs font-medium text-[#143A2E]"
            >
              {message}
            </div>
          )}

          {/* Action bar */}
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'all', label: `All (${counts.total})` },
                  { id: 'pending', label: `Pending (${counts.pending})` },
                  { id: 'confirmed', label: `Confirmed (${counts.confirmed})` },
                  { id: 'duplicates', label: `Duplicates (${counts.duplicates})` },
                  { id: 'skipped', label: `Skipped (${counts.skipped})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={
                    filter === tab.id
                      ? 'rounded-lg bg-[#143A2E] px-2.5 py-1.5 text-xs font-medium text-white'
                      : 'rounded-lg border border-[#E2E0D6] bg-white px-2.5 py-1.5 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]'
                  }
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {canDraft && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={extracting || loading}
                  onClick={handleExtract}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#143A2E]/30 bg-white px-3 py-1.5 text-xs font-medium text-[#143A2E] hover:bg-[#EEF4F1] disabled:opacity-60"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  {extracting
                    ? 'Extracting…'
                    : items.length > 0
                      ? 'Re-extract from file'
                      : 'Extract medicines'}
                </button>
                {items.length > 0 && counts.pending > 0 && (
                  <button
                    type="button"
                    onClick={confirmAllPending}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#CBC8BC] bg-white px-3 py-1.5 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                  >
                    <Check className="h-3.5 w-3.5 text-[#0E6F56]" aria-hidden="true" />
                    Confirm all pending
                  </button>
                )}
              </div>
            )}
          </div>

          {loading ? (
            <div className="mt-5 space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-24 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="mt-6 rounded-xl border border-[#E2E0D6] bg-white p-8 text-center">
              <FileSearch className="mx-auto h-7 w-7 text-[#9CA6A0]" aria-hidden="true" />
              <p className="mt-2 text-sm font-medium text-[#17211C]">
                No medicine rows extracted yet
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#606F66]">
                Click <span className="font-medium text-[#17211C]">Extract medicines</span> to read
                every medicine entry from your uploaded PDF or CSV price list into this review
                screen.
              </p>
              {canDraft && (
                <button
                  type="button"
                  disabled={extracting}
                  onClick={handleExtract}
                  className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:opacity-60"
                >
                  {extracting ? (
                    <>
                      <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                      Reading price list…
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                      Extract medicines
                    </>
                  )}
                </button>
              )}
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="mt-5 rounded-xl border border-[#E2E0D6] bg-white p-6 text-center text-xs text-[#606F66]">
              No extracted entries match this filter.
            </div>
          ) : (
            <div className="mt-4 space-y-2.5">
              {/* Row selection bulk bar */}
              {canDraft && selectedIds.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#BBD9CB] bg-[#EEF4F1] px-3 py-2 text-xs text-[#143A2E]">
                  <span className="font-medium">
                    {selectedIds.length} row{selectedIds.length === 1 ? '' : 's'} selected
                  </span>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => applyBulkStatus('confirmed')}
                      className="rounded-md bg-[#143A2E] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#0E2B22]"
                    >
                      Confirm selected
                    </button>
                    <button
                      type="button"
                      onClick={() => applyBulkStatus('skipped')}
                      className="rounded-md border border-[#FECACA] bg-white px-2.5 py-1 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                    >
                      Skip selected
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedIds([])}
                      className="rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
                    >
                      Clear selection
                    </button>
                  </div>
                </div>
              )}

              {/* Editable review table */}
              <div className="overflow-x-auto rounded-xl border border-[#E2E0D6] bg-white">
                <table className="w-full min-w-[1120px] border-collapse text-left text-xs">
                  <thead className="border-b border-[#E2E0D6] bg-[#F3F1EA] text-[11px] font-semibold uppercase tracking-wide text-[#43524A]">
                    <tr>
                      <th className="w-10 px-3 py-2.5">
                        <input
                          type="checkbox"
                          aria-label="Select all visible rows"
                          disabled={!canDraft}
                          checked={allVisibleSelected}
                          onChange={toggleSelectAllVisible}
                          className="h-4 w-4 rounded border-[#CBC8BC] text-[#143A2E] focus:ring-[#0E6F56]"
                        />
                      </th>
                      <th className="w-32 px-3 py-2.5">Row / Status</th>
                      <th className="w-52 px-3 py-2.5">Medicine / Brand</th>
                      <th className="w-52 px-3 py-2.5">Generic / Manufacturer</th>
                      <th className="w-40 px-3 py-2.5">Strength / Form / Pack</th>
                      <th className="w-24 px-3 py-2.5">MRP (₹)</th>
                      <th className="min-w-[260px] px-3 py-2.5">Duplicate match &amp; action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E0D6]">
                    {visibleItems.map((item) => {
                      const ed = edits[item.id] ?? toEditable(item);
                      const hasDupes = item.duplicates.length > 0;
                      const isConfirmed = ed.review_status === 'confirmed';
                      const isSkipped = ed.review_status === 'skipped';
                      const isSelected = selectedIds.includes(item.id);

                      return (
                        <tr
                          key={item.id}
                          className={`align-top transition-colors ${
                            isSelected
                              ? 'bg-[#EEF4F1]/60'
                              : isSkipped
                                ? 'bg-[#FAF9F6] opacity-70'
                                : item.confidence === 'low' || hasDupes
                                  ? 'bg-[#FFFBEB]/40'
                                  : isConfirmed
                                    ? 'bg-[#F0FDF4]/40'
                                    : 'bg-white'
                          }`}
                        >
                          <td className="px-3 py-3">
                            <input
                              type="checkbox"
                              aria-label={`Select row ${item.row_index}`}
                              disabled={!canDraft}
                              checked={isSelected}
                              onChange={() => toggleSelectRow(item.id)}
                              className="mt-0.5 h-4 w-4 rounded border-[#CBC8BC] text-[#143A2E] focus:ring-[#0E6F56]"
                            />
                          </td>

                          <td className="px-3 py-3">
                            <div className="flex flex-col gap-1.5">
                              <span className="font-mono text-xs font-semibold text-[#17211C]">
                                #{item.row_index}
                              </span>
                              <select
                                aria-label={`Review status for row ${item.row_index}`}
                                disabled={!canDraft}
                                value={ed.review_status}
                                onChange={(e) =>
                                  updateEdit(item.id, {
                                    review_status: e.target.value as ImportReviewStatus,
                                  })
                                }
                                className={`rounded border px-2 py-1 text-[11px] font-medium ${
                                  isConfirmed
                                    ? 'border-[#16A34A]/50 bg-[#EEF4F1] text-[#14532D]'
                                    : isSkipped
                                      ? 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
                                      : 'border-[#CBC8BC] bg-white text-[#43524A]'
                                }`}
                              >
                                <option value="pending">Pending</option>
                                <option value="confirmed">Confirmed</option>
                                <option value="skipped">Skipped</option>
                              </select>
                              {item.confidence === 'low' && (
                                <span className="inline-flex w-fit items-center gap-1 rounded border border-[#FCD34D] bg-[#FFFBEB] px-1.5 py-0.5 text-[10px] font-semibold text-[#92400E]">
                                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                  Check reading
                                </span>
                              )}
                              {item.published_medicine_id && (
                                <span className="w-fit rounded bg-[#EEF4F1] px-1.5 py-0.5 text-[10px] font-medium text-[#14532D]">
                                  Synced
                                </span>
                              )}
                              {item.extraction_note && (
                                <p className="text-[10px] leading-snug text-[#92400E]">
                                  {item.extraction_note}
                                </p>
                              )}
                            </div>
                          </td>

                          <td className="space-y-1.5 px-3 py-3">
                            <input
                              type="text"
                              aria-label={`Medicine name row ${item.row_index}`}
                              disabled={!canDraft}
                              value={ed.medicine_name}
                              onChange={(e) =>
                                updateEdit(item.id, { medicine_name: e.target.value })
                              }
                              placeholder="Medicine name *"
                              className="w-full rounded border border-[#CBC8BC] bg-white px-2 py-1 text-xs font-medium text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                            />
                            <input
                              type="text"
                              aria-label={`Brand name row ${item.row_index}`}
                              disabled={!canDraft}
                              value={ed.brand_name}
                              onChange={(e) => updateEdit(item.id, { brand_name: e.target.value })}
                              placeholder="Brand name"
                              className="w-full rounded border border-[#E2E0D6] bg-white px-2 py-1 text-[11px] text-[#43524A] focus:border-[#0E6F56] focus:outline-none"
                            />
                          </td>

                          <td className="space-y-1.5 px-3 py-3">
                            <input
                              type="text"
                              aria-label={`Generic name row ${item.row_index}`}
                              disabled={!canDraft}
                              value={ed.generic_name}
                              onChange={(e) =>
                                updateEdit(item.id, { generic_name: e.target.value })
                              }
                              placeholder="Generic / salt"
                              className="w-full rounded border border-[#CBC8BC] bg-white px-2 py-1 text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                            />
                            <input
                              type="text"
                              aria-label={`Manufacturer row ${item.row_index}`}
                              disabled={!canDraft}
                              value={ed.manufacturer_name}
                              onChange={(e) =>
                                updateEdit(item.id, { manufacturer_name: e.target.value })
                              }
                              placeholder="Manufacturer"
                              className="w-full rounded border border-[#E2E0D6] bg-white px-2 py-1 text-[11px] text-[#43524A] focus:border-[#0E6F56] focus:outline-none"
                            />
                          </td>

                          <td className="space-y-1.5 px-3 py-3">
                            <input
                              type="text"
                              aria-label={`Strength row ${item.row_index}`}
                              disabled={!canDraft}
                              value={ed.strength}
                              onChange={(e) => updateEdit(item.id, { strength: e.target.value })}
                              placeholder="Strength"
                              className="w-full rounded border border-[#CBC8BC] bg-white px-2 py-1 text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                            />
                            <input
                              type="text"
                              aria-label={`Dosage form row ${item.row_index}`}
                              disabled={!canDraft}
                              value={ed.dosage_form}
                              onChange={(e) => updateEdit(item.id, { dosage_form: e.target.value })}
                              placeholder="Dosage form"
                              className="w-full rounded border border-[#E2E0D6] bg-white px-2 py-1 text-[11px] text-[#43524A] focus:border-[#0E6F56] focus:outline-none"
                            />
                            <input
                              type="text"
                              aria-label={`Pack size row ${item.row_index}`}
                              disabled={!canDraft}
                              value={ed.pack_unit}
                              onChange={(e) => updateEdit(item.id, { pack_unit: e.target.value })}
                              placeholder="Pack size"
                              className="w-full rounded border border-[#E2E0D6] bg-white px-2 py-1 text-[11px] text-[#43524A] focus:border-[#0E6F56] focus:outline-none"
                            />
                          </td>

                          <td className="px-3 py-3">
                            <input
                              type="text"
                              inputMode="decimal"
                              aria-label={`MRP row ${item.row_index}`}
                              disabled={!canDraft}
                              value={ed.mrp}
                              onChange={(e) => updateEdit(item.id, { mrp: e.target.value })}
                              placeholder="—"
                              className="w-20 rounded border border-[#CBC8BC] bg-white px-2 py-1 font-mono text-xs tabular-nums text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                            />
                          </td>

                          <td className="space-y-1.5 px-3 py-3">
                            {hasDupes && (
                              <div className="space-y-0.5">
                                <span className="inline-flex w-fit items-center gap-1 rounded border border-[#F59E0B] bg-[#FFFBEB] px-1.5 py-0.5 text-[10px] font-semibold text-[#92400E]">
                                  {item.duplicates[0]?.autoLinkSafe
                                    ? `Exact match (${item.duplicates.length})`
                                    : `Possible duplicate (${item.duplicates.length})`}
                                </span>
                                {!item.duplicates[0]?.autoLinkSafe && (
                                  <p className="text-[10px] leading-snug text-[#92400E]">
                                    Not auto-linked — review and choose an action below.
                                  </p>
                                )}
                              </div>
                            )}
                            <select
                              aria-label={`Import action for row ${item.row_index}`}
                              disabled={!canDraft}
                              value={ed.duplicate_action}
                              onChange={(e) => {
                                const action = e.target.value as ImportDuplicateAction;
                                updateEdit(item.id, {
                                  duplicate_action: action,
                                  linked_medicine_id:
                                    action === 'link_existing'
                                      ? ed.linked_medicine_id || item.duplicates[0]?.medicineId || ''
                                      : '',
                                });
                              }}
                              className="w-full rounded border border-[#CBC8BC] bg-white px-2 py-1 text-xs text-[#17211C]"
                            >
                              {hasDupes && (
                                <option value="link_existing">
                                  Link to existing{item.duplicates[0]?.autoLinkSafe ? ' (recommended)' : ''}
                                </option>
                              )}
                              <option value="create_new">
                                Create new (hidden private draft)
                              </option>
                              <option value="skip">Skip this row</option>
                            </select>

                            {ed.duplicate_action === 'link_existing' && hasDupes && (
                              <div className="space-y-1">
                                <select
                                  aria-label={`Linked medicine for row ${item.row_index}`}
                                  disabled={!canDraft}
                                  value={ed.linked_medicine_id}
                                  onChange={(e) =>
                                    updateEdit(item.id, { linked_medicine_id: e.target.value })
                                  }
                                  className="w-full rounded border border-[#E2E0D6] bg-white px-2 py-1 text-[11px] text-[#17211C]"
                                >
                                  {item.duplicates.map((d) => (
                                    <option key={d.medicineId} value={d.medicineId}>
                                      {[d.medicine_name, d.strength, d.pack_unit]
                                        .filter(Boolean)
                                        .join(' · ')}{' '}
                                      ({d.reason})
                                    </option>
                                  ))}
                                </select>
                                <label className="inline-flex items-center gap-1.5 text-[10px] text-[#43524A]">
                                  <input
                                    type="checkbox"
                                    disabled={!canDraft}
                                    checked={ed.update_existing_mrp}
                                    onChange={(e) =>
                                      updateEdit(item.id, {
                                        update_existing_mrp: e.target.checked,
                                      })
                                    }
                                  />
                                  Update existing MRP from price list
                                </label>
                              </div>
                            )}

                            {!hasDupes && ed.duplicate_action === 'create_new' && (
                              <p className="text-[10px] text-[#606F66]">
                                No duplicate found. Saved hidden until you show it.
                              </p>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <footer className="flex flex-col gap-2 border-t border-[#E2E0D6] bg-white px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="text-xs text-[#606F66]">
            {counts.confirmed} of {counts.total} confirmed · {counts.pending} pending
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#CBC8BC] bg-white px-4 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
            >
              Close
            </button>
            {canDraft && items.length > 0 && (
              <button
                type="button"
                disabled={saving || publishing}
                onClick={saveAllEdits}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#143A2E]/30 bg-white px-4 py-2 text-xs font-medium text-[#143A2E] hover:bg-[#EEF4F1] disabled:opacity-60"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                {saving ? 'Saving…' : 'Save review'}
              </button>
            )}
            {canPublish && items.length > 0 && counts.confirmed > 0 && (
              <button
                type="button"
                disabled={saving || publishing}
                onClick={() => handlePublishWithConfirmed()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:opacity-60"
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                {publishing
                  ? 'Publishing…'
                  : priceListStatus === 'published'
                    ? 'Save & sync confirmed entries'
                    : 'Save & publish price list'}
              </button>
            )}
          </div>
        </footer>
      </div>

      {/* Inline publish warning & required confirmation dialog */}
      {publishConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-publish-confirm-title"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#17211C]/50 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-[#E2E0D6] bg-white p-5 shadow-2xl sm:p-6">
            <h3
              id="import-publish-confirm-title"
              className="font-display text-lg font-semibold text-[#17211C]"
            >
              Publish price list online?
            </h3>
            <div className="mt-3 rounded-lg border border-[#F59E0B] bg-[#FFFBEB] px-3.5 py-3 text-xs leading-relaxed text-[#92400E]">
              <p className="font-semibold">
                Warning: the whole file becomes publicly downloadable.
              </p>
              <p className="mt-1">
                Anyone visiting this pharmacy&apos;s public page will be able to download{' '}
                <span className="font-semibold">{priceListTitle}</span>.
              </p>
            </div>
            <p className="mt-3 text-xs text-[#43524A]">
              Newly created medicines from your confirmed rows will be saved as{' '}
              <span className="font-semibold text-[#17211C]">hidden private drafts</span> until you
              explicitly choose to show them.
            </p>
            <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#E2E0D6] bg-[#FAF9F6] p-3 text-xs text-[#17211C]">
              <input
                type="checkbox"
                checked={publishConfirmed}
                onChange={(e) => setPublishConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#CBC8BC] text-[#143A2E] focus:ring-[#0E6F56]"
              />
              <span>
                I confirm this file contains no purchase prices (such as PTR/PTC), supplier
                details, or private data.
              </span>
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={publishing || saving}
                onClick={() => {
                  setPublishConfirmOpen(false);
                  setPublishConfirmed(false);
                }}
                className="rounded-lg border border-[#CBC8BC] bg-white px-4 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!publishConfirmed || publishing || saving}
                onClick={() =>
                  handlePublishWithConfirmed({ confirmPublicDownload: publishConfirmed })
                }
                className="rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {publishing ? 'Publishing…' : 'Confirm & publish'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
