import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { sortComplianceItems } from '../../shared/stockHelpers';
import { ApiError, apiRequest, formatDateTimeIst } from '../lib/api';
import type { ComplianceItem } from '../types/portal';

interface AdminCompliancePanelProps {
  pharmacyId: string;
  pharmacyType: 'retail' | 'hospital';
  accessToken?: string;
  canVerify: boolean;
  canEditNotes: boolean;
}

const REQUIREMENT_LABELS: Record<string, string> = {
  R1: 'Pharmacy trade name disclosed',
  R2: 'Valid drug licence number(s) published',
  R3: 'Licence holder name disclosed',
  R4: 'Full premises address disclosed',
  R5: 'Appointed pharmacist name published',
  R6: 'Pharmacist registration number published',
  R7: 'Pharmacist photograph published',
  R8: 'Medicine availability list published',
  R9: 'Weekly stock update within 7-day cycle',
  R10: 'Public disclosure pages accessible without login',
  R11: 'Physical counter URL & QR display (manual)',
  R12: 'Printable QR code generated for production HTTPS URL',
  R13: 'Price list published & premises display confirmed',
  H1: 'Hospital pricing includes manufacturer name',
  H2: 'Hospital pricing includes brand name',
  H3: 'Hospital pricing includes generic name',
  H4: 'Hospital pricing includes PTR',
  H5: 'Hospital pricing includes PTC',
  H6: 'Hospital pricing page published publicly',
};

export function AdminCompliancePanel({
  pharmacyId,
  pharmacyType,
  accessToken,
  canVerify,
  canEditNotes,
}: AdminCompliancePanelProps) {
  const [items, setItems] = useState<ComplianceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [recomputing, setRecomputing] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<{ items: ComplianceItem[] }>(`/api/admin/compliance/${pharmacyId}`, { accessToken })
      .then((res) => {
        if (!active) return;
        const sorted = sortComplianceItems(res.items);
        setItems(sorted);
        const drafts: Record<string, string> = {};
        for (const row of sorted) {
          drafts[row.id] = row.internal_notes ?? '';
        }
        setNotesDraft(drafts);
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : 'Unable to load compliance checklist.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [pharmacyId, accessToken]);

  async function handleRecompute() {
    setRecomputing(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ items: ComplianceItem[] }>(
        `/api/admin/compliance/${pharmacyId}/recompute`,
        { method: 'POST', accessToken }
      );
      setItems(sortComplianceItems(res.items));
      setMessage('Automatic checks refreshed without changing manual verification status.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to refresh automatic checks.');
    } finally {
      setRecomputing(false);
    }
  }

  async function handleSaveItem(item: ComplianceItem, nextStatus?: 'not_verified' | 'verified' | 'needs_review') {
    setSavingId(item.id);
    setError(null);
    setMessage(null);

    const body: Record<string, unknown> = {};
    if (canEditNotes) {
      body.internal_notes = notesDraft[item.id] ?? '';
    }
    if (nextStatus && canVerify) {
      body.manual_status = nextStatus;
    }

    try {
      const res = await apiRequest<{ item: ComplianceItem }>(`/api/admin/compliance/${item.id}`, {
        method: 'PATCH',
        accessToken,
        body,
      });
      setItems((prev) =>
        sortComplianceItems(prev.map((row) => (row.id === item.id ? res.item : row)))
      );
      setMessage(`Saved update for ${item.requirement_id}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save compliance update.');
    } finally {
      setSavingId(null);
    }
  }

  const visibleItems = sortComplianceItems(
    items.filter((item) => (pharmacyType === 'hospital' ? true : !item.is_hospital_only))
  );

  return (
    <section>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-semibold text-[#17211C]">Compliance checklist</h2>
          <p className="mt-1 text-sm text-[#43524A]">
            {canVerify
              ? 'Automatic checks confirm data presence only. Owners and Super Admins confirm final verification.'
              : 'You can update internal notes on checklist items. Verification is restricted to Owners and Super Admins.'}
          </p>
        </div>
        <button
          type="button"
          onClick={handleRecompute}
          disabled={recomputing}
          className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 self-start rounded-lg border border-[#CBC8BC] bg-white px-3.5 py-2 text-xs font-medium text-[#17211C] transition-colors hover:bg-[#F3F1EA] disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${recomputing ? 'animate-spin' : ''}`} aria-hidden="true" />
          {recomputing ? 'Refreshing…' : 'Refresh auto checks'}
        </button>
      </div>

      {error && (
        <div role="alert" className="mt-4 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          {error}
        </div>
      )}
      {message && (
        <div className="mt-4 rounded-lg border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 text-sm text-[#14532D]">
          {message}
        </div>
      )}

      {loading ? (
        <div className="mt-6 space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
          ))}
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="mt-6 rounded-xl border border-[#E2E0D6] bg-white p-8 text-center text-sm text-[#606F66]">
          No compliance checklist rows found for this pharmacy.
        </div>
      ) : (
        <div className="mt-6 divide-y divide-[#E2E0D6] rounded-xl border border-[#E2E0D6] bg-white">
          {visibleItems.map((item) => {
            const label = REQUIREMENT_LABELS[item.requirement_id] ?? item.requirement_id;
            const statusText =
              item.manual_status === 'verified'
                ? 'Verified'
                : item.manual_status === 'needs_review'
                  ? 'Needs review'
                  : 'Not verified';
            const statusColor =
              item.manual_status === 'verified'
                ? 'text-[#14532D]'
                : item.manual_status === 'needs_review'
                  ? 'text-[#92400E]'
                  : 'text-[#43524A]';

            return (
              <div key={item.id} className="p-4 sm:p-5">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#606F66]">
                      <span className="font-mono font-semibold text-[#143A2E]">{item.requirement_id}</span>
                      <span aria-hidden="true">·</span>
                      <span className={`font-medium ${statusColor}`}>{statusText}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {item.is_manual_only
                          ? 'Manual check'
                          : item.auto_data_present
                            ? 'Data present'
                            : 'Data missing'}
                      </span>
                    </div>
                    <h3 className="mt-1 text-sm font-semibold text-[#17211C]">{label}</h3>
                    <p className="mt-1 text-xs text-[#43524A]">
                      {item.auto_check_message || 'Auto check has not run yet.'}
                    </p>
                    {item.verified_at && (
                      <p className="mt-1 font-mono text-[11px] text-[#606F66]">
                        Verified {formatDateTimeIst(item.verified_at)} IST
                      </p>
                    )}
                  </div>

                  {canVerify && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={savingId === item.id || item.manual_status === 'verified'}
                        onClick={() => handleSaveItem(item, 'verified')}
                        className="whitespace-nowrap rounded-lg bg-[#143A2E] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0E2B22] disabled:opacity-40"
                      >
                        Mark verified
                      </button>
                      <button
                        type="button"
                        disabled={savingId === item.id || item.manual_status === 'needs_review'}
                        onClick={() => handleSaveItem(item, 'needs_review')}
                        className="whitespace-nowrap rounded-lg border border-[#CBC8BC] bg-white px-3 py-1.5 text-xs font-medium text-[#43524A] transition-colors hover:bg-[#F3F1EA] disabled:opacity-40"
                      >
                        Needs review
                      </button>
                    </div>
                  )}
                </div>

                {canEditNotes && (
                  <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input
                      type="text"
                      aria-label={`Internal notes for ${item.requirement_id}`}
                      value={notesDraft[item.id] ?? ''}
                      onChange={(e) =>
                        setNotesDraft((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      placeholder="Private internal note (never public)"
                      className="flex-1 rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-xs text-[#17211C] placeholder:text-[#7A8880] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                    />
                    <button
                      type="button"
                      disabled={savingId === item.id}
                      onClick={() => handleSaveItem(item)}
                      className="whitespace-nowrap shrink-0 rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-xs font-medium text-[#17211C] transition-colors hover:bg-[#F3F1EA] disabled:opacity-50"
                    >
                      {savingId === item.id ? 'Saving…' : 'Save note'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
