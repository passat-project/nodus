import type { ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import { AlertTriangle, Info, Lightbulb, Table2 } from 'lucide-react';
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
 * Выпадающие меню таблиц и выносок, а также примитивы кнопок тулбара `KbEditorToolbar` (#1208).
 * Вынесены для соблюдения лимита I5 (≤ 300 строк).
 */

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
          className={cn('size-6.5', inTable && 'bg-accent text-foreground')}
        >
          <Table2 className="size-3.5" />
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
          className={cn('size-6.5', editor?.isActive('kbCallout') && 'bg-accent text-foreground')}
        >
          <Lightbulb className="size-3.5" />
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
      className={cn('size-6.5', active && 'bg-accent text-foreground')}
    >
      {children}
    </Button>
  );
}

/** Вертикальный разделитель групп тулбара. */
export function KbToolDivider() {
  return <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />;
}
