import type { CustomFieldValue, StepInputDescriptor, StepTaskInput } from '@nodus/contracts';
import { isCustomFieldValueFilled, ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { cn } from '@nodus/ui/lib/utils';
import { FileStack } from 'lucide-react';

import { TaskCreateStructure, useTaskCreateStructure } from '../../tasks/task-create-structure.js';
import { PeopleField } from '../../ui/people-field.js';
import {
  isRegistryFormComplete,
  StepRegistryForm,
  stepRegistryValue,
} from './step-registry-form.js';
import { StepRowsInput, filledRows, type StepRow } from './step-rows-input.js';
import { isStepTaskFormComplete, StepTaskForm, stepTaskValue } from './step-task-form.js';

/** Ввод окна по шагу: `TransitionFormInput.steps[stepId]`. Исполнитель —
 *  у каждой создаваемой задачи свой: ключ — отмеченное значение, у одиночной
 *  задачи — `''`. Не задан — по правилу шаблона (умолчание дескриптора). */
export interface StepInputValue {
  picks?: string[];
  assignees?: Readonly<Record<string, string>>;
  nodeId?: string;
  /** Форма создаваемой задачи (#463): введённое поверх значений шаблона. */
  task?: StepTaskInput;
  /** Строки поручений (#463, режим «строки в окне»). */
  rows?: StepRow[];
  /** Поля формы строки реестра (`add_registry_row` с `form: true`, #557). */
  registryFields?: Record<string, CustomFieldValue>;
}
export type StepInputsValue = Readonly<Record<string, StepInputValue>>;

const SINGLE = '';

/** Исполнитель задачи: выбранный в окне, иначе — умолчание правила. */
function assigneeOf(
  input: StepInputValue,
  key: string,
  fallback: StepInputDescriptor['defaultAssignee'],
): string | null {
  return input.assignees?.[key] ?? fallback?.id ?? null;
}

/** Заполнено ли всё, что спрашивает окно (иначе «Применить» недоступна):
 *  у каждой задачи, которую создаст шаг, должен быть исполнитель. */
export function stepInputsComplete(
  descriptors: readonly StepInputDescriptor[],
  value: StepInputsValue,
): boolean {
  return descriptors.every((descriptor) => {
    const input = value[descriptor.stepId] ?? {};
    if (descriptor.folder && !input.nodeId) return false;
    if (descriptor.registryForm) {
      return isRegistryFormComplete(descriptor.registryForm, input.registryFields);
    }
    if (descriptor.form) {
      return isStepTaskFormComplete(
        descriptor.form,
        input.task,
        descriptor.assignee === 'required',
      );
    }
    if (descriptor.rows) return filledRows(input.rows).length > 0;
    if (descriptor.picks) {
      const picked = new Set(input.picks ?? []);
      if (picked.size === 0) return false;
      if (descriptor.assignee === null) return true;
      return descriptor.picks
        .filter((option) => picked.has(option.value))
        .every((option) => assigneeOf(input, option.value, option.assignee) !== null);
    }
    return (
      descriptor.assignee === null || assigneeOf(input, SINGLE, descriptor.defaultAssignee) !== null
    );
  });
}

/**
 * Окно дозаполнения (#436): «Следующая задача: <шаблон>». Галочки «Кому
 * выдать» — по задаче на каждую; у каждой отмеченной строки — СВОЙ
 * исполнитель (руководитель отмеченного подразделения, отмеченный сотрудник
 * или выбранный здесь), заменить можно, если шаблон это разрешает.
 * Выданное и незакрытое — «уже выдано», недоступно. Папку «из окна»
 * выбирают тем же деревом, что в окне создания задачи.
 */
export function StepInputsBlock({
  descriptors,
  value,
  disabled,
  onChange,
}: {
  descriptors: readonly StepInputDescriptor[];
  value: StepInputsValue;
  disabled: boolean;
  onChange: (value: StepInputsValue) => void;
}) {
  const w = ui.automation.templates.window;
  const patch = (stepId: string, next: StepInputValue) =>
    onChange({ ...value, [stepId]: { ...value[stepId], ...next } });
  const setAssignee = (stepId: string, key: string, userId: string | undefined) => {
    const current = { ...(value[stepId]?.assignees ?? {}) };
    if (userId) current[key] = userId;
    else delete current[key];
    patch(stepId, { assignees: current });
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {descriptors.map((descriptor) => {
        const input = value[descriptor.stepId] ?? {};
        const picks = new Set(input.picks ?? []);
        const asks = descriptor.assignee !== null;
        return (
          <section
            key={descriptor.stepId}
            aria-label={`${w.title}: ${descriptor.templateName}`}
            className={cn(
              'flex min-w-0 flex-col gap-2',
              // Форма создания — поля окна как есть, без вложенной подложки.
              !(descriptor.form || descriptor.rows || descriptor.registryForm) &&
                'rounded-xl bg-muted/50 p-3',
            )}
          >
            {/* Форма и строки создания (#463, #557): окно само называется действием —
                служебная шапка «Следующая задача: …» там лишняя. */}
            {descriptor.form || descriptor.rows || descriptor.registryForm ? null : (
              <p className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
                <FileStack className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{`${w.title}: ${descriptor.templateName}`}</span>
              </p>
            )}
            {descriptor.registryForm ? (
              <StepRegistryForm
                registryForm={descriptor.registryForm}
                values={input.registryFields}
                disabled={disabled}
                onChange={(registryFields) => patch(descriptor.stepId, { registryFields })}
              />
            ) : descriptor.rows ? (
              <StepRowsInput
                descriptor={descriptor}
                rows={input.rows ?? []}
                disabled={disabled}
                onChange={(rows) => patch(descriptor.stepId, { rows })}
              />
            ) : descriptor.form ? (
              <StepTaskForm
                form={descriptor.form}
                task={input.task}
                assigneeRequired={descriptor.assignee === 'required'}
                disabled={disabled}
                onChange={(task) => patch(descriptor.stepId, { task })}
              />
            ) : descriptor.picks ? (
              <fieldset className="flex min-w-0 flex-col gap-1">
                <legend className="mb-1 flex w-full justify-between text-xs text-muted-foreground">
                  <span>{w.picks}</span>
                  {asks ? <span>{w.assignee}</span> : null}
                </legend>
                {descriptor.picks.map((option) => {
                  const issued = option.issued !== null;
                  const checked = !issued && picks.has(option.value);
                  return (
                    <div
                      key={option.value}
                      className={cn(
                        'flex min-h-9 min-w-0 items-center gap-2 rounded-md px-1.5 text-sm',
                        issued ? 'text-muted-foreground' : 'hover:bg-muted',
                      )}
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                        <Checkbox
                          checked={issued || checked}
                          disabled={disabled || issued}
                          onCheckedChange={(next) => {
                            const set = new Set(picks);
                            if (next === true) set.add(option.value);
                            else set.delete(option.value);
                            patch(descriptor.stepId, { picks: [...set] });
                          }}
                        />
                        <span className="min-w-0 truncate">{option.label}</span>
                      </label>
                      {issued ? (
                        <span className="shrink-0 text-xs">
                          {option.issued?.name ? `${w.issued} · ${option.issued.name}` : w.issued}
                        </span>
                      ) : asks && checked ? (
                        <AssigneeInput
                          userId={assigneeOf(input, option.value, option.assignee)}
                          label={`${w.assignee}: ${option.label}`}
                          disabled={disabled}
                          onChange={(userId) =>
                            setAssignee(descriptor.stepId, option.value, userId)
                          }
                        />
                      ) : asks && option.assignee ? (
                        <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                          {option.assignee.name}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </fieldset>
            ) : asks ? (
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">{w.assignee}</span>
                <AssigneeInput
                  userId={assigneeOf(input, SINGLE, descriptor.defaultAssignee)}
                  label={w.assignee}
                  disabled={disabled}
                  onChange={(userId) => setAssignee(descriptor.stepId, SINGLE, userId)}
                />
              </div>
            ) : null}
            {descriptor.folder && descriptor.projectId ? (
              <FolderInput
                projectId={descriptor.projectId}
                value={input.nodeId ?? null}
                onChange={(nodeId) => patch(descriptor.stepId, { nodeId })}
              />
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/** Исполнитель одной задачи: один сотрудник; пусто — подсказка «выберите». */
function AssigneeInput({
  userId,
  label,
  disabled,
  onChange,
}: {
  userId: string | null;
  label: string;
  disabled: boolean;
  onChange: (userId: string | undefined) => void;
}) {
  const w = ui.automation.templates.window;
  return (
    <div className="w-60 max-w-[55%] min-w-0 shrink-0">
      <PeopleField
        selectedIds={userId ? [userId] : []}
        placeholder={w.assigneeMissing}
        ariaLabel={label}
        disabled={disabled}
        onToggle={(next) => onChange(next === userId ? undefined : next)}
      />
    </div>
  );
}

/** «Папка» — дерево папок проекта исходной записи (как в окне создания). */
function FolderInput({
  projectId,
  value,
  onChange,
}: {
  projectId: string;
  value: string | null;
  onChange: (nodeId: string) => void;
}) {
  const structure = useTaskCreateStructure(projectId, undefined);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted-foreground">{ui.automation.templates.window.folder}</span>
      <TaskCreateStructure structure={structure} value={value} onChange={onChange} />
    </div>
  );
}

/** Тело `form.steps` (#463): у шага с формой задачи уходят значения шаблона
 *  с правками человека — нетронутая форма тоже создаёт задачу по шаблону. */
export function stepInputsBody(
  descriptors: readonly StepInputDescriptor[],
  value: StepInputsValue,
): StepInputsValue {
  const out: Record<string, StepInputValue> = { ...value };
  for (const descriptor of descriptors) {
    if (descriptor.registryForm) {
      const merged = stepRegistryValue(
        descriptor.registryForm,
        value[descriptor.stepId]?.registryFields,
      );
      const cleaned = Object.fromEntries(
        Object.entries(merged).filter(([, v]) => isCustomFieldValueFilled(v)),
      ) as Record<string, CustomFieldValue>;
      out[descriptor.stepId] = { ...value[descriptor.stepId], registryFields: cleaned };
      continue;
    }
    if (descriptor.rows) {
      out[descriptor.stepId] = {
        ...value[descriptor.stepId],
        rows: filledRows(value[descriptor.stepId]?.rows),
      };
      continue;
    }
    if (!descriptor.form) continue;
    const input = value[descriptor.stepId] ?? {};
    const task = stepTaskValue(descriptor.form, input.task);
    out[descriptor.stepId] = { ...input, task: cleanTask(task) };
  }
  return out;
}

/** Пустые строки и списки не отправляются: схема ввода их не принимает. */
function cleanTask(task: StepTaskInput): StepTaskInput {
  const entries = Object.entries(task)
    .map(([k, v]) => {
      if (k === 'customFields' && v && typeof v === 'object' && !Array.isArray(v)) {
        const cleaned = Object.fromEntries(
          Object.entries(v as Record<string, CustomFieldValue>).filter(([, val]) =>
            isCustomFieldValueFilled(val),
          ),
        );
        return [k, Object.keys(cleaned).length > 0 ? cleaned : undefined] as const;
      }
      return [k, v] as const;
    })
    .filter(([, v]) =>
      Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v.trim().length > 0 : v != null,
    );
  return Object.fromEntries(entries) as StepTaskInput;
}
