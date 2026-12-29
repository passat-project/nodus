import * as React from 'react';
import { HoverCard as HoverCardPrimitive } from 'radix-ui';

import { cn } from '#lib/utils';
import { useScopedOverlayOpen } from '#lib/overlay-scope';
import { usePortalContainer } from '#lib/portal-container';

/**
 * Карточка быстрого предпросмотра при наведении (`HoverCard`) — плавающая панель
 * метаданных для инлайн-ссылок на сущности (задачи, письма и др.).
 * Не требует внешнего провайдера; стиль повторяет `PopoverContent` темы «Инструмент».
 */
function HoverCard({
  open,
  defaultOpen,
  onOpenChange,
  openDelay = 350,
  closeDelay = 120,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Root>) {
  const scoped = useScopedOverlayOpen({ open, defaultOpen, onOpenChange });
  return (
    <HoverCardPrimitive.Root
      data-slot="hover-card"
      openDelay={openDelay}
      closeDelay={closeDelay}
      {...props}
      open={scoped.open}
      onOpenChange={scoped.onOpenChange}
    />
  );
}

/** Элемент-триггер карточки предпросмотра. */
function HoverCardTrigger({ ...props }: React.ComponentProps<typeof HoverCardPrimitive.Trigger>) {
  return <HoverCardPrimitive.Trigger data-slot="hover-card-trigger" {...props} />;
}

/** Плавающее содержимое карточки предпросмотра с клампом в viewport на стороне Radix. */
function HoverCardContent({
  className,
  align = 'start',
  side = 'top',
  sideOffset = 6,
  collisionPadding = 8,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Content>) {
  const portalContainer = usePortalContainer();
  return (
    <HoverCardPrimitive.Portal container={portalContainer}>
      <HoverCardPrimitive.Content
        data-slot="hover-card-content"
        align={align}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          'pointer-events-auto z-[70] w-80 max-w-[calc(100vw-1rem)] origin-(--radix-hover-card-content-transform-origin) rounded-xl bg-popover p-3 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
          className,
        )}
        {...props}
      />
    </HoverCardPrimitive.Portal>
  );
}

export { HoverCard, HoverCardTrigger, HoverCardContent };
