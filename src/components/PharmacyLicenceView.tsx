import { useEffect, useMemo } from 'react';
import { ArrowRight, Clock, Mail, MapPin, Navigation, Phone } from 'lucide-react';
import { formatShortDate } from '../lib/api';
import {
  NOT_PUBLISHED_TEXT,
  buildDirectionsHref,
  buildPharmacyNavLinks,
  buildPhoneHref,
  formatOperatingHours,
  formatPharmacyAddress,
} from '../lib/pharmacyDisplay';
import { useNavigate } from '../lib/router';
import type { PublicPharmacyDetail } from '../types/portal';
import { PublicFooter } from './PublicFooter';
import { PublicHeader } from './PublicHeader';

interface PharmacyLicenceViewProps {
  data: PublicPharmacyDetail;
  isPrimary?: boolean;
}

export function PharmacyLicenceView({
  data,
  isPrimary = false,
}: PharmacyLicenceViewProps) {
  const navigate = useNavigate();
  const { profile, licences } = data;

  useEffect(() => {
    document.title = `Licence — ${profile.name}`;
  }, [profile.name]);

  const encodedSlug = encodeURIComponent(profile.slug);
  const homeHref = isPrimary ? '/' : `/p/${encodedSlug}`;
  const navItems = useMemo(
    () => buildPharmacyNavLinks(profile.slug, { isPrimary }),
    [profile.slug, isPrimary]
  );

  const fullAddress = formatPharmacyAddress(profile);
  const hoursRows = formatOperatingHours(profile.operating_hours);
  const phoneHref = buildPhoneHref(profile.phone);
  const directionsHref = buildDirectionsHref(profile);

  return (
    <div className="flex min-h-screen flex-col bg-[#FAF9F6] text-[#17211C]">
      <PublicHeader
        pharmacyName={profile.name}
        homeHref={homeHref}
        logoPath={profile.logo_path}
        phone={profile.phone}
        navItems={navItems}
        activeSection="licence"
      />

      <main className="flex-1">
        <section className="border-b border-[#E2E0D6] bg-[#FFFFFF]">
          <div className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6 lg:py-10">
            <p className="text-xs font-medium tracking-wide text-[#0E6F56]">
              {profile.name}
            </p>
            <h1 className="mt-1.5 font-display text-3xl font-medium tracking-[-0.025em] text-[#143A2E] sm:text-4xl">
              Licence details
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-[#43524A]">
              Pharmacy licence numbers, licence holder, and premises address.
            </p>
          </div>
        </section>

        <section className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6 lg:py-10">
          <div className="grid gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <h2 className="font-display text-xl font-medium text-[#143A2E]">
                Pharmacy information
              </h2>

              <dl className="mt-5 space-y-5 border-t border-[#E2E0D6] pt-5">
                <div>
                  <dt className="text-xs font-medium text-[#606F66]">Pharmacy name</dt>
                  <dd className="mt-1 font-display text-lg font-medium text-[#143A2E]">
                    {profile.name}
                  </dd>
                </div>

                <div>
                  <dt className="text-xs font-medium text-[#606F66]">Licence holder</dt>
                  <dd className="mt-1 text-sm font-medium text-[#17211C]">
                    {profile.licence_holder_name || NOT_PUBLISHED_TEXT}
                  </dd>
                </div>

                <div className="flex items-start gap-2.5">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#0E6F56]" aria-hidden="true" />
                  <div>
                    <dt className="text-xs font-medium text-[#606F66]">Full address</dt>
                    <dd className="mt-1 text-sm leading-relaxed text-[#17211C]">
                      {fullAddress || NOT_PUBLISHED_TEXT}
                    </dd>
                    {directionsHref && (
                      <a
                        href={directionsHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#0E6F56] underline underline-offset-4 hover:text-[#143A2E]"
                      >
                        <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                        Get directions
                      </a>
                    )}
                  </div>
                </div>

                {hoursRows.length > 0 && (
                  <div className="flex items-start gap-2.5">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-[#0E6F56]" aria-hidden="true" />
                    <div>
                      <dt className="text-xs font-medium text-[#606F66]">Opening hours</dt>
                      <dd className="mt-1 space-y-0.5 text-sm text-[#17211C]">
                        {hoursRows.map((row) => (
                          <div key={row.label} className="flex flex-wrap gap-x-4">
                            <span className="min-w-[84px] text-[#43524A]">{row.label}</span>
                            <span className="font-mono tabular-nums">{row.value}</span>
                          </div>
                        ))}
                      </dd>
                    </div>
                  </div>
                )}

                {profile.phone && (
                  <div className="flex items-start gap-2.5">
                    <Phone className="mt-0.5 h-4 w-4 shrink-0 text-[#0E6F56]" aria-hidden="true" />
                    <div>
                      <dt className="text-xs font-medium text-[#606F66]">Phone</dt>
                      <dd className="mt-1">
                        {phoneHref ? (
                          <a
                            href={phoneHref}
                            className="font-mono text-sm text-[#143A2E] underline decoration-[#0E6F56]/50 underline-offset-4 tabular-nums hover:decoration-[#0E6F56]"
                          >
                            {profile.phone}
                          </a>
                        ) : (
                          <span className="font-mono text-sm tabular-nums">{profile.phone}</span>
                        )}
                      </dd>
                    </div>
                  </div>
                )}

                {profile.email && (
                  <div className="flex items-start gap-2.5">
                    <Mail className="mt-0.5 h-4 w-4 shrink-0 text-[#0E6F56]" aria-hidden="true" />
                    <div>
                      <dt className="text-xs font-medium text-[#606F66]">Email</dt>
                      <dd className="mt-1 text-sm text-[#17211C]">{profile.email}</dd>
                    </div>
                  </div>
                )}
              </dl>
            </div>

            <div className="lg:col-span-7">
              <h2 className="font-display text-xl font-medium text-[#143A2E]">
                Drug licences
              </h2>

              {licences.length === 0 ? (
                <div className="mt-5 border-t border-[#E2E0D6] pt-5">
                  <p className="text-sm text-[#43524A]">{NOT_PUBLISHED_TEXT}.</p>
                </div>
              ) : (
                <div className="mt-5 divide-y divide-[#E2E0D6] border-t border-b border-[#E2E0D6]">
                  {licences.map((lic) => (
                    <article key={lic.id} className="py-5">
                      <p className="font-mono text-base font-medium text-[#143A2E] tabular-nums whitespace-nowrap">
                        {lic.licence_number}
                      </p>
                      <p className="mt-1 text-sm font-medium text-[#0E6F56]">
                        {lic.licence_type}
                      </p>
                      <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
                        <div>
                          <dt className="text-[#606F66]">Issuing authority</dt>
                          <dd className="mt-0.5 text-[#17211C]">
                            {lic.issuing_authority || NOT_PUBLISHED_TEXT}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#606F66]">Issued</dt>
                          <dd className="mt-0.5 font-mono text-[#17211C] tabular-nums">
                            {lic.issued_date ? formatShortDate(lic.issued_date) : NOT_PUBLISHED_TEXT}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#606F66]">Valid until</dt>
                          <dd className="mt-0.5 font-mono text-[#17211C] tabular-nums">
                            {lic.expiry_date ? formatShortDate(lic.expiry_date) : NOT_PUBLISHED_TEXT}
                          </dd>
                        </div>
                      </dl>
                    </article>
                  ))}
                </div>
              )}

              <div className="mt-8">
                <a
                  href={`/p/${encodedSlug}/disclosure`}
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(`/p/${encodedSlug}/disclosure`);
                  }}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-md border border-[#143A2E]/25 bg-[#FFFFFF] px-5 py-2 text-sm font-medium text-[#143A2E] transition-colors hover:border-[#143A2E] hover:bg-[#F3F1EA]"
                >
                  Open printable full summary
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <PublicFooter data={data} />
    </div>
  );
}
