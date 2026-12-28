import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeBlockProps {
  url: string;
  pharmacyName: string;
}

/**
 * Generates a crisp local SVG QR code as a data-URI <img> (zero external requests,
 * zero raw HTML injection).
 */
export function QrCodeBlock({ url, pharmacyName }: QrCodeBlockProps) {
  const [dataUri, setDataUri] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    QRCode.toString(url, {
      type: 'svg',
      margin: 2,
      width: 176,
      color: {
        dark: '#143A2E',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'M',
    })
      .then((svg) => {
        if (!active) return;
        setDataUri(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      })
      .catch(() => {
        if (active) setDataUri(null);
      });

    return () => {
      active = false;
    };
  }, [url]);

  if (!dataUri) {
    return (
      <div
        aria-label="QR code loading"
        className="h-[156px] w-[156px] rounded-lg bg-[#FFFFFF] p-3 ring-1 ring-[#E2E0D6]"
      >
        <div className="h-full w-full animate-pulse rounded bg-[#EAE6DC]" />
      </div>
    );
  }

  return (
    <div className="inline-flex flex-col items-center rounded-xl bg-[#FFFFFF] p-3 shadow-sm">
      <img
        src={dataUri}
        alt={`QR code for ${pharmacyName}`}
        width={156}
        height={156}
        className="block h-[156px] w-[156px]"
      />
    </div>
  );
}
