/**
 * Монохромный знак продукта Nodus для панели экрана подключения (#1505):
 * гексагональный узел с тремя балками (мастер `docs/design/logo/Nodus_иконка.svg`,
 * плотный viewBox 1-в-1 с `apps/web/src/app/shell/logo-icon.tsx`, чтобы переход от
 * экрана подключения к шапке портала был визуально бесшовным).
 */
export function LogoIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="5.65 0.775 52.7 52.7" className={className} aria-hidden="true">
      <g stroke="currentColor" strokeWidth={3} fill="none" strokeLinecap="round">
        <line x1="32" y1="22.5" x2="32" y2="13" />
        <line x1="22.91" y1="38.25" x2="14.68" y2="43" />
        <line x1="41.09" y1="38.25" x2="49.32" y2="43" />
        <polygon points="32,26 38.06,29.5 38.06,36.5 32,40 25.94,36.5 25.94,29.5" />
      </g>
      <g fill="currentColor">
        <circle cx="32" cy="9.5" r="4.5" />
        <circle cx="11.65" cy="44.75" r="4.5" />
        <circle cx="52.35" cy="44.75" r="4.5" />
      </g>
    </svg>
  );
}
