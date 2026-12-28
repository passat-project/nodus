import type { Editor } from '@tiptap/react';
import { createPortal } from 'react-dom';
import {
  Bold,
  Code,
  Heading2,
  Heading3,
  Italic,
  Link2,
  Strikethrough,
  Underline,
} from 'lucide-react';
import { ui } from '@nodus/contracts';
import { usePortalContainer } from '@nodus/ui/lib/portal-container';
import { cn } from '@nodus/ui/lib/utils';

import { RichTextColorPopover } from '../../../shared/rich-text/rich-text-color-popover.js';
import { measureSelectionBox } from '../../../shared/rich-text/rich-text-selection-rect.js';

const t = ui.kb;

/** Координаты плавающей панели форматирования на текстовом выделении. */
interface BubblePosition {
  top: number;
  left: number;
  placement: 'top' | 'bottom';
}

/** Вычисляет безопасную позицию плавающей панели над активным текстовым выделением (12px зазор). */
function computeBubblePosition(editor: Editor): BubblePosition | null {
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
      typeof window !== 'undefined' ? Math.max(minLeft, window.innerWidth - 280) : 600;
    const topAnchor = box.top - 12;
    const fitsAbove = topAnchor >= 56;
    return {
      top: fitsAbove ? topAnchor : box.bottom + 12,
      left: Math.min(maxLeft, Math.max(minLeft, centerX - 130)),
      placement: fitsAbove ? 'top' : 'bottom',
    };
  } catch {
    return { top: 64, left: 64, placement: 'bottom' };
  }
}

/**
 * Плавающая панель быстрого форматирования при текстовом выделении в редакторе БЗ (#1208).
 * Не требует дополнительных пакетов Tiptap и соблюдает токены темы «Инструмент».
 */
export function KbBubbleMenu({ editor }: { editor: Editor }) {
  // Контейнер порталов текущей области вызываем до раннего return (Rules of Hooks).
  const portalContainer = usePortalContainer();
  const pos = computeBubblePosition(editor);
  if (!pos) return null;

  const handleLink = () => {
    const current = (editor.getAttributes('link').href as string | undefined) ?? '';
    const href = window.prompt(t.linkPrompt, current);
    if (href === null) return;
    const trimmed = href.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }
    if (!/^(https?:\/\/|mailto:|\/(?!\/)|\?cards=|#)/i.test(trimmed)) return;
    editor.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run();
  };

  const actions = [
    {
      label: t.toolbar.bold,
      active: editor.isActive('bold'),
      icon: Bold,
      run: () => editor.chain().focus().toggleBold().run(),
    },
    {
      label: t.toolbar.italic,
      active: editor.isActive('italic'),
      icon: Italic,
      run: () => editor.chain().focus().toggleItalic().run(),
    },
    {
      label: ui.richText.underline,
      active: editor.isActive('underline'),
      icon: Underline,
      run: () => editor.chain().focus().toggleUnderline().run(),
    },
    {
      label: t.toolbar.strike,
      active: editor.isActive('strike'),
      icon: Strikethrough,
      run: () => editor.chain().focus().toggleStrike().run(),
    },
    {
      label: t.toolbar.code,
      active: editor.isActive('code'),
      icon: Code,
      run: () => editor.chain().focus().toggleCode().run(),
    },
    {
      label: t.toolbar.link,
      active: editor.isActive('link'),
      icon: Link2,
      run: handleLink,
    },
    {
      label: t.toolbar.heading2,
      active: editor.isActive('heading', { level: 2 }),
      icon: Heading2,
      run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
    },
    {
      label: t.toolbar.heading3,
      active: editor.isActive('heading', { level: 3 }),
      icon: Heading3,
      run: () => editor.chain().focus().toggleHeading({ level: 3 }).run(),
    },
  ];

  const panel = (
    <div
      role="toolbar"
      aria-label={t.modeVisual}
      data-testid="kb-bubble-menu"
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
      <RichTextColorPopover editor={editor} compact />
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(panel, portalContainer ?? document.body)
    : panel;
}
