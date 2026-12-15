import { useEffect, useState } from 'react';

import { useShellStore } from './shell-store.js';

/** Цветовые стопы бесшовного моно-градиента в семье `--primary` (0% === 100%, без рывков). */
const LIGHT_STOPS: readonly (readonly [string, string])[] = [
  ['0%', '#3641ad'],
  ['32%', '#4b57c8'],
  ['50%', '#7f8cf2'],
  ['68%', '#4b57c8'],
  ['100%', '#3641ad'],
];

const DARK_STOPS: readonly (readonly [string, string])[] = [
  ['0%', '#4e59be'],
  ['32%', '#6a78e6'],
  ['50%', '#a5b0ff'],
  ['68%', '#6a78e6'],
  ['100%', '#4e59be'],
];

/**
 * Скрытый SVG-градиент `#nodus-urgent-rail-grad` для иконки и молнии срочного модуля
 * на главной левой рейке (#1566): плавно переливается в палитре фирменного `--primary`
 * без рывков; при `prefers-reduced-motion: reduce` остаётся статичным градиентом.
 */
export function UrgentRailGradient() {
  const theme = useShellStore((s) => s.theme);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const stops = theme === 'dark' ? DARK_STOPS : LIGHT_STOPS;

  return (
    <svg
      aria-hidden
      width="0"
      height="0"
      className="pointer-events-none fixed size-0 overflow-hidden"
    >
      <defs>
        <linearGradient
          id="nodus-urgent-rail-grad"
          x1="0"
          y1="0"
          x2="2"
          y2="0"
          spreadMethod="repeat"
        >
          {stops.map(([offset, color]) => (
            <stop key={offset} offset={offset} stopColor={color} />
          ))}
          {!reducedMotion ? (
            <>
              <animate attributeName="x1" values="0;2" dur="2.6s" repeatCount="indefinite" />
              <animate attributeName="x2" values="2;4" dur="2.6s" repeatCount="indefinite" />
            </>
          ) : null}
        </linearGradient>
      </defs>
    </svg>
  );
}
