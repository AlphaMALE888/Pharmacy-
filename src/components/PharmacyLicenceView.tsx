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
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      <PublicHeader
        pharmacyName={profile.name}
        homeHref={homeHref}
        logoPath={profile.logo_path}
        phone={profile.phone}
        navItems={navItems}
        activeSection="licence"
      />

      <main className="flex-1">
        <section className="border-b border-line bg-surface">
          <div className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6 lg:py-10">
            <p className="text-xs font-medium tracking-wide text-emerald">
              {profile.name}
            </p>
            <h1 className="mt-1.5 font-display text-3xl font-medium tracking-[-0.025em] text-accent sm:text-4xl">
              Licence details
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-ink-muted">
              Pharmacy licence numbers, licence holder, and premises address.
            </p>
          </div>
        </section>

        <section className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6 lg:py-10">
          <div className="grid gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <h2 className="font-display text-xl font-medium text-accent">
                Pharmacy information
              </h2>

              <dl className="mt-5 space-y-5 border-t border-line pt-5">
                <div>
                  <dt className="text-xs font-medium text-ink-subtle">Pharmacy name</dt>
                  <dd className="mt-1 font-display text-lg font-medium text-accent">
                    {profile.name}
                  </dd>
                </div>

                <div>
                  <dt className="text-xs font-medium text-ink-subtle">Licence holder</dt>
                  <dd className="mt-1 text-sm font-medium text-ink">
                    {profile.licence_holder_name || NOT_PUBLISHED_TEXT}
                  </dd>
                </div>

                <div className="flex items-start gap-2.5">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-emerald" aria-hidden="true" />
                  <div>
                    <dt className="text-xs font-medium text-ink-subtle">Full address</dt>
                    <dd className="mt-1 text-sm leading-relaxed text-ink">
                      {fullAddress || NOT_PUBLISHED_TEXT}
                    </dd>
                    {directionsHref && (
                      <a
                        href={directionsHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-emerald underline underline-offset-4 hover:text-accent"
                      >
                        <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                        Get directions
                      </a>
                    )}
                  </div>
                </div>

                {hoursRows.length > 0 && (
                  <div className="flex items-start gap-2.5">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-emerald" aria-hidden="true" />
                    <div>
                      <dt className="text-xs font-medium text-ink-subtle">Opening hours</dt>
                      <dd className="mt-1 space-y-0.5 text-sm text-ink">
                        {hoursRows.map((row) => (
                          <div key={row.label} className="flex flex-wrap gap-x-4">
                            <span className="min-w-[84px] text-ink-muted">{row.label}</span>
                            <span className="font-mono tabular-nums">{row.value}</span>
                          </div>
                        ))}
                      </dd>
                    </div>
                  </div>
                )}

                {profile.phone && (
                  <div className="flex items-start gap-2.5">
                    <Phone className="mt-0.5 h-4 w-4 shrink-0 text-emerald" aria-hidden="true" />
                    <div>
                      <dt className="text-xs font-medium text-ink-subtle">Phone</dt>
                      <dd className="mt-1">
                        {phoneHref ? (
                          <a
                            href={phoneHref}
                            className="font-mono text-sm text-accent underline decoration-emerald/50 underline-offset-4 tabular-nums hover:decoration-emerald"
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
                    <Mail className="mt-0.5 h-4 w-4 shrink-0 text-emerald" aria-hidden="true" />
                    <div>
                      <dt className="text-xs font-medium text-ink-subtle">Email</dt>
                      <dd className="mt-1 text-sm text-ink">{profile.email}</dd>
                    </div>
                  </div>
                )}
              </dl>
            </div>

            <div className="lg:col-span-7">
              <h2 className="font-display text-xl font-medium text-accent">
                Drug licences
              </h2>

              {licences.length === 0 ? (
                <div className="mt-5 border-t border-line pt-5">
                  <p className="text-sm text-ink-muted">{NOT_PUBLISHED_TEXT}.</p>
                </div>
              ) : (
                <div className="mt-5 divide-y divide-line border-t border-b border-line">
                  {licences.map((lic) => (
                    <article key={lic.id} className="py-5">
                      <p className="font-mono text-base font-medium text-accent tabular-nums whitespace-nowrap">
                        {lic.licence_number}
                      </p>
                      <p className="mt-1 text-sm font-medium text-emerald">
                        {lic.licence_type}
                      </p>
                      <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
                        <div>
                          <dt className="text-ink-subtle">Issuing authority</dt>
                          <dd className="mt-0.5 text-ink">
                            {lic.issuing_authority || NOT_PUBLISHED_TEXT}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-subtle">Issued</dt>
                          <dd className="mt-0.5 font-mono text-ink tabular-nums">
                            {lic.issued_date ? formatShortDate(lic.issued_date) : NOT_PUBLISHED_TEXT}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-subtle">Valid until</dt>
                          <dd className="mt-0.5 font-mono text-ink tabular-nums">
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
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-md border border-accent/25 bg-surface px-5 py-2 text-sm font-medium text-accent transition-colors hover:border-accent hover:bg-surface-warm"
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
