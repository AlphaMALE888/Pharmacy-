import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Download, ExternalLink, Search } from 'lucide-react';
import {
  ApiError,
  apiRequest,
  formatAvailabilityLabel,
  formatShortDate,
} from '../lib/api';
import { useNavigate } from '../lib/router';
import { formatMedicineHeading } from '../lib/pharmacyDisplay';
import type { PublicPharmacyDetail } from '../types/portal';

function toSafeHttpHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

interface PublicPharmacyViewProps {
  slug: string;
}

export function PublicPharmacyView({ slug }: PublicPharmacyViewProps) {
  const navigate = useNavigate();
  const [data, setData] = useState<PublicPharmacyDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [medicineQuery, setMedicineQuery] = useState('');
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<PublicPharmacyDetail>(`/api/public/pharmacies/${encodeURIComponent(slug)}`)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof ApiError ? err.message : 'Unable to load pharmacy disclosure.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug]);

  const filteredMedicines = useMemo(() => {
    const meds = data?.medicines ?? [];
    const q = medicineQuery.trim().toLowerCase();
    if (!q) return meds;
    return meds.filter(
      (m) =>
        m.medicine_name.toLowerCase().includes(q) ||
        (m.brand_name ?? '').toLowerCase().includes(q) ||
        (m.generic_name ?? '').toLowerCase().includes(q)
    );
  }, [data?.medicines, medicineQuery]);

  async function handlePriceListDownload(priceListId: string) {
    setDownloadingId(priceListId);
    setDownloadMessage(null);
    try {
      const res = await apiRequest<{ signedUrl: string; expiresIn: number; title: string }>(
        `/api/public/price-lists/${encodeURIComponent(priceListId)}/download`
      );
      const safeHref = toSafeHttpHref(res.signedUrl);
      if (safeHref) {
        const link = document.createElement('a');
        link.href = safeHref;
        link.rel = 'noopener noreferrer';
        link.target = '_blank';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setDownloadMessage(`Prepared a verified download link for "${res.title}" (valid ${res.expiresIn}s).`);
      } else {
        setDownloadMessage('Received an invalid document link.');
      }
    } catch (err) {
      setDownloadMessage(
        err instanceof ApiError ? err.message : 'Unable to generate a verified download link.'
      );
    } finally {
      setDownloadingId(null);
    }
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-[1200px] px-4 py-12 sm:px-6">
        <div className="h-4 w-32 animate-pulse rounded bg-[#E2E8F0]" />
        <div className="mt-6 h-10 w-96 max-w-full animate-pulse rounded bg-[#E2E8F0]" />
        <div className="mt-4 h-5 w-72 animate-pulse rounded bg-[#F1F5F9]" />
      </main>
    );
  }

  if (error || !data) {
    return (
      <main className="mx-auto max-w-[720px] px-4 py-16 sm:px-6">
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex items-center gap-2 text-sm font-medium text-[#475569] hover:text-[#0F172A]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to home
        </button>
        <div className="mt-8 rounded-xl border border-[#E2E8F0] bg-white p-8">
          <h1 className="font-display text-2xl font-semibold text-[#0F172A]">
            Disclosure page unavailable
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-[#475569]">
            {error ?? 'This pharmacy profile has not been published yet.'}
          </p>
        </div>
      </main>
    );
  }

  const { profile, licences, pharmacists, medicines, priceLists, hospitalPricing } = data;
  const safeMapUrl = toSafeHttpHref(profile.map_url);
  const fullAddress = [
    profile.address_line1,
    profile.address_line2,
    profile.locality,
    profile.city,
    profile.district,
    profile.state,
    profile.postal_code,
  ]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(', ');

  return (
    <main className="mx-auto max-w-[1200px] px-4 py-10 sm:px-6">
      <button
        type="button"
        onClick={() => navigate('/')}
        className="inline-flex items-center gap-2 text-sm font-medium text-[#475569] hover:text-[#0F172A]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to home
      </button>

      <section className="mt-6 border-b border-[#E2E8F0] pb-10">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B]">
          <span>
            {profile.pharmacy_type === 'hospital' ? 'Hospital pharmacy' : 'Retail pharmacy'}
          </span>
          <span aria-hidden="true">·</span>
          <span>Published {formatShortDate(profile.published_at)}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">
            Last stock update: {formatShortDate(profile.last_stock_published_at)}
          </span>
        </div>

        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-[#0F172A] sm:text-4xl">
          {profile.name}
        </h1>

        {profile.introduction && (
          <p className="mt-4 max-w-3xl text-base leading-relaxed text-[#475569]">
            {profile.introduction}
          </p>
        )}

        <dl className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs text-[#64748B]">Licence holder</dt>
            <dd className="mt-1 text-sm font-medium text-[#0F172A]">
              {profile.licence_holder_name || 'Not disclosed'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[#64748B]">Premises address</dt>
            <dd className="mt-1 text-sm text-[#0F172A]">{fullAddress || 'Not disclosed'}</dd>
            {safeMapUrl && (
              <a
                href={safeMapUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-[#0F766E] hover:underline"
              >
                Open map
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
          </div>
          <div>
            <dt className="text-xs text-[#64748B]">Public contact</dt>
            <dd className="mt-1 text-sm text-[#0F172A] font-mono tabular-nums">
              {profile.phone || 'Not listed'}
            </dd>
            {profile.email && (
              <dd className="mt-0.5 text-sm text-[#475569]">{profile.email}</dd>
            )}
          </div>
          <div>
            <dt className="text-xs text-[#64748B]">Operating hours</dt>
            <dd className="mt-1 text-sm text-[#0F172A]">
              {typeof profile.operating_hours === 'string' && profile.operating_hours.trim()
                ? profile.operating_hours
                : 'Check at premises'}
            </dd>
          </div>
        </dl>
      </section>

      <section className="mt-12">
        <h2 className="font-display text-xl font-semibold text-[#0F172A]">
          Published drug licences
        </h2>
        {licences.length === 0 ? (
          <p className="mt-3 text-sm text-[#64748B]">No drug licences are currently published.</p>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-xl border border-[#E2E8F0] bg-white">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#475569]">
                <tr>
                  <th className="px-4 py-3">Licence number</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Issuing authority</th>
                  <th className="px-4 py-3">Issued</th>
                  <th className="px-4 py-3">Valid until</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {licences.map((lic) => (
                  <tr key={lic.id} className="hover:bg-[#F8FAFC]">
                    <td className="px-4 py-3 font-mono tabular-nums text-[#0F172A]">
                      {lic.licence_number}
                    </td>
                    <td className="px-4 py-3 text-[#475569]">{lic.licence_type}</td>
                    <td className="px-4 py-3 text-[#475569]">{lic.issuing_authority || '—'}</td>
                    <td className="px-4 py-3 font-mono tabular-nums text-[#475569]">
                      {formatShortDate(lic.issued_date)}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-[#475569]">
                      {formatShortDate(lic.expiry_date)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="mt-12">
        <h2 className="font-display text-xl font-semibold text-[#0F172A]">
          Appointed registered pharmacists
        </h2>
        {pharmacists.length === 0 ? (
          <p className="mt-3 text-sm text-[#64748B]">No pharmacist profiles are published yet.</p>
        ) : (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {pharmacists.map((ph) => (
              <article key={ph.id} className="flex gap-4 rounded-xl border border-[#E2E8F0] bg-white p-5">
                {ph.photo_path ? (
                  <img
                    src={`/api/media/pharmacist-photos/${ph.photo_path
                      .split('/')
                      .map((seg) => encodeURIComponent(seg))
                      .join('/')}`}
                    alt={`Portrait of ${ph.full_name}`}
                    referrerPolicy="no-referrer"
                    className="h-16 w-16 shrink-0 rounded-lg object-cover border border-[#E2E8F0]"
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-[#F1F5F9] font-display text-lg font-semibold text-[#475569]"
                  >
                    {ph.full_name.slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <h3 className="font-display text-base font-semibold text-[#0F172A]">
                    {ph.full_name}
                  </h3>
                  <p className="mt-0.5 text-xs text-[#64748B]">
                    {[ph.designation, ph.qualifications].filter(Boolean).join(' · ') || 'Registered pharmacist'}
                  </p>
                  <p className="mt-2 font-mono text-xs tabular-nums text-[#0F172A]">
                    Reg: {ph.registration_number || 'Pending'}
                    {ph.registration_council ? ` · ${ph.registration_council}` : ''}
                  </p>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="mt-12">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="font-display text-xl font-semibold text-[#0F172A]">
            Latest published medicine availability
          </h2>
          {medicines.length > 0 && (
            <div className="relative w-full sm:w-72">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={medicineQuery}
                onChange={(e) => setMedicineQuery(e.target.value)}
                aria-label="Filter medicines"
                placeholder="Search medicine or generic"
                className="w-full rounded-lg border border-[#CBD5E1] bg-white py-2 pl-9 pr-3 text-sm text-[#0F172A] placeholder:text-[#64748B] focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
              />
            </div>
          )}
        </div>

        {medicines.length === 0 ? (
          <p className="mt-3 text-sm text-[#64748B]">
            No weekly stock snapshot has been published yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-xl border border-[#E2E8F0] bg-white">
            <table className="w-full min-w-[680px] border-collapse text-left text-sm">
              <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#475569]">
                <tr>
                  <th className="px-4 py-3">Medicine</th>
                  <th className="px-4 py-3">Generic / Manufacturer</th>
                  <th className="px-4 py-3">Form</th>
                  <th className="px-4 py-3">Availability</th>
                  {profile.show_public_quantities && <th className="px-4 py-3 text-right">Qty</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {filteredMedicines.map((med) => (
                  <tr key={med.id} className="hover:bg-[#F8FAFC]">
                    <td className="px-4 py-3 font-medium text-[#0F172A]">
                      {formatMedicineHeading(med.medicine_name, med.strength)}
                    </td>
                    <td className="px-4 py-3 text-[#475569]">
                      {[med.generic_name, med.manufacturer_name].filter(Boolean).join(' · ') || '—'}
                    </td>
                    <td className="px-4 py-3 text-[#475569]">{med.dosage_form || '—'}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`text-xs font-medium ${
                          med.availability_status === 'available'
                            ? 'text-[#166534]'
                            : med.availability_status === 'limited_stock'
                              ? 'text-[#92400E]'
                              : med.availability_status === 'availability_not_confirmed'
                                ? 'text-[#43524A]'
                                : 'text-[#991B1B]'
                        }`}
                      >
                        {formatAvailabilityLabel(med.availability_status)}
                      </span>
                    </td>
                    {profile.show_public_quantities && (
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-[#475569]">
                        {med.public_quantity ?? '—'}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="mt-12">
        <h2 className="font-display text-xl font-semibold text-[#0F172A]">
          Published price lists
        </h2>
        <p className="mt-1 text-xs text-[#475569]">
          Price reference only. Availability not confirmed.
        </p>
        {downloadMessage && (
          <p className="mt-3 text-sm text-[#475569]">{downloadMessage}</p>
        )}
        {priceLists.length === 0 ? (
          <p className="mt-3 text-sm text-[#64748B]">No price-list documents are published yet.</p>
        ) : (
          <div className="mt-4 divide-y divide-[#E2E8F0] rounded-xl border border-[#E2E8F0] bg-white">
            {priceLists.map((pl) => (
              <div
                key={pl.id}
                className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">{pl.title}</h3>
                  <p className="mt-1 text-xs text-[#64748B]">
                    {[
                      pl.source_name,
                      `Effective ${formatShortDate(pl.effective_date)}`,
                      pl.premises_display_confirmed
                        ? `Premises display confirmed ${formatShortDate(pl.premises_confirmed_at)}`
                        : 'Premises confirmation pending',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                {pl.has_document && (
                  <button
                    type="button"
                    disabled={downloadingId === pl.id}
                    onClick={() => handlePriceListDownload(pl.id)}
                    className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F8FAFC] disabled:opacity-60"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {downloadingId === pl.id ? 'Preparing…' : 'Download'}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {profile.pharmacy_type === 'hospital' && profile.hospital_pricing_published && (
        <section className="mt-12">
          <h2 className="font-display text-xl font-semibold text-[#0F172A]">
            Hospital pricing disclosure (PTR / PTC)
          </h2>
          {hospitalPricing.length === 0 ? (
            <p className="mt-3 text-sm text-[#64748B]">No hospital pricing rows are published yet.</p>
          ) : (
            <div className="mt-4 overflow-x-auto rounded-xl border border-[#E2E8F0] bg-white">
              <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#475569]">
                  <tr>
                    <th className="px-4 py-3">Brand / Generic</th>
                    <th className="px-4 py-3">Manufacturer</th>
                    <th className="px-4 py-3">Pack</th>
                    <th className="px-4 py-3 text-right">PTR</th>
                    <th className="px-4 py-3 text-right">PTC</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {hospitalPricing.map((row) => (
                    <tr key={row.id} className="hover:bg-[#F8FAFC]">
                      <td className="px-4 py-3 text-[#0F172A]">
                        <span className="font-medium">{row.brand_name || '—'}</span>
                        {row.generic_name && (
                          <span className="block text-xs text-[#64748B]">{row.generic_name}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-[#475569]">{row.manufacturer_name || '—'}</td>
                      <td className="px-4 py-3 text-[#475569]">{row.pack_unit || '—'}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-[#0F172A]">
                        {row.ptr !== null ? row.ptr.toFixed(2) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-[#0F172A]">
                        {row.ptc !== null ? row.ptc.toFixed(2) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
