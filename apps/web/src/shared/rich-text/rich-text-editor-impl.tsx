import { useEffect, useMemo, useRef } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { cn } from '@nodus/ui/lib/utils';

import { markEscapePassthrough } from '../lib/overlay-layers.js';
import {
  createRichTextExtensions,
  handleSmartRichPaste,
  RichTextPasteBar,
  useRichTextPasteControlRef,
  useRichTextPasteOffer,
} from './rich-text-extensions.js';
import { escapeRichTextMarkers } from './rich-text-markdown-escape.js';
import type { RichTextEditorProps } from './rich-text-editor.js';
import { RichTextToolbar } from './rich-text-toolbar.js';
import './rich-text.css';

/**
 * Реализация визуального редактора расширенного Markdown (Tiptap v3 + ProseMirror, #720).
 * Загружается лениво через `rich-text-editor.tsx`, чтобы не тянуть Tiptap в стартовый чанк (#1431).
 */
export function RichTextEditorImpl({
  value,
  onChange,
  placeholder = '',
  autoFocus = false,
  onSubmitShortcut,
  onCancelShortcut,
  maxLength,
  minHeightClass = 'min-h-[7rem]',
  testId,
  ariaLabel,
  footer,
  className,
}: RichTextEditorProps) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSubmitRef = useRef(onSubmitShortcut);
  onSubmitRef.current = onSubmitShortcut;
  const onCancelRef = useRef(onCancelShortcut);
  onCancelRef.current = onCancelShortcut;
  // Последний сериализованный текст редактора — защита от лишнего setContent на свой же onUpdate.
  const lastEmittedRef = useRef<string>(value);
  const editorRef = useRef<Editor | null>(null);
  const pasteControlRef = useRichTextPasteControlRef();

  const extensions = useMemo(
    () => createRichTextExtensions({ profile: 'document', placeholder }),
    [placeholder],
  );

  // Первый фокус — только на реальном старте (при возврате из `<Activity>` не крадём фокус, #1992).
  const didInitialFocusRef = useRef(false);
  const effectiveAutoFocus = autoFocus && !didInitialFocusRef.current;

  const editor = useEditor({
    shouldRerenderOnTransaction: true,
    extensions,
    content: escapeRichTextMarkers(value, 'document'),
    contentType: 'markdown',
    autofocus: effectiveAutoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        class: cn('rt-prosemirror rt-prosemirror-doc px-3 py-2.5', minHeightClass),
        ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
        ...(testId ? { 'data-testid': testId } : {}),
      },
      handlePaste: (_view, event) => {
        const plain = event.clipboardData?.getData('text/plain') ?? '';
        const html = event.clipboardData?.getData('text/html') ?? '';
        return handleSmartRichPaste(editorRef.current, event, plain, html, {
          plainOnly: pasteControlRef.current.consumePlainPasteIntent(),
          onOffer: pasteControlRef.current.showOffer,
        });
      },
      handleKeyDown: (_view, event) => {
        pasteControlRef.current.markPlainPasteIntent(event);
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && onSubmitRef.current) {
          event.preventDefault();
          onSubmitRef.current();
          return true;
        }
        if (event.key === 'Escape') {
          if (event.defaultPrevented) return false;
          if (onCancelRef.current) {
            event.preventDefault();
            onCancelRef.current();
            return true;
          }
          // Без локального onCancel пропускаем Escape вверх (к SliderPanel), обходя
          // принудительный preventDefault в prosemirror-view captureKeyDown (#1311).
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
    },
  });

  editorRef.current = editor;
  const pasteOffer = useRichTextPasteOffer(editor, pasteControlRef);

  // Синхронизация внешнего сброса/загрузки (с гардом `!editor.isDestroyed` под `<Activity>`, #1992).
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

  const overLimit = maxLength !== undefined && value.length > maxLength;
  const nearLimit = maxLength !== undefined && value.length > maxLength * 0.85;

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-input bg-transparent transition-colors focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/30',
        overLimit && 'border-danger focus-within:border-danger focus-within:ring-danger/30',
        className,
      )}
    >
      <RichTextToolbar editor={editor} profile="document" />
      <div className="max-h-[40vh] overflow-y-auto">
        <EditorContent editor={editor} />
      </div>
      <RichTextPasteBar {...pasteOffer.barProps} />
      {footer}
      {nearLimit && maxLength !== undefined ? (
        <div
          className={cn(
            'flex justify-end border-t border-border/60 px-2.5 py-0.5 text-label-xs tabular-nums',
            overLimit ? 'text-danger' : 'text-muted-foreground',
          )}
        >
          {value.length} / {maxLength}
        </div>
      ) : null}
    </div>
  );
}
