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
        isMobile ? 'min-h-14 px-2 pt-[env(safe-area-inset-top,0px)]' : 'h-14 pr-4 pl-3',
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
          <span
            id={`${id}-title`}
            className={cn(
              'min-w-0 truncate font-semibold text-foreground',
              isMobile ? 'flex-1 text-base' : 'text-lg',
            )}
          >
            {title}
          </span>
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
