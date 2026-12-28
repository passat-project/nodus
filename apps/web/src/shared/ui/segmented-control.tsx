import { cn } from '@nodus/ui/lib/utils';

/**
 * Сегментированный переключатель — ОДИН примитив на всё приложение.
 *
 * Радиусы вложенных поверхностей концентрические: внутренний = внешний −
 * отступ − рамка. Иначе внутренняя кнопка выглядит «пилюлей» при квадратной
 * рамке (замечание владельца 25.10.2026). Формула — в CSS-переменных, чтобы
 * масштаб интерфейса (`--ui-scale`) не рассинхронизировал px:
 *   внешний  var(--radius-lg)            = 10px
 *   отступ   0.125rem                     = 2px (при scale 1.25 — 2.5px)
 *   рамка    1px
 *   внутренний calc(внешний − отступ − 1px)
 */
export const SEGMENTED_OUTER_RADIUS = 'var(--radius-lg)';
export const SEGMENTED_PADDING = '0.125rem';
export const SEGMENTED_BORDER = '1px';
export const SEGMENTED_INNER_RADIUS = `calc(${SEGMENTED_OUTER_RADIUS} - ${SEGMENTED_PADDING} - ${SEGMENTED_BORDER})`;

/**
 * Активный сегмент-«пилюля» (#664): единый класс на токенах
 * `--segmented-active`. В светлой теме это прежняя ступень accent (вид не
 * меняется), в тёмной — primary (accent #1B1B1F на поповере #17171A даёт
 * 1.04:1 и сливается). Литерал `bg-accent text-foreground` в вызовах больше
 * не писать: он снова разъедет темы.
 */
export const SEGMENTED_ACTIVE_TONAL = 'bg-segmented-active text-segmented-active-foreground';

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  disabled,
  ariaLabel,
  className,
  activeClassName,
  size = 'md',
  layout = 'flex',
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  /** Активный сегмент: по умолчанию primary; тональные «пилюли» —
   *  SEGMENTED_ACTIVE_TONAL (светлая — accent, тёмная — primary, #664). */
  activeClassName?: string;
  /** sm — компактные переключатели шапок (высота 24px), md — 36px. */
  size?: 'sm' | 'md';
  /** grid — равные сегменты по ширине САМОЙ ДЛИННОЙ подписи (w-max):
   *  длинные подписи («Управленческая») не обрезаются в узкой шапке. */
  layout?: 'flex' | 'grid';
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        layout === 'grid' ? 'grid w-max auto-cols-fr grid-flow-col' : 'flex',
        'min-w-0 border border-border',
        className,
      )}
      style={{ borderRadius: SEGMENTED_OUTER_RADIUS, padding: SEGMENTED_PADDING }}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          style={{ borderRadius: SEGMENTED_INNER_RADIUS }}
          className={cn(
            // Фиксированная чётная высота: text-box-trim обнуляет padding-top,
            // поэтому вертикальные py-* здесь давали перекос и сжатие (#1195).
            // Без truncate: сегмент не обрезается, а overflow:hidden + text-box-trim срезает хвосты букв (#1978).
            'inline-flex min-w-0 flex-1 items-center justify-center whitespace-nowrap optical-center text-xs transition-colors',
            size === 'sm' ? 'h-[1.2rem] px-2' : 'h-[1.8rem] px-2',
            value === option.value
              ? (activeClassName ?? 'bg-primary text-primary-foreground')
              : 'text-muted-foreground hover:bg-accent',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
