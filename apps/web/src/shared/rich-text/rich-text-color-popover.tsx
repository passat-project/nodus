import type { Editor } from '@tiptap/react';
import { Check, Palette } from 'lucide-react';
import { useState } from 'react';
import { RICH_TEXT_COLORS, ui, type RichTextColor } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

const t = ui.richText;

/**
 * Поповер выбора цвета текста и выделения маркером по модели Notion (ADR-0063, #720).
 * Содержит 7 семантических оттенков из дизайн-токенов обеих тем + сброс.
 * Кнопки используют `onMouseDown(e.preventDefault())`, чтобы не сбрасывать выделение текста.
 */
export function RichTextColorPopover({
  editor,
  disabled = false,
  compact = false,
  onOpenChange,
}: {
  editor: Editor | null;
  disabled?: boolean;
  /** Компактный размер триггера для плавающей панели (size-7 вместо size-7.5). */
  compact?: boolean;
  /** Уведомляет плавающую панель о состоянии поповера (W16-12). */
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };

  const activeColor =
    (editor?.getAttributes('nodusTextColor').tone as RichTextColor | undefined) ?? null;
  const activeBg =
    (editor?.getAttributes('nodusHighlight').tone as RichTextColor | undefined) ?? null;

  const pickColor = (tone: RichTextColor | null) => {
    if (!editor) return;
    if (tone === null) editor.chain().focus().unsetTextColor().run();
    else editor.chain().focus().setTextColor(tone).run();
    handleOpenChange(false);
  };

  const pickHighlight = (tone: RichTextColor | null) => {
    if (!editor) return;
    if (tone === null) editor.chain().focus().unsetHighlight().run();
    else editor.chain().focus().setHighlight(tone).run();
    handleOpenChange(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled || !editor}
          title={t.colorMenu}
          aria-label={t.colorMenu}
          onMouseDown={(event) => event.preventDefault()}
          className={cn(
            'relative flex items-center justify-center rounded-md text-foreground/80 transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40',
            compact ? 'size-7' : 'size-7',
            (activeColor || activeBg) && 'bg-accent text-foreground',
          )}
        >
          <span
            data-rt-color={activeColor ?? undefined}
            data-rt-bg={activeBg ?? undefined}
            className="flex size-5 items-center justify-center rounded text-[13px] font-semibold"
          >
            {activeColor || activeBg ? 'A' : <Palette className="size-3.5" />}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        onPointerDown={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onFocusOutside={(event) => {
          if (event.target instanceof HTMLElement && event.target.closest('.ProseMirror')) {
            event.preventDefault();
          }
        }}
        className="pointer-events-auto z-[90] w-56 rounded-xl border border-border bg-popover p-2.5 shadow-md"
      >
        <div className="space-y-3">
          <div>
            <div className="mb-2 text-label-xs font-medium text-muted-foreground">
              {t.textColorHeading}
            </div>
            <div className="grid grid-cols-8 place-items-center gap-1">
              <button
                type="button"
                title={t.colorDefault}
                aria-label={t.colorDefault}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickColor(null)}
                className={cn(
                  'flex size-5 items-center justify-center rounded-full bg-foreground text-background transition-transform hover:scale-110',
                  activeColor === null && 'ring-2 ring-primary ring-offset-1 ring-offset-popover',
                )}
              >
                {activeColor === null ? <Check className="size-3" strokeWidth={2.5} /> : null}
              </button>
              {RICH_TEXT_COLORS.map((tone) => (
                <button
                  key={`c-${tone}`}
                  type="button"
                  title={t.colors[tone]}
                  aria-label={`${t.textColorHeading}: ${t.colors[tone]}`}
                  data-rt-swatch={tone}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickColor(tone)}
                  className={cn(
                    'flex size-5 items-center justify-center rounded-full text-white transition-transform hover:scale-110',
                    activeColor === tone && 'ring-2 ring-primary ring-offset-1 ring-offset-popover',
                  )}
                >
                  {activeColor === tone ? <Check className="size-3" strokeWidth={2.5} /> : null}
                </button>
              ))}
            </div>
          </div>

          <div className="border-t border-border pt-2.5">
            <div className="mb-2 text-label-xs font-medium text-muted-foreground">
              {t.highlightHeading}
            </div>
            <div className="grid grid-cols-8 place-items-center gap-1">
              <button
                type="button"
                title={t.highlightNone}
                aria-label={t.highlightNone}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickHighlight(null)}
                className={cn(
                  'relative flex size-5.5 items-center justify-center overflow-hidden rounded-md border border-border bg-card transition-transform hover:scale-110',
                  activeBg === null && 'ring-2 ring-primary ring-offset-1 ring-offset-popover',
                )}
              >
                <span aria-hidden className="h-[1.5px] w-5 -rotate-45 bg-destructive/75" />
              </button>
              {RICH_TEXT_COLORS.map((tone) => (
                <button
                  key={`bg-${tone}`}
                  type="button"
                  title={t.colors[tone]}
                  aria-label={`${t.highlightHeading}: ${t.colors[tone]}`}
                  data-rt-bg-swatch={tone}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickHighlight(tone)}
                  className={cn(
                    'flex size-5.5 items-center justify-center rounded-md border border-border/70 text-foreground transition-transform hover:scale-110',
                    activeBg === tone && 'ring-2 ring-primary ring-offset-1 ring-offset-popover',
                  )}
                >
                  {activeBg === tone ? <Check className="size-3" strokeWidth={2.5} /> : null}
                </button>
              ))}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
