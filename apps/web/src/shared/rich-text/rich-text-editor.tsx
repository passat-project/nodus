import { useEffect, useMemo, useRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { cn } from '@nodus/ui/lib/utils';

import { markEscapePassthrough } from '../lib/overlay-layers.js';
import { createRichTextExtensions } from './rich-text-extensions.js';
import { RichTextToolbar } from './rich-text-toolbar.js';
import './rich-text.css';

export interface RichTextEditorProps {
  /** Текущее значение в расширенном Markdown Nodus. */
  value: string;
  /** Колбэк при изменении документа (возвращает канонический расширенный Markdown). */
  onChange: (markdown: string) => void;
  /** Плейсхолдер пустого редактора. */
  placeholder?: string;
  /** Автофокус при монтировании (для inline-правки в карточке). */
  autoFocus?: boolean;
  /** Колбэк быстрого сохранения по Ctrl/Cmd+Enter. */
  onSubmitShortcut?: () => void;
  /** Колбэк отмены по Escape. */
  onCancelShortcut?: () => void;
  /** Максимальная длина в символах Markdown (показывает индикатор при приближении/превышении). */
  maxLength?: number;
  /** Минимальная высота области ввода. */
  minHeightClass?: string;
  /** Тестовый идентификатор поля. */
  testId?: string;
  /** Доступная метка области редактирования. */
  ariaLabel?: string;
  className?: string;
}

/**
 * Готовый визуальный редактор расширенного Markdown для карточек и диалогов
 * (описание задачи, результат задачи, описание проекта; профиль `document`, #720).
 * Поддерживает тулбар, плавающую панель на выделении, `Ctrl/Cmd+Enter` и `Esc`.
 */
export function RichTextEditor({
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

  const extensions = useMemo(
    () => createRichTextExtensions({ profile: 'document', placeholder }),
    [placeholder],
  );

  const editor = useEditor({
    shouldRerenderOnTransaction: true,
    extensions,
    content: value,
    contentType: 'markdown',
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        class: cn('rt-prosemirror rt-prosemirror-doc px-3 py-2.5', minHeightClass),
        ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
        ...(testId ? { 'data-testid': testId } : {}),
      },
      handleKeyDown: (_view, event) => {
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
      const md = current.getMarkdown().trimEnd();
      lastEmittedRef.current = md;
      onChangeRef.current(md);
    },
  });

  // Синхронизация внешнего сброса/загрузки (например, открытие другого объекта или очистка формы).
  useEffect(() => {
    if (!editor) return;
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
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
