import { useIsStaffSignedIn } from '../lib/authContext';
import { NOT_PUBLISHED_TEXT, formatPharmacyAddress } from '../lib/pharmacyDisplay';
import { useNavigate } from '../lib/router';
import type { PublicPharmacyDetail } from '../types/portal';

interface PublicFooterProps {
  data: PublicPharmacyDetail;
}

export function PublicFooter({ data }: PublicFooterProps) {
  const navigate = useNavigate();
  const isSignedIn = useIsStaffSignedIn();
  const { profile, licences } = data;
  const fullAddress = formatPharmacyAddress(profile);
  const encodedSlug = encodeURIComponent(profile.slug);
  const staffHref = isSignedIn ? '/admin' : '/admin/login';

  return (
    <footer className="border-t border-canvas/10 bg-footer text-[#D3E0D9]">
      <div className="mx-auto max-w-[1200px] px-4 py-7 sm:px-6">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div className="space-y-1 text-sm">
            <p className="font-display text-base font-medium text-canvas">
              {profile.name}
            </p>
            <p className="text-xs text-[#C5D6CE]">
              Licence holder: {profile.licence_holder_name || NOT_PUBLISHED_TEXT}
            </p>
            {licences.length > 0 ? (
              <div className="font-mono text-xs text-[#C5D6CE] tabular-nums">
                {licences.map((lic) => (
                  <span key={lic.id} className="block whitespace-nowrap">
                    Licence: {lic.licence_number}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#C5D6CE]">Licence: {NOT_PUBLISHED_TEXT}</p>
            )}
            <p className="pt-0.5 text-xs text-[#A8BCB3]">
              {fullAddress || NOT_PUBLISHED_TEXT}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
            <a
              href={`/p/${encodedSlug}/licence`}
              onClick={(e) => {
                e.preventDefault();
                navigate(`/p/${encodedSlug}/licence`);
              }}
              className="inline-flex min-h-[36px] items-center text-[#D3E0D9] hover:text-canvas hover:underline underline-offset-4"
            >
              Licence details
            </a>
            <a
              href={`/p/${encodedSlug}/disclosure`}
              onClick={(e) => {
                e.preventDefault();
                navigate(`/p/${encodedSlug}/disclosure`);
              }}
              className="inline-flex min-h-[36px] items-center text-[#D3E0D9] hover:text-canvas hover:underline underline-offset-4"
            >
              Full summary
            </a>
            <a
              href={staffHref}
              onClick={(e) => {
                e.preventDefault();
                navigate(staffHref);
              }}
              className="inline-flex min-h-[36px] items-center font-medium text-canvas underline decoration-canvas/40 underline-offset-4 hover:decoration-canvas"
            >
              Staff sign in
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
