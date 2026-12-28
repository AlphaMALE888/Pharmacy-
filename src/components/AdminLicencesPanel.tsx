import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Eye, EyeOff, Pencil, Plus, Trash2, X } from 'lucide-react';
import { getLicenceRemovalWarnings } from '../../shared/pharmacyDetailsHelpers';
import { ApiError, apiRequest, formatShortDate } from '../lib/api';
import type { AdminDrugLicence } from '../types/portal';
import { ConfirmDialog } from './ConfirmDialog';

interface AdminLicencesPanelProps {
  pharmacyId: string;
  canWrite: boolean;
  onDataChanged: () => void;
}

interface LicenceFormState {
  licence_number: string;
  licence_type: string;
  issuing_authority: string;
  issued_date: string;
  expiry_date: string;
  is_published: boolean;
}

const EMPTY_FORM: LicenceFormState = {
  licence_number: '',
  licence_type: '',
  issuing_authority: '',
  issued_date: '',
  expiry_date: '',
  is_published: false,
};

export function AdminLicencesPanel({
  pharmacyId,
  canWrite,
  onDataChanged,
}: AdminLicencesPanelProps) {
  const [licences, setLicences] = useState<AdminDrugLicence[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AdminDrugLicence | null>(null);
  const [form, setForm] = useState<LicenceFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [confirmState, setConfirmState] = useState<{
    action: 'hide' | 'delete';
    licence: AdminDrugLicence;
    warnings: string[];
  } | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const loadLicences = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ licences: AdminDrugLicence[] }>(
        `/api/admin/pharmacies/${pharmacyId}/licences`
      );
      setLicences(res.licences ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load drug licences.');
    } finally {
      setLoading(false);
    }
  }, [pharmacyId]);

  useEffect(() => {
    loadLicences();
  }, [loadLicences]);

  const publishedCount = licences.filter((l) => l.is_published).length;

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(lic: AdminDrugLicence) {
    setEditing(lic);
    setForm({
      licence_number: lic.licence_number,
      licence_type: lic.licence_type,
      issuing_authority: lic.issuing_authority ?? '',
      issued_date: lic.issued_date ?? '',
      expiry_date: lic.expiry_date ?? '',
      is_published: lic.is_published,
    });
    setFormError(null);
    setFormOpen(true);
  }

  async function saveLicence(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (!form.licence_number.trim()) {
      setFormError('Licence number is required.');
      return;
    }
    if (!form.licence_type.trim()) {
      setFormError('Licence type is required.');
      return;
    }
    if (form.issued_date && form.expiry_date && form.expiry_date < form.issued_date) {
      setFormError('Expiry date cannot be earlier than issued date.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        licence_number: form.licence_number.trim(),
        licence_type: form.licence_type.trim(),
        issuing_authority: form.issuing_authority.trim() || null,
        issued_date: form.issued_date || null,
        expiry_date: form.expiry_date || null,
        is_published: form.is_published,
      };

      if (editing) {
        await apiRequest(`/api/admin/licences/${editing.id}`, {
          method: 'PATCH',
          body: payload,
        });
        setSuccess(`Updated licence "${payload.licence_number}".`);
      } else {
        await apiRequest(`/api/admin/pharmacies/${pharmacyId}/licences`, {
          method: 'POST',
          body: payload,
        });
        setSuccess(`Added licence "${payload.licence_number}".`);
      }

      setFormOpen(false);
      await loadLicences();
      onDataChanged();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not save drug licence.');
    } finally {
      setSaving(false);
    }
  }

  async function executePublishToggle(lic: AdminDrugLicence, nextPublished: boolean) {
    setBusyAction(true);
    setError(null);
    setSuccess(null);
    try {
      await apiRequest(`/api/admin/licences/${lic.id}`, {
        method: 'PATCH',
        body: { is_published: nextPublished },
      });
      setConfirmState(null);
      setSuccess(
        nextPublished
          ? `Licence "${lic.licence_number}" is now visible on the public website.`
          : `Licence "${lic.licence_number}" is now hidden from the public website.`
      );
      await loadLicences();
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update licence visibility.');
    } finally {
      setBusyAction(false);
    }
  }

  async function executeDelete(lic: AdminDrugLicence) {
    setBusyAction(true);
    setError(null);
    setSuccess(null);
    try {
      await apiRequest(`/api/admin/licences/${lic.id}`, { method: 'DELETE' });
      setConfirmState(null);
      setSuccess(`Removed licence "${lic.licence_number}".`);
      await loadLicences();
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove drug licence.');
    } finally {
      setBusyAction(false);
    }
  }

  function requestTogglePublish(lic: AdminDrugLicence) {
    if (lic.is_published) {
      const warnings = getLicenceRemovalWarnings('hide', lic, publishedCount);
      setConfirmState({ action: 'hide', licence: lic, warnings });
    } else {
      executePublishToggle(lic, true);
    }
  }

  function requestDelete(lic: AdminDrugLicence) {
    const warnings = getLicenceRemovalWarnings('delete', lic, publishedCount);
    if (warnings.length === 0) {
      warnings.push(`Remove licence "${lic.licence_number}" permanently? This cannot be undone.`);
    }
    setConfirmState({ action: 'delete', licence: lic, warnings });
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-4 border-b border-[#E2E0D6] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-medium text-[#0E6F56]">Regulatory records</p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-[#143A2E] sm:text-3xl">
            Drug licences
          </h1>
          <p className="mt-1.5 text-sm text-[#43524A]">
            Only published licences appear on the public website and summary page.
          </p>
        </div>

        {canWrite && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0E2B22]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add licence
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          {error}
        </div>
      )}

      {success && (
        <div role="status" className="rounded-xl border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 text-sm text-[#14532D]">
          {success}
        </div>
      )}

      {loading ? (
        <div className="h-40 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
      ) : licences.length === 0 ? (
        <div className="rounded-xl border border-[#E2E0D6] bg-white p-8 text-center">
          <p className="text-sm text-[#43524A]">No drug licences added yet.</p>
          {canWrite && (
            <button
              type="button"
              onClick={openCreate}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add first licence
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Mobile card layout */}
          <div className="space-y-3 md:hidden">
            {licences.map((lic) => (
              <article key={lic.id} className="rounded-xl border border-[#E2E0D6] bg-white p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-sm font-semibold tabular-nums text-[#143A2E] break-all">
                      {lic.licence_number}
                    </p>
                    <p className="mt-0.5 text-xs font-medium text-[#0E6F56]">{lic.licence_type}</p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      lic.is_published
                        ? 'bg-[#ECFDF3] text-[#14532D]'
                        : 'bg-[#F3F1EA] text-[#606F66]'
                    }`}
                  >
                    {lic.is_published ? 'Published' : 'Hidden'}
                  </span>
                </div>
                <dl className="mt-3 space-y-1 text-xs text-[#43524A]">
                  {lic.issuing_authority && (
                    <div>
                      <span className="text-[#606F66]">Authority: </span>
                      {lic.issuing_authority}
                    </div>
                  )}
                  <div className="font-mono tabular-nums">
                    <span className="font-sans text-[#606F66]">Issued: </span>
                    {lic.issued_date ? formatShortDate(lic.issued_date) : '—'}
                    {' · '}
                    <span className="font-sans text-[#606F66]">Expires: </span>
                    {lic.expiry_date ? formatShortDate(lic.expiry_date) : '—'}
                  </div>
                </dl>
                {canWrite && (
                  <div className="mt-4 grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => openEdit(lic)}
                      className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg border border-[#CBC8BC] bg-white px-2 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => requestTogglePublish(lic)}
                      className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg border border-[#CBC8BC] bg-white px-2 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                    >
                      {lic.is_published ? (
                        <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {lic.is_published ? 'Hide' : 'Publish'}
                    </button>
                    <button
                      type="button"
                      onClick={() => requestDelete(lic)}
                      className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg border border-[#E5C5C0] bg-white px-2 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Remove
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>

          {/* Desktop table */}
          <div className="hidden overflow-x-auto rounded-xl border border-[#E2E0D6] bg-white md:block">
            <table className="w-full min-w-[680px] border-collapse text-left text-sm">
              <thead className="border-b border-[#E2E0D6] bg-[#F3F1EA] text-xs font-medium text-[#43524A]">
                <tr>
                  <th className="px-4 py-3">Licence number</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Issued / Expiry</th>
                  <th className="px-4 py-3">Visibility</th>
                  {canWrite && <th className="px-4 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E0D6]">
                {licences.map((lic) => (
                  <tr key={lic.id}>
                    <td className="px-4 py-3 font-mono text-xs font-semibold tabular-nums text-[#143A2E] whitespace-nowrap">
                      {lic.licence_number}
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-xs font-medium text-[#17211C]">{lic.licence_type}</p>
                      {lic.issuing_authority && (
                        <p className="text-[11px] text-[#606F66]">{lic.issuing_authority}</p>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#43524A] whitespace-nowrap">
                      {lic.issued_date ? formatShortDate(lic.issued_date) : '—'} →{' '}
                      {lic.expiry_date ? formatShortDate(lic.expiry_date) : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          lic.is_published
                            ? 'bg-[#ECFDF3] text-[#14532D]'
                            : 'bg-[#F3F1EA] text-[#606F66]'
                        }`}
                      >
                        {lic.is_published ? 'Published' : 'Hidden'}
                      </span>
                    </td>
                    {canWrite && (
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEdit(lic)}
                            className="rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => requestTogglePublish(lic)}
                            className="rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                          >
                            {lic.is_published ? 'Hide' : 'Publish'}
                          </button>
                          <button
                            type="button"
                            onClick={() => requestDelete(lic)}
                            className="rounded-md border border-[#E5C5C0] bg-white px-2.5 py-1.5 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                          >
                            Remove
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Add / Edit Licence Dialog */}
      {formOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="licence-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#17211C]/45 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#E2E0D6] bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-center justify-between">
              <h2 id="licence-dialog-title" className="font-display text-lg font-semibold text-[#17211C]">
                {editing ? 'Edit drug licence' : 'Add drug licence'}
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setFormOpen(false)}
                className="rounded-md p-1 text-[#606F66] hover:bg-[#F3F1EA]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {formError && (
              <div role="alert" className="mt-4 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                {formError}
              </div>
            )}

            <form onSubmit={saveLicence} className="mt-4 space-y-4">
              <div>
                <label htmlFor="lic-number" className="block text-xs font-medium text-[#17211C]">
                  Licence number *
                </label>
                <input
                  id="lic-number"
                  type="text"
                  required
                  value={form.licence_number}
                  onChange={(e) => setForm({ ...form, licence_number: e.target.value })}
                  placeholder="UP-LKO-20B-000000"
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 font-mono text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="lic-type" className="block text-xs font-medium text-[#17211C]">
                  Licence type *
                </label>
                <input
                  id="lic-type"
                  type="text"
                  required
                  value={form.licence_type}
                  onChange={(e) => setForm({ ...form, licence_type: e.target.value })}
                  placeholder="Retail (Form 20 & 21)"
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="lic-authority" className="block text-xs font-medium text-[#17211C]">
                  Issuing authority
                </label>
                <input
                  id="lic-authority"
                  type="text"
                  value={form.issuing_authority}
                  onChange={(e) => setForm({ ...form, issuing_authority: e.target.value })}
                  placeholder="State Drug Licensing Authority"
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="lic-issued" className="block text-xs font-medium text-[#17211C]">
                    Issued date
                  </label>
                  <input
                    id="lic-issued"
                    type="date"
                    value={form.issued_date}
                    onChange={(e) => setForm({ ...form, issued_date: e.target.value })}
                    className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="lic-expiry" className="block text-xs font-medium text-[#17211C]">
                    Expiry / valid until
                  </label>
                  <input
                    id="lic-expiry"
                    type="date"
                    value={form.expiry_date}
                    onChange={(e) => setForm({ ...form, expiry_date: e.target.value })}
                    className="mt-1 min-h-[42px] w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 pt-1 text-xs text-[#17211C]">
                <input
                  type="checkbox"
                  checked={form.is_published}
                  onChange={(e) => setForm({ ...form, is_published: e.target.checked })}
                  className="mt-0.5 h-4 w-4 rounded border-[#CBC8BC] accent-[#143A2E]"
                />
                <span>Show this licence on the public website</span>
              </label>

              <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="min-h-[40px] rounded-lg border border-[#CBC8BC] bg-white px-4 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[40px] rounded-lg bg-[#143A2E] px-5 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:opacity-60"
                >
                  {saving ? 'Saving…' : editing ? 'Save changes' : 'Add licence'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={
          confirmState?.action === 'delete'
            ? 'Remove drug licence?'
            : 'Hide drug licence from public site?'
        }
        description={(confirmState?.warnings ?? []).join(' ')}
        confirmLabel={confirmState?.action === 'delete' ? 'Remove licence' : 'Hide licence'}
        tone="danger"
        busy={busyAction}
        onConfirm={() => {
          if (!confirmState) return;
          if (confirmState.action === 'delete') {
            executeDelete(confirmState.licence);
          } else {
            executePublishToggle(confirmState.licence, false);
          }
        }}
        onCancel={() => setConfirmState(null)}
      />
    </section>
  );
}
