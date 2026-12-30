import * as React from 'react';
import { Tooltip as TooltipPrimitive } from 'radix-ui';

import { cn } from '#lib/utils';
import { useScopedOverlayOpen } from '#lib/overlay-scope';
import { portalTopInset, usePortalContainer } from '#lib/portal-container';

type TooltipCollisionPadding = React.ComponentProps<
  typeof TooltipPrimitive.Content
>['collisionPadding'];

/**
 * Поднимает верхний `collisionPadding` подсказки до кромки панели оболочки
 * (`topInset`): Radix сам сдвинет/перевернёт подсказку вниз, не заходя под
 * верхнюю панель окна (#2035). Остальные стороны и браузерный режим — без изменений.
 */
export function mergeTooltipTopPadding(
  padding: TooltipCollisionPadding,
  topInset: number,
): TooltipCollisionPadding {
  if (topInset <= 0) return padding;
  if (typeof padding === 'number') {
    return {
      top: Math.max(padding, topInset),
      right: padding,
      bottom: padding,
      left: padding,
    };
  }
  return { ...padding, top: Math.max(padding?.top ?? 0, topInset) };
}

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  );
}

/**
 * Тултип уважает `OverlayScope`: при сворачивании/закрытии правой панели
 * (`SidePanel`) портал подсказки сразу закрывается, а не висит поверх экрана
 * до следующего наведения (#1544).
 */
function Tooltip({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const scoped = useScopedOverlayOpen({ open, defaultOpen, onOpenChange });
  return (
    <TooltipPrimitive.Root
      data-slot="tooltip"
      {...props}
      open={scoped.open}
      onOpenChange={scoped.onOpenChange}
    />
  );
}

function TooltipTrigger({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
  className,
  sideOffset = 0,
  collisionPadding,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  const portalContainer = usePortalContainer();
  // Слои вкладки/просмотрщика в десктоп-оболочке лежат НИЖЕ панели окна
  // (`--tab-portal-top`), поэтому подсказка у верхней кромки не должна уходить
  // под неё — Radix сдвигает/переворачивает её вниз (#2035).
  const topInset = portalTopInset(portalContainer);
  return (
    <TooltipPrimitive.Portal container={portalContainer}>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={mergeTooltipTopPadding(collisionPadding, topInset)}
        className={cn(
          'pointer-events-auto z-[70] inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
          className,
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="z-50 size-[0.6rem] translate-y-[calc(-50%_-_0.125rem)] rotate-45 rounded-[0.125rem] bg-foreground fill-foreground" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
