import { useState } from 'react';
import { CUSTOM_FIELD_LIMITS, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { DurationInput } from '../../ui/duration-input.js';
import { formatDuration } from '../value-format.js';
import { CustomFieldValueView, refsById } from '../value-view.js';
import { EditorTrigger, editorInputClass, type EditorProps } from './editor-kit.js';

/**
 * Продолжительность (кастомное поле, #431, #1265): минуты хранятся целыми (1..100 000),
 * показ — «ч:мм», ввод — единый умный `DurationInput` («2ч 45м», «45м», «1,5ч», «2:30», «1д»).
 * Пустое — очистить поле; неверный формат — подсказка под полем, на сервер не уходит.
 */
export function DurationEditor(props: EditorProps) {
  const current = typeof props.value === 'number' ? props.value : null;
  const [editing, setEditing] = useState(props.variant === 'form');

  /** Сохраняет новое значение в минутах, не трогая формулу при Enter без правки (#632). */
  function commit(minutes: number | null) {
    if (minutes === null) {
      if (current !== null) props.onCommit(null);
      if (props.variant === 'inline') setEditing(false);
      return;
    }
    if (minutes !== current) {
      props.onCommit(minutes);
    }
    if (props.variant === 'inline') setEditing(false);
  }

  if (!editing) {
    return (
      <EditorTrigger
        variant={props.variant}
        disabled={props.disabled}
        ariaLabel={props.definition.name}
        onClick={() => !props.disabled && setEditing(true)}
      >
        <CustomFieldValueView
          definition={props.definition}
          value={props.value}
          refs={refsById(props.refs)}
        />
      </EditorTrigger>
    );
  }

  return (
    <DurationInput
      autoFocus={props.variant === 'inline'}
      value={current}
      disabled={props.disabled}
      commitOnChange={props.variant === 'form'}
      maxMinutes={CUSTOM_FIELD_LIMITS.duration}
      bareNumberMode="hours"
      formatValue={formatDuration}
      ariaLabel={props.definition.name}
      placeholder={ui.customFields.value.durationPlaceholder}
      errorPlacement="inline"
      // Локальный Escape внутри диалогов (например TaskCreateWindow), чтобы
      // отмена ввода длительности не закрывала всё окно создания (#1265).
      dataEscLocal
      onCommit={commit}
      onCancel={() => {
        if (props.variant === 'inline') setEditing(false);
      }}
      className={cn(editorInputClass(props.variant), 'w-36 text-sm')}
    />
  );
}
