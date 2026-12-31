import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  MentionAutocompletePanel,
  useMentionAutocomplete,
} from '../../../../shared/chat/composer-mention-autocomplete.js';
import { detectEditorMentionQuery } from '../../../../shared/chat/rich-chat-keydown.js';
import { markEscapePassthrough } from '../../../../shared/lib/overlay-layers.js';
import {
  createRichTextExtensions,
  escapeRichTextMarkers,
  handleSmartRichPaste,
  NodusMention,
  RichTextPasteBar,
  useRichTextPasteControlRef,
  useRichTextPasteOffer,
} from '../../../../shared/rich-text/rich-text-extensions.js';
import '../../../../shared/rich-text/rich-text.css';
import { TaskResultEditorToolbar } from './task-result-editor-toolbar.js';

/**
 * Визуальный редактор результата задачи (#1848):
 * - Tiptap v3 + `@tiptap/markdown` без сырого Markdown;
 * - поддержка `@упоминаний` сотрудников с автокомплитом (`NodusMention` + `MentionAutocompletePanel`);
 * - нижняя панель инструментов: прикрепление файлов (скрепка), `@`, списки и базовое форматирование;
 * - вставка файлов из буфера (`Ctrl+V`) и быстрая отправка по `Ctrl/Cmd+Enter`.
 */
export function TaskResultRichEditor({
  value,
  onChange,
  conversationId,
  placeholder,
  autoFocus = true,
  maxLength = 5000,
  canAttachFiles = true,
  onPickFilesClick,
  onPasteFiles,
  onSubmitShortcut,
  footer,
}: {
  value: string;
  onChange: (markdown: string) => void;
  conversationId?: string;
  placeholder: string;
  autoFocus?: boolean;
  maxLength?: number;
  canAttachFiles?: boolean;
  onPickFilesClick?: () => void;
  onPasteFiles?: (files: File[]) => void;
  onSubmitShortcut?: () => void;
  footer?: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const lastEmittedRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSubmitRef = useRef(onSubmitShortcut);
  onSubmitRef.current = onSubmitShortcut;
  const onPasteFilesRef = useRef(onPasteFiles);
  onPasteFilesRef.current = onPasteFiles;

  const [mentionHit, setMentionHit] = useState<ReturnType<typeof detectEditorMentionQuery>>(null);
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);

  const syntheticText = mentionHit ? `@${mentionHit.query}` : '';
  const autocomplete = useMentionAutocomplete(
    conversationId,
    syntheticText,
    syntheticText.length,
    null,
    mentionHit !== null,
  );
  // Сброс dismissedStart после выхода из триггера — повторный «@» в том же месте откроет панель (#2085).
  if (dismissedStart !== null && mentionHit?.from !== dismissedStart) {
    setDismissedStart(null);
  }
  const mentionOpen =
    mentionHit !== null && mentionHit.from !== dismissedStart && autocomplete.candidates.length > 0;

  const editorRef = useRef<Editor | null>(null);
  const pasteControlRef = useRichTextPasteControlRef();
  const mentionStateRef = useRef({
    open: false,
    count: 0,
    active: 0,
    setActive: autocomplete.setActive,
    pick: () => {},
    dismiss: () => {},
  });

  const pickMention = useCallback(
    (index: number) => {
      const currentEditor = editorRef.current;
      const candidate = autocomplete.candidates[index];
      if (!currentEditor || !mentionHit || !candidate) return;
      currentEditor
        .chain()
        .focus()
        .deleteRange({ from: mentionHit.from, to: mentionHit.to })
        .insertMention({ id: candidate.id, label: candidate.displayName })
        .run();
      setMentionHit(null);
      setDismissedStart(null);
    },
    [autocomplete.candidates, mentionHit],
  );

  mentionStateRef.current = {
    open: mentionOpen,
    count: autocomplete.candidates.length,
    active: autocomplete.active,
    setActive: autocomplete.setActive,
    pick: () => pickMention(autocomplete.active),
    dismiss: () => {
      if (mentionHit) setDismissedStart(mentionHit.from);
    },
  };

  const extensions = useMemo(
    () => [...createRichTextExtensions({ profile: 'document', placeholder }), NodusMention],
    [placeholder],
  );

  const didInitialFocusRef = useRef(false);
  const editor = useEditor({
    shouldRerenderOnTransaction: true,
    extensions,
    content: escapeRichTextMarkers(value, 'document'),
    contentType: 'markdown',
    autofocus: autoFocus && !didInitialFocusRef.current ? 'end' : false,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': ui.tasks.result,
        'data-testid': 'task-result-editor-input',
        class: 'rt-prosemirror rt-prosemirror-doc min-h-36 px-3.5 py-3',
      },
      handlePaste: (_view, event) => {
        const pasted = Array.from(event.clipboardData?.files ?? []);
        if (pasted.length > 0 && onPasteFilesRef.current) {
          event.preventDefault();
          onPasteFilesRef.current(pasted);
          return true;
        }
        const plain = event.clipboardData?.getData('text/plain') ?? '';
        const html = event.clipboardData?.getData('text/html') ?? '';
        return handleSmartRichPaste(editorRef.current, event, plain, html, {
          plainOnly: pasteControlRef.current.consumePlainPasteIntent(),
          onOffer: pasteControlRef.current.showOffer,
        });
      },
      handleKeyDown: (_view, event) => {
        pasteControlRef.current.markPlainPasteIntent(event);
        const m = mentionStateRef.current;
        if (m.open) {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            m.setActive((m.active + 1) % m.count);
            return true;
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault();
            m.setActive((m.active - 1 + m.count) % m.count);
            return true;
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            m.pick();
            return true;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            m.dismiss();
            return true;
          }
        }
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && onSubmitRef.current) {
          event.preventDefault();
          onSubmitRef.current();
          return true;
        }
        if (event.key === 'Escape') {
          markEscapePassthrough(event);
          return false;
        }
        return false;
      },
    },
    onUpdate: ({ editor: current }) => {
      const md = escapeRichTextMarkers(current.getMarkdown().trimEnd(), 'document');
      lastEmittedRef.current = md;
      onChangeRef.current(md);
      const hit = detectEditorMentionQuery(current);
      setMentionHit(hit);
      if (!hit) setDismissedStart(null);
    },
    onSelectionUpdate: ({ editor: current }) => {
      const hit = detectEditorMentionQuery(current);
      setMentionHit(hit);
      if (!hit) setDismissedStart(null);
    },
  });

  editorRef.current = editor;
  const pasteOffer = useRichTextPasteOffer(editor, pasteControlRef);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    didInitialFocusRef.current = true;
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    editor.commands.setContent(escapeRichTextMarkers(value, 'document'), {
      contentType: 'markdown',
      emitUpdate: false,
    });
  }, [editor, value]);

  const insertAtTrigger = () => {
    if (!editor || editor.isDestroyed) return;
    const { from } = editor.state.selection;
    const before = from > 1 ? editor.state.doc.textBetween(from - 1, from, '\n', ' ') : '';
    const prefix = before && !/\s/.test(before) ? ' @' : '@';
    editor.chain().focus().insertContent(prefix).run();
    setMentionHit(detectEditorMentionQuery(editor));
    setDismissedStart(null);
  };

  const overLimit = value.length > maxLength;

  return (
    <div
      ref={containerRef}
      className={cn(
        'relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-input bg-card transition-colors focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/30',
        overLimit && 'border-danger focus-within:border-danger focus-within:ring-danger/30',
      )}
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <EditorContent editor={editor} />
      </div>

      <RichTextPasteBar {...pasteOffer.barProps} />

      {footer}

      <TaskResultEditorToolbar
        editor={editor}
        canAttachFiles={canAttachFiles}
        onPickFilesClick={onPickFilesClick}
        onInsertAt={insertAtTrigger}
        valueLength={value.length}
        maxLength={maxLength}
      />

      {mentionOpen ? (
        <MentionAutocompletePanel
          candidates={autocomplete.candidates}
          active={autocomplete.active}
          anchorRef={containerRef}
          onHover={autocomplete.setActive}
          onPick={pickMention}
        />
      ) : null}
    </div>
  );
}
