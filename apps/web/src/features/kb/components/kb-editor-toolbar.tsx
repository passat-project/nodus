import type { Editor } from '@tiptap/react';
import {
  Bold,
  CheckSquare,
  Code,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  Strikethrough,
  Undo2,
} from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  KbCalloutMenu,
  KbTableMenu,
  KbToolBtn as ToolBtn,
  KbToolDivider as Divider,
} from './kb-editor-toolbar-menus.js';

const t = ui.kb;

interface KbEditorToolbarProps {
  editor: Editor | null;
  mode: 'visual' | 'markdown';
  onModeChange: (mode: 'visual' | 'markdown') => void;
  onPickImage: () => void;
  uploadingImage: boolean;
}

/**
 * Верхний тулбар визуального редактора Tiptap v3 (#1208):
 * форматирование текста, заголовки, списки, чек-листы, таблицы, выноски,
 * изображения и переключатель «Редактор / Markdown».
 */
export function KbEditorToolbar({
  editor,
  mode,
  onModeChange,
  onPickImage,
  uploadingImage,
}: KbEditorToolbarProps) {
  const disabled = mode !== 'visual' || !editor;

  const handleLink = () => {
    if (!editor) return;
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

  return (
    <div className="flex flex-wrap items-center gap-0 border-b border-border bg-card px-2 py-1.5">
      <ToolBtn
        title={t.toolbar.heading1}
        active={Boolean(editor?.isActive('heading', { level: 1 }))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
      >
        <Heading1 className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.heading2}
        active={Boolean(editor?.isActive('heading', { level: 2 }))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
      >
        <Heading2 className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.heading3}
        active={Boolean(editor?.isActive('heading', { level: 3 }))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
      >
        <Heading3 className="size-4" />
      </ToolBtn>

      <Divider />

      <ToolBtn
        title={t.toolbar.bold}
        active={Boolean(editor?.isActive('bold'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleBold().run()}
      >
        <Bold className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.italic}
        active={Boolean(editor?.isActive('italic'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleItalic().run()}
      >
        <Italic className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.strike}
        active={Boolean(editor?.isActive('strike'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleStrike().run()}
      >
        <Strikethrough className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.code}
        active={Boolean(editor?.isActive('code'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleCode().run()}
      >
        <Code className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.link}
        active={Boolean(editor?.isActive('link'))}
        disabled={disabled}
        onClick={handleLink}
      >
        <Link2 className="size-4" />
      </ToolBtn>

      <Divider />

      <ToolBtn
        title={t.toolbar.bulletList}
        active={Boolean(editor?.isActive('bulletList'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleBulletList().run()}
      >
        <List className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.orderedList}
        active={Boolean(editor?.isActive('orderedList'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleOrderedList().run()}
      >
        <ListOrdered className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.taskList}
        active={Boolean(editor?.isActive('taskList'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleTaskList().run()}
      >
        <CheckSquare className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.blockquote}
        active={Boolean(editor?.isActive('blockquote'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleBlockquote().run()}
      >
        <Quote className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.codeBlock}
        active={Boolean(editor?.isActive('codeBlock'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
      >
        <Code2 className="size-4" />
      </ToolBtn>

      <Divider />

      <KbTableMenu editor={editor} disabled={disabled} />
      <KbCalloutMenu editor={editor} disabled={disabled} />

      <ToolBtn
        title={t.toolbar.horizontalRule}
        active={false}
        disabled={disabled}
        onClick={() => editor?.chain().focus().setHorizontalRule().run()}
      >
        <Minus className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.image}
        active={false}
        disabled={disabled || uploadingImage}
        onClick={onPickImage}
      >
        <ImagePlus className="size-4" />
      </ToolBtn>

      <Divider />

      <ToolBtn
        title={t.toolbar.undo}
        active={false}
        disabled={disabled || !editor?.can().undo()}
        onClick={() => editor?.chain().focus().undo().run()}
      >
        <Undo2 className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.redo}
        active={false}
        disabled={disabled || !editor?.can().redo()}
        onClick={() => editor?.chain().focus().redo().run()}
      >
        <Redo2 className="size-4" />
      </ToolBtn>

      <div className="ml-auto flex items-center rounded-lg border border-border bg-muted p-0.5 text-xs">
        <button
          type="button"
          onClick={() => onModeChange('visual')}
          className={cn(
            'rounded-md px-2 py-0.5 font-medium transition-colors',
            mode === 'visual'
              ? 'bg-segmented-active text-segmented-active-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t.modeVisual}
        </button>
        <button
          type="button"
          onClick={() => onModeChange('markdown')}
          className={cn(
            'rounded-md px-2 py-0.5 font-medium transition-colors',
            mode === 'markdown'
              ? 'bg-segmented-active text-segmented-active-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t.modeMarkdown}
        </button>
      </div>
    </div>
  );
}
