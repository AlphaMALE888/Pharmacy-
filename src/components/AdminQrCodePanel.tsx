import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Printer,
  RefreshCw,
} from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api';
import { formatPharmacyAddress, toSafeHttpHref } from '../lib/pharmacyDisplay';

interface QrPharmacyInfo {
  id: string;
  name: string;
  slug: string;
  qr_code: string | null;
  pharmacy_type: 'retail' | 'hospital';
  address_line1: string | null;
  address_line2: string | null;
  locality: string | null;
  city: string;
  district: string | null;
  state: string;
  postal_code: string | null;
  phone: string | null;
  is_published: boolean;
  is_demo: boolean;
}

interface QrApiResponse {
  pharmacy: QrPharmacyInfo;
  poster: {
    targetUrl: string;
    shortPath: string;
    headline: string;
    canPrint: boolean;
    isDemoPreview: boolean;
    demoWatermark: string | null;
  };
  site: {
    url: string;
    source: string;
    isProductionReady: boolean;
    warning: string | null;
  };
  canGenerate: boolean;
}

interface AdminQrCodePanelProps {
  pharmacyId: string;
}

function safeDownloadSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'pharmacy'
  );
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AdminQrCodePanel({ pharmacyId }: AdminQrCodePanelProps) {
  const [data, setData] = useState<QrApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [qrSvgDataUri, setQrSvgDataUri] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busyAction, setBusyAction] = useState<'png' | 'svg' | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const loadQr = useCallback(async () => {
    setLoading(true);
    setError(null);
    setActionMessage(null);
    try {
      const res = await apiRequest<QrApiResponse>(
        `/api/admin/pharmacies/${pharmacyId}/qr`
      );
      setData(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load the QR code details right now.'
      );
    } finally {
      setLoading(false);
    }
  }, [pharmacyId]);

  useEffect(() => {
    loadQr();
  }, [loadQr]);

  const targetUrl = data?.poster.targetUrl ?? '';

  useEffect(() => {
    if (!targetUrl) {
      setQrSvgDataUri(null);
      return;
    }
    let active = true;
    QRCode.toString(targetUrl, {
      type: 'svg',
      margin: 2,
      width: 512,
      color: {
        dark: '#143A2E',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'H',
    })
      .then((svg) => {
        if (!active) return;
        setQrSvgDataUri(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      })
      .catch(() => {
        if (active) setQrSvgDataUri(null);
      });
    return () => {
      active = false;
    };
  }, [targetUrl]);

  const fullAddress = useMemo(
    () => (data ? formatPharmacyAddress(data.pharmacy) : ''),
    [data]
  );

  const safeOpenHref = useMemo(() => toSafeHttpHref(targetUrl), [targetUrl]);

  async function handleCopyLink() {
    if (!targetUrl) return;
    setActionMessage(null);
    try {
      await navigator.clipboard.writeText(targetUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setActionMessage('Copy is blocked by the browser. Select the link text to copy it manually.');
    }
  }

  async function handleDownloadSvg() {
    if (!data || !targetUrl) return;
    setBusyAction('svg');
    setActionMessage(null);
    try {
      const svg = await QRCode.toString(targetUrl, {
        type: 'svg',
        margin: 3,
        width: 1024,
        color: {
          dark: '#143A2E',
          light: '#FFFFFF',
        },
        errorCorrectionLevel: 'H',
      });
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      triggerBlobDownload(blob, `${safeDownloadSlug(data.pharmacy.slug)}-qr.svg`);
      setActionMessage('SVG QR code downloaded.');
    } catch {
      setActionMessage('Could not generate the SVG file. Please try again.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDownloadPng() {
    if (!data || !targetUrl) return;
    setBusyAction('png');
    setActionMessage(null);
    try {
      const canvas = document.createElement('canvas');
      await QRCode.toCanvas(canvas, targetUrl, {
        width: 1024,
        margin: 4,
        color: {
          dark: '#143A2E',
          light: '#FFFFFF',
        },
        errorCorrectionLevel: 'H',
      });
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/png')
      );
      if (!blob) throw new Error('PNG generation failed');
      triggerBlobDownload(blob, `${safeDownloadSlug(data.pharmacy.slug)}-qr.png`);
      setActionMessage('PNG QR code downloaded (1024 × 1024 px).');
    } catch {
      setActionMessage('Could not generate the PNG file. Please try again.');
    } finally {
      setBusyAction(null);
    }
  }

  function handlePrintPoster() {
    if (!data?.poster.canPrint) return;
    window.print();
  }

  if (loading) {
    return (
      <section aria-label="Loading QR code">
        <div className="h-7 w-48 animate-pulse rounded bg-[#E2E0D6]" />
        <div className="mt-6 grid gap-6 lg:grid-cols-12">
          <div className="h-72 animate-pulse rounded-xl border border-[#E2E0D6] bg-white lg:col-span-5" />
          <div className="h-96 animate-pulse rounded-xl border border-[#E2E0D6] bg-white lg:col-span-7" />
        </div>
      </section>
    );
  }

  if (error || !data) {
    return (
      <section className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-6">
        <h1 className="font-display text-xl font-semibold text-[#991B1B]">
          QR code unavailable
        </h1>
        <p className="mt-1.5 text-sm text-[#991B1B]">
          {error ?? 'Could not load QR details for this pharmacy.'}
        </p>
        <button
          type="button"
          onClick={loadQr}
          className="mt-4 inline-flex items-center gap-2 rounded-lg border border-[#FECACA] bg-white px-4 py-2 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Retry
        </button>
      </section>
    );
  }

  const { pharmacy, poster } = data;

  return (
    <section>
      {/* Screen controls (hidden during printing) */}
      <div className="no-print">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-[#17211C] sm:text-3xl">
              QR code &amp; counter poster
            </h1>
            <p className="mt-1 text-sm text-[#43524A]">
              Customers who scan this QR code go straight to your pharmacy summary page.
            </p>
          </div>
          <button
            type="button"
            onClick={loadQr}
            className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 self-start rounded-lg border border-[#CBC8BC] bg-white px-3.5 py-2 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA] sm:self-auto"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>

        {!poster.canPrint && (
          <div
            role="status"
            className="mt-5 flex items-start gap-3 rounded-xl border border-[#FCD34D] bg-[#FFFBEB] px-4 py-3 text-sm text-[#92400E]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
            <div>
              <p className="font-semibold">
                Preview link detected — printing is disabled
              </p>
              <p className="mt-0.5 text-xs leading-relaxed">
                This QR code currently points to a temporary preview address rather than your live
                HTTPS website. You can inspect the poster below marked{' '}
                <span className="font-semibold">DEMO, do not print</span>, download test files, and
                print the final A4 counter poster once your permanent HTTPS domain is connected.
              </p>
            </div>
          </div>
        )}

        {!pharmacy.is_published && (
          <div className="mt-4 rounded-xl border border-[#E2E0D6] bg-white px-4 py-3 text-xs text-[#43524A]">
            This pharmacy profile is currently unpublished. Customers will see the summary page once
            you publish the profile from <span className="font-medium text-[#17211C]">Overview</span>.
          </div>
        )}

        {actionMessage && (
          <div
            role="status"
            className="mt-4 rounded-lg border border-[#BBD9CB] bg-[#EEF4F1] px-4 py-2.5 text-xs font-medium text-[#143A2E]"
          >
            {actionMessage}
          </div>
        )}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-12 print:mt-0 print:block">
        {/* Left column: QR preview & download actions */}
        <div className="no-print space-y-5 lg:col-span-5">
          <div className="rounded-xl border border-[#E2E0D6] bg-white p-5 sm:p-6">
            <div className="flex flex-col items-center">
              <div className="relative rounded-xl border border-[#E2E0D6] bg-white p-4">
                {qrSvgDataUri ? (
                  <img
                    src={qrSvgDataUri}
                    alt={`QR code linking to ${pharmacy.name}`}
                    width={220}
                    height={220}
                    className="block h-[220px] w-[220px]"
                  />
                ) : (
                  <div className="h-[220px] w-[220px] animate-pulse rounded bg-[#EAE6DC]" />
                )}
              </div>
              <p className="mt-3 text-center text-xs font-medium text-[#0E6F56]">
                {poster.headline}
              </p>
            </div>

            <div className="mt-5">
              <p className="text-xs font-medium text-[#43524A]">Link encoded in QR</p>
              <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-[#E2E0D6] bg-[#FAF9F6] px-3 py-2">
                <span className="min-w-0 flex-1 break-all font-mono text-xs text-[#17211C]">
                  {poster.targetUrl}
                </span>
                <button
                  type="button"
                  onClick={handleCopyLink}
                  aria-label="Copy QR link"
                  className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1 text-xs font-medium text-[#143A2E] hover:bg-[#F3F1EA]"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#0E6F56]" aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      Copy
                    </>
                  )}
                </button>
              </div>
              {safeOpenHref && (
                <a
                  href={safeOpenHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#0E6F56] underline underline-offset-4 hover:text-[#143A2E]"
                >
                  Open {poster.shortPath} in new tab
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              )}
            </div>

            <div className="mt-6 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                disabled={!qrSvgDataUri || busyAction !== null}
                onClick={handleDownloadPng}
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-[#CBC8BC] bg-white px-3.5 py-2 text-xs font-medium text-[#143A2E] hover:bg-[#F3F1EA] disabled:opacity-60"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                {busyAction === 'png' ? 'Preparing…' : 'Download PNG'}
              </button>
              <button
                type="button"
                disabled={!qrSvgDataUri || busyAction !== null}
                onClick={handleDownloadSvg}
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-[#CBC8BC] bg-white px-3.5 py-2 text-xs font-medium text-[#143A2E] hover:bg-[#F3F1EA] disabled:opacity-60"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                {busyAction === 'svg' ? 'Preparing…' : 'Download SVG'}
              </button>
            </div>

            <button
              type="button"
              disabled={!poster.canPrint || !qrSvgDataUri}
              onClick={handlePrintPoster}
              title={
                poster.canPrint
                  ? 'Print A4 counter poster'
                  : 'Printing is disabled on preview URLs'
              }
              className="mt-2.5 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#143A2E] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#0E2B22] disabled:cursor-not-allowed disabled:bg-[#9CA6A0] disabled:text-white/90"
            >
              <Printer className="h-4 w-4" aria-hidden="true" />
              {poster.canPrint
                ? 'Print A4 counter poster'
                : 'Print A4 poster (disabled on preview)'}
            </button>
          </div>
        </div>

        {/* Right column: Print-ready A4 counter poster preview */}
        <div className="lg:col-span-7 print:w-full">
          <div className="no-print mb-2 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#606F66]">
              A4 counter poster preview
            </h2>
            {poster.isDemoPreview && (
              <span className="text-xs font-semibold text-[#991B1B]">
                DEMO, do not print
              </span>
            )}
          </div>

          {/* A4 aspect sheet (210 × 297 mm) */}
          <article
            aria-label="A4 counter poster preview"
            className="relative mx-auto flex aspect-[210/297] w-full max-w-[460px] flex-col items-center justify-between overflow-hidden rounded-lg border-2 border-[#143A2E]/25 bg-white px-6 py-8 text-center shadow-sm sm:px-10 sm:py-12 print:mx-auto print:aspect-auto print:min-h-[268mm] print:max-w-[186mm] print:rounded-none print:border print:border-[#143A2E] print:px-14 print:py-16 print:shadow-none"
          >
            {/* Preview-only DEMO watermark */}
            {poster.isDemoPreview && (
              <div
                aria-label="DEMO, do not print"
                className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center overflow-hidden"
              >
                <div className="-rotate-35 border-y-4 border-[#991B1B]/60 bg-[#FEF2F2]/85 px-16 py-3 text-center">
                  <p className="font-sans text-lg font-bold uppercase tracking-[0.18em] text-[#991B1B] sm:text-xl">
                    DEMO, do not print
                  </p>
                </div>
              </div>
            )}

            <div className="w-full">
              <div className="mx-auto mb-4 h-1 w-16 rounded-full bg-[#143A2E]" />
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#0E6F56] sm:text-xs">
                {poster.headline}
              </p>
              <h3 className="mt-2 font-display text-2xl font-semibold leading-tight text-[#143A2E] sm:text-3xl print:text-4xl">
                {pharmacy.name}
              </h3>
            </div>

            <div className="my-4 flex flex-col items-center">
              <div className="rounded-xl border-2 border-[#143A2E] bg-white p-3 sm:p-4 print:p-6">
                {qrSvgDataUri ? (
                  <img
                    src={qrSvgDataUri}
                    alt={`Counter poster QR code for ${pharmacy.name}`}
                    className="block h-[170px] w-[170px] sm:h-[210px] sm:w-[210px] print:h-[92mm] print:w-[92mm]"
                  />
                ) : (
                  <div className="h-[170px] w-[170px] bg-[#F3F1EA]" />
                )}
              </div>
              <p className="mt-4 max-w-[300px] text-xs leading-relaxed text-[#43524A] print:max-w-[120mm] print:text-sm">
                Point your phone camera at this code to view our drug licence, registered
                pharmacist details, published price lists, and weekly medicine availability.
              </p>
            </div>

            <div className="w-full border-t border-[#E2E0D6] pt-4">
              <p className="text-[10px] uppercase tracking-wider text-[#606F66]">
                Or visit directly
              </p>
              <p className="mt-1 break-all font-mono text-[11px] font-medium text-[#143A2E] sm:text-xs print:text-sm">
                {poster.targetUrl}
              </p>
              {(fullAddress || pharmacy.phone) && (
                <p className="mt-2 text-[10px] leading-snug text-[#606F66] sm:text-[11px] print:text-xs">
                  {[fullAddress, pharmacy.phone ? `Tel: ${pharmacy.phone}` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
