import { useEffect, useMemo, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { ApiError, apiRequest, formatAvailabilityLabel, formatShortDate } from '../lib/api';
import {
  NOT_PUBLISHED_TEXT,
  buildPharmacyNavLinks,
  buildQrTargetUrl,
  formatMrpLabel,
  formatOperatingHours,
  formatPharmacyAddress,
  getPharmacistPublicPhoto,
  getPharmacistPublicQualification,
  toSafeHttpHref,
} from '../lib/pharmacyDisplay';
import type { PublicPharmacyDetail } from '../types/portal';
import { PublicFooter } from './PublicFooter';
import { PublicHeader } from './PublicHeader';
import { QrCodeBlock } from './QrCodeBlock';

interface PharmacyDisclosureViewProps {
  data: PublicPharmacyDetail;
  isPrimary?: boolean;
}

/**
 * Plain, fast, printable summary page containing all public pharmacy information
 * plus weekly medicine stock. Contains no 3D graphics or heavy animations.
 */
export function PharmacyDisclosureView({
  data,
  isPrimary = false,
}: PharmacyDisclosureViewProps) {
  const { profile, licences, pharmacists, medicines, priceLists, hospitalPricing } = data;
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null);

  useEffect(() => {
    document.title = `${profile.name} — Summary`;
  }, [profile.name]);

  const encodedSlug = encodeURIComponent(profile.slug);
  const homeHref = isPrimary ? '/' : `/p/${encodedSlug}`;
  const navItems = useMemo(
    () => buildPharmacyNavLinks(profile.slug, { isPrimary }),
    [profile.slug, isPrimary]
  );

  const fullAddress = formatPharmacyAddress(profile);
  const hoursRows = formatOperatingHours(profile.operating_hours);
  const qrUrl = buildQrTargetUrl(profile);
  const showHospitalPricing =
    profile.pharmacy_type === 'hospital' && profile.hospital_pricing_published === true;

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
        setDownloadMessage(`Download link ready for "${res.title}".`);
      } else {
        setDownloadMessage('Unable to open this file right now.');
      }
    } catch (err) {
      setDownloadMessage(
        err instanceof ApiError ? err.message : 'Unable to prepare this download right now.'
      );
    } finally {
      setDownloadingId(null);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#FAF9F6] text-[#17211C] print:bg-[#FFFFFF]">
      <PublicHeader
        pharmacyName={profile.name}
        homeHref={homeHref}
        logoPath={profile.logo_path}
        phone={profile.phone}
        navItems={navItems}
        activeSection="disclosure"
      />

      <main className="mx-auto w-full max-w-[1000px] flex-1 px-4 py-8 sm:px-6 lg:py-10 print:max-w-none print:px-0 print:py-4">
        {/* Document header */}
        <section className="border-b border-[#143A2E]/25 pb-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#0E6F56]">
                {profile.pharmacy_type === 'hospital' ? 'Hospital pharmacy' : 'Retail pharmacy'}
              </p>
              <h1 className="mt-1 font-display text-3xl font-medium tracking-[-0.025em] text-[#143A2E] sm:text-4xl">
                {profile.name}
              </h1>
              {profile.introduction && (
                <p className="mt-2.5 max-w-2xl text-sm leading-relaxed text-[#43524A]">
                  {profile.introduction}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={() => window.print()}
              className="no-print inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 rounded-md border border-[#143A2E]/25 bg-[#FFFFFF] px-4 py-2 text-sm font-medium text-[#143A2E] transition-colors hover:border-[#143A2E] hover:bg-[#F3F1EA]"
            >
              <Printer className="h-4 w-4" aria-hidden="true" />
              Print page
            </button>
          </div>

          <dl className="mt-6 grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-[#606F66]">Licence holder</dt>
              <dd className="mt-0.5 font-medium text-[#17211C]">
                {profile.licence_holder_name || NOT_PUBLISHED_TEXT}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[#606F66]">Address</dt>
              <dd className="mt-0.5 text-[#17211C]">
                {fullAddress || NOT_PUBLISHED_TEXT}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[#606F66]">Contact</dt>
              <dd className="mt-0.5 font-mono text-sm text-[#17211C] tabular-nums">
                {profile.phone || NOT_PUBLISHED_TEXT}
              </dd>
              {profile.email && (
                <dd className="mt-0.5 text-xs text-[#43524A]">{profile.email}</dd>
              )}
            </div>
            <div>
              <dt className="text-xs text-[#606F66]">Last stock update</dt>
              <dd
                className={
                  profile.last_stock_published_at
                    ? 'mt-0.5 font-mono text-sm font-medium text-[#143A2E] tabular-nums'
                    : 'mt-0.5 text-sm text-[#43524A]'
                }
              >
                {profile.last_stock_published_at
                  ? formatShortDate(profile.last_stock_published_at)
                  : NOT_PUBLISHED_TEXT}
              </dd>
            </div>
          </dl>

          {hoursRows.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[#43524A]">
              <span className="font-medium text-[#606F66]">Hours:</span>
              {hoursRows.map((row) => (
                <span key={row.label} className="inline-flex gap-1.5 tabular-nums">
                  <span>{row.label}:</span>
                  <span className="font-mono text-[#17211C]">{row.value}</span>
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Drug licences */}
        <section className="border-b border-[#E2E0D6] py-7">
          <h2 className="font-display text-xl font-medium text-[#143A2E]">
            Drug licences
          </h2>
          {licences.length === 0 ? (
            <p className="mt-2.5 text-sm text-[#43524A]">{NOT_PUBLISHED_TEXT}.</p>
          ) : (
            <>
              <div className="mt-4 divide-y divide-[#E2E0D6] rounded-lg border border-[#E2E0D6] bg-[#FFFFFF] md:hidden print:hidden">
                {licences.map((lic) => (
                  <article key={lic.id} className="space-y-1.5 p-4 text-sm">
                    <p className="font-mono text-sm font-medium text-[#143A2E] tabular-nums whitespace-nowrap">
                      {lic.licence_number}
                    </p>
                    <p className="font-medium text-[#0E6F56]">{lic.licence_type}</p>
                    <p className="text-xs text-[#43524A]">
                      {lic.issuing_authority || NOT_PUBLISHED_TEXT}
                    </p>
                    <p className="font-mono text-xs text-[#606F66] tabular-nums">
                      Issued: {lic.issued_date ? formatShortDate(lic.issued_date) : NOT_PUBLISHED_TEXT}
                      {' · '}
                      Valid until: {lic.expiry_date ? formatShortDate(lic.expiry_date) : NOT_PUBLISHED_TEXT}
                    </p>
                  </article>
                ))}
              </div>
              <div className="mt-4 hidden overflow-x-auto rounded-lg border border-[#E2E0D6] bg-[#FFFFFF] md:block print:block">
                <table className="w-full min-w-[600px] border-collapse text-left text-sm">
                  <thead className="border-b border-[#E2E0D6] bg-[#F3F1EA] text-xs font-medium text-[#43524A]">
                    <tr>
                      <th className="px-4 py-2.5">Licence number</th>
                      <th className="px-4 py-2.5">Type</th>
                      <th className="px-4 py-2.5">Issuing authority</th>
                      <th className="px-4 py-2.5">Issued</th>
                      <th className="px-4 py-2.5">Valid until</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E0D6]">
                    {licences.map((lic) => (
                      <tr key={lic.id}>
                        <td className="px-4 py-2.5 font-mono text-xs font-medium text-[#143A2E] tabular-nums whitespace-nowrap">
                          {lic.licence_number}
                        </td>
                        <td className="px-4 py-2.5 text-[#17211C]">{lic.licence_type}</td>
                        <td className="px-4 py-2.5 text-[#43524A]">
                          {lic.issuing_authority || NOT_PUBLISHED_TEXT}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-[#43524A] tabular-nums whitespace-nowrap">
                          {lic.issued_date ? formatShortDate(lic.issued_date) : NOT_PUBLISHED_TEXT}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-[#43524A] tabular-nums whitespace-nowrap">
                          {lic.expiry_date ? formatShortDate(lic.expiry_date) : NOT_PUBLISHED_TEXT}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>

        {/* Pharmacists */}
        <section className="border-b border-[#E2E0D6] py-7">
          <h2 className="font-display text-xl font-medium text-[#143A2E]">
            Pharmacists
          </h2>
          {pharmacists.length === 0 ? (
            <p className="mt-2.5 text-sm text-[#43524A]">{NOT_PUBLISHED_TEXT}.</p>
          ) : (
            <div className="mt-4 divide-y divide-[#E2E0D6] border-t border-b border-[#E2E0D6] bg-[#FFFFFF] px-4 sm:rounded-lg sm:border">
              {pharmacists.map((ph) => {
                const photoSrc = getPharmacistPublicPhoto(ph);
                const publicQualification = getPharmacistPublicQualification(ph);

                return (
                  <article key={ph.id} className="flex flex-row items-start gap-4 py-4">
                    {photoSrc ? (
                      <img
                        src={photoSrc}
                        alt={`Portrait of ${ph.full_name}`}
                        referrerPolicy="no-referrer"
                        className="h-14 w-14 shrink-0 rounded-lg object-cover ring-1 ring-[#E2E0D6]"
                      />
                    ) : (
                      <div
                        aria-hidden="true"
                        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-[#143A2E] font-display text-lg font-medium text-[#FAF9F6]"
                      >
                        {ph.full_name.slice(0, 1).toUpperCase()}
                      </div>
                    )}

                    <div className="min-w-0 flex-1 text-sm">
                      <h3 className="font-display text-base font-medium text-[#143A2E]">
                        {ph.full_name}
                      </h3>
                      <p className="mt-0.5 text-xs font-medium text-[#0E6F56]">
                        {[ph.designation || 'Registered Pharmacist', publicQualification]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      <p className="mt-1 font-mono text-xs text-[#43524A] tabular-nums">
                        Reg. {ph.registration_number || NOT_PUBLISHED_TEXT}
                        {ph.registration_council ? ` · ${ph.registration_council}` : ''}
                      </p>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Weekly medicine stock */}
        <section className="border-b border-[#E2E0D6] py-7">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
            <h2 className="font-display text-xl font-medium text-[#143A2E]">
              Weekly medicine stock
            </h2>
            <p className="text-xs text-[#606F66]">
              Last updated:{' '}
              <span
                className={
                  profile.last_stock_published_at
                    ? 'font-mono text-[#17211C] tabular-nums'
                    : 'text-[#43524A]'
                }
              >
                {profile.last_stock_published_at
                  ? formatShortDate(profile.last_stock_published_at)
                  : NOT_PUBLISHED_TEXT}
              </span>
            </p>
          </div>
          <p className="mt-1.5 text-sm text-[#43524A]">
            Availability may change. Please call to confirm.
          </p>

          {medicines.length === 0 ? (
            <p className="mt-3 text-sm text-[#43524A]">{NOT_PUBLISHED_TEXT}.</p>
          ) : (
            <>
              <div className="mt-4 divide-y divide-[#E2E0D6] rounded-lg border border-[#E2E0D6] bg-[#FFFFFF] md:hidden print:hidden">
                {medicines.map((med) => {
                  const mrpLabel = formatMrpLabel(med.mrp);
                  return (
                    <article key={med.id} className="space-y-1 p-4 text-sm">
                      <p className="font-medium text-[#17211C]">
                        {med.medicine_name}
                        {med.strength ? ` ${med.strength}` : ''}
                      </p>
                      <p className="text-xs text-[#43524A]">
                        {[med.generic_name, med.dosage_form, med.pack_unit]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </p>
                      <p className="text-xs font-medium text-[#143A2E]">
                        {formatAvailabilityLabel(med.availability_status)}
                        {profile.show_public_quantities && med.public_quantity !== null
                          ? ` · Qty: ${med.public_quantity}`
                          : ''}
                      </p>
                      {mrpLabel && (
                        <p className="font-mono text-xs text-[#43524A] tabular-nums">
                          {mrpLabel}
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
              <div className="mt-4 hidden overflow-x-auto rounded-lg border border-[#E2E0D6] bg-[#FFFFFF] md:block print:block">
              <table className="w-full min-w-[620px] border-collapse text-left text-sm">
                <thead className="border-b border-[#E2E0D6] bg-[#F3F1EA] text-xs font-medium text-[#43524A]">
                  <tr>
                    <th className="px-4 py-2.5">Medicine</th>
                    <th className="px-4 py-2.5">Generic / Form</th>
                    <th className="px-4 py-2.5">Availability</th>
                    <th className="px-4 py-2.5">MRP</th>
                    {profile.show_public_quantities && (
                      <th className="px-4 py-2.5 text-right">Qty</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E0D6]">
                  {medicines.map((med) => {
                    const mrpLabel = formatMrpLabel(med.mrp);
                    return (
                      <tr key={med.id}>
                        <td className="px-4 py-2.5 font-medium text-[#17211C]">
                          {med.medicine_name}
                          {med.strength ? ` ${med.strength}` : ''}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-[#43524A]">
                          {[med.generic_name, med.dosage_form, med.pack_unit]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </td>
                        <td className="px-4 py-2.5 text-xs font-medium text-[#17211C] whitespace-nowrap">
                          {formatAvailabilityLabel(med.availability_status)}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-[#43524A] tabular-nums">
                          {mrpLabel || '—'}
                        </td>
                        {profile.show_public_quantities && (
                          <td className="px-4 py-2.5 text-right font-mono text-xs text-[#43524A] tabular-nums">
                            {med.public_quantity ?? '—'}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </>
          )}
        </section>

        {/* Hospital pricing (PTR / PTC) — hospital pharmacies ONLY */}
        {showHospitalPricing && (
          <section className="border-b border-[#E2E0D6] py-7">
            <h2 className="font-display text-xl font-medium text-[#143A2E]">
              Hospital pricing (PTR / PTC)
            </h2>
            {hospitalPricing.length === 0 ? (
              <p className="mt-2.5 text-sm text-[#43524A]">{NOT_PUBLISHED_TEXT}.</p>
            ) : (
              <>
                <div className="mt-4 divide-y divide-[#E2E0D6] rounded-lg border border-[#E2E0D6] bg-[#FFFFFF] md:hidden print:hidden">
                  {hospitalPricing.map((row) => (
                    <article key={row.id} className="space-y-1 p-4 text-sm">
                      <p className="font-medium text-[#17211C]">{row.brand_name || '—'}</p>
                      {row.generic_name && (
                        <p className="text-xs text-[#43524A]">{row.generic_name}</p>
                      )}
                      <p className="text-xs text-[#606F66]">
                        {[row.manufacturer_name, row.pack_unit].filter(Boolean).join(' · ') || '—'}
                      </p>
                      <p className="font-mono text-xs text-[#17211C] tabular-nums">
                        PTR: {row.ptr !== null ? `₹${row.ptr.toFixed(2)}` : '—'}
                        {' · '}
                        PTC: {row.ptc !== null ? `₹${row.ptc.toFixed(2)}` : '—'}
                      </p>
                    </article>
                  ))}
                </div>
                <div className="mt-4 hidden overflow-x-auto rounded-lg border border-[#E2E0D6] bg-[#FFFFFF] md:block print:block">
                  <table className="w-full min-w-[600px] border-collapse text-left text-sm">
                    <thead className="border-b border-[#E2E0D6] bg-[#F3F1EA] text-xs font-medium text-[#43524A]">
                      <tr>
                        <th className="px-4 py-2.5">Brand / Generic</th>
                        <th className="px-4 py-2.5">Manufacturer</th>
                        <th className="px-4 py-2.5">Pack</th>
                        <th className="px-4 py-2.5 text-right">PTR</th>
                        <th className="px-4 py-2.5 text-right">PTC</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E0D6]">
                      {hospitalPricing.map((row) => (
                        <tr key={row.id}>
                          <td className="px-4 py-2.5 text-[#17211C]">
                            <span className="font-medium">{row.brand_name || '—'}</span>
                            {row.generic_name && (
                              <span className="block text-xs text-[#43524A]">{row.generic_name}</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-[#43524A]">
                            {row.manufacturer_name || '—'}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-[#43524A]">
                            {row.pack_unit || '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs text-[#17211C] tabular-nums">
                            {row.ptr !== null ? `₹${row.ptr.toFixed(2)}` : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs text-[#17211C] tabular-nums">
                            {row.ptc !== null ? `₹${row.ptc.toFixed(2)}` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        )}

        {/* Price lists (shown only when available) */}
        {priceLists.length > 0 && (
          <section className="border-b border-[#E2E0D6] py-7">
            <h2 className="font-display text-xl font-medium text-[#143A2E]">
              Price lists
            </h2>
            <p className="mt-1 text-xs text-[#43524A]">
              Price reference only. Availability not confirmed.
            </p>
            {downloadMessage && (
              <p className="mt-2 text-xs text-[#43524A]">{downloadMessage}</p>
            )}
            <div className="mt-4 divide-y divide-[#E2E0D6] rounded-lg border border-[#E2E0D6] bg-[#FFFFFF]">
              {priceLists.map((pl) => (
                <div
                  key={pl.id}
                  className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <h3 className="text-sm font-medium text-[#17211C]">{pl.title}</h3>
                    <p className="mt-0.5 text-xs text-[#606F66]">
                      {[
                        pl.source_name,
                        pl.effective_date ? `Effective ${formatShortDate(pl.effective_date)}` : null,
                        pl.file_mime_type === 'application/pdf'
                          ? 'PDF'
                          : pl.file_mime_type === 'text/csv'
                            ? 'CSV'
                            : pl.file_mime_type?.includes('spreadsheet') || pl.file_mime_type === 'application/vnd.ms-excel'
                              ? 'Spreadsheet'
                              : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {pl.premises_display_confirmed && (
                      <p className="mt-1 text-xs font-medium text-[#0E6F56]">
                        Displayed at the pharmacy counter
                      </p>
                    )}
                  </div>
                  {pl.has_document && (
                    <button
                      type="button"
                      disabled={downloadingId === pl.id}
                      onClick={() => handlePriceListDownload(pl.id)}
                      className="no-print inline-flex min-h-[38px] shrink-0 items-center justify-center gap-2 rounded-md border border-[#CCC6B8] bg-[#FFFFFF] px-3.5 py-1.5 text-xs font-medium text-[#143A2E] hover:border-[#143A2E] disabled:opacity-60"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      {downloadingId === pl.id ? 'Preparing…' : 'Download'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* QR code for printed posting */}
        {qrUrl && (
          <section className="flex flex-col items-center gap-3 py-8 text-center sm:flex-row sm:justify-between sm:text-left">
            <div>
              <h2 className="font-display text-lg font-medium text-[#143A2E]">
                Permanent QR link
              </h2>
              <p className="mt-1 text-xs text-[#43524A]">
                Scan to open this summary page on your phone.
              </p>
              <p className="mt-1 break-all font-mono text-[11px] text-[#606F66]">
                {qrUrl}
              </p>
            </div>
            <QrCodeBlock url={qrUrl} pharmacyName={profile.name} />
          </section>
        )}
      </main>

      <PublicFooter data={data} />
    </div>
  );
}
