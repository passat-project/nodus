import { useEffect, useRef, useState } from 'react';
import { CUSTOM_FIELD_LIMITS } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Textarea } from '@nodus/ui/components/textarea';
import { cn } from '@nodus/ui/lib/utils';

import { CustomFieldValueView, refsById } from '../value-view.js';
import {
  EditorTrigger,
  editorInputClass,
  editorTextareaClass,
  type EditorProps,
} from './editor-kit.js';

/**
 * Текст и многострочный текст: правка по месту. Одиночная строка
 * фиксируется Enter или уходом фокуса, многострочная — уходом фокуса
 * (Enter внутри текста — перенос). Escape возвращает прежнее значение.
 * Ввод в карточке — того же габарита, что строка-значение: активация не
 * сдвигает карточку (editor-kit).
 */
export function TextEditor(props: EditorProps) {
  const multiline = props.definition.type === 'long_text';
  const current = typeof props.value === 'string' ? props.value : '';
  const [editing, setEditing] = useState(props.variant === 'form');
  const [text, setText] = useState(current);
  const inputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // В inline-режиме не перетираем активный ввод; вне редактирования и в форме держим текст синхронным.
    if (props.variant === 'inline' && editing) return;
    // При commitOnChange не перезатираем текст в активном поле (например,
    // хвостовой пробел между словами до завершения набора).
    const node = multiline ? textareaRef.current : inputRef.current;
    if (props.commitOnChange && node && document.activeElement === node) return;
    setText(current);
  }, [current, editing, multiline, props.commitOnChange, props.variant]);

  useEffect(() => {
    if (!editing || props.autoFocus === false) return;
    // Карточка/чат могут перехватить фокус сразу после клика: ставим курсор
    // в следующем кадре, когда инпут уже в DOM и родительские обработчики
    // клика отработали.
    const frame = requestAnimationFrame(() => {
      const node = multiline ? textareaRef.current : inputRef.current;
      if (!node) return;
      node.focus();
      const end = node.value.length;
      node.setSelectionRange(end, end);
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, multiline, props.autoFocus]);

  const commit = () => {
    const next = text.trim();
    if (next === current.trim()) {
      if (props.variant === 'inline') setEditing(false);
      return;
    }
    props.onCommit(next.length > 0 ? next : null);
    if (props.variant === 'inline') setEditing(false);
  };

  const cancel = () => {
    setText(current);
    if (props.variant === 'inline') setEditing(false);
  };

  if (!editing) {
    return (
      <EditorTrigger
        variant={props.variant}
        disabled={props.disabled}
        ariaLabel={props.definition.name}
        multiline={multiline}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => {
          if (props.disabled) return;
          setText(current);
          setEditing(true);
        }}
      >
        <CustomFieldValueView
          definition={props.definition}
          value={props.value}
          refs={refsById(props.refs)}
        />
      </EditorTrigger>
    );
  }

  const shared = {
    value: text,
    disabled: props.disabled,
    'aria-label': props.definition.name,
    maxLength: multiline ? CUSTOM_FIELD_LIMITS.longText : CUSTOM_FIELD_LIMITS.text,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const raw = e.target.value;
      setText(raw);
      if (props.commitOnChange && props.variant === 'form') {
        const next = raw.trim();
        if (next !== current.trim()) props.onCommit(next.length > 0 ? next : null);
      }
    },
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
      if (!multiline && e.key === 'Enter') {
        e.preventDefault();
        commit();
      }
    },
  } as const;

  return multiline ? (
    <Textarea
      {...shared}
      ref={textareaRef}
      className={cn('text-sm [field-sizing:content]', editorTextareaClass(props.variant))}
    />
  ) : (
    <Input {...shared} ref={inputRef} className={cn(editorInputClass(props.variant), 'text-sm')} />
  );
}
