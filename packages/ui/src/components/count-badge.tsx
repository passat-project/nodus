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
  // В светлой теме `bg-muted` (#edebe8) чётко отделяется от `#fbfaf9` карточки;
  // в тёмной теме `--muted` (#141416) почти сливается с `--card` (#121214),
  // поэтому для dark поднимаем плашку на `foreground/15` (~#323234) с чистым текстом.
  muted: 'bg-muted text-secondary-foreground dark:bg-foreground/15 dark:text-foreground',
  secondary: 'bg-secondary text-secondary-foreground',
  bubble: 'bg-bubble-out text-bubble-out-foreground',
} as const;

// Размеры в px соразмерно px-типографике (globals.css): при --ui-scale 1.25
// бейджи не раздуваются в огромные квадраты, а (высота - 7px глиф 10px) всегда
// чётная (и с border 2px, и без него) — сверху и снизу строго равный отступ.
const sizes = {
  xs: 'h-[15px] min-w-[15px] px-[3.5px] text-[10px]',
  sm: 'h-[17px] min-w-[15px] px-[4px] text-[10px]',
  md: 'h-[20px] min-w-[18px] px-[5px] text-[12px]',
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
