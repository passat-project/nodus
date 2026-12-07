import type { ComponentProps, ReactNode } from 'react';

import { cn } from '#lib/utils';

/**
 * Единый счётчик портала (#1195): компактный слегка вытянутый прямоугольничек
 * без лишних боковых зазоров у одиночной цифры (вкладки, колокольчик, рейка,
 * список бесед, кнопки). `optical-center` центрирует цифры Onest/JetBrains Mono.
 */

const tones = {
  danger: 'bg-danger text-danger-foreground',
  /** Контурный акцентный счётчик (вкладки топбара, список бесед). */
  dangerOutline: 'border border-danger/45 bg-transparent text-danger',
  primary: 'bg-primary text-primary-foreground',
  // muted-foreground на bg-muted даёт 4.35:1 — ниже AA для цифр; secondary
  // foreground держит 8.06:1 в обеих темах.
  muted: 'bg-muted text-secondary-foreground',
  secondary: 'bg-secondary text-secondary-foreground',
  bubble: 'bg-bubble-out text-bubble-out-foreground',
} as const;

const sizes = {
  xs: 'h-[0.875rem] min-w-[0.75rem] px-[3px] text-[10px]',
  sm: 'h-4 min-w-[0.875rem] px-1 text-[11px]',
  md: 'h-[1.125rem] min-w-4 px-1 text-xs',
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
        'inline-flex shrink-0 items-center justify-center rounded font-mono font-semibold tabular-nums select-none',
        icon && 'gap-1',
        sizes[size],
        tones[tone],
        className,
      )}
      {...props}
    >
      {icon}
      {/* Внутренний блочный flex-item: по CSS Inline 3 text-box-trim работает на
          block/inline-боксе, но не на flex-контейнере — так Onest центрируется ровно. */}
      <span className="optical-center">
        {prefix}
        {display}
      </span>
    </span>
  );
}

export type CountBadgeTone = keyof typeof tones;
export type CountBadgeSize = keyof typeof sizes;
