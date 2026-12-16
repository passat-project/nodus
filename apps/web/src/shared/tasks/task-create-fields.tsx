import { useState, type ReactNode } from 'react';
import type { CreationFieldSlot, CustomFieldDefinition, CustomFieldRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';
import { Plus, X } from 'lucide-react';

import { projectsAvailable } from '../api/projects-available.js';
import { useActiveUsersList } from '../api/users-list.js';
import { CustomFieldEditor } from '../custom-fields/value-editor.js';
import { RichTextEditor } from '../rich-text/rich-text-editor.js';
import { AbsenceBadge } from '../absences/absence-badge.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { MobilePeopleAvatarStack } from '../ui/mobile-people-choice.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { DateTimePicker } from '../ui/date-time-picker.js';
import { PeoplePicker } from '../ui/people-picker.js';
import { ProjectPicker } from '../ui/project-picker.js';
import { FilterCombobox } from '../views/filter-combobox.js';

/**
 * Контролы полей окна создания (#432): системные поля задачи и атрибуты типа.
 * Вынесены из тела формы (I5): тело — раскладка и подписи, здесь — ввод.
 */

/** Контрол поля: тот же и в окне создания, и в редакторе скрытого значения
 *  («Окно создания» — администратор видит ровно то, что увидит сотрудник). */
export function SlotControl({
  slot,
  definition,
  value,
  invalid,
  label,
  minDate,
  excludedProjectTypeIds,
  descriptionFooter,
  onChange,
}: {
  slot: CreationFieldSlot;
  definition: CustomFieldDefinition | undefined;
  value: unknown;
  invalid: boolean;
  label: string;
  /** Нижняя граница выбора дня (`YYYY-MM-DD`) для слотов с `minDate: 'today'` (#437). */
  minDate?: string;
  /** Типы проектов, исключённые в «Где создаётся» типа задачи (#1390). */
  excludedProjectTypeIds?: readonly string[];
  /** Дополнительная нижняя полоса внутри поля «Описание» (миниатюры файлов при создании, #495). */
  descriptionFooter?: ReactNode;
  onChange: (value: unknown) => void;
}) {
  if (definition) {
    return (
      <CustomFieldSlotEditor
        definition={definition}
        value={value}
        invalid={invalid}
        minDate={minDate}
        onChange={onChange}
      />
    );
  }

  switch (slot.key) {
    case 'description':
      return (
        <RichTextEditor
          value={typeof value === 'string' ? value : ''}
          onChange={(next) => onChange(next)}
          placeholder={
            slot.label ? ui.taskCreate.valuePlaceholder : ui.tasks.descriptionPlaceholder
          }
          ariaLabel={label}
          maxLength={5000}
          minHeightClass="min-h-24"
          footer={descriptionFooter}
          className={cn(invalid && 'border-danger')}
        />
      );
    case 'assignee':
      return <AssigneeField value={value} invalid={invalid} label={label} onChange={onChange} />;
    case 'coexecutors':
    case 'observers':
      return <PeopleField value={value} invalid={invalid} label={label} onChange={onChange} />;
    case 'deadline':
      return (
        <div className={cn('min-w-0', invalid && 'rounded-lg ring-1 ring-danger')}>
          <DateTimePicker
            value={typeof value === 'string' ? new Date(value) : null}
            onChange={(date) => onChange(date ? date.toISOString() : null)}
            ariaLabel={label}
            minDate={minDate}
          />
        </div>
      );
    case 'priority':
      return (
        <Select
          value={typeof value === 'string' ? value : 'normal'}
          onValueChange={(next) => onChange(next)}
        >
          <SelectTrigger
            className={cn('h-8 w-full', invalid && 'border-danger')}
            aria-label={label}
            aria-invalid={invalid || undefined}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {(['low', 'normal', 'high', 'urgent'] as const).map((priority) => (
              <SelectItem key={priority} value={priority}>
                {ui.tasks.priority[priority]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    case 'project':
      return projectsAvailable() ? (
        <ProjectPicker
          value={typeof value === 'string' ? value : undefined}
          onChange={(id) => onChange(id ?? null)}
          ariaLabel={label}
          excludedProjectTypeIds={excludedProjectTypeIds}
        />
      ) : (
        <p className="text-xs text-muted-foreground">{ui.taskCreate.projectUnavailable}</p>
      );
    default:
      return null;
  }
}

function AssigneeField({
  value,
  invalid,
  label,
  onChange,
}: {
  value: unknown;
  invalid: boolean;
  label: string;
  onChange: (value: unknown) => void;
}) {
  const { data: users } = useActiveUsersList();
  const options = (users?.items ?? []).map((user) => ({
    value: user.id,
    label: user.displayName,
    avatarUrl: user.avatarUrl ?? null,
  }));
  return (
    <div className={cn('min-w-0', invalid && 'rounded-lg ring-1 ring-danger')}>
      <FilterCombobox
        options={options}
        value={typeof value === 'string' ? value : undefined}
        onChange={(id) => onChange(id ?? null)}
        ariaLabel={label}
        placeholder={ui.common.notSet}
      />
    </div>
  );
}

/** Соисполнители и наблюдатели: на десктопе — чипами, на телефоне — компактным стеком аватарок (#1283). */
function PeopleField({
  value,
  invalid,
  label,
  onChange,
}: {
  value: unknown;
  invalid: boolean;
  label: string;
  onChange: (value: unknown) => void;
}) {
  const isMobile = useIsMobile();
  const { data: users } = useActiveUsersList();
  const selected = Array.isArray(value) ? (value as string[]) : [];
  const byId = new Map((users?.items ?? []).map((user) => [user.id, user]));
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((entry) => entry !== id) : [...selected, id]);

  if (isMobile) {
    const selectedPeople = selected.map((id) => ({
      id,
      displayName: byId.get(id)?.displayName ?? id,
      avatarUrl: byId.get(id)?.avatarUrl ?? null,
    }));
    return (
      <PeoplePicker selectedIds={selected} multiple ariaLabel={label} onToggle={(id) => toggle(id)}>
        <MobilePeopleAvatarStack
          people={selectedPeople}
          placeholder={ui.common.notSet}
          ariaLabel={label}
          invalid={invalid}
        />
      </PeoplePicker>
    );
  }

  return (
    <PeoplePicker
      selectedIds={selected}
      multiple
      ariaLabel={label}
      onToggle={(id) => toggle(id)}
      width="field"
    >
      {/* Поле-триггер не притворяется кнопкой: внутри живут кнопки удаления
          чипов, поэтому контейнер — группа, а открывает список настоящая
          кнопка «+» (Enter/Space работают нативно, #1195). */}
      <div
        role="group"
        aria-label={label}
        className={cn(
          'flex min-h-8 w-full min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-input px-1.5 py-1',
          invalid && 'border-danger',
        )}
      >
        {selected.length === 0 ? (
          <span className="px-1 text-xs text-muted-foreground">{ui.common.notSet}</span>
        ) : (
          selected.map((id) => (
            <span
              key={id}
              className="flex items-center gap-1 rounded-md bg-accent py-0.5 pr-1 pl-0.5 text-xs"
            >
              <PersonAvatar
                name={byId.get(id)?.displayName ?? ''}
                avatarUrl={byId.get(id)?.avatarUrl ?? null}
                className="size-4"
              />
              <span className="max-w-28 truncate">{byId.get(id)?.displayName ?? id}</span>
              <AbsenceBadge userId={id} className="size-[0.6rem]" />
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  toggle(id);
                }}
                aria-label={`${ui.common.remove}: ${byId.get(id)?.displayName ?? ''}`}
                className="rounded-sm text-muted-foreground hover:text-foreground"
              >
                <X className="size-[0.6rem]" strokeWidth={2} />
              </button>
            </span>
          ))
        )}
        <button
          type="button"
          aria-label={label}
          className="ml-auto flex size-[1.2rem] shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Plus className="size-[0.8rem]" strokeWidth={2} />
        </button>
      </div>
    </PeoplePicker>
  );
}

/** Обёртка редактора атрибута в окне создания (#1616): сохраняет `refs` выбранных
 *  записей (проект, задача, письмо, контрагент, папка, строка реестра), чтобы после
 *  выбора показывалось название записи, а не заглушка «Запись недоступна». */
function CustomFieldSlotEditor({
  definition,
  value,
  invalid,
  minDate,
  onChange,
}: {
  definition: CustomFieldDefinition;
  value: unknown;
  invalid: boolean;
  minDate?: string;
  onChange: (value: unknown) => void;
}) {
  const [pickedRefs, setPickedRefs] = useState<CustomFieldRef[]>([]);
  const mergedRefs = [...(definition.defaultRefs ?? []), ...pickedRefs];
  return (
    <div className={cn('min-w-0', invalid && 'rounded-lg ring-1 ring-danger')}>
      <CustomFieldEditor
        definition={definition}
        value={value as never}
        refs={mergedRefs}
        variant="form"
        minDate={minDate}
        onCommit={(next, refs) => {
          // Сливаем ссылки по id, чтобы мультивыбор (`users`) не затирал ранее выбранных (#1616).
          if (refs && refs.length > 0) {
            setPickedRefs((prev) => [
              ...new Map([...prev, ...refs].map((r) => [r.id, r])).values(),
            ]);
          }
          onChange(next);
        }}
      />
    </div>
  );
}
