import { useId } from 'react';

/**
 * Praxon's own icon, the same one the MyRAYPA navbar shows: a white «P» on an indigo-violet gradient whose leg dissolves into a
 * diagonal of dots. It carries its own colours (no theme), so it reads the same everywhere. Size it with className.
 * The browser tab uses the same drawing as a file (assets/praxon-icon.svg).
 */
export default function PraxonIcon({ className = 'size-7', ...props }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const bg = `px-bg-${id}`;
  const dot = `px-dot-${id}`;
  return (
    <svg viewBox="0 0 32 32" className={`shrink-0 ${className}`} role="img" aria-label="Praxon" {...props}>
      <defs>
        <linearGradient id={bg} x1="4" y1="2" x2="28" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#6366f1" />
          <stop offset="0.55" stopColor="#7c3aed" />
          <stop offset="1" stopColor="#c026d3" />
        </linearGradient>
        <linearGradient id={dot} x1="16" y1="19" x2="25" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#67e8f9" />
          <stop offset="1" stopColor="#f0abfc" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${bg})`} />
      <path d="M2 9a7 7 0 0 1 7-7h14a7 7 0 0 1 7 7v1C20 8 10 12 2 14z" fill="#fff" opacity="0.1" />
      <path d="M11 24V7.5h6.4a4.8 4.8 0 0 1 0 9.6H11" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16.6" cy="20" r="0.9" fill={`url(#${dot})`} opacity="0.55" />
      <circle cx="19.2" cy="22.5" r="1.15" fill={`url(#${dot})`} opacity="0.75" />
      <circle cx="21.7" cy="25" r="1.45" fill={`url(#${dot})`} opacity="0.9" />
      <circle cx="24" cy="27.3" r="1.75" fill={`url(#${dot})`} />
    </svg>
  );
}
