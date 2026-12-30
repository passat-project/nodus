/**
 * Визуальное представление компактной плашки переключения режима вставки (#2042).
 * Загружается лениво из `rich-text-paste-bar.tsx` только при появлении `offer !== null`,
 * чтобы не тянуть иконки и логику в стартовый чанк приложения.
 */
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { List, RemoveFormatting, Sparkles, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import type { PasteOffer, PasteOfferAction } from './rich-text-paste.js';

export interface RichTextPasteBarViewProps {
  offer: PasteOffer;
  onApply: (action: PasteOfferAction) => void;
  onDismiss: () => void;
  anchorRef?: RefObject<HTMLElement | null>;
  className?: string;
}

/** Отрисовывает компактную плашку над островком композера (через портал) или под полем ввода. */
export function RichTextPasteBarView({
  offer,
  onApply,
  onDismiss,
  anchorRef,
  className,
}: RichTextPasteBarViewProps) {
  const t = ui.richText;
  const notice =
    offer.kind === 'external-list'
      ? t.pasteExternalListNotice
      : offer.kind === 'raw-markdown'
        ? t.pasteMarkdownNotice
        : t.pasteRichNotice;

  const portalTarget =
    anchorRef?.current?.closest('form[data-mobile-keyboard-safe]')?.firstElementChild ?? null;
  const isFloating = portalTarget !== null;
  const bar = (
    <div
      role="status"
      aria-label={t.pasteBarLabel}
      data-testid="rt-paste-bar"
      className={cn(
        isFloating
          ? 'composer-panel-rise absolute bottom-full left-0 z-30 mb-1.5 flex w-max max-w-full flex-wrap items-center gap-1.5 rounded-2xl border border-border bg-popover px-3 py-1 text-xs text-muted-foreground shadow-sm dark:shadow-none'
          : 'flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground',
        className,
      )}
    >
      <span className="leading-snug">{notice}</span>
      <div className="flex flex-wrap items-center gap-1">
        {offer.kind === 'external-list' && offer.originalListHtml ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-2 text-xs text-foreground"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onApply('keep-list')}
          >
            <List className="size-[0.6rem] shrink-0" strokeWidth={1.75} aria-hidden />
            {t.pasteKeepAsList}
          </Button>
        ) : null}

        {offer.kind === 'raw-markdown' ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-2 text-xs text-foreground"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onApply('apply-markdown')}
          >
            <Sparkles className="size-[0.6rem] shrink-0" strokeWidth={1.75} aria-hidden />
            {t.pasteApplyMarkdown}
          </Button>
        ) : offer.plain ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-2 text-xs text-foreground"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onApply('plain')}
          >
            <RemoveFormatting className="size-[0.6rem] shrink-0" strokeWidth={1.75} aria-hidden />
            {t.pasteAsPlain}
          </Button>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t.pasteDismiss}
          title={t.pasteDismiss}
          className="size-6 text-muted-foreground hover:text-foreground"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onDismiss}
        >
          <X className="size-[0.6rem]" strokeWidth={1.75} aria-hidden />
        </Button>
      </div>
    </div>
  );

  return isFloating && portalTarget ? createPortal(bar, portalTarget) : bar;
}
