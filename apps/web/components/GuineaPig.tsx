import type { PigState } from '@/lib/ui-state';

/** Vlastní jednoduchá kresba morčete; stav vyjadřují CSS animace. */
export function GuineaPig({ state, level }: { state: PigState; level: number }) {
  const ring = Math.min(1, level * 12);
  return (
    <div className={`pig pig-${state}`} aria-hidden="true">
      <div className="pig-ring" style={{ transform: `scale(${1 + ring * 0.25})`, opacity: ring }} />
      <svg viewBox="0 0 240 170" className="pig-svg">
        <ellipse cx="120" cy="150" rx="88" ry="10" className="pig-shadow" />
        <g className="pig-body">
          <ellipse cx="125" cy="100" rx="90" ry="55" className="fur-main" />
          <path
            d="M150 50 Q200 55 210 100 Q205 140 160 150 Q175 100 150 50Z"
            className="fur-patch"
          />
          <ellipse cx="80" cy="140" rx="14" ry="7" className="paw" />
          <ellipse cx="150" cy="145" rx="14" ry="7" className="paw" />
          <g className="pig-head">
            <ellipse cx="62" cy="88" rx="48" ry="42" className="fur-main" />
            <path d="M40 60 Q60 40 85 55 Q70 75 40 60Z" className="fur-white" />
            <ellipse cx="88" cy="50" rx="15" ry="11" className="ear" />
            <ellipse cx="36" cy="56" rx="12" ry="9" className="ear" />
            <circle cx="50" cy="82" r="6" className="eye" />
            <circle cx="52" cy="80" r="2" className="eye-shine" />
            <ellipse cx="22" cy="100" rx="6" ry="4.5" className="nose" />
            <path d="M20 108 Q26 116 34 110" className="mouth" />
            <ellipse cx="27" cy="113" rx="5" ry="3" className="mouth-open" />
          </g>
        </g>
        <g className="thinking">
          <circle cx="110" cy="28" r="5" />
          <circle cx="128" cy="20" r="6" />
          <circle cx="148" cy="14" r="7" />
        </g>
        <g className="zzz">
          <text x="140" y="40">
            z
          </text>
          <text x="155" y="26">
            z
          </text>
          <text x="172" y="12">
            z
          </text>
        </g>
      </svg>
    </div>
  );
}
