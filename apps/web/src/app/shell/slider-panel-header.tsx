import type { ReactNode, RefObject } from 'react';
import { ArrowLeft, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { GlobalUtilities } from './global-utilities.js';

/**
 * Шапка карточки слайдера (`SliderPanel`): на десктопе — `X`, заголовок/слот,
 * действия и `GlobalUtilities`; на мобильном (`< 768px`, #1283) — `← Назад`,
 * safe-area сверху, растянутый заголовок и без десктопных утилит.
 */
export function SliderPanelHeader({
  id,
  title,
  subtitle,
  headerContent,
  headerActions,
  cardTopbar,
  isMobile,
  hasSourceRect,
  closing,
  closeButtonRef,
  onClose,
  onSetActionsHost,
}: {
  id: string;
  title?: ReactNode;
  /** Компактная подстрока под названием внутри `h-14` (например, хлебные крошки папок, #2068). */
  subtitle?: ReactNode;
  headerContent?: ReactNode;
  headerActions?: ReactNode;
  cardTopbar?: boolean;
  isMobile: boolean;
  hasSourceRect: boolean;
  closing: boolean;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onSetActionsHost: (el: HTMLDivElement | null) => void;
}) {
  return (
    <header
      data-card-topbar={cardTopbar ? 'true' : undefined}
      className={cn(
        'flex shrink-0 items-center gap-2',
        isMobile ? 'min-h-14 px-2' : 'h-14 pr-4 pl-3',
        '*:transition-opacity *:duration-100',
        (!cardTopbar || isMobile) && 'border-b border-border',
        hasSourceRect && !closing && 'content-fade',
        closing && '*:opacity-0',
      )}
    >
      <Button
        ref={closeButtonRef}
        variant="ghost"
        size="icon"
        className={cn('shrink-0 hover:bg-accent', isMobile && 'size-11')}
        onClick={onClose}
        aria-label={isMobile ? ui.common.back : ui.common.close}
      >
        {isMobile ? <ArrowLeft className="size-5" /> : <X />}
      </Button>
      {headerContent ??
        (title ? (
          subtitle ? (
            // `flex-1` нужен и на десктопе: иначе контейнер крошек сжимается по текущему
            // содержимому и схлопывает путь в `…` при повторных рендерах (фидбек #2068).
            <div className="flex min-w-0 flex-1 flex-col justify-center">
              <span
                id={`${id}-title`}
                className={cn(
                  'min-w-0 truncate leading-tight font-semibold text-foreground',
                  isMobile ? 'text-base' : 'text-lg',
                )}
              >
                {title}
              </span>
              {subtitle}
            </div>
          ) : (
            <span
              id={`${id}-title`}
              className={cn(
                'min-w-0 truncate font-semibold text-foreground',
                isMobile ? 'flex-1 text-base' : 'text-lg',
              )}
            >
              {title}
            </span>
          )
        ) : null)}
      <div ref={onSetActionsHost} className="flex shrink-0 items-center gap-1 empty:hidden">
        {headerActions}
      </div>
      {!isMobile ? (
        <div className="ml-auto flex shrink-0 items-center">
          <GlobalUtilities surface="card" />
        </div>
      ) : null}
    </header>
  );
}
