import { useMemo, useState } from 'react';
import type { CustomFieldRef, EffectiveSection, TransitionWindowFieldKey } from '@nodus/contracts';
import { customFieldIdOfKey, formFieldWidth, isFormDecor, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { CustomFieldEditor } from '../../../custom-fields/value-editor.js';
import { RichTextEditor } from '../../../rich-text/rich-text-editor.js';
import { RichTextView } from '../../../rich-text/rich-text-view.js';
import { DateTimePicker } from '../../../ui/date-time-picker.js';
import type { WindowDraft } from '../use-window-draft.js';
import type { TransitionWindowContext, WindowFieldValues } from '../window-context.js';
import {
  FormDecorView,
  FormFieldShell,
  FormGrid,
  type FormGridItem,
} from '../../../forms/form-grid.js';
import { WillLockNotice } from '../../../forms/lock-notice.js';
import {
  LETTER_WINDOW_KEYS,
  LetterFieldEditor,
  letterFieldLabel,
} from './letter-fields-editors.js';
import { AssigneeField } from './assignee-field.js';
import { MinutesField } from './minutes-field.js';

/** Сливает ссылки значений пользовательских полей без дублей (приоритет у новых, W16-19). */
function mergeFieldRefs(
  prev: readonly CustomFieldRef[],
  added: readonly CustomFieldRef[],
): CustomFieldRef[] {
  if (added.length === 0) return [...prev];
  const byKey = new Map<string, CustomFieldRef>();
  for (const ref of prev) byKey.set(`${ref.kind}:${ref.id}`, ref);
  for (const ref of added) byKey.set(`${ref.kind}:${ref.id}`, ref);
  return [...byKey.values()];
}

/**
 * «Поля задачи»: текущие значения, меняются только выбранные в окне.
 * Раскладка окна (#496): общая сетка — половины рядом, подпись и подсказка
 * из окна (иначе имя и подсказка атрибута), метка «Закрепится после «…»».
 * Сначала системные поля, затем поля процесса (#431, Р7): редакторы
 * `variant="form"` в той же грамматике, подсказка поля — мелким текстом.
 * Архивные определения в контекст не попадают и не показываются.
 */
export function FieldsSection({
  section,
  context,
  draft,
  setFields,
  disabled,
  lockKeys = [],
  requiredFieldKeys,
  transitionName,
}: {
  section: Extract<EffectiveSection, { kind: 'fields' }>;
  context: TransitionWindowContext;
  draft: WindowDraft;
  setFields: (fields: WindowFieldValues) => void;
  disabled: boolean;
  /** Ключи, которые кнопка закрепит после нажатия (#496, Р4) — метка у поля. */
  lockKeys?: readonly string[];
  /** Ключи обязательных полей из гейта `fields_required` — показывают `*` (#1441). */
  requiredFieldKeys?: ReadonlySet<string>;
  /** Название кнопки — в метке «Закрепится после «…»». */
  transitionName?: string;
}) {
  const patch = (next: Partial<WindowFieldValues>) => setFields({ ...draft.fields, ...next });
  // Накапливаем refs выбранных значений (user/letter/record/counterparty), чтобы до ответа
  // сервера поле отображало имя/аватар вместо «Запись недоступна» (W16-19).
  const [pickedRefs, setPickedRefs] = useState<CustomFieldRef[]>([]);
  const refs = useMemo(
    () => mergeFieldRefs(context.customFieldRefs, pickedRefs),
    [context.customFieldRefs, pickedRefs],
  );
  const editable = !disabled && context.access.canEdit;
  const hasFormula = (key: string) => Boolean(section.formulas?.[key]);
  const locked = new Set(lockKeys);
  const formulaBadge = (
    <span className="text-[10px] leading-none text-info" title={ui.formulas.prefill.badge}>
      fx
    </span>
  );
  const notice = (key: string, showFormula: boolean) =>
    showFormula || locked.has(key) ? (
      <span className="flex items-center gap-1.5">
        {showFormula ? formulaBadge : null}
        {locked.has(key) ? (
          <WillLockNotice text={ui.forms.locks.willLock(transitionName ?? '')} />
        ) : null}
      </span>
    ) : null;

  // Раскладка окна (#496, Р2/Р3): порядок, ширина, подпись и подсказка —
  // из настроенного раздела; поля, которые добавило условие, — в конце.
  const items = section.elements.flatMap((element): FormGridItem[] => {
    if (isFormDecor(element)) {
      return [{ id: element.id, width: 'full', node: <FormDecorView decor={element} /> }];
    }
    const key = element.key;
    const id = customFieldIdOfKey(key);
    if (id === null) {
      return [
        {
          id: key,
          width: formFieldWidth(element),
          node: (
            <FormFieldShell
              label={element.label ?? labelOf(key)}
              required={requiredFieldKeys?.has(key) ?? false}
              hint={element.hint}
              height={
                key === 'description' || key === 'resolution'
                  ? (element.height ?? 'lines')
                  : undefined
              }
              notice={notice(key, hasFormula(key))}
            >
              {LETTER_WINDOW_KEYS.has(key) && draft.fields.letter ? (
                <LetterFieldEditor
                  field={key}
                  value={draft.fields.letter}
                  editable={editable}
                  onChange={(letter) => patch({ letter })}
                />
              ) : (
                <FieldEditor
                  field={key}
                  value={draft.fields}
                  editable={editable}
                  onChange={patch}
                />
              )}
            </FormFieldShell>
          ),
        },
      ];
    }
    const definition = context.customFieldDefinitions.find((item) => item.id === id);
    if (!definition) return [];
    return [
      {
        id: key,
        width: formFieldWidth(element),
        node: (
          <FormFieldShell
            label={element.label ?? definition.name}
            required={requiredFieldKeys?.has(key) ?? false}
            hint={element.hint ?? definition.hint}
            height={definition.type === 'long_text' ? (element.height ?? 'lines') : undefined}
            notice={notice(
              key,
              hasFormula(key) && draft.fields.customFields[definition.id] != null,
            )}
          >
            <CustomFieldEditor
              definition={definition}
              value={draft.fields.customFields[definition.id]}
              refs={refs}
              disabled={!editable}
              variant="form"
              onCommit={(value, committedRefs) => {
                if (committedRefs && committedRefs.length > 0) {
                  setPickedRefs((prev) => mergeFieldRefs(prev, committedRefs));
                }
                const next = { ...draft.fields.customFields };
                if (value === null) delete next[definition.id];
                else next[definition.id] = value;
                patch({ customFields: next });
              }}
            />
          </FormFieldShell>
        ),
      },
    ];
  });

  return <FormGrid items={items} />;
}

function labelOf(field: TransitionWindowFieldKey): string {
  switch (field) {
    case 'description':
      return ui.tasks.description;
    case 'deadline':
      return ui.tasks.deadline;
    case 'endDate':
      return ui.projects.endDate;
    case 'assignee':
      return ui.tasks.assignee;
    case 'plannedMinutes':
      return ui.tasks.plannedTime;
    default:
      return letterFieldLabel(field);
  }
}

function FieldEditor({
  field,
  value,
  editable,
  onChange,
}: {
  field: TransitionWindowFieldKey;
  value: WindowFieldValues;
  editable: boolean;
  onChange: (next: Partial<WindowFieldValues>) => void;
}) {
  switch (field) {
    case 'description':
      if (!editable) {
        return (
          <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
            {value.description ? (
              <RichTextView markdown={value.description} density="card" />
            ) : (
              <span className="text-sm text-muted-foreground">{ui.common.notSet}</span>
            )}
          </div>
        );
      }
      return (
        <RichTextEditor
          value={value.description}
          maxLength={5000}
          onChange={(next) => onChange({ description: next })}
          placeholder={ui.tasks.descriptionPlaceholder}
          ariaLabel={ui.tasks.description}
          minHeightClass="min-h-20"
        />
      );
    case 'deadline':
      return (
        <DateTimePicker
          value={value.deadline ? new Date(value.deadline) : null}
          onChange={(date) => onChange({ deadline: date ? date.toISOString() : null })}
          ariaLabel={ui.tasks.deadline}
          clearLabel={ui.tasks.removeDeadline}
        >
          <Button type="button" variant="outline" disabled={!editable} className="justify-start">
            {value.deadline
              ? new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' }).format(
                  new Date(value.deadline),
                )
              : ui.tasks.deadline}
          </Button>
        </DateTimePicker>
      );
    case 'endDate':
      return (
        <DateTimePicker
          value={fromLocalIsoDate(value.endDate ?? null)}
          onChange={(date) => onChange({ endDate: toLocalIsoDate(date) })}
          ariaLabel={ui.projects.endDate}
          clearLabel={ui.tasks.removeDeadline}
          withTime={false}
        >
          <Button type="button" variant="outline" disabled={!editable} className="justify-start">
            {value.endDate
              ? new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short' }).format(
                  new Date(`${value.endDate}T00:00:00`),
                )
              : ui.projects.endDate}
          </Button>
        </DateTimePicker>
      );
    case 'assignee':
      return <AssigneeField value={value.assigneeId} editable={editable} onChange={onChange} />;
    case 'plannedMinutes':
      return (
        <MinutesField
          value={value.plannedMinutes}
          editable={editable}
          onChange={(minutes) => onChange({ plannedMinutes: minutes })}
        />
      );
    default:
      return null;
  }
}

/** Локальная дата → ISO-дата контракта (`YYYY-MM-DD`, без сдвига в UTC). */
function toLocalIsoDate(date: Date | null): string | null {
  if (!date) return null;
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** ISO-дата контракта (`YYYY-MM-DD`) → локальная полночь для пикера. */
function fromLocalIsoDate(value: string | null): Date | null {
  return value ? new Date(`${value}T00:00:00`) : null;
}
