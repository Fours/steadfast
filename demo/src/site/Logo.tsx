// Steadfast's logo, inline so it takes the page's ink in light and dark: the journal mark and the
// outlined wordmark. The files in brand/ are the same drawing with the colours fixed.
import { LOGO_VIEW_BOX, WORDMARK_PATH } from './logo-paths.ts';

/**
 * The mark, in its 100-unit square: a journal's events as squares on a path, the last one, where
 * the run is now, in the accent. On light it has an ink ring, as brand/steadfast-logo.svg does.
 */
export function Mark() {
  return (
    <>
      <path
        d="M70 20H30V50H70V80H30"
        fill="none"
        stroke="currentColor"
        strokeWidth="8"
        strokeLinejoin="round"
      />
      <g fill="currentColor">
        <rect x="62" y="12" width="16" height="16" rx="3" />
        <rect x="22" y="12" width="16" height="16" rx="3" />
        <rect x="22" y="42" width="16" height="16" rx="3" />
        <rect x="62" y="42" width="16" height="16" rx="3" />
        <rect x="62" y="72" width="16" height="16" rx="3" />
      </g>
      <rect x="20" y="70" width="20" height="20" rx="4" className="logo-now" />
    </>
  );
}

/** The lockup: the mark, then "Steadfast". Its accessible name is "Steadfast". */
export function Logo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox={LOGO_VIEW_BOX} role="img" aria-label="Steadfast">
      <Mark />
      <path d={WORDMARK_PATH} fill="currentColor" />
    </svg>
  );
}
