import { useState } from 'react';
import type {
  CustomFieldDefinition,
  CustomFieldValue,
  ProcessCategory,
  StepFieldKey,
  StepFieldWrite,
} from '@nodus/contracts';
import {
  STEP_LIMITS,
  STEP_PERSON_SYSTEM_FIELDS,
  STEP_SYSTEM_FIELDS_BY_CATEGORY,
  customFieldIdOfKey,
  customFieldKey,
  ui,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Plus, X } from 'lucide-react';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { TypeFormulaControl } from '../../../../../shared/custom-fields/formula/type-formula-control.js';
import { CustomFieldEditor } from '../../../../../shared/custom-fields/value-editor.js';
import { PanelAction } from '../../../../../shared/ui/panel/panel-kit.js';

type Mode = 'value' | 'formula' | 'actor';

/** Поля-люди письма (#463): туда пишут «нажавшего». */
const PERSON_FIELDS: ReadonlySet<string> = new Set(STEP_PERSON_SYSTEM_FIELDS);

/**
 * Поля, которые пишет шаг (#634): строка «поле → как задать → значение».
 * Значение — тем же редактором, что в карточке; формула считается по
 * записи, у которой нажали кнопку; пустое значение очищает поле. Срок и
 * приоритет — системные поля задачи; окно перевода приоритет не несёт.
 */
export function StepWritesEditor({
  writes,
  category,
  allowPriority = true,
  includeSystemFields = true,
  targetDefinitions,
  readOnly,
  onChange,
}: {
  writes: readonly StepFieldWrite[];
  category: ProcessCategory;
  /** Системное поле «Приоритет» доступно не всем шагам. */
  allowPriority?: boolean;
  /** Включать ли системные поля записи (для строк реестра — false). */
  includeSystemFields?: boolean;
  /** Ограничение списка записываемых атрибутов (напр. колонки выбранного реестра). */
  targetDefinitions?: readonly CustomFieldDefinition[];
  readOnly: boolean;
  onChange: (writes: StepFieldWrite[]) => void;
}) {
  const s = ui.automation.steps;
  // «Формулой» до первого сохранения формулы: в черновике шаг без формулы
  // не живёт (как проверка-формула #635), выбор режима держит строка.
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const allDefs = useCustomFieldDefinitions().data ?? [];
  const definitions = (targetDefinitions ?? allDefs).filter(
    (definition) => definition.type !== 'counter',
  );
  const hostDefinitions = (useCustomFieldDefinitions(category).data ??
    []) as CustomFieldDefinition[];
  // Системные поля категории (#463: у письма — резолюция и люди письма).
  const systemKeys = includeSystemFields
    ? STEP_SYSTEM_FIELDS_BY_CATEGORY[category === 'letter' ? 'letter' : 'task'].filter(
        (key) => allowPriority || key !== 'priority',
      )
    : [];
  const used = new Set(writes.map((write) => write.field));
  const update = (index: number, write: StepFieldWrite) =>
    onChange(writes.map((current, i) => (i === index ? write : current)));
  const remove = (index: number) => onChange(writes.filter((_, i) => i !== index));
  const firstFree =
    systemKeys.find((key) => !used.has(key)) ??
    definitions.map((d) => customFieldKey(d.id)).find((key) => !used.has(key));

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {writes.length === 0 ? (
        <span className="flex h-8 items-center text-sm text-muted-foreground">{s.writeEmpty}</span>
      ) : null}
      {writes.map((write, index) => {
        const id = customFieldIdOfKey(write.field);
        const definition = id ? definitions.find((d) => d.id === id) : undefined;
        const mode: Mode =
          write.value.kind === 'actor'
            ? 'actor'
            : write.value.kind === 'formula' || pending.has(write.field)
              ? 'formula'
              : 'value';
        const person = PERSON_FIELDS.has(write.field) || definition?.type === 'user';
        return (
          <div
            key={`${write.field}:${index}`}
            className="flex min-w-0 flex-wrap items-center gap-2"
          >
            <Select
              value={write.field}
              disabled={readOnly}
              onValueChange={(field) =>
                update(index, {
                  field: field as StepFieldKey,
                  value: { kind: 'value', value: null },
                })
              }
            >
              <SelectTrigger className="w-52 min-w-0" aria-label={s.rowFields}>
                <SelectValue placeholder={s.writeFieldPlaceholder} />
              </SelectTrigger>
              <SelectContent position="popper" className="nokey">
                {systemKeys.map((key) => (
                  <SelectItem key={key} value={key} disabled={used.has(key) && key !== write.field}>
                    {s.systemFields[key]}
                  </SelectItem>
                ))}
                {definitions.map((d) => (
                  <SelectItem
                    key={d.id}
                    value={customFieldKey(d.id)}
                    disabled={
                      used.has(customFieldKey(d.id)) && customFieldKey(d.id) !== write.field
                    }
                  >
                    {d.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={mode}
              disabled={readOnly}
              onValueChange={(next) => {
                if (next === mode) return;
                const rest = new Set(pending);
                if (next === 'formula') rest.add(write.field);
                else rest.delete(write.field);
                setPending(rest);
                if (next === 'value') {
                  update(index, { field: write.field, value: { kind: 'value', value: null } });
                }
                if (next === 'actor') {
                  update(index, { field: write.field, value: { kind: 'actor' } });
                }
              }}
            >
              <SelectTrigger className="w-36 min-w-0" aria-label={s.valueModes.value}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="nokey">
                <SelectItem value="value">{s.valueModes.value}</SelectItem>
                <SelectItem value="formula">{s.valueModes.formula}</SelectItem>
                {person ? <SelectItem value="actor">{s.valueModes.actor}</SelectItem> : null}
              </SelectContent>
            </Select>
            <div className="min-w-48 flex-1">
              {mode === 'actor' ? (
                <span className="flex h-8 items-center text-sm text-muted-foreground">
                  {s.valueModes.actorHint}
                </span>
              ) : mode === 'formula' ? (
                <TypeFormulaControl
                  hostKind={category}
                  definition={definition}
                  targetType={write.field === 'deadline' ? 'datetime' : 'text'}
                  label={definition?.name ?? s.systemFields.deadline}
                  ownDefinitions={hostDefinitions}
                  value={write.value.kind === 'formula' ? write.value.formula : null}
                  readOnly={readOnly}
                  allowRelated
                  removable={false}
                  onChange={(formula) =>
                    formula &&
                    update(index, { field: write.field, value: { kind: 'formula', formula } })
                  }
                />
              ) : (
                <ConstantValue
                  write={write}
                  definition={definition}
                  readOnly={readOnly}
                  onChange={(value) =>
                    update(index, { field: write.field, value: { kind: 'value', value } })
                  }
                />
              )}
            </div>
            {readOnly ? null : (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground hover:text-danger"
                aria-label={s.removeWrite}
                title={s.removeWrite}
                onClick={() => remove(index)}
              >
                <X />
              </Button>
            )}
          </div>
        );
      })}
      {readOnly || writes.length >= STEP_LIMITS.writes || firstFree === undefined ? null : (
        <PanelAction
          icon={Plus}
          onClick={() =>
            onChange([...writes, { field: firstFree, value: { kind: 'value', value: null } }])
          }
        >
          {s.addWrite}
        </PanelAction>
      )}
    </div>
  );
}

/** Готовое значение поля: атрибут — редактором карточки, срок — датой,
 *  приоритет — списком. */
function ConstantValue({
  write,
  definition,
  readOnly,
  onChange,
}: {
  write: StepFieldWrite;
  definition: CustomFieldDefinition | undefined;
  readOnly: boolean;
  onChange: (value: CustomFieldValue | null) => void;
}) {
  const s = ui.automation.steps;
  const value = write.value.kind === 'value' ? write.value.value : null;
  if (write.field === 'priority') {
    return (
      <Select
        value={typeof value === 'string' ? value : undefined}
        disabled={readOnly}
        onValueChange={(next) => onChange(next)}
      >
        <SelectTrigger className="w-44 min-w-0" aria-label={s.systemFields.priority}>
          <SelectValue placeholder={s.systemFields.priority} />
        </SelectTrigger>
        <SelectContent position="popper" className="nokey">
          {(['low', 'normal', 'high', 'urgent'] as const).map((priority) => (
            <SelectItem key={priority} value={priority}>
              {s.priorities[priority]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  if (write.field === 'deadline') {
    return (
      <Input
        type="date"
        className="h-8 w-44"
        aria-label={s.systemFields.deadline}
        disabled={readOnly}
        value={typeof value === 'string' ? value.slice(0, 10) : ''}
        onChange={(event) =>
          onChange(
            event.target.value ? new Date(`${event.target.value}T18:00:00`).toISOString() : null,
          )
        }
      />
    );
  }
  if (write.field === 'resolution') {
    return (
      <Input
        className="h-8"
        aria-label={s.systemFields.resolution}
        disabled={readOnly}
        maxLength={5000}
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => onChange(event.target.value || null)}
      />
    );
  }
  if (!definition) return null;
  return (
    <CustomFieldEditor
      definition={definition}
      value={value ?? undefined}
      refs={[]}
      disabled={readOnly}
      variant="form"
      onCommit={(next: CustomFieldValue | null) => onChange(next ?? null)}
    />
  );
}
