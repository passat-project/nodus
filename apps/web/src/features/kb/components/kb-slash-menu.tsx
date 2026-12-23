import { useEffect, useMemo, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  AlertTriangle,
  CheckSquare,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Info,
  Lightbulb,
  List,
  ListOrdered,
  Minus,
  Quote,
  Table2,
  type LucideIcon,
} from 'lucide-react';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

const t = ui.kb;

interface SlashCommandItem {
  id: string;
  label: string;
  keywords: string;
  icon: LucideIcon;
  run: (editor: Editor, onPickImage: () => void) => void;
}

const SLASH_ITEMS: readonly SlashCommandItem[] = [
  {
    id: 'h1',
    label: t.toolbar.heading1,
    keywords: 'h1 заголовок 1 heading',
    icon: Heading1,
    run: (e) => e.chain().focus().toggleHeading({ level: 1 }).run(),
  },
  {
    id: 'h2',
    label: t.toolbar.heading2,
    keywords: 'h2 заголовок 2 heading глава',
    icon: Heading2,
    run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    id: 'h3',
    label: t.toolbar.heading3,
    keywords: 'h3 заголовок 3 подзаголовок',
    icon: Heading3,
    run: (e) => e.chain().focus().toggleHeading({ level: 3 }).run(),
  },
  {
    id: 'table',
    label: t.toolbar.table,
    keywords: 'таблица table grid',
    icon: Table2,
    run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'taskList',
    label: t.toolbar.taskList,
    keywords: 'чек лист чеклист todo task list список',
    icon: CheckSquare,
    run: (e) => e.chain().focus().toggleTaskList().run(),
  },
  {
    id: 'bulletList',
    label: t.toolbar.bulletList,
    keywords: 'список маркер bullet ul',
    icon: List,
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    id: 'orderedList',
    label: t.toolbar.orderedList,
    keywords: 'нумерованный список ol numbers',
    icon: ListOrdered,
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  {
    id: 'callout-tip',
    label: `${t.toolbar.callout}: ${t.callout.tip}`,
    keywords: 'выноска совет tip callout alert',
    icon: Lightbulb,
    run: (e) => e.chain().focus().setKbCallout('tip').run(),
  },
  {
    id: 'callout-note',
    label: `${t.toolbar.callout}: ${t.callout.note}`,
    keywords: 'выноска заметка note info callout',
    icon: Info,
    run: (e) => e.chain().focus().setKbCallout('note').run(),
  },
  {
    id: 'callout-warning',
    label: `${t.toolbar.callout}: ${t.callout.warning}`,
    keywords: 'выноска предупреждение warning alert внимание',
    icon: AlertTriangle,
    run: (e) => e.chain().focus().setKbCallout('warning').run(),
  },
  {
    id: 'blockquote',
    label: t.toolbar.blockquote,
    keywords: 'цитата quote',
    icon: Quote,
    run: (e) => e.chain().focus().toggleBlockquote().run(),
  },
  {
    id: 'codeBlock',
    label: t.toolbar.codeBlock,
    keywords: 'код блок code',
    icon: Code2,
    run: (e) => e.chain().focus().toggleCodeBlock().run(),
  },
  {
    id: 'hr',
    label: t.toolbar.horizontalRule,
    keywords: 'разделитель линия hr',
    icon: Minus,
    run: (e) => e.chain().focus().setHorizontalRule().run(),
  },
  {
    id: 'image',
    label: t.toolbar.image,
    keywords: 'картинка изображение фото image скриншот',
    icon: ImagePlus,
    run: (_e, onPickImage) => onPickImage(),
  },
];

export interface SlashMenuState {
  from: number;
  to: number;
  query: string;
  top: number;
  left: number;
}

/** Определяет активный триггер слэш-команды `/` перед курсором и вычисляет координаты попапа. */
export function detectKbSlashState(editor: Editor): SlashMenuState | null {
  const { from } = editor.state.selection;
  const textBefore = editor.state.doc.textBetween(Math.max(0, from - 32), from, '\n');
  const match = /(?:^|\s)(\/([^\s/]*))$/.exec(textBefore);
  if (!match || !match[1]) return null;
  const coords = editor.view.coordsAtPos(from);
  return {
    from: from - match[1].length,
    to: from,
    query: match[2] ?? '',
    top: Math.min(window.innerHeight - 280, coords.bottom + 6),
    left: Math.min(window.innerWidth - 270, coords.left),
  };
}

/**
 * Слэш-меню вставки блоков `/` для визуального редактора Tiptap (#1208).
 */
export function KbSlashMenu({
  editor,
  state,
  onClose,
  onPickImage,
}: {
  editor: Editor;
  state: SlashMenuState | null;
  onClose: () => void;
  onPickImage: () => void;
}) {
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Фильтрация слэш-команд с fallback по раскладке клавиатуры.
  const items = useMemo(() => {
    if (!state) return [];
    return filterWithLayoutFallback(
      SLASH_ITEMS,
      state.query,
      (item, needle) => item.label.toLowerCase().includes(needle) || item.keywords.includes(needle),
    );
  }, [state]);

  const safeIndex = items.length > 0 ? Math.min(selectedIndex, items.length - 1) : 0;

  useEffect(() => {
    if (!state) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowDown' && items.length > 0) {
        event.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % items.length);
      } else if (event.key === 'ArrowUp' && items.length > 0) {
        event.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + items.length) % items.length);
      } else if (event.key === 'Enter' && items[safeIndex]) {
        event.preventDefault();
        const chosen = items[safeIndex]!;
        editor.chain().focus().deleteRange({ from: state.from, to: state.to }).run();
        chosen.run(editor, onPickImage);
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [editor, items, onClose, onPickImage, safeIndex, state]);

  if (!state || items.length === 0) return null;

  return (
    <div
      role="listbox"
      aria-label={t.slashMenuTitle}
      style={{ top: state.top, left: state.left }}
      className="fixed z-50 max-h-72 w-64 overflow-y-auto rounded-xl border border-border bg-card p-1 shadow-lg"
    >
      <div className="px-2 py-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
        {t.slashMenuTitle}
      </div>
      {items.map((item, idx) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={idx === safeIndex}
            onMouseDown={(event) => {
              event.preventDefault();
              editor.chain().focus().deleteRange({ from: state.from, to: state.to }).run();
              item.run(editor, onPickImage);
              onClose();
            }}
            className={cn(
              'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors',
              idx === safeIndex
                ? 'bg-accent text-foreground'
                : 'text-foreground hover:bg-accent/50',
            )}
          >
            <Icon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
