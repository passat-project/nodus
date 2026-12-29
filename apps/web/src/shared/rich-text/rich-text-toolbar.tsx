import type { Editor } from '@tiptap/react';
import {
  Bold,
  CheckSquare,
  Code,
  FileCode2,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Minus,
  Quote,
  RemoveFormatting,
  Strikethrough,
  Table2,
  Underline,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { RichTextColorPopover } from './rich-text-color-popover.js';
import { RichTextLinkPopover } from './rich-text-link-popover.js';
import { toggleSmartList } from './rich-text-list-commands.js';

const t = ui.richText;

/** Кнопка панели форматирования: onMouseDown(preventDefault) сохраняет фокус и выделение. */
function ToolButton({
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
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        'flex size-7 shrink-0 items-center justify-center rounded-md text-foreground/75 transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40',
        active && 'bg-accent text-foreground',
      )}
    >
      {children}
    </button>
  );
}

function ToolDivider() {
  return <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />;
}

/**
 * Единая компактная панель инструментов форматирования (ADR-0063, #720).
 * - `profile="chat"`: раскрываемая полоса в композере мессенджера (кнопка `Aa`).
 * - `profile="document"`: верхний тулбар в описаниях/результатах задач и проектах.
 */
export function RichTextToolbar({
  editor,
  profile,
  className,
}: {
  editor: Editor | null;
  profile: 'chat' | 'document';
  className?: string;
}) {
  const disabled = !editor;
  const isDoc = profile === 'document';

  const clearFormatting = () => {
    if (!editor) return;
    editor.chain().focus().unsetAllMarks().clearNodes().run();
  };

  return (
    <div
      role="toolbar"
      aria-label={t.toolbarLabel}
      data-testid={`rt-toolbar-${profile}`}
      className={cn(
        'flex min-w-0 flex-nowrap items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        isDoc
          ? 'border-b border-border bg-muted/40 px-2 py-1'
          : 'border-b border-border/70 px-1.5 pb-1',
        className,
      )}
    >
      <ToolButton
        title={t.bold}
        active={Boolean(editor?.isActive('bold'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleBold().run()}
      >
        <Bold className="size-3.5" />
      </ToolButton>
      <ToolButton
        title={t.italic}
        active={Boolean(editor?.isActive('italic'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleItalic().run()}
      >
        <Italic className="size-3.5" />
      </ToolButton>
      <ToolButton
        title={t.underline}
        active={Boolean(editor?.isActive('underline'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleUnderline().run()}
      >
        <Underline className="size-3.5" />
      </ToolButton>
      <ToolButton
        title={t.strike}
        active={Boolean(editor?.isActive('strike'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleStrike().run()}
      >
        <Strikethrough className="size-3.5" />
      </ToolButton>

      <ToolDivider />

      <RichTextColorPopover editor={editor} disabled={disabled} />
      <RichTextLinkPopover editor={editor} disabled={disabled} />

      <ToolDivider />

      {isDoc ? (
        <>
          <ToolButton
            title={t.heading2}
            active={Boolean(editor?.isActive('heading', { level: 2 }))}
            disabled={disabled}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            <Heading2 className="size-3.5" />
          </ToolButton>
          <ToolButton
            title={t.heading3}
            active={Boolean(editor?.isActive('heading', { level: 3 }))}
            disabled={disabled}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
          >
            <Heading3 className="size-3.5" />
          </ToolButton>
          <ToolDivider />
        </>
      ) : null}

      <ToolButton
        title={t.bulletList}
        active={Boolean(editor?.isActive('bulletList'))}
        disabled={disabled}
        onClick={() => toggleSmartList(editor, 'bulletList')}
      >
        <List className="size-3.5" />
      </ToolButton>
      <ToolButton
        title={t.orderedList}
        active={Boolean(editor?.isActive('orderedList'))}
        disabled={disabled}
        onClick={() => toggleSmartList(editor, 'orderedList')}
      >
        <ListOrdered className="size-3.5" />
      </ToolButton>
      {isDoc ? (
        <ToolButton
          title={t.taskList}
          active={Boolean(editor?.isActive('taskList'))}
          disabled={disabled}
          onClick={() => toggleSmartList(editor, 'taskList')}
        >
          <CheckSquare className="size-3.5" />
        </ToolButton>
      ) : null}

      <ToolDivider />

      <ToolButton
        title={t.blockquote}
        active={Boolean(editor?.isActive('blockquote'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleBlockquote().run()}
      >
        <Quote className="size-3.5" />
      </ToolButton>
      <ToolButton
        title={t.inlineCode}
        active={Boolean(editor?.isActive('code'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleCode().run()}
      >
        <Code className="size-3.5" />
      </ToolButton>
      <ToolButton
        title={t.codeBlock}
        active={Boolean(editor?.isActive('codeBlock'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
      >
        <FileCode2 className="size-3.5" />
      </ToolButton>

      {isDoc ? (
        <>
          <ToolButton
            title={t.table}
            active={Boolean(editor?.isActive('table'))}
            disabled={disabled}
            onClick={() =>
              editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
            }
          >
            <Table2 className="size-3.5" />
          </ToolButton>
          <ToolButton
            title={t.horizontalRule}
            active={false}
            disabled={disabled}
            onClick={() => editor?.chain().focus().setHorizontalRule().run()}
          >
            <Minus className="size-3.5" />
          </ToolButton>
        </>
      ) : null}

      <ToolDivider />

      <ToolButton
        title={t.clearFormatting}
        active={false}
        disabled={disabled}
        onClick={clearFormatting}
      >
        <RemoveFormatting className="size-3.5" />
      </ToolButton>
    </div>
  );
}
