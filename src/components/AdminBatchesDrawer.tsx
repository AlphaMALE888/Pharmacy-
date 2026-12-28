import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Pencil, Plus, Trash2, X } from 'lucide-react';
import { ApiError, apiRequest, formatShortDate } from '../lib/api';
import type { AdminBatchListResponse, AdminBatchRow, AdminMedicineRow } from '../types/portal';
import { ConfirmDialog } from './ConfirmDialog';

interface AdminBatchesDrawerProps {
  medicine: AdminMedicineRow | null;
  accessToken?: string;
  canWrite: boolean;
  onClose: () => void;
  onBatchesChanged: () => void;
}

function formatRupees(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const num = Number(value);
  return `₹${num.toFixed(2).replace(/\.00$/, '')}`;
}

export function AdminBatchesDrawer({
  medicine,
  accessToken,
  canWrite,
  onClose,
  onBatchesChanged,
}: AdminBatchesDrawerProps) {
  const [batches, setBatches] = useState<AdminBatchRow[]>([]);
  const [todayIst, setTodayIst] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Add / edit form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [quantity, setQuantity] = useState('0');
  const [batchMrp, setBatchMrp] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Delete confirmation state
  const [pendingDelete, setPendingDelete] = useState<AdminBatchRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadBatches = useCallback(async () => {
    if (!medicine) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<AdminBatchListResponse>(
        `/api/admin/medicines/${medicine.id}/batches`,
        { accessToken }
      );
      setBatches(res.batches);
      setTodayIst(res.todayIst);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load batches.');
    } finally {
      setLoading(false);
    }
  }, [medicine, accessToken]);

  useEffect(() => {
    if (!medicine) {
      setBatches([]);
      setFormOpen(false);
      setEditingId(null);
      setMessage(null);
      setError(null);
      return;
    }
    loadBatches();
  }, [medicine, loadBatches]);

  if (!medicine) return null;

  function openAddForm() {
    setEditingId(null);
    setBatchNumber('');
    setExpiryDate('');
    setQuantity('0');
    setBatchMrp('');
    setFormError(null);
    setMessage(null);
    setFormOpen(true);
  }

  function openEditForm(batch: AdminBatchRow) {
    setEditingId(batch.id);
    setBatchNumber(batch.batch_number);
    setExpiryDate(batch.expiry_date);
    setQuantity(String(batch.quantity));
    setBatchMrp(batch.mrp === null || batch.mrp === undefined ? '' : String(batch.mrp));
    setFormError(null);
    setMessage(null);
    setFormOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!medicine) return;
    setFormError(null);
    setMessage(null);

    const trimmedNumber = batchNumber.trim();
    if (!trimmedNumber) {
      setFormError('Batch number is required.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
      setFormError('Enter a valid expiry date.');
      return;
    }
    const parsedQty = Number(quantity);
    if (!Number.isInteger(parsedQty) || parsedQty < 0) {
      setFormError('Quantity must be a whole number of 0 or more.');
      return;
    }
    const trimmedMrp = batchMrp.trim();
    if (trimmedMrp !== '' && (!Number.isFinite(Number(trimmedMrp)) || Number(trimmedMrp) < 0)) {
      setFormError('Batch MRP must be 0 or higher, or left blank.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        batch_number: trimmedNumber,
        expiry_date: expiryDate,
        quantity: parsedQty,
        mrp: trimmedMrp === '' ? null : Number(trimmedMrp),
      };

      if (editingId) {
        await apiRequest(`/api/admin/batches/${editingId}`, {
          method: 'PATCH',
          accessToken,
          body: payload,
        });
        setMessage(`Updated batch ${trimmedNumber}. Publish a weekly update for stock changes to go live.`);
      } else {
        await apiRequest(`/api/admin/medicines/${medicine.id}/batches`, {
          method: 'POST',
          accessToken,
          body: payload,
        });
        setMessage(`Added batch ${trimmedNumber}. Publish a weekly update for stock changes to go live.`);
      }

      setFormOpen(false);
      setEditingId(null);
      await loadBatches();
      onBatchesChanged();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Unable to save batch.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/api/admin/batches/${pendingDelete.id}`, {
        method: 'DELETE',
        accessToken,
      });
      setMessage(`Removed batch ${pendingDelete.batch_number}.`);
      setPendingDelete(null);
      await loadBatches();
      onBatchesChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to remove batch.');
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  const expiredCount = batches.filter((b) => b.expiryStatus === 'expired').length;
  const expiringCount = batches.filter((b) => b.expiryStatus === 'expiring_soon').length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="batches-drawer-title"
      className="fixed inset-0 z-40 flex justify-end bg-[#17211C]/40"
    >
      <div className="flex h-full w-full max-w-xl flex-col bg-[#FAF9F6] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E2E0D6] bg-white px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#0E6F56]">
              Private stock records
            </p>
            <h2
              id="batches-drawer-title"
              className="mt-0.5 truncate font-display text-xl font-semibold text-[#17211C]"
            >
              {medicine.medicine_name}
            </h2>
            <p className="mt-0.5 text-xs text-[#606F66]">
              Batch numbers and expiry dates stay private and are never shown on the website.
              {medicine.mrp !== null ? ` Fallback MRP: ${formatRupees(medicine.mrp)}.` : ''}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close batches panel"
            onClick={onClose}
            className="rounded-md p-1.5 text-[#43524A] hover:bg-[#F3F1EA] hover:text-[#17211C]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          {(expiredCount > 0 || expiringCount > 0) && (
            <div className="mb-4 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3.5 text-xs text-[#92400E]">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div>
                  {expiredCount > 0 && (
                    <p className="font-medium">
                      {expiredCount} expired {expiredCount === 1 ? 'batch' : 'batches'} — automatically excluded from published stock and MRP.
                    </p>
                  )}
                  {expiringCount > 0 && (
                    <p className={expiredCount > 0 ? 'mt-1' : 'font-medium'}>
                      {expiringCount} {expiringCount === 1 ? 'batch expires' : 'batches expire'} within 90 days.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {error && (
            <div role="alert" className="mb-4 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-xs text-[#991B1B]">
              {error}
            </div>
          )}
          {message && (
            <div className="mb-4 rounded-lg border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 text-xs text-[#14532D]">
              {message}
            </div>
          )}

          <div className="mb-4 flex items-center justify-between gap-3">
            <p className="text-xs text-[#606F66]">
              {batches.length} {batches.length === 1 ? 'batch' : 'batches'} recorded
              {todayIst ? ` · IST date ${formatShortDate(todayIst)}` : ''}
            </p>
            {canWrite && !formOpen && (
              <button
                type="button"
                onClick={openAddForm}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#143A2E] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0E2B22]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add batch
              </button>
            )}
          </div>

          {formOpen && (
            <form
              onSubmit={handleSubmit}
              className="mb-5 rounded-xl border border-[#CBC8BC] bg-white p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#17211C]">
                  {editingId ? 'Edit batch' : 'Add new batch'}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setFormOpen(false);
                    setEditingId(null);
                    setFormError(null);
                  }}
                  className="text-xs text-[#606F66] hover:text-[#17211C]"
                >
                  Cancel
                </button>
              </div>

              {formError && (
                <div role="alert" className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="batch-number" className="block text-xs font-medium text-[#17211C]">
                    Batch number *
                  </label>
                  <input
                    id="batch-number"
                    type="text"
                    required
                    value={batchNumber}
                    onChange={(e) => setBatchNumber(e.target.value)}
                    placeholder="e.g. AB2409"
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 font-mono text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                  />
                </div>
                <div>
                  <label htmlFor="batch-expiry" className="block text-xs font-medium text-[#17211C]">
                    Expiry date *
                  </label>
                  <input
                    id="batch-expiry"
                    type="date"
                    required
                    value={expiryDate}
                    onChange={(e) => setExpiryDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                  />
                </div>
                <div>
                  <label htmlFor="batch-qty" className="block text-xs font-medium text-[#17211C]">
                    Quantity *
                  </label>
                  <input
                    id="batch-qty"
                    type="number"
                    min={0}
                    step={1}
                    required
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 font-mono text-xs tabular-nums text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                  />
                </div>
                <div>
                  <label htmlFor="batch-mrp" className="block text-xs font-medium text-[#17211C]">
                    Batch MRP (₹, optional)
                  </label>
                  <input
                    id="batch-mrp"
                    type="number"
                    min={0}
                    step="0.01"
                    value={batchMrp}
                    onChange={(e) => setBatchMrp(e.target.value)}
                    placeholder="Uses medicine MRP if blank"
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 font-mono text-xs tabular-nums text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setFormOpen(false);
                    setEditingId(null);
                    setFormError(null);
                  }}
                  className="rounded-lg border border-[#CBC8BC] bg-white px-3.5 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:opacity-60"
                >
                  {saving ? 'Saving…' : editingId ? 'Save batch' : 'Add batch'}
                </button>
              </div>
            </form>
          )}

          {loading ? (
            <div className="space-y-3">
              {[0, 1].map((i) => (
                <div key={i} className="h-20 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
              ))}
            </div>
          ) : batches.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#CBC8BC] bg-white p-8 text-center">
              <p className="text-sm font-medium text-[#17211C]">No batches recorded yet</p>
              <p className="mt-1 text-xs text-[#606F66]">
                Without batches, the website uses the medicine&apos;s manual availability status and fallback MRP.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {batches.map((batch) => {
                const isExpired = batch.expiryStatus === 'expired';
                const isExpiringSoon = batch.expiryStatus === 'expiring_soon';
                const cardClass = isExpired
                  ? 'border-[#FCA5A5] bg-[#FEF2F2]'
                  : isExpiringSoon
                    ? 'border-[#FCD34D] bg-[#FFFBEB]'
                    : 'border-[#E2E0D6] bg-white';

                return (
                  <div key={batch.id} className={`rounded-xl border p-4 ${cardClass}`}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-mono text-sm font-semibold text-[#17211C]">
                            {batch.batch_number}
                          </span>
                          {isExpired ? (
                            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#991B1B]">
                              Expired
                            </span>
                          ) : isExpiringSoon ? (
                            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#92400E]">
                              Expiring in {batch.daysUntilExpiry}d
                            </span>
                          ) : (
                            <span className="text-[11px] font-medium text-[#14532D]">Valid</span>
                          )}
                        </div>
                        <dl className="mt-2 grid grid-cols-3 gap-3 text-xs">
                          <div>
                            <dt className="text-[#606F66]">Expiry</dt>
                            <dd className="mt-0.5 font-mono font-medium tabular-nums text-[#17211C]">
                              {formatShortDate(batch.expiry_date)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[#606F66]">Quantity</dt>
                            <dd className="mt-0.5 font-mono font-medium tabular-nums text-[#17211C]">
                              {batch.quantity}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[#606F66]">Batch MRP</dt>
                            <dd className="mt-0.5 font-mono font-medium tabular-nums text-[#17211C]">
                              {formatRupees(batch.mrp)}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      {canWrite && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            aria-label={`Edit batch ${batch.batch_number}`}
                            onClick={() => openEditForm(batch)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                            Edit
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove batch ${batch.batch_number}`}
                            onClick={() => setPendingDelete(batch)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#FECACA] bg-white px-2.5 py-1.5 text-xs font-medium text-[#991B1B] hover:bg-[#FEE2E2]"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            Remove
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Remove batch?"
        description={
          pendingDelete
            ? `This permanently deletes batch ${pendingDelete.batch_number} (qty ${pendingDelete.quantity}, expiry ${formatShortDate(pendingDelete.expiry_date)}). This action is logged.`
            : ''
        }
        confirmLabel="Remove batch"
        tone="danger"
        busy={deleting}
        onCancel={() => !deleting && setPendingDelete(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
