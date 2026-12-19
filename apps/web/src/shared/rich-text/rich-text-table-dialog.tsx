import type { ReactNode } from 'react';
import { Check, Copy, WrapText, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

const t = ui.richText;

export interface RichTextTableDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sizeLabel: string;
  hasDims: boolean;
  stickyFirstCol: boolean;
  wrapCells: boolean;
  onToggleWrap: () => void;
  copied: boolean;
  onCopy: () => void;
  children?: ReactNode;
}

/**
 * Полноэкранное окно просмотра широкой/длинной Markdown-таблицы (ленивый чанк,
 * не раздувает стартовый бандл и не монтируется для каждой таблицы в ленте).
 */
export function RichTextTableDialog({
  open,
  onOpenChange,
  sizeLabel,
  hasDims,
  stickyFirstCol,
  wrapCells,
  onToggleWrap,
  copied,
  onCopy,
  children,
}: RichTextTableDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        mobileSheet={false}
        aria-describedby={undefined}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        className="flex max-h-[88vh] w-[min(96vw,78rem)] max-w-none flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-[min(96vw,78rem)]"
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
          <div className="flex min-w-0 items-baseline gap-2">
            <DialogTitle className="text-[15px] font-semibold text-foreground">
              {t.table}
            </DialogTitle>
            {hasDims ? (
              <span className="font-mono text-[12px] text-muted-foreground tabular-nums">
                {sizeLabel}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="default"
              aria-pressed={wrapCells}
              onClick={onToggleWrap}
              className={cn('gap-1.5 whitespace-nowrap', wrapCells && 'bg-accent text-foreground')}
            >
              <WrapText className="size-[0.8rem]" aria-hidden />
              <span className="optical-center">{wrapCells ? t.tableWrapOn : t.tableWrapOff}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="default"
              onClick={onCopy}
              className="gap-1.5 whitespace-nowrap"
            >
              {copied ? (
                <Check className="size-[0.8rem]" aria-hidden />
              ) : (
                <Copy className="size-[0.8rem]" aria-hidden />
              )}
              <span className="optical-center">{copied ? t.tableCopied : t.tableCopy}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => onOpenChange(false)}
              title={t.tableClose}
              aria-label={t.tableClose}
              className="size-8 shrink-0"
            >
              <X className="size-[0.8rem]" aria-hidden />
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto" data-no-swipe="">
          <table
            className={cn(
              'rt-table rt-table-expanded w-max min-w-full border-collapse text-[13px]',
              stickyFirstCol && 'rt-table-sticky-first',
              !wrapCells && 'rt-table-nowrap',
            )}
          >
            {children}
          </table>
        </div>
      </DialogContent>
    </Dialog>
  );
}
