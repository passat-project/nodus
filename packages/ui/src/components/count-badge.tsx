import type { ComponentProps, ReactNode } from 'react';

import { cn } from '#lib/utils';

/**
 * Счётчик-пилюля портала (#1195): цифры в шапках, колокольчике, рейке,
 * вкладках. Единый размерный и тональный калибр вместо самописных `<span>`;
 * `optical-center` центрирует цифры Onest/JetBrains Mono оптически.
 */

const tones = {
  danger: 'bg-danger text-danger-foreground',
  primary: 'bg-primary text-primary-foreground',
  // muted-foreground на bg-muted даёт 4.35:1 — ниже AA для цифр; secondary
  // foreground держит 8.06:1 в обеих темах.
  muted: 'bg-muted text-secondary-foreground',
  secondary: 'bg-secondary text-secondary-foreground',
  bubble: 'bg-bubble-out text-bubble-out-foreground',
} as const;

const sizes = {
  xs: 'h-[0.9rem] min-w-[0.9rem] px-1 text-[10px]',
  sm: 'h-[1rem] min-w-[1rem] px-1 text-[11px]',
  md: 'h-[1.2rem] min-w-[1.2rem] px-1.5 text-xs',
} as const;

export function CountBadge({
  count,
  tone = 'danger',
  size = 'sm',
  className,
  icon,
  max = 99,
  prefix,
  ...props
}: Omit<ComponentProps<'span'>, 'children'> & {
  /** Число; по умолчанию > 99 отображается как «99+». */
  count: number;
  tone?: keyof typeof tones;
  size?: keyof typeof sizes;
  /** Опциональная иконка перед цифрой (например, «команда»). */
  icon?: ReactNode;
  /** Порог обрезки: `null` — показывать реальное число без «+». */
  max?: number | null;
  /** Префикс перед числом (например, «+» у «+N участников»). */
  prefix?: string;
}) {
  const display = max === null ? String(count) : count > max ? `${max}+` : String(count);
  return (
    <span
      data-slot="count-badge"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-4xl font-mono font-semibold tabular-nums select-none optical-center',
        icon && 'gap-1',
        sizes[size],
        tones[tone],
        className,
      )}
      {...props}
    >
      {icon}
      {prefix}
      {display}
    </span>
  );
}

export type CountBadgeTone = keyof typeof tones;
export type CountBadgeSize = keyof typeof sizes;
