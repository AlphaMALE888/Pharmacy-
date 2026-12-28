/**
 * Generic unbranded static fallback illustration for the hero showcase.
 * Shown on narrow screens, reduced motion, data saver, low-memory devices,
 * when WebGL is unavailable, and while the lazy-loaded 3D module loads.
 */
export function CapsuleFallbackIllustration({
  label = 'Illustration of a generic sample medicine carton, blister pack, and capsule',
}: {
  label?: string;
}) {
  return (
    <div
      className="relative flex h-full min-h-[260px] w-full flex-col items-center justify-center overflow-hidden bg-[#E6E1D5] px-5 py-6 sm:min-h-[380px]"
      role="img"
      aria-label={label}
    >
      <svg
        viewBox="0 0 420 310"
        className="h-auto w-full max-w-[340px]"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="cartonContact" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#143A2E" stopOpacity="0.24" />
            <stop offset="65%" stopColor="#143A2E" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#143A2E" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="packFront" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#F2EFE8" />
          </linearGradient>
          <linearGradient id="packSide" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#DFDBD0" />
            <stop offset="100%" stopColor="#C9C3B4" />
          </linearGradient>
          <linearGradient id="emeraldBand" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#143A2E" />
            <stop offset="100%" stopColor="#0E6F56" />
          </linearGradient>
          <linearGradient id="capEmerald" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#26856C" />
            <stop offset="45%" stopColor="#143A2E" />
            <stop offset="100%" stopColor="#091E17" />
          </linearGradient>
          <linearGradient id="bodyIvory" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="60%" stopColor="#F0EDE4" />
            <stop offset="100%" stopColor="#CCC7BA" />
          </linearGradient>
          <linearGradient id="foilGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#EDF1EF" />
            <stop offset="50%" stopColor="#C2CBC6" />
            <stop offset="100%" stopColor="#DFE5E1" />
          </linearGradient>
        </defs>

        {/* Soft contact shadows directly on the studio floor (no disc) */}
        <ellipse cx="188" cy="250" rx="126" ry="20" fill="url(#cartonContact)" />
        <ellipse cx="268" cy="256" rx="74" ry="12" fill="url(#cartonContact)" />

        {/* Unbranded carton pack with plain "Sample" label */}
        <g transform="translate(88, 42)">
          <polygon points="0,28 164,0 164,174 0,202" fill="url(#packFront)" stroke="#D4CFC2" strokeWidth="1" />
          <polygon points="164,0 218,22 218,196 164,174" fill="url(#packSide)" stroke="#C2BCA9" strokeWidth="1" />
          <polygon points="0,28 54,50 218,22 164,0" fill="#FFFFFF" stroke="#DDD8CC" strokeWidth="1" />
          {/* Forest band */}
          <polygon points="0,124 164,96 164,134 0,162" fill="url(#emeraldBand)" />
          <polygon points="164,96 218,118 218,156 164,134" fill="#0B251D" />
          {/* Plain unbranded "Sample" text on carton front */}
          <text
            x="24"
            y="84"
            fill="#143A2E"
            fontFamily="Georgia, serif"
            fontSize="24"
            fontWeight="500"
            transform="skewY(-9.6)"
          >
            Sample
          </text>
          <line x1="22" y1="90" x2="76" y2="81" stroke="#CFC9BB" strokeWidth="2.5" strokeLinecap="round" />
          <line x1="22" y1="103" x2="58" y2="97" stroke="#DBD6C9" strokeWidth="2" strokeLinecap="round" />
        </g>

        {/* Blister strip */}
        <g transform="translate(52, 174) rotate(-8)">
          <rect x="0" y="0" width="136" height="72" rx="10" fill="url(#foilGrad)" stroke="#AEB8B2" strokeWidth="1.2" />
          {[0, 1, 2].map((col) =>
            [0, 1].map((row) => {
              const cx = 27 + col * 41;
              const cy = 22 + row * 28;
              return (
                <g key={`${col}-${row}`}>
                  <rect
                    x={cx - 15}
                    y={cy - 8}
                    width="30"
                    height="16"
                    rx="8"
                    fill="#FFFFFF"
                    fillOpacity="0.72"
                    stroke="#A1ABA5"
                    strokeWidth="0.9"
                  />
                  <rect x={cx - 11} y={cy - 5} width="12" height="10" rx="5" fill="#143A2E" />
                  <rect x={cx - 1} y={cy - 5} width="12" height="10" rx="5" fill="#F8F6F0" stroke="#D8D3C6" strokeWidth="0.5" />
                </g>
              );
            })
          )}
        </g>

        {/* Hero two-piece unbranded capsule */}
        <g transform="translate(216, 206) rotate(-14)">
          <ellipse cx="58" cy="36" rx="52" ry="8" fill="#143A2E" fillOpacity="0.18" />
          <rect x="46" y="0" width="66" height="36" rx="18" fill="url(#bodyIvory)" />
          <rect x="0" y="-2" width="62" height="40" rx="20" fill="url(#capEmerald)" />
          <rect x="57" y="-1" width="5" height="38" rx="2" fill="#081C15" fillOpacity="0.45" />
          <rect x="14" y="5" width="38" height="6" rx="3" fill="#FFFFFF" fillOpacity="0.32" />
          <rect x="66" y="6" width="36" height="5" rx="2.5" fill="#FFFFFF" fillOpacity="0.62" />
        </g>
      </svg>
    </div>
  );
}
