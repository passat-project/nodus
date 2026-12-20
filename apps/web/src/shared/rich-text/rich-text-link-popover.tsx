import type { Editor } from '@tiptap/react';
import { Link2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

const t = ui.richText;
/** Строгий белый список схем и внутренних ссылок; `/\` и `//` заблокированы (security-ревью #720). */
const ALLOWED_LINK_RE = /^(https?:\/\/|mailto:|tel:|\/(?![/\\])|\?cards=|#)/i;

/**
 * Поповер вставки/правки ссылки в rich-text редакторе (#720):
 * заменяет браузерный `window.prompt`, валидирует протоколы по белому списку
 * (защита от `javascript:`/`data:`) и поддерживает удаление ссылки.
 */
export function RichTextLinkPopover({
  editor,
  disabled = false,
  onOpenChange,
}: {
  editor: Editor | null;
  disabled?: boolean;
  /** Уведомляет плавающую панель о состоянии поповера, чтобы та не схлопнулась при потере фокуса редактором (W16-12). */
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState('');
  const [invalid, setInvalid] = useState(false);

  const active = Boolean(editor?.isActive('link'));

  const setOpenWithNotify = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };

  const handleOpenChange = (next: boolean) => {
    if (next && editor) {
      setHref((editor.getAttributes('link').href as string | undefined) ?? '');
      setInvalid(false);
    }
    setOpenWithNotify(next);
  };

  const apply = () => {
    if (!editor) return;
    const trimmed = href.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setOpenWithNotify(false);
      return;
    }
    const normalized = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed;
    if (!ALLOWED_LINK_RE.test(normalized)) {
      setInvalid(true);
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run();
    setOpenWithNotify(false);
  };

  const remove = () => {
    if (!editor) return;
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    setOpenWithNotify(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled || !editor}
          title={t.link}
          aria-label={t.link}
          onMouseDown={(event) => event.preventDefault()}
          className={cn(
            'flex size-7 items-center justify-center rounded-md text-foreground/80 transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40',
            active && 'bg-accent text-foreground',
          )}
        >
          <Link2 className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        onPointerDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onFocusOutside={(event) => {
          if (event.target instanceof HTMLElement && event.target.closest('.ProseMirror')) {
            event.preventDefault();
          }
        }}
        className="pointer-events-auto z-[90] w-72 rounded-xl border border-border bg-popover p-2.5 shadow-md"
      >
        <div className="space-y-2">
          <Input
            type="text"
            value={href}
            onChange={(event) => {
              setHref(event.target.value);
              setInvalid(false);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                apply();
              }
            }}
            placeholder={t.linkPrompt}
            className="h-8 text-xs"
          />
          {invalid ? <div className="text-label-xs text-danger">{t.linkInvalid}</div> : null}
          <div className="flex items-center justify-between gap-1.5">
            {active ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={remove}
                className="h-7 gap-1 px-2 text-xs text-danger hover:text-danger"
              >
                <Trash2 className="size-3" />
                {t.linkRemove}
              </Button>
            ) : (
              <span />
            )}
            <Button type="button" size="sm" onClick={apply} className="h-7 px-2.5 text-xs">
              {t.linkApply}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
