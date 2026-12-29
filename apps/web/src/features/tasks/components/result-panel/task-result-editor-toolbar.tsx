import {
  AtSign,
  Bold,
  CheckSquare,
  Code,
  Italic,
  List,
  ListOrdered,
  Paperclip,
  Quote,
  Strikethrough,
  Underline,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { RichTextLinkPopover } from '../../../../shared/rich-text/rich-text-link-popover.js';
import { toggleSmartList } from '../../../../shared/rich-text/rich-text-list-commands.js';

const t = ui.richText;

/** Кнопка нижней панели инструментов редактора результата (`onMouseDown` сохраняет фокус). */
function EditorToolBtn({
  title,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        'flex size-[1.4rem] shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground/75 transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40',
        active && 'bg-accent text-foreground',
      )}
    >
      {children}
    </button>
  );
}

/** Нижняя панель инструментов редактора результата: файлы, `@`, списки и базовое форматирование (#1848). */
export function TaskResultEditorToolbar({
  editor,
  canAttachFiles,
  onPickFilesClick,
  onInsertAt,
  valueLength,
  maxLength,
}: {
  editor: Editor | null;
  canAttachFiles: boolean;
  onPickFilesClick?: () => void;
  onInsertAt: () => void;
  valueLength: number;
  maxLength: number;
}) {
  const disabled = !editor;
  const overLimit = valueLength > maxLength;
  const nearLimit = valueLength > maxLength * 0.85;

  return (
    <div
      role="toolbar"
      aria-label={t.toolbarLabel}
      className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-muted/25 px-2 py-1.5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-0.5">
        {canAttachFiles && onPickFilesClick ? (
          <EditorToolBtn title={ui.tasks.resultAttachFiles} onClick={onPickFilesClick}>
            <Paperclip className="size-4" strokeWidth={1.75} />
          </EditorToolBtn>
        ) : null}
        <EditorToolBtn title={ui.tasks.resultMentionUser} disabled={disabled} onClick={onInsertAt}>
          <AtSign className="size-4" strokeWidth={1.75} />
        </EditorToolBtn>
        <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />
        <EditorToolBtn
          title={t.bold}
          active={Boolean(editor?.isActive('bold'))}
          disabled={disabled}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          <Bold className="size-[0.8rem]" />
        </EditorToolBtn>
        <EditorToolBtn
          title={t.italic}
          active={Boolean(editor?.isActive('italic'))}
          disabled={disabled}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          <Italic className="size-[0.8rem]" />
        </EditorToolBtn>
        <EditorToolBtn
          title={t.underline}
          active={Boolean(editor?.isActive('underline'))}
          disabled={disabled}
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
        >
          <Underline className="size-[0.8rem]" />
        </EditorToolBtn>
        <EditorToolBtn
          title={t.strike}
          active={Boolean(editor?.isActive('strike'))}
          disabled={disabled}
          onClick={() => editor?.chain().focus().toggleStrike().run()}
        >
          <Strikethrough className="size-[0.8rem]" />
        </EditorToolBtn>
        <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />
        <EditorToolBtn
          title={t.bulletList}
          active={Boolean(editor?.isActive('bulletList'))}
          disabled={disabled}
          onClick={() => toggleSmartList(editor, 'bulletList')}
        >
          <List className="size-[0.8rem]" />
        </EditorToolBtn>
        <EditorToolBtn
          title={t.orderedList}
          active={Boolean(editor?.isActive('orderedList'))}
          disabled={disabled}
          onClick={() => toggleSmartList(editor, 'orderedList')}
        >
          <ListOrdered className="size-[0.8rem]" />
        </EditorToolBtn>
        <EditorToolBtn
          title={t.taskList}
          active={Boolean(editor?.isActive('taskList'))}
          disabled={disabled}
          onClick={() => toggleSmartList(editor, 'taskList')}
        >
          <CheckSquare className="size-[0.8rem]" />
        </EditorToolBtn>
        <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />
        <EditorToolBtn
          title={t.blockquote}
          active={Boolean(editor?.isActive('blockquote'))}
          disabled={disabled}
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
        >
          <Quote className="size-[0.8rem]" />
        </EditorToolBtn>
        <EditorToolBtn
          title={t.inlineCode}
          active={Boolean(editor?.isActive('code'))}
          disabled={disabled}
          onClick={() => editor?.chain().focus().toggleCode().run()}
        >
          <Code className="size-[0.8rem]" />
        </EditorToolBtn>
        <RichTextLinkPopover editor={editor} disabled={disabled} />
      </div>

      {nearLimit ? (
        <span
          className={cn(
            'shrink-0 font-mono text-label-xs tabular-nums',
            overLimit ? 'text-danger' : 'text-muted-foreground',
          )}
        >
          {valueLength} / {maxLength}
        </span>
      ) : null}
    </div>
  );
}
