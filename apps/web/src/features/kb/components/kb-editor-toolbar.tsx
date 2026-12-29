import type { Editor } from '@tiptap/react';
import {
  Bold,
  CheckSquare,
  FileCode2,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Redo2,
  Underline,
  Undo2,
} from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { RichTextColorPopover } from '../../../shared/rich-text/rich-text-color-popover.js';
import { toggleSmartList } from '../../../shared/rich-text/rich-text-list-commands.js';

import {
  KbCalloutMenu,
  KbMoreBlocksMenu,
  KbTableMenu,
  KbTextStyleMenu,
  KbToolBtn as ToolBtn,
  KbToolDivider as Divider,
} from './kb-editor-toolbar-menus.js';

const t = ui.kb;

/** Параметры верхнего тулбара визуального редактора БЗ (`KbEditorToolbar`). */
interface KbEditorToolbarProps {
  editor: Editor | null;
  mode: 'visual' | 'markdown';
  onModeChange: (mode: 'visual' | 'markdown') => void;
  onPickImage: () => void;
  uploadingImage: boolean;
}

/**
 * Компактный однострочный тулбар визуального редактора Tiptap v3 (#1208):
 * стиль текста, базовое форматирование, списки, вставка блоков (таблица, выноска,
 * изображение, «Ещё»), отмена/повтор и тумблер режима исходного Markdown.
 */
export function KbEditorToolbar({
  editor,
  mode,
  onModeChange,
  onPickImage,
  uploadingImage,
}: KbEditorToolbarProps) {
  const disabled = mode !== 'visual' || !editor;

  /** Запрашивает адрес ссылки и безопасно применяет её к выделению в редакторе. */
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
    <div className="flex h-11 min-w-0 shrink-0 flex-nowrap items-center gap-0.5 overflow-x-auto border-b border-border bg-card px-3">
      <KbTextStyleMenu editor={editor} disabled={disabled} />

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
        title={ui.richText.underline}
        active={Boolean(editor?.isActive('underline'))}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleUnderline().run()}
      >
        <Underline className="size-4" />
      </ToolBtn>
      <RichTextColorPopover editor={editor} disabled={disabled} />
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
        onClick={() => toggleSmartList(editor, 'bulletList')}
      >
        <List className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.orderedList}
        active={Boolean(editor?.isActive('orderedList'))}
        disabled={disabled}
        onClick={() => toggleSmartList(editor, 'orderedList')}
      >
        <ListOrdered className="size-4" />
      </ToolBtn>
      <ToolBtn
        title={t.toolbar.taskList}
        active={Boolean(editor?.isActive('taskList'))}
        disabled={disabled}
        onClick={() => toggleSmartList(editor, 'taskList')}
      >
        <CheckSquare className="size-4" />
      </ToolBtn>

      <Divider />

      <KbTableMenu editor={editor} disabled={disabled} />
      <KbCalloutMenu editor={editor} disabled={disabled} />
      <ToolBtn
        title={t.toolbar.image}
        active={false}
        disabled={disabled || uploadingImage}
        onClick={onPickImage}
      >
        <ImagePlus className="size-4" />
      </ToolBtn>
      <KbMoreBlocksMenu editor={editor} disabled={disabled} />

      <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-1">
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

        <Divider />

        <Button
          type="button"
          variant={mode === 'markdown' ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={mode === 'markdown'}
          onClick={() => onModeChange(mode === 'markdown' ? 'visual' : 'markdown')}
          className="h-7 shrink-0 gap-1 px-2 text-xs font-medium"
        >
          <FileCode2 className="size-3.5" />
          {t.modeMarkdown}
        </Button>
      </div>
    </div>
  );
}
