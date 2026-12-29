import { useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { createPortal } from 'react-dom';
import { Bold, Code, Heading2, Heading3, Italic, Strikethrough, Underline } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { usePortalContainer } from '@nodus/ui/lib/portal-container';
import { cn } from '@nodus/ui/lib/utils';

import { RichTextColorPopover } from './rich-text-color-popover.js';
import { RichTextLinkPopover } from './rich-text-link-popover.js';
import { measureSelectionBox } from './rich-text-selection-rect.js';

const t = ui.richText;

interface BubblePos {
  top: number;
  left: number;
  placement: 'top' | 'bottom';
}

/**
 * Вычисляет позицию плавающей панели над активным текстовым выделением (#720):
 * - при `placement='top'` верхняя кромка привязывается через `translateY(-100%)`
 *   на 12px выше выделения — реальный масштаб UI (×1.25) не сдвигает панель на буквы;
 * - рендерится порталом в контейнере области (или `document.body`), чтобы `transform` модального окна не ломал `fixed`.
 */
function computeBubblePos(editor: Editor, widthPx: number): BubblePos | null {
  if (!editor.isFocused) return null;
  const { selection } = editor.state;
  if (selection.empty || editor.isActive('codeBlock')) return null;
  const selectedText = editor.state.doc.textBetween(selection.from, selection.to, '');
  if (!selectedText.trim()) return null;

  try {
    const box = measureSelectionBox(editor);
    if (!box) return null;
    const centerX = (box.left + box.right) / 2;
    const minLeft = 12;
    const maxLeft =
      typeof window !== 'undefined' ? Math.max(minLeft, window.innerWidth - widthPx - 12) : 600;
    const topAnchor = box.top - 12;
    const fitsAbove = topAnchor >= 56;
    return {
      top: fitsAbove ? topAnchor : box.bottom + 12,
      left: Math.min(maxLeft, Math.max(minLeft, centerX - widthPx / 2)),
      placement: fitsAbove ? 'top' : 'bottom',
    };
  } catch {
    return null;
  }
}

/**
 * Плавающая панель быстрого форматирования при выделении текста (модель Notion/Telegram, #720).
 * Работает и в композере чата, и в описаниях задач/проектов, и в БЗ.
 */
export function RichTextBubbleMenu({
  editor,
  showHeadings = false,
}: {
  editor: Editor | null;
  /** Показывать кнопки заголовков H2/H3 (для описаний/документов, не для чата). */
  showHeadings?: boolean;
}) {
  // Контейнер порталов текущей области вызываем до ранних return (Rules of Hooks).
  const portalContainer = usePortalContainer();
  // Удерживаем плавающую панель смонтированной, пока открыт дочерний поповер ссылки/цвета
  // и фокус временно перешёл в поле URL (W16-12).
  const [colorOpen, setColorOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const lastPosRef = useRef<BubblePos | null>(null);

  if (!editor) return null;
  const widthPx = showHeadings ? 308 : 250;
  const popoverOpen = colorOpen || linkOpen;
  const computed = computeBubblePos(editor, widthPx);
  if (computed) lastPosRef.current = computed;
  const pos = computed ?? (popoverOpen ? lastPosRef.current : null);
  if (!pos) {
    lastPosRef.current = null;
    return null;
  }

  const actions = [
    {
      label: t.bold,
      active: editor.isActive('bold'),
      icon: Bold,
      run: () => editor.chain().focus().toggleBold().run(),
    },
    {
      label: t.italic,
      active: editor.isActive('italic'),
      icon: Italic,
      run: () => editor.chain().focus().toggleItalic().run(),
    },
    {
      label: t.underline,
      active: editor.isActive('underline'),
      icon: Underline,
      run: () => editor.chain().focus().toggleUnderline().run(),
    },
    {
      label: t.strike,
      active: editor.isActive('strike'),
      icon: Strikethrough,
      run: () => editor.chain().focus().toggleStrike().run(),
    },
    {
      label: t.inlineCode,
      active: editor.isActive('code'),
      icon: Code,
      run: () => editor.chain().focus().toggleCode().run(),
    },
  ];

  const panel = (
    <div
      role="toolbar"
      aria-label={t.bubbleLabel}
      data-testid="rt-bubble-menu"
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      style={{
        top: pos.top,
        left: pos.left,
        transform: pos.placement === 'top' ? 'translateY(-100%)' : undefined,
      }}
      className="pointer-events-auto fixed z-[80] flex items-center gap-0.5 rounded-xl border border-border bg-popover p-1 shadow-md"
    >
      {actions.map((action) => {
        const Icon = action.icon;
        return (
          <button
            key={action.label}
            type="button"
            title={action.label}
            aria-label={action.label}
            onMouseDown={(event) => event.preventDefault()}
            onClick={action.run}
            className={cn(
              'flex size-7 items-center justify-center rounded-md text-foreground/80 transition-colors hover:bg-accent hover:text-foreground',
              action.active && 'bg-accent text-foreground',
            )}
          >
            <Icon className="size-3.5" />
          </button>
        );
      })}
      <RichTextColorPopover editor={editor} compact onOpenChange={setColorOpen} />
      <RichTextLinkPopover editor={editor} onOpenChange={setLinkOpen} />
      {showHeadings ? (
        <>
          <span className="mx-0.5 h-4 w-px bg-border" />
          <button
            type="button"
            title={t.heading2}
            aria-label={t.heading2}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            className={cn(
              'flex size-7 items-center justify-center rounded-md text-foreground/80 transition-colors hover:bg-accent hover:text-foreground',
              editor.isActive('heading', { level: 2 }) && 'bg-accent text-foreground',
            )}
          >
            <Heading2 className="size-3.5" />
          </button>
          <button
            type="button"
            title={t.heading3}
            aria-label={t.heading3}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
            className={cn(
              'flex size-7 items-center justify-center rounded-md text-foreground/80 transition-colors hover:bg-accent hover:text-foreground',
              editor.isActive('heading', { level: 3 }) && 'bg-accent text-foreground',
            )}
          >
            <Heading3 className="size-3.5" />
          </button>
        </>
      ) : null}
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(panel, portalContainer ?? document.body)
    : panel;
}
