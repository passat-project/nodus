import * as React from 'react';
import { Popover as PopoverPrimitive } from 'radix-ui';

import { cn } from '#lib/utils';
import { useMobileSheetMode } from '#lib/use-mobile-sheet';
import { useScopedOverlayOpen } from '#lib/overlay-scope';
import { usePortalContainer } from '#lib/portal-container';

/**
 * Поповер — плавающая панель у триггера (панель фильтров и т.п.): тот же
 * визуальный язык, что у DropdownMenu/ContextMenu (консистентность меню
 * портала). Позиционирование и кламп в viewport — на стороне Radix.
 * Уважает `OverlayScope`: при закрытии родительской панели портал скрывается.
 */
function Popover({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  const scoped = useScopedOverlayOpen({ open, defaultOpen, onOpenChange });
  return (
    <PopoverPrimitive.Root
      data-slot="popover"
      open={scoped.open}
      onOpenChange={scoped.onOpenChange}
      {...props}
    />
  );
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

/** Якорь без поведения триггера: панель открывается управляемо (фокус в
 *  поисковой строке фильтра — модель Битрикс24, клик НЕ тогглит). */
function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

function PopoverContent({
  className,
  align = 'start',
  sideOffset = 6,
  collisionPadding = 8,
  mobileSheet = true,
  onWheel,
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & {
  /** Телефон (#1283): поповер — нижний лист. `false` — подсказки у каретки. */
  mobileSheet?: boolean;
}) {
  const sheet = useMobileSheetMode() && mobileSheet;
  const portalContainer = usePortalContainer();
  return (
    <PopoverPrimitive.Portal container={portalContainer}>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        data-mobile-sheet={sheet ? 'true' : undefined}
        sideOffset={sheet ? 0 : sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          'pointer-events-auto z-[70] w-72 origin-(--radix-popover-content-transform-origin) overscroll-contain rounded-xl bg-popover p-3 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
          sheet && 'flex flex-col overflow-y-auto px-3 pt-0',
          className,
        )}
        onWheel={(event) => {
          // Поповер через Portal поверх модального Dialog лежит вне дерева DialogContent —
          // останавливаем всплытие wheel, чтобы react-remove-scroll родителя не глушил скролл (#2072).
          event.stopPropagation();
          onWheel?.(event);
        }}
        {...props}
      >
        {sheet ? (
          <span
            aria-hidden
            className="mx-auto mt-2 mb-2 h-1 w-10 shrink-0 rounded-full bg-border"
          />
        ) : null}
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}

export { Popover, PopoverTrigger, PopoverAnchor, PopoverContent };
