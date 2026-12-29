import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react';
import { ApiError, apiRequest, formatAvailabilityLabel, formatDateTimeIst } from '../lib/api';
import { formatMedicineHeading } from '../lib/pharmacyDisplay';
import type { StockUpdatePreviewResponse, WeeklyDiffEntry } from '../types/portal';
import { ConfirmDialog } from './ConfirmDialog';

interface AdminWeeklyUpdatePanelProps {
  pharmacyId: string;
  accessToken?: string;
  canPublish: boolean;
  onPublished: () => void;
}

function formatRupees(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return 'Not listed';
  const num = Number(value);
  return `₹${num.toFixed(2).replace(/\.00$/, '')}`;
}

export function AdminWeeklyUpdatePanel({
  pharmacyId,
  accessToken,
  canPublish,
  onPublished,
}: AdminWeeklyUpdatePanelProps) {
  const [preview, setPreview] = useState<StockUpdatePreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [confirmed, setConfirmed] = useState(false);
  const [notes, setNotes] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [pendingAction, setPendingAction] = useState<'publish' | 'no_changes' | null>(null);

  const loadPreview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<StockUpdatePreviewResponse>(
        `/api/admin/pharmacies/${pharmacyId}/stock-update/preview`,
        { accessToken }
      );
      setPreview(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load weekly update preview.');
    } finally {
      setLoading(false);
    }
  }, [pharmacyId, accessToken]);

  useEffect(() => {
    setConfirmed(false);
    setNotes('');
    setMessage(null);
    loadPreview();
  }, [loadPreview]);

  async function executePublish(noChanges: boolean) {
    setPublishing(true);
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/api/admin/pharmacies/${pharmacyId}/stock-update/publish`, {
        method: 'POST',
        accessToken,
        body: {
          confirmed: true,
          noChanges,
          notes: notes.trim() || null,
        },
      });
      setConfirmed(false);
      setNotes('');
      setPendingAction(null);
      setMessage(
        noChanges
          ? 'Confirmed no changes. The 7-day due date has been reset and logged.'
          : 'Weekly stock update published. The website now reflects the updated medicine availability.'
      );
      await loadPreview();
      onPublished();
    } catch (err) {
      setPendingAction(null);
      setError(err instanceof ApiError ? err.message : 'Unable to publish weekly stock update.');
    } finally {
      setPublishing(false);
    }
  }

  const statusMeta = (() => {
    const st = preview?.stockUpdateStatus.status;
    if (st === 'up_to_date') {
      return {
        label: 'Up to date',
        tone: 'border-[#BBF7D0] bg-[#ECFDF3] text-[#14532D]',
      };
    }
    if (st === 'due_soon') {
      return {
        label: 'Due soon',
        tone: 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]',
      };
    }
    if (st === 'overdue') {
      return {
        label: 'Overdue',
        tone: 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]',
      };
    }
    return {
      label: 'Never published',
      tone: 'border-[#E2E0D6] bg-[#F3F1EA] text-[#43524A]',
    };
  })();

  const totalChanges = preview
    ? preview.diff.added.length + preview.diff.changed.length + preview.diff.removed.length
    : 0;

  function renderDiffList(title: string, entries: WeeklyDiffEntry[], accent: string) {
    if (entries.length === 0) return null;
    return (
      <div className="border-t border-[#E2E0D6] pt-4 first:border-t-0 first:pt-0">
        <h4 className={`text-xs font-semibold uppercase tracking-[0.06em] ${accent}`}>
          {title} ({entries.length})
        </h4>
        <ul className="mt-2.5 divide-y divide-[#E2E0D6] rounded-lg border border-[#E2E0D6] bg-[#FAF9F6]">
          {entries.map((entry) => (
            <li key={`${entry.kind}-${entry.medicineId}`} className="px-3.5 py-3 text-xs">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-semibold text-[#17211C]">
                  {formatMedicineHeading(entry.medicineName, entry.strength)}
                </span>
                {entry.kind === 'added' && entry.afterStatus && (
                  <span className="font-medium text-[#14532D]">
                    {formatAvailabilityLabel(entry.afterStatus)}
                    {entry.afterMrp !== null && entry.afterMrp !== undefined
                      ? ` · ${formatRupees(entry.afterMrp)}`
                      : ''}
                  </span>
                )}
                {entry.kind === 'removed' && (
                  <span className="font-medium text-[#991B1B]">
                    {entry.reason ?? 'Will be removed from website'}
                  </span>
                )}
              </div>
              {entry.changes.length > 0 && (
                <div className="mt-2 space-y-1">
                  {entry.changes.map((chg) => (
                    <div
                      key={chg.field}
                      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#43524A]"
                    >
                      <span className="font-medium text-[#17211C]">{chg.label}:</span>
                      <span className="line-through text-[#606F66]">{chg.before ?? '—'}</span>
                      <ArrowRight className="h-3 w-3 text-[#606F66]" aria-hidden="true" />
                      <span className="font-medium text-[#143A2E]">{chg.after ?? '—'}</span>
                    </div>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-semibold text-[#17211C]">Weekly stock update</h2>
          <p className="mt-1 text-sm text-[#43524A]">
            Review what will change on your public website, confirm accuracy, and publish.
          </p>
        </div>
        <button
          type="button"
          onClick={loadPreview}
          disabled={loading}
          className="inline-flex items-center gap-2 whitespace-nowrap self-start rounded-lg border border-[#CBC8BC] bg-white px-3.5 py-2 text-xs font-medium text-[#17211C] transition-colors hover:bg-[#F3F1EA] disabled:opacity-60 sm:self-auto"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh preview
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          {error}
        </div>
      )}
      {message && (
        <div className="rounded-lg border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 text-sm text-[#14532D]">
          {message}
        </div>
      )}

      {loading && !preview ? (
        <div className="space-y-4">
          <div className="h-28 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
          <div className="h-48 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
        </div>
      ) : preview ? (
        <>
          {/* Schedule & status summary */}
          <div className="grid gap-4 sm:grid-cols-3">
            <div className={`rounded-xl border p-4 sm:p-5 ${statusMeta.tone}`}>
              <p className="text-xs font-medium opacity-80">Update status</p>
              <p className="mt-1.5 font-display text-xl font-semibold">{statusMeta.label}</p>
              {preview.stockUpdateStatus.days_until_due !== null && (
                <p className="mt-1 text-xs">
                  {preview.stockUpdateStatus.days_until_due < 0
                    ? `${Math.abs(preview.stockUpdateStatus.days_until_due)} day(s) overdue`
                    : `${preview.stockUpdateStatus.days_until_due} day(s) until due`}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-[#E2E0D6] bg-white p-4 sm:p-5">
              <div className="flex items-center gap-1.5 text-xs text-[#606F66]">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#0E6F56]" aria-hidden="true" />
                Last published
              </div>
              <p className="mt-2 font-mono text-sm font-semibold tabular-nums text-[#17211C]">
                {preview.stockUpdateStatus.last_published_at
                  ? `${formatDateTimeIst(preview.stockUpdateStatus.last_published_at)} IST`
                  : 'Not yet published'}
              </p>
            </div>

            <div className="rounded-xl border border-[#E2E0D6] bg-white p-4 sm:p-5">
              <div className="flex items-center gap-1.5 text-xs text-[#606F66]">
                <CalendarClock className="h-3.5 w-3.5 text-[#0E6F56]" aria-hidden="true" />
                Next due date
              </div>
              <p className="mt-2 font-mono text-sm font-semibold tabular-nums text-[#17211C]">
                {preview.stockUpdateStatus.next_due_at
                  ? `${formatDateTimeIst(preview.stockUpdateStatus.next_due_at)} IST`
                  : 'Due upon first publish'}
              </p>
            </div>
          </div>

          {!preview.pharmacyIsPublished && (
            <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs leading-relaxed text-[#92400E]">
              This pharmacy profile is currently an unpublished draft. You can publish weekly stock snapshots now, and they will appear publicly once the pharmacy profile is published.
            </div>
          )}

          {preview.diff.summary.excludedExpiredBatchCount > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs text-[#92400E]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>
                {preview.diff.summary.excludedExpiredBatchCount} expired{' '}
                {preview.diff.summary.excludedExpiredBatchCount === 1 ? 'batch is' : 'batches are'}{' '}
                automatically excluded from availability and public MRP calculations.
              </p>
            </div>
          )}

          {/* Diff preview */}
          <div className="rounded-xl border border-[#E2E0D6] bg-white p-4 sm:p-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-display text-lg font-semibold text-[#17211C]">
                  What will change on the website
                </h3>
                <p className="mt-0.5 text-xs text-[#606F66]">
                  Publishing creates a fresh public list of {preview.diff.summary.totalDraftPublic}{' '}
                  {preview.diff.summary.totalDraftPublic === 1 ? 'medicine' : 'medicines'}:{' '}
                  {preview.diff.summary.available} available, {preview.diff.summary.limitedStock}{' '}
                  limited, {preview.diff.summary.currentlyUnavailable} unavailable.
                </p>
              </div>
              <span className="text-xs font-medium text-[#43524A]">
                {totalChanges === 0
                  ? 'No differences from last update'
                  : `${totalChanges} ${totalChanges === 1 ? 'change' : 'changes'} queued`}
              </span>
            </div>

            {totalChanges === 0 ? (
              <div className="mt-4 rounded-lg border border-dashed border-[#CBC8BC] bg-[#FAF9F6] p-5 text-center text-xs text-[#606F66]">
                Your current draft matches the last published update ({preview.diff.unchangedCount}{' '}
                {preview.diff.unchangedCount === 1 ? 'medicine' : 'medicines'} unchanged). Use{' '}
                <strong className="text-[#17211C]">Confirm no changes</strong> below to confirm
                accuracy and reset the 7-day cycle.
              </div>
            ) : (
              <div className="mt-5 space-y-5">
                {renderDiffList('Added to website', preview.diff.added, 'text-[#14532D]')}
                {renderDiffList('Updated details', preview.diff.changed, 'text-[#0E6F56]')}
                {renderDiffList('Removed from snapshot', preview.diff.removed, 'text-[#991B1B]')}
                {preview.diff.unchangedCount > 0 && (
                  <p className="border-t border-[#E2E0D6] pt-3 text-xs text-[#606F66]">
                    {preview.diff.unchangedCount} other{' '}
                    {preview.diff.unchangedCount === 1 ? 'medicine remains' : 'medicines remain'}{' '}
                    unchanged.
                  </p>
                )}
              </div>
            )}

            {/* Publish confirmation controls */}
            <div className="mt-6 border-t border-[#E2E0D6] pt-5">
              {canPublish ? (
                <div className="space-y-4">
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm text-[#17211C]">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#CBC8BC] text-[#143A2E] focus:ring-[#0E6F56]"
                    />
                    <span className="text-xs leading-relaxed sm:text-sm">
                      I confirm that these medicine availability and MRP details have been checked
                      and are accurate to display on the website.
                    </span>
                  </label>

                  <div>
                    <label htmlFor="weekly-update-notes" className="block text-xs font-medium text-[#17211C]">
                      Internal note (optional, never shown publicly)
                    </label>
                    <input
                      id="weekly-update-notes"
                      type="text"
                      maxLength={1000}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="e.g. Verified against counter shelf check"
                      className="mt-1 w-full rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-xs text-[#17211C] placeholder:text-[#7A8880] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                    />
                  </div>

                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                    <button
                      type="button"
                      disabled={!confirmed || publishing}
                      onClick={() => setPendingAction('publish')}
                      className="rounded-lg bg-[#143A2E] px-5 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#0E2B22] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {publishing ? 'Publishing…' : 'Publish weekly update'}
                    </button>
                    <button
                      type="button"
                      disabled={!confirmed || publishing}
                      onClick={() => setPendingAction('no_changes')}
                      className="rounded-lg border border-[#CBC8BC] bg-white px-5 py-2.5 text-xs font-medium text-[#17211C] transition-colors hover:bg-[#F3F1EA] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      Confirm no changes
                    </button>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#606F66]">
                  Your account does not have permission to publish weekly stock updates. Contact the
                  Pharmacy Owner or Super Admin.
                </p>
              )}
            </div>
          </div>

          {/* Publish history */}
          <div className="rounded-xl border border-[#E2E0D6] bg-white overflow-hidden">
            <div className="border-b border-[#E2E0D6] px-4 py-4 sm:px-6">
              <h3 className="font-display text-lg font-semibold text-[#17211C]">Publish history</h3>
            </div>
            {preview.history.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#606F66]">
                No weekly stock updates have been published yet.
              </div>
            ) : (
              <>
                {/* Mobile stacked list */}
                <div className="divide-y divide-[#E2E0D6] md:hidden">
                  {preview.history.map((row) => (
                    <div key={row.id} className="p-4 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#17211C]">
                          {row.confirm_no_changes ? 'Confirmed no changes' : 'Published update'}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-[#606F66]">
                          {formatDateTimeIst(row.published_at)} IST
                        </span>
                      </div>
                      <p className="mt-1.5 text-[#43524A]">
                        Total {row.change_summary?.total_published ?? 0} · Available{' '}
                        {row.change_summary?.available ?? 0} · Limited{' '}
                        {row.change_summary?.limited_stock ?? 0} · Unavailable{' '}
                        {row.change_summary?.currently_unavailable ?? 0}
                      </p>
                      <p className="mt-1 font-mono text-[11px] text-[#606F66]">
                        Next due: {formatDateTimeIst(row.due_at)} IST
                      </p>
                      {row.notes && <p className="mt-1 text-[#606F66]">Note: {row.notes}</p>}
                    </div>
                  ))}
                </div>

                {/* Desktop table */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                    <thead className="border-b border-[#E2E0D6] bg-[#F3F1EA] font-medium text-[#43524A]">
                      <tr>
                        <th className="px-5 py-3">Published (IST)</th>
                        <th className="px-4 py-3">Type</th>
                        <th className="px-4 py-3">Summary</th>
                        <th className="px-4 py-3">Next due (IST)</th>
                        <th className="px-4 py-3">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E0D6]">
                      {preview.history.map((row) => (
                        <tr key={row.id} className="hover:bg-[#FAF9F6]">
                          <td className="px-5 py-3 font-mono tabular-nums text-[#17211C] whitespace-nowrap">
                            {formatDateTimeIst(row.published_at)}
                          </td>
                          <td className="px-4 py-3 font-medium text-[#143A2E] whitespace-nowrap">
                            {row.confirm_no_changes ? 'No changes confirmed' : 'Published'}
                          </td>
                          <td className="px-4 py-3 text-[#43524A] whitespace-nowrap">
                            {row.change_summary?.total_published ?? 0} listed (
                            {row.change_summary?.available ?? 0} avail,{' '}
                            {row.change_summary?.limited_stock ?? 0} ltd,{' '}
                            {row.change_summary?.currently_unavailable ?? 0} unavail)
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums text-[#606F66] whitespace-nowrap">
                            {formatDateTimeIst(row.due_at)}
                          </td>
                          <td className="px-4 py-3 text-[#606F66]">
                            {row.notes || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </>
      ) : null}

      <ConfirmDialog
        open={pendingAction !== null}
        title={
          pendingAction === 'no_changes'
            ? 'Confirm no changes?'
            : 'Publish weekly stock update?'
        }
        description={
          pendingAction === 'no_changes'
            ? 'This records that you checked the current medicine list and resets the 7-day update deadline. It also refreshes the public snapshot under your signed-in account.'
            : `This publishes ${preview?.diff.summary.totalDraftPublic ?? 0} medicine(s) to the website under your signed-in account and sets the next due date 7 days from now.`
        }
        confirmLabel={
          pendingAction === 'no_changes' ? 'Confirm no changes' : 'Publish update'
        }
        tone="primary"
        busy={publishing}
        onCancel={() => !publishing && setPendingAction(null)}
        onConfirm={() => {
          if (pendingAction) {
            executePublish(pendingAction === 'no_changes');
          }
        }}
      />
    </section>
  );
}
