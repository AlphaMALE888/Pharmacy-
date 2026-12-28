import { useEffect, useState } from 'react';
import { ApiError, apiRequest, formatDateTimeIst } from '../lib/api';
import type { ActivityLogRow } from '../types/portal';

interface AdminActivityPanelProps {
  pharmacyId: string;
  accessToken?: string;
  canViewPharmacyWide: boolean;
}

export function AdminActivityPanel({
  pharmacyId,
  accessToken,
  canViewPharmacyWide,
}: AdminActivityPanelProps) {
  const [logs, setLogs] = useState<ActivityLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<{ logs: ActivityLogRow[] }>(`/api/admin/activity/${pharmacyId}`, { accessToken })
      .then((res) => {
        if (active) setLogs(res.logs);
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : 'Unable to load activity log.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [pharmacyId, accessToken]);

  return (
    <section>
      <div>
        <h2 className="font-display text-2xl font-semibold text-[#17211C]">Activity log</h2>
        <p className="mt-1 text-sm text-[#43524A]">
          {canViewPharmacyWide
            ? 'Append-only audit trail showing recent updates across this pharmacy.'
            : 'Append-only audit trail showing actions recorded under your account.'}
        </p>
      </div>

      {error && (
        <div role="alert" className="mt-4 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="mt-6 h-40 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
      ) : logs.length === 0 ? (
        <div className="mt-6 rounded-xl border border-[#E2E0D6] bg-white p-8 text-center text-sm text-[#606F66]">
          No audit events recorded yet for this pharmacy.
        </div>
      ) : (
        <>
          {/* Mobile stacked list (360px friendly) */}
          <div className="mt-6 divide-y divide-[#E2E0D6] rounded-xl border border-[#E2E0D6] bg-white md:hidden">
            {logs.map((row) => (
              <div key={row.id} className="p-4">
                <p className="text-sm font-medium capitalize text-[#17211C]">
                  {row.action.replace(/_/g, ' ')}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#606F66]">
                  <span>{row.entity_type.replace(/_/g, ' ')}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{formatDateTimeIst(row.created_at)} IST</span>
                </div>
                {row.entity_id && (
                  <p className="mt-1 font-mono text-[11px] text-[#606F66]">
                    ID: {row.entity_id.slice(0, 8)}
                  </p>
                )}
              </div>
            ))}
          </div>

          {/* Desktop table */}
          <div className="mt-6 hidden overflow-x-auto rounded-xl border border-[#E2E0D6] bg-white md:block">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead className="border-b border-[#E2E0D6] bg-[#F3F1EA] text-xs font-medium text-[#43524A]">
                <tr>
                  <th className="px-4 py-3">Timestamp (IST)</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Entity</th>
                  <th className="px-4 py-3">Record ID</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E0D6]">
                {logs.map((row) => (
                  <tr key={row.id} className="hover:bg-[#FAF9F6]">
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#43524A] whitespace-nowrap">
                      {formatDateTimeIst(row.created_at)}
                    </td>
                    <td className="px-4 py-3 font-medium capitalize text-[#17211C]">
                      {row.action.replace(/_/g, ' ')}
                    </td>
                    <td className="px-4 py-3 text-[#43524A]">{row.entity_type.replace(/_/g, ' ')}</td>
                    <td className="px-4 py-3 font-mono text-xs text-[#606F66]">
                      {row.entity_id ? row.entity_id.slice(0, 8) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
