import type { ReactNode } from 'react';

/** Точка статуса на фиолетовом поле плашки (#1049): яркие оригиналы
 *  semantic-цветов — насыщенный primary глушит тёмные theme-варианты,
 *  поэтому здесь светлые green/amber, читаемые на фиолетовом в обеих темах. */
export function StatusDot({ paused }: { paused: boolean }) {
  return (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-full"
      style={{ background: paused ? '#facc15' : '#4ade80' }}
    />
  );
}

export function PlayGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={className} fill="currentColor">
      <path d="M4.5 2.7c0-.8.87-1.3 1.56-.87l8 5.3c.65.43.65 1.3 0 1.74l-8 5.3c-.69.43-1.56-.07-1.56-.87V2.7z" />
    </svg>
  );
}

export function PauseGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={className} fill="currentColor">
      <rect x="3.5" y="2.5" width="3" height="11" rx="0.75" />
      <rect x="9.5" y="2.5" width="3" height="11" rx="0.75" />
    </svg>
  );
}

export function StopGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={className} fill="currentColor">
      <rect x="3" y="3" width="10" height="10" rx="1.5" />
    </svg>
  );
}

export function ChevronGlyph({ className, right }: { className?: string; right: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={right ? undefined : { transform: 'scaleX(-1)' }}
    >
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

/** Кнопка действия пилюли на primary-поле: ховер — белая вуаль, не theme-accent
 *  (тот рассчитан на карточный фон и на фиолетовом почти не виден). */
export function PlateButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-white/75 transition-colors hover:bg-white/15 hover:text-white"
    >
      {children}
    </button>
  );
}
