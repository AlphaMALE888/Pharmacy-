import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Download,
  Edit3,
  FileSearch,
  FileText,
  Globe,
  Plus,
  RefreshCw,
  Store,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  MAX_PRICE_LIST_BYTES,
  PRICE_LIST_ACCEPT_ATTR,
  formatFileSize,
  formatPriceListFileType,
  type PriceListStatus,
} from '../../shared/qrAndPriceListHelpers';
import { ApiError, apiRequest, apiUploadFile, formatDateTimeIst, formatShortDate } from '../lib/api';
import { toSafeHttpHref } from '../lib/pharmacyDisplay';
import { AdminPriceListImportModal } from './AdminPriceListImportModal';
import { ConfirmDialog } from './ConfirmDialog';

interface AdminPriceListRow {
  id: string;
  pharmacy_id: string;
  title: string;
  source_name: string | null;
  file_path: string | null;
  file_original_name: string | null;
  file_mime_type: string | null;
  file_size_bytes: number | null;
  effective_date: string | null;
  notes: string | null;
  status: PriceListStatus;
  published_at: string | null;
  published_by: string | null;
  published_by_name: string | null;
  premises_confirmed_at: string | null;
  premises_confirmed_by: string | null;
  premises_confirmed_by_name: string | null;
  premises_notes: string | null;
  has_document: boolean;
  import_summary?: {
    total: number;
    pending: number;
    confirmed: number;
    skipped: number;
  } | null;
  created_at: string;
  updated_at: string;
}

interface AdminPriceListsPanelProps {
  pharmacyId: string;
  canDraft: boolean;
  canPublish: boolean;
  canDelete: boolean;
  onDataChanged: () => void;
}

type StatusFilter = 'all' | 'published' | 'draft' | 'archived';

const STATUS_BADGE: Record<PriceListStatus, { label: string; className: string }> = {
  published: {
    label: 'Published',
    className: 'bg-[#EEF4F1] text-[#14532D] border-[#BBD9CB]',
  },
  draft: {
    label: 'Draft',
    className: 'bg-[#F3F1EA] text-[#43524A] border-[#DCD9CE]',
  },
  archived: {
    label: 'Archived',
    className: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
  },
};

export function AdminPriceListsPanel({
  pharmacyId,
  canDraft,
  canPublish,
  canDelete,
  onDataChanged,
}: AdminPriceListsPanelProps) {
  const [rows, setRows] = useState<AdminPriceListRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create / Edit modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<AdminPriceListRow | null>(null);
  const [title, setTitle] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [effectiveDate, setEffectiveDate] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Separate "displayed at the pharmacy counter" modal
  const [premisesRow, setPremisesRow] = useState<AdminPriceListRow | null>(null);
  const [premisesNote, setPremisesNote] = useState('');
  const [premisesError, setPremisesError] = useState<string | null>(null);
  const [savingPremises, setSavingPremises] = useState(false);

  // Destructive & publish confirmations
  const [publishTarget, setPublishTarget] = useState<AdminPriceListRow | null>(null);
  const [publishConfirmed, setPublishConfirmed] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<AdminPriceListRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminPriceListRow | null>(null);
  const [reviewTarget, setReviewTarget] = useState<AdminPriceListRow | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ priceLists: AdminPriceListRow[] }>(
        `/api/admin/pharmacies/${pharmacyId}/price-lists`
      );
      setRows(res.priceLists ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load price lists.');
    } finally {
      setLoading(false);
    }
  }, [pharmacyId]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  const filteredRows = useMemo(() => {
    if (filter === 'all') return rows;
    return rows.filter((r) => r.status === filter);
  }, [rows, filter]);

  function openCreateModal() {
    setEditingRow(null);
    setTitle('');
    setSourceName('');
    setEffectiveDate(new Date().toISOString().slice(0, 10));
    setNotes('');
    setSelectedFile(null);
    setEditorError(null);
    setEditorOpen(true);
  }

  function openEditModal(row: AdminPriceListRow) {
    setEditingRow(row);
    setTitle(row.title);
    setSourceName(row.source_name ?? '');
    setEffectiveDate(row.effective_date ?? '');
    setNotes(row.notes ?? '');
    setSelectedFile(null);
    setEditorError(null);
    setEditorOpen(true);
  }

  function handleFileChange(file: File | null) {
    setEditorError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const lower = file.name.toLowerCase();
    const validExt =
      lower.endsWith('.pdf') ||
      lower.endsWith('.xlsx') ||
      lower.endsWith('.xls') ||
      lower.endsWith('.csv');
    if (!validExt) {
      setEditorError('Choose a PDF, XLSX, XLS, or CSV file.');
      setSelectedFile(null);
      return;
    }
    if (file.size === 0) {
      setEditorError('The selected file is empty.');
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_PRICE_LIST_BYTES) {
      setEditorError('File must be 10 MB or smaller.');
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  }

  async function handleSaveEditor(e: FormEvent) {
    e.preventDefault();
    setEditorError(null);
    setMessage(null);

    const trimmedTitle = title.trim();
    if (trimmedTitle.length < 2) {
      setEditorError('Enter a clear title (at least 2 characters).');
      return;
    }

    setSaving(true);
    try {
      let savedRow: AdminPriceListRow;
      if (editingRow) {
        const res = await apiRequest<{ priceList: AdminPriceListRow }>(
          `/api/admin/pharmacies/${pharmacyId}/price-lists/${editingRow.id}`,
          {
            method: 'PATCH',
            body: {
              title: trimmedTitle,
              source_name: sourceName.trim() || null,
              effective_date: effectiveDate || null,
              notes: notes.trim() || null,
            },
          }
        );
        savedRow = res.priceList;
      } else {
        const res = await apiRequest<{ priceList: AdminPriceListRow }>(
          `/api/admin/pharmacies/${pharmacyId}/price-lists`,
          {
            method: 'POST',
            body: {
              title: trimmedTitle,
              source_name: sourceName.trim() || null,
              effective_date: effectiveDate || null,
              notes: notes.trim() || null,
            },
          }
        );
        savedRow = res.priceList;
      }

      if (selectedFile) {
        const uploadRes = await apiUploadFile<{ priceList: AdminPriceListRow }>(
          `/api/admin/pharmacies/${pharmacyId}/price-lists/${savedRow.id}/file`,
          selectedFile
        );
        savedRow = uploadRes.priceList;
      }

      setEditorOpen(false);
      await loadList();
      onDataChanged();
      setMessage(
        editingRow
          ? selectedFile
            ? `Updated "${savedRow.title}" and replaced its private file.`
            : `Updated "${savedRow.title}".`
          : selectedFile
            ? `Saved "${savedRow.title}" as a private draft with its uploaded file. Publishing online and confirming counter display are separate steps.`
            : `Saved "${savedRow.title}" as a draft. Attach a PDF, XLSX, XLS, or CSV file before publishing online.`
      );
    } catch (err) {
      setEditorError(
        err instanceof ApiError ? err.message : 'Unable to save this price list.'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleDownload(row: AdminPriceListRow) {
    setBusyId(row.id);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ signedUrl: string; title: string }>(
        `/api/admin/pharmacies/${pharmacyId}/price-lists/${row.id}/download`
      );
      const safeHref = toSafeHttpHref(res.signedUrl);
      if (!safeHref) throw new Error('Invalid download URL');
      const link = document.createElement('a');
      link.href = safeHref;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setMessage(`Prepared temporary private download link for "${res.title}" (valid for 60 seconds).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not prepare download.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleStatusChange(
    row: AdminPriceListRow,
    nextStatus: PriceListStatus,
    options?: { confirmPublicDownload?: boolean }
  ) {
    setBusyId(row.id);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{
        catalogueSync?: {
          created: number;
          linked: number;
          skipped: number;
          alreadySynced: number;
          migrationMissing?: boolean;
        } | null;
      }>(`/api/admin/pharmacies/${pharmacyId}/price-lists/${row.id}/status`, {
        method: 'POST',
        body: {
          status: nextStatus,
          ...(nextStatus === 'published'
            ? { confirmPublicDownload: Boolean(options?.confirmPublicDownload) }
            : {}),
        },
      });
      setArchiveTarget(null);
      setPublishTarget(null);
      setPublishConfirmed(false);
      await loadList();
      onDataChanged();
      const s = res.catalogueSync;
      setMessage(
        nextStatus === 'published'
          ? s && !s.migrationMissing && s.created + s.linked + s.alreadySynced > 0
            ? `Published "${row.title}" online (${s.created} added as hidden private drafts, ${s.linked} linked to existing, ${s.skipped} skipped). Newly added medicines stay hidden until you explicitly choose to show them.`
            : `Published "${row.title}" online. Use "Review medicines" to extract and confirm entries. Extracted medicines are saved as hidden private drafts.`
          : nextStatus === 'archived'
            ? `Archived "${row.title}" and hid its price-list-only entries from the public website. Independently managed medicines remain untouched.`
            : `Moved "${row.title}" back to draft and hid its price-list-only entries from the public website. Independently managed medicines remain untouched.`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change publication status.');
    } finally {
      setBusyId(null);
    }
  }

  async function handlePremisesConfirm(displayed: boolean, rowOverride?: AdminPriceListRow) {
    const target = rowOverride ?? premisesRow;
    if (!target) return;
    setSavingPremises(true);
    setPremisesError(null);
    setError(null);
    setMessage(null);
    try {
      await apiRequest(
        `/api/admin/pharmacies/${pharmacyId}/price-lists/${target.id}/premises-display`,
        {
          method: 'POST',
          body: {
            displayed,
            notes: displayed ? premisesNote.trim() || undefined : undefined,
          },
        }
      );
      setPremisesRow(null);
      setPremisesNote('');
      await loadList();
      onDataChanged();
      setMessage(
        displayed
          ? `Recorded that "${target.title}" is displayed at the pharmacy counter.`
          : `Cleared counter display confirmation for "${target.title}". Online status was not changed.`
      );
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Could not update counter display confirmation.';
      if (rowOverride) {
        setError(msg);
      } else {
        setPremisesError(msg);
      }
    } finally {
      setSavingPremises(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/api/admin/pharmacies/${pharmacyId}/price-lists/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      const removedTitle = deleteTarget.title;
      setDeleteTarget(null);
      await loadList();
      onDataChanged();
      setMessage(`Deleted "${removedTitle}" and removed its stored file.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete price list.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#17211C] sm:text-3xl">
            Price lists
          </h1>
          <p className="mt-1 text-sm text-[#43524A]">
            Store PDF, XLSX, or CSV price lists privately. Publishing online and confirming display
            at the pharmacy counter are tracked separately.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadList}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
          {canDraft && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add price list
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]"
        >
          {error}
        </div>
      )}
      {message && (
        <div
          role="status"
          className="mt-4 rounded-xl border border-[#BBD9CB] bg-[#EEF4F1] px-4 py-3 text-sm text-[#143A2E]"
        >
          {message}
        </div>
      )}

      {/* Filter tabs */}
      <div className="mt-5 flex flex-wrap gap-1.5 border-b border-[#E2E0D6] pb-3">
        {(
          [
            { id: 'all', label: `All (${rows.length})` },
            { id: 'published', label: `Published (${rows.filter((r) => r.status === 'published').length})` },
            { id: 'draft', label: `Drafts (${rows.filter((r) => r.status === 'draft').length})` },
            { id: 'archived', label: `Archived (${rows.filter((r) => r.status === 'archived').length})` },
          ] as Array<{ id: StatusFilter; label: string }>
        ).map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={
                active
                  ? 'rounded-lg bg-[#143A2E] px-3 py-1.5 text-xs font-medium text-white'
                  : 'rounded-lg border border-[#E2E0D6] bg-white px-3 py-1.5 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]'
              }
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="mt-5 space-y-3">
          {[0, 1].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-xl border border-[#E2E0D6] bg-white" />
          ))}
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="mt-5 rounded-xl border border-[#E2E0D6] bg-white p-8 text-center">
          <FileText className="mx-auto h-7 w-7 text-[#9CA6A0]" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium text-[#17211C]">
            {rows.length === 0 ? 'No price lists uploaded yet' : 'No price lists in this filter'}
          </p>
          <p className="mt-1 text-xs text-[#606F66]">
            {rows.length === 0
              ? 'Upload a PDF, XLSX, or CSV price list to keep it stored privately and publish when ready.'
              : 'Choose another filter above to see other price lists.'}
          </p>
        </div>
      ) : (
        <div className="mt-5 space-y-4">
          {filteredRows.map((row) => {
            const badge = STATUS_BADGE[row.status];
            const isDisplayed = Boolean(row.premises_confirmed_at);
            const busy = busyId === row.id;

            return (
              <article
                key={row.id}
                className="rounded-xl border border-[#E2E0D6] bg-white p-4 sm:p-5"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-[#17211C]">{row.title}</h2>
                      <span
                        className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#43524A]">
                      {[
                        row.source_name ? `Source: ${row.source_name}` : null,
                        row.effective_date
                          ? `Effective ${formatShortDate(row.effective_date)}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'No source or effective date recorded'}
                    </p>
                    <p className="mt-1 text-xs text-[#606F66]">
                      {row.has_document ? (
                        <>
                          File: <span className="font-medium text-[#17211C]">{row.file_original_name || 'Attached document'}</span>
                          {' · '}
                          {formatPriceListFileType(row.file_mime_type)}
                          {' · '}
                          {formatFileSize(row.file_size_bytes)}
                        </>
                      ) : (
                        <span className="text-[#92400E]">No file attached yet — upload PDF, XLSX, or CSV to publish</span>
                      )}
                    </p>
                    {row.notes && (
                      <p className="mt-1.5 text-xs text-[#43524A]">{row.notes}</p>
                    )}
                    {row.import_summary && (
                      <p className="mt-1.5 text-xs text-[#0E6F56]">
                        Catalogue import:{' '}
                        {row.import_summary.total === 0
                          ? 'No medicine entries extracted yet'
                          : `${row.import_summary.confirmed} confirmed / ${row.import_summary.total} extracted${
                              row.import_summary.pending > 0
                                ? ` · ${row.import_summary.pending} pending review`
                                : ''
                            }`}
                      </p>
                    )}
                  </div>

                  {/* Primary file & edit controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    {row.has_document &&
                      (row.file_mime_type === 'application/pdf' ||
                        row.file_mime_type === 'text/csv') && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setReviewTarget(row)}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#143A2E]/35 bg-[#EEF4F1] px-3 py-1.5 text-xs font-medium text-[#143A2E] hover:bg-[#DCE9E2] disabled:opacity-60"
                        >
                          <FileSearch className="h-3.5 w-3.5" aria-hidden="true" />
                          {row.import_summary && row.import_summary.total > 0
                            ? `Review medicines (${row.import_summary.confirmed}/${row.import_summary.total})`
                            : 'Extract & review medicines'}
                        </button>
                      )}
                    {row.has_document && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleDownload(row)}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#CBC8BC] bg-white px-3 py-1.5 text-xs font-medium text-[#143A2E] hover:bg-[#F3F1EA] disabled:opacity-60"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        Download
                      </button>
                    )}
                    {canDraft && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openEditModal(row)}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#CBC8BC] bg-white px-3 py-1.5 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA] disabled:opacity-60"
                      >
                        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        Edit
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setDeleteTarget(row)}
                        aria-label={`Delete ${row.title}`}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#FECACA] bg-white px-3 py-1.5 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2] disabled:opacity-60"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Delete
                      </button>
                    )}
                  </div>
                </div>

                {/* Two strictly separated status tracks */}
                <div className="mt-4 grid gap-3 border-t border-[#E2E0D6] pt-4 sm:grid-cols-2">
                  {/* Track 1: Online website publishing */}
                  <div className="rounded-lg border border-[#E2E0D6] bg-[#FAF9F6] p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#17211C]">
                      <Globe className="h-3.5 w-3.5 text-[#0E6F56]" aria-hidden="true" />
                      Online website status
                    </div>
                    <p className="mt-1 text-xs text-[#43524A]">
                      {row.status === 'published'
                        ? `Published ${formatDateTimeIst(row.published_at)}${
                            row.published_by_name ? ` by ${row.published_by_name}` : ''
                          }`
                        : row.status === 'archived'
                          ? 'Hidden from customers (archived).'
                          : 'Private draft — not visible on the website.'}
                    </p>
                    {canPublish && (
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {row.status !== 'published' && (
                          <button
                            type="button"
                            disabled={busy || !row.has_document}
                            onClick={() => {
                              setPublishTarget(row);
                              setPublishConfirmed(false);
                              setError(null);
                            }}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-md bg-[#143A2E] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:cursor-not-allowed disabled:bg-[#9CA6A0]"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Publish online
                          </button>
                        )}
                        {row.status === 'published' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleStatusChange(row, 'draft')}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
                          >
                            Move to draft
                          </button>
                        )}
                        {row.status !== 'archived' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setArchiveTarget(row)}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-[#FECACA] bg-white px-2.5 py-1 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                          >
                            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                            Archive
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Track 2: Physical pharmacy counter display (strictly separate!) */}
                  <div className="rounded-lg border border-[#E2E0D6] bg-[#FAF9F6] p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#17211C]">
                      <Store className="h-3.5 w-3.5 text-[#0E6F56]" aria-hidden="true" />
                      Displayed at the pharmacy counter
                    </div>
                    <p className="mt-1 text-xs text-[#43524A]">
                      {isDisplayed
                        ? `Confirmed ${formatDateTimeIst(row.premises_confirmed_at)}${
                            row.premises_confirmed_by_name
                              ? ` by ${row.premises_confirmed_by_name}`
                              : ''
                          }`
                        : 'Not yet confirmed on the physical counter.'}
                    </p>
                    {row.premises_notes && (
                      <p className="mt-1 text-[11px] text-[#606F66]">Note: {row.premises_notes}</p>
                    )}
                    {canPublish && (
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy || savingPremises}
                          onClick={() => {
                            setPremisesRow(row);
                            setPremisesNote(row.premises_notes ?? '');
                            setPremisesError(null);
                          }}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-[#143A2E]/30 bg-white px-2.5 py-1 text-xs font-medium text-[#143A2E] hover:bg-[#EEF4F1]"
                        >
                          <Store className="h-3.5 w-3.5" aria-hidden="true" />
                          {isDisplayed ? 'Update counter note' : 'Mark displayed at counter'}
                        </button>
                        {isDisplayed && (
                          <button
                            type="button"
                            disabled={busy || savingPremises}
                            onClick={() => handlePremisesConfirm(false, row)}
                            className="inline-flex min-h-[32px] items-center rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Create / Edit modal */}
      {editorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="price-list-editor-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#17211C]/45 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#E2E0D6] bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-center justify-between">
              <h2
                id="price-list-editor-title"
                className="font-display text-lg font-semibold text-[#17211C]"
              >
                {editingRow ? 'Edit price list' : 'Add price list draft'}
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setEditorOpen(false)}
                className="rounded-md p-1 text-[#606F66] hover:bg-[#F3F1EA]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {editorError && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]"
              >
                {editorError}
              </div>
            )}

            <form onSubmit={handleSaveEditor} className="mt-4 space-y-4">
              <div>
                <label
                  htmlFor="pl-title"
                  className="block text-xs font-medium text-[#17211C]"
                >
                  Title <span className="text-[#991B1B]">*</span>
                </label>
                <input
                  id="pl-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Retail MRP Price List — April 2026"
                  className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="pl-source"
                    className="block text-xs font-medium text-[#17211C]"
                  >
                    Source
                  </label>
                  <input
                    id="pl-source"
                    type="text"
                    value={sourceName}
                    onChange={(e) => setSourceName(e.target.value)}
                    placeholder="Manufacturer circular / NPPA"
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="pl-effective-date"
                    className="block text-xs font-medium text-[#17211C]"
                  >
                    Effective date
                  </label>
                  <input
                    id="pl-effective-date"
                    type="date"
                    value={effectiveDate}
                    onChange={(e) => setEffectiveDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 font-mono text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="pl-notes"
                  className="block text-xs font-medium text-[#17211C]"
                >
                  Internal notes
                </label>
                <textarea
                  id="pl-notes"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional note for staff"
                  className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="pl-file"
                  className="block text-xs font-medium text-[#17211C]"
                >
                  {editingRow?.has_document
                    ? 'Replace document file (optional)'
                    : 'Upload PDF, XLSX, XLS, or CSV (max 10 MB)'}
                </label>
                <label
                  htmlFor="pl-file"
                  className="mt-1 flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-[#9CA6A0] bg-[#FAF9F6] px-4 py-4 text-xs font-medium text-[#143A2E] hover:border-[#0E6F56] hover:bg-[#EEF4F1]"
                >
                  <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {selectedFile
                      ? `${selectedFile.name} (${formatFileSize(selectedFile.size)})`
                      : 'Choose PDF, XLSX, or CSV file'}
                  </span>
                </label>
                <input
                  id="pl-file"
                  type="file"
                  accept={PRICE_LIST_ACCEPT_ATTR}
                  onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
                  className="sr-only"
                />
                {editingRow?.has_document && !selectedFile && (
                  <p className="mt-1 text-[11px] text-[#606F66]">
                    Current file: {editingRow.file_original_name || 'Attached document'} (
                    {formatPriceListFileType(editingRow.file_mime_type)})
                  </p>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="rounded-lg border border-[#CBC8BC] bg-white px-4 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:opacity-60"
                >
                  {saving ? 'Saving…' : editingRow ? 'Save changes' : 'Save draft'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Premises counter display modal */}
      {premisesRow && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="premises-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#17211C]/45 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-[#E2E0D6] bg-white p-5 shadow-2xl sm:p-6">
            <h2
              id="premises-modal-title"
              className="font-display text-lg font-semibold text-[#17211C]"
            >
              Displayed at the pharmacy counter
            </h2>
            <p className="mt-1.5 text-xs text-[#43524A]">
              Confirm that a printed or visible copy of{' '}
              <span className="font-semibold text-[#17211C]">{premisesRow.title}</span> is kept at
              the pharmacy counter. This is recorded separately from publishing online.
            </p>
            {premisesError && (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]"
              >
                {premisesError}
              </div>
            )}
            <div className="mt-4">
              <label
                htmlFor="premises-note"
                className="block text-xs font-medium text-[#17211C]"
              >
                Location / note (optional)
              </label>
              <input
                id="premises-note"
                type="text"
                value={premisesNote}
                onChange={(e) => setPremisesNote(e.target.value)}
                placeholder="e.g. Binder on main dispensing counter"
                className="mt-1 w-full rounded-lg border border-[#CBC8BC] px-3 py-2 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
              />
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPremisesRow(null)}
                className="rounded-lg border border-[#CBC8BC] bg-white px-4 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingPremises}
                onClick={() => handlePremisesConfirm(true)}
                className="rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:opacity-60"
              >
                {savingPremises ? 'Saving…' : 'Confirm displayed'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Publish price list public-download warning & required confirmation */}
      {publishTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="publish-price-list-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#17211C]/45 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-[#E2E0D6] bg-white p-5 shadow-2xl sm:p-6">
            <h2
              id="publish-price-list-title"
              className="font-display text-lg font-semibold text-[#17211C]"
            >
              Publish price list online?
            </h2>
            <div className="mt-3 rounded-lg border border-[#F59E0B] bg-[#FFFBEB] px-3.5 py-3 text-xs leading-relaxed text-[#92400E]">
              <p className="font-semibold">
                Warning: the whole file becomes publicly downloadable.
              </p>
              <p className="mt-1">
                Anyone visiting this pharmacy&apos;s public page will be able to download{' '}
                <span className="font-semibold">
                  {publishTarget.file_original_name || publishTarget.title}
                </span>
                {publishTarget.file_mime_type
                  ? ` (${formatPriceListFileType(publishTarget.file_mime_type)}${
                      publishTarget.file_size_bytes
                        ? `, ${formatFileSize(publishTarget.file_size_bytes)}`
                        : ''
                    })`
                  : ''}
                .
              </p>
            </div>
            <p className="mt-3 text-xs text-[#43524A]">
              Any newly imported medicines from this price list are saved as{' '}
              <span className="font-semibold text-[#17211C]">hidden private drafts</span> and will
              not appear publicly until you explicitly choose to show them.
            </p>
            <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#E2E0D6] bg-[#FAF9F6] p-3 text-xs text-[#17211C]">
              <input
                id="confirm-public-price-list"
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
                disabled={busyId === publishTarget.id}
                onClick={() => {
                  setPublishTarget(null);
                  setPublishConfirmed(false);
                }}
                className="rounded-lg border border-[#CBC8BC] bg-white px-4 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!publishConfirmed || busyId === publishTarget.id}
                onClick={() =>
                  handleStatusChange(publishTarget, 'published', {
                    confirmPublicDownload: publishConfirmed,
                  })
                }
                className="rounded-lg bg-[#143A2E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0E2B22] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyId === publishTarget.id ? 'Publishing…' : 'Publish online'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(archiveTarget)}
        title="Archive this price list?"
        description={
          archiveTarget
            ? `"${archiveTarget.title}" will immediately be hidden from the public website. Your counter display confirmation record stays preserved separately.`
            : ''
        }
        confirmLabel="Archive price list"
        tone="danger"
        busy={Boolean(archiveTarget && busyId === archiveTarget.id)}
        onConfirm={() => {
          if (archiveTarget) handleStatusChange(archiveTarget, 'archived');
        }}
        onCancel={() => setArchiveTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete this price list permanently?"
        description={
          deleteTarget
            ? `"${deleteTarget.title}" and its stored document will be permanently removed. Consider archiving instead if you need history.`
            : ''
        }
        confirmLabel="Delete permanently"
        tone="danger"
        busy={Boolean(deleteTarget && busyId === deleteTarget.id)}
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      {reviewTarget && (
        <AdminPriceListImportModal
          open={Boolean(reviewTarget)}
          pharmacyId={pharmacyId}
          priceListId={reviewTarget.id}
          priceListTitle={reviewTarget.title}
          priceListStatus={reviewTarget.status}
          canDraft={canDraft}
          canPublish={canPublish}
          onClose={() => setReviewTarget(null)}
          onChanged={() => {
            loadList();
            onDataChanged();
          }}
        />
      )}
    </section>
  );
}
