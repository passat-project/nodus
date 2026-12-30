'use client';

import * as React from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';

import { cn } from '#lib/utils';
import { Button } from '#components/button';
import {
  isShellOrGlobalOverlayTarget,
  isTabScopedPortalContainer,
  usePortalContainer,
} from '#lib/portal-container';
import { useMobileSheetMode } from '#lib/use-mobile-sheet';
import { XIcon } from 'lucide-react';

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  container,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  const portalContainer = usePortalContainer();
  return (
    <DialogPrimitive.Portal
      data-slot="dialog-portal"
      container={container ?? portalContainer}
      {...props}
    />
  );
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'pointer-events-auto fixed inset-x-0 top-[var(--tab-portal-top,0px)] bottom-0 isolate z-[70] bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0',
        className,
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  overlay = true,
  animateOpen = true,
  mobileSheet = true,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
  /** Телефон (#1283): окно — нижний лист с действиями у края. `false` — своя раскладка. */
  mobileSheet?: boolean;
  /** Затемняющий задник окна. `false` — окно ПОВЕРХ окна (вложенный лист:
   *  родительское окно остаётся читаемым, второй blur его не съедает). */
  overlay?: boolean;
  /** Появление окна анимацией (fade/zoom). `false` — открывается сразу:
   *  окно-продолжение уже открытого окна (конфликт переназначения должности,
   *  #768) не должно читаться «призраком» второй анимации. Закрытие
   *  анимируется как обычно. */
  animateOpen?: boolean;
}) {
  // Колонка minmax(0,1fr): окно — grid, и без явного трека неявная колонка
  // `auto` растёт по min-content самого длинного значения (длинная марка,
  // название, URL) — поля и футер уезжают за max-width карточки (#615, тот же
  // класс, что #277). С minmax(0,1fr) длинный текст ужимается и обрезается
  // своим truncate, а не распирает окно.
  const isMobileViewport = useMobileSheetMode();
  const mobile = isMobileViewport && mobileSheet;
  const portalContainer = usePortalContainer();
  const tabScoped = isTabScopedPortalContainer(portalContainer);
  const {
    onOpenAutoFocus,
    onPointerDownOutside,
    onInteractOutside,
    onFocusOutside,
    onWheel,
    ...restProps
  } = props;
  return (
    <DialogPortal>
      {overlay ? <DialogOverlay /> : null}
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          // Потолок высоты — обязанность примитива (#694): без него окно выше
          // вьюпорта центрируется и симметрично вылезает сверху и снизу, футер
          // недостижим (задник фиксированный, страницу не поскроллить).
          // Окна с собственной сеткой задают max-h/overflow локально — merge
          // оставляет их классы (tailwind-merge: последний побеждает).
          'pointer-events-auto fixed top-1/2 left-1/2 z-[70] grid max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
          !overlay && 'overscroll-contain',
          animateOpen && 'data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95',
          className,
        )}
        onWheel={(event) => {
          // Вложенный Dialog без DialogOverlay не монтирует свой RemoveScroll, поэтому
          // родительский react-remove-scroll на document блокирует wheel вне своего дерева (#2072).
          if (!overlay) event.stopPropagation();
          onWheel?.(event);
        }}
        onPointerDownOutside={(event) => {
          // Вкладочный диалог не закрывается при клике по полосе вкладок или глобальному оверлею (#1992).
          if (tabScoped && isShellOrGlobalOverlayTarget(event.detail.originalEvent.target)) {
            event.preventDefault();
            return;
          }
          onPointerDownOutside?.(event);
        }}
        onInteractOutside={(event) => {
          if (tabScoped && isShellOrGlobalOverlayTarget(event.detail.originalEvent.target)) {
            event.preventDefault();
            return;
          }
          onInteractOutside?.(event);
        }}
        onFocusOutside={(event) => {
          if (tabScoped && isShellOrGlobalOverlayTarget(event.detail.originalEvent.target)) {
            event.preventDefault();
            return;
          }
          onFocusOutside?.(event);
        }}
        onOpenAutoFocus={
          onOpenAutoFocus ??
          (isMobileViewport
            ? (e) => {
                // На телефоне не выкидываем клавиатуру во время анимации открытия формы (включая
                // окна с `mobileSheet={false}` вроде создания задачи) — фокус на лист, ввод по тапу (#1283).
                e.preventDefault();
                if (e.currentTarget instanceof HTMLElement) {
                  e.currentTarget.focus({ preventScroll: true });
                }
              }
            : undefined)
        }
        {...restProps}
        data-mobile-form={mobile ? '' : undefined}
      >
        {children}
        {showCloseButton && !mobile && (
          <DialogPrimitive.Close data-slot="dialog-close" data-dialog-close-x="" asChild>
            <Button variant="ghost" className="absolute top-2 right-2" size="icon-sm">
              <XIcon />
              <span className="sr-only">Close</span>
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div data-slot="dialog-header" className={cn('flex flex-col gap-2', className)} {...props} />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  showCloseButton?: boolean;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        // Вердикт владельца 24.09: без горизонтального разделителя и
        // тонированной полосы — кнопки следуют за полями через отступ сетки.
        'flex flex-col-reverse gap-2 sm:flex-row sm:justify-end',
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-base leading-none font-medium', className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        'text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground',
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
