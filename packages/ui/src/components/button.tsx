import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';

import { cn } from '#lib/utils';

const buttonVariants = cva(
  // Оптическое центрирование подписи — утилита optical-center
  // (text-box-trim: trim-both + text-box-edge: cap alphabetic, без поддержки —
  // fallback padding-top:1px). Пиксельный скан /dev/ui dpr=3, обе темы
  // (03.12.2026): перекос ≤ 1px; ручные pt-[1px]/leading-none по месту больше
  // не нужны и запрещены каноном. Методика замера — .agents/skills/nodus-ui-style
  // (инсет 6px от края-ореола, иначе скан врёт «0/0»).
  // Практики: shadcn #10481, MUI #29965. Все кнопки портала — через примитив.
  // БЕЗ `[&_svg]:block`: прямые дети `<svg>` в `inline-flex` и так блочные,
  // а `[&_svg]:block` со специфичностью (0,1,1) перебивает `hidden` и
  // контейнерные/брейкпоинт-классы скрытия на иконках (двойные иконки в тулбарах).
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding optical-center text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          // БЕЗ тени: канон «Плоско» (SKILL.md §3) + Exa-research 12.09.2026 —
          // жёсткие offset-тени без blur — признак нео-брутализма, для
          // enterprise B2B противопоказаны; элевация кнопки — заливкой.
          'bg-primary text-primary-foreground hover:bg-primary-hover',
        outline:
          'border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50',
        secondary:
          'bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground',
        ghost:
          // В покое — чистый текст/иконка без рамки и заливки; по ховеру — мягкая подсветка
          // с аккуратной границей (вердикт владельца 10.12.2026; базовый класс уже держит `border-transparent`).
          'hover:border-border hover:bg-muted/60 hover:text-foreground aria-expanded:border-border aria-expanded:bg-muted/60 aria-expanded:text-foreground dark:hover:border-border dark:hover:bg-muted/50',
        destructive:
          'bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default:
          'h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-[0.6rem]",
        sm: "h-[1.8rem] gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-body-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-[0.8rem]",
        lg: 'h-[2.2rem] gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        icon: 'size-8',
        'icon-xs':
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-[0.6rem]",
        'icon-sm':
          "size-[1.8rem] rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-[0.8rem]",
        'icon-lg': 'size-[2.2rem]',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
