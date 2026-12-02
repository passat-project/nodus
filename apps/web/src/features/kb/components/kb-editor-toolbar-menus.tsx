import type { ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import {
  AlertTriangle,
  ChevronDown,
  Code,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  Info,
  Lightbulb,
  Minus,
  Quote,
  Strikethrough,
  Table2,
  Type,
} from 'lucide-react';
import { ui, type KbCalloutKind } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

const t = ui.kb;

/**
 * Выпадающие меню тулбара `KbEditorToolbar` (стиль текста, таблицы, выноски, дополнительные блоки)
 * и примитивы кнопок (#1208). Вынесены для соблюдения лимита I5 (≤ 300 строк).
 */

/** Выпадающее меню выбора стиля абзаца: обычный текст или заголовки H1–H3. */
export function KbTextStyleMenu({
  editor,
  disabled,
}: {
  editor: Editor | null;
  disabled: boolean;
}) {
  const activeLabel = editor?.isActive('heading', { level: 1 })
    ? t.toolbar.heading1Short
    : editor?.isActive('heading', { level: 2 })
      ? t.toolbar.heading2Short
      : editor?.isActive('heading', { level: 3 })
        ? t.toolbar.heading3Short
        : t.toolbar.normalTextShort;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          title={t.toolbar.textStyle}
          aria-label={t.toolbar.textStyle}
          className="h-7 gap-1 px-2 text-xs font-medium"
        >
          <span>{activeLabel}</span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44">
        <DropdownMenuItem onSelect={() => editor?.chain().focus().setParagraph().run()}>
          <Type className="size-4" />
          {t.toolbar.normalText}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
        >
          <Heading1 className="size-4" />
          {t.toolbar.heading1}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          <Heading2 className="size-4" />
          {t.toolbar.heading2}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
        >
          <Heading3 className="size-4" />
          {t.toolbar.heading3}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Выпадающее меню второстепенных блоков редактора: зачёркнутый, цитата, код и разделитель. */
export function KbMoreBlocksMenu({
  editor,
  disabled,
}: {
  editor: Editor | null;
  disabled: boolean;
}) {
  const active = Boolean(
    editor?.isActive('strike') ||
    editor?.isActive('blockquote') ||
    editor?.isActive('code') ||
    editor?.isActive('codeBlock'),
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          title={t.toolbar.moreBlocks}
          aria-label={t.toolbar.moreBlocks}
          className={cn(
            'h-7 gap-1 px-2 text-xs font-medium',
            active && 'bg-accent text-foreground',
          )}
        >
          <span>{t.toolbar.moreBlocks}</span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuItem onSelect={() => editor?.chain().focus().toggleStrike().run()}>
          <Strikethrough className="size-4" />
          {t.toolbar.strike}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => editor?.chain().focus().toggleCode().run()}>
          <Code className="size-4" />
          {t.toolbar.code}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => editor?.chain().focus().toggleBlockquote().run()}>
          <Quote className="size-4" />
          {t.toolbar.blockquote}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => editor?.chain().focus().toggleCodeBlock().run()}>
          <Code2 className="size-4" />
          {t.toolbar.codeBlock}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => editor?.chain().focus().setHorizontalRule().run()}>
          <Minus className="size-4" />
          {t.toolbar.horizontalRule}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Выпадающее меню вставки и редактирования таблицы в Tiptap. */
export function KbTableMenu({ editor, disabled }: { editor: Editor | null; disabled: boolean }) {
  const inTable = Boolean(editor?.isActive('table'));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          title={t.toolbar.table}
          aria-label={t.toolbar.table}
          className={cn('size-7', inTable && 'bg-accent text-foreground')}
        >
          <Table2 className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          onSelect={() =>
            editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          }
        >
          {t.toolbar.table} (3×3)
        </DropdownMenuItem>
        {inTable ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => editor?.chain().focus().addRowAfter().run()}>
              {t.toolbar.tableAddRow}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => editor?.chain().focus().deleteRow().run()}>
              {t.toolbar.tableDeleteRow}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => editor?.chain().focus().addColumnAfter().run()}>
              {t.toolbar.tableAddCol}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => editor?.chain().focus().deleteColumn().run()}>
              {t.toolbar.tableDeleteCol}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-danger"
              onSelect={() => editor?.chain().focus().deleteTable().run()}
            >
              {t.toolbar.tableDelete}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Выпадающее меню вставки блока выноски GitHub Alerts (`NOTE|TIP|IMPORTANT|WARNING`). */
export function KbCalloutMenu({ editor, disabled }: { editor: Editor | null; disabled: boolean }) {
  const insertCallout = (kind: KbCalloutKind) => {
    editor?.chain().focus().setKbCallout(kind).run();
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          title={t.toolbar.callout}
          aria-label={t.toolbar.callout}
          className={cn('size-7', editor?.isActive('kbCallout') && 'bg-accent text-foreground')}
        >
          <Lightbulb className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => insertCallout('note')}>
          <Info className="size-4 text-info" />
          {t.callout.note}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => insertCallout('tip')}>
          <Lightbulb className="size-4 text-success" />
          {t.callout.tip}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => insertCallout('important')}>
          <Info className="size-4 text-primary" />
          {t.callout.important}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => insertCallout('warning')}>
          <AlertTriangle className="size-4 text-warning" />
          {t.callout.warning}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Кнопка действия на тулбаре редактора. */
export function KbToolBtn({
  title,
  active,
  disabled,
  onClick,
  children,
}: {
  title: string;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      disabled={disabled}
      title={title}
      aria-label={title}
      onClick={onClick}
      className={cn('size-7 shrink-0', active && 'bg-accent text-foreground')}
    >
      {children}
    </Button>
  );
}

/** Вертикальный разделитель групп тулбара. */
export function KbToolDivider() {
  return <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />;
}
