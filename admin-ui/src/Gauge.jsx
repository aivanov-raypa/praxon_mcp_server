import { useEffect, useState } from 'react';

const point = (r, deg) => [100 + r * Math.cos((deg * Math.PI) / 180), 100 + r * Math.sin((deg * Math.PI) / 180)];

/**
 * The app's RingGaugeView: a thin ring with 60 graduation marks that shows how much of a limit is used. The arc settles in
 * 700 ms; it turns amber from 70 % and red from 90 %. Without a limit (`max` 0) it shows only the track.
 */
export default function Gauge({ value, max, label, caption }) {
  const fraction = max ? Math.min(1, Math.max(0, value / max)) : 0;
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const t = requestAnimationFrame(() => setShown(fraction));
    return () => cancelAnimationFrame(t);
  }, [fraction]);
  const color = fraction >= 0.9 ? 'text-alert' : fraction >= 0.7 ? 'text-warn' : 'text-accent';
  const ticks = Array.from({ length: 60 }, (_, i) => {
    const deg = i * 6 - 90;
    const len = i % 5 === 0 ? 7 : 3.5;
    return { a: point(96, deg), b: point(96 - len, deg), i };
  });
  return (
    <figure className={`mx-auto w-full max-w-52 ${color}`} aria-label={`${label}: ${caption}`}>
      <svg viewBox="0 0 200 200" className="w-full" aria-hidden>
        {ticks.map((t) => (
          <line key={t.i} x1={t.a[0].toFixed(2)} y1={t.a[1].toFixed(2)} x2={t.b[0].toFixed(2)} y2={t.b[1].toFixed(2)} className="stroke-off" strokeWidth="1" />
        ))}
        <circle cx="100" cy="100" r="80" fill="none" className="stroke-line" strokeWidth="3" />
        {max > 0 && shown > 0 && <circle cx="100" cy="100" r="80" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" pathLength="100" strokeDasharray={`${shown * 100} 100`} transform="rotate(-90 100 100)" style={{ transition: 'stroke-dasharray 700ms cubic-bezier(0.333, 0.667, 0.667, 1)' }} />}
        <text x="100" y="105" textAnchor="middle" className="fill-ink font-display" fontSize="30" fontWeight="300">
          {label}
        </text>
        <text x="100" y="122.5" textAnchor="middle" className="fill-muted font-mono uppercase" fontSize="10" letterSpacing="1">
          {caption}
        </text>
      </svg>
    </figure>
  );
}
