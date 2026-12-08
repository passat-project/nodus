import { useState } from 'react';
import type { CustomFieldValue, StepInputDescriptor, StepTaskInput } from '@nodus/contracts';
import { isCustomFieldValueFilled } from '@nodus/contracts';

import { isRegistryFormComplete, stepRegistryValue } from './step-registry-form.js';
import { filledRows, type StepRow } from './step-rows-input.js';
import { isStepTaskFormComplete, stepTaskValue } from './step-task-form.js';

/** Ввод окна по шагу: `TransitionFormInput.steps[stepId]`. */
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

/** Ключ исполнителя для шага создания одной задачи (без списка отметок `picks`). */
export const SINGLE_STEP_KEY = '';

/** Исполнитель задачи: выбранный в окне, иначе — умолчание правила. */
export function assigneeOf(
  input: StepInputValue,
  key: string,
  fallback: StepInputDescriptor['defaultAssignee'],
): string | null {
  return input.assignees?.[key] ?? fallback?.id ?? null;
}

/** Инициализирует ввод шагов предвыбранными `defaultChecked` из дескрипторов (#38 п.4, п.8). */
export function initStepInputs(descriptors: readonly StepInputDescriptor[]): StepInputsValue {
  const initial: Record<string, StepInputValue> = {};
  for (const descriptor of descriptors) {
    if (!descriptor.picks) continue;
    const preselected = descriptor.picks
      .filter((option) => option.defaultChecked === true && option.issued === null)
      .map((option) => option.value);
    if (preselected.length > 0) {
      initial[descriptor.stepId] = { picks: preselected };
    }
  }
  return initial;
}

/** Состояние ввода шагов окна перехода: сбрасывается на `defaultChecked` при смене кнопки. */
export function useStepInputsState(
  transitionId: string,
  descriptors: readonly StepInputDescriptor[],
) {
  const [stepInputs, setStepInputs] = useState<StepInputsValue>(() => initStepInputs(descriptors));
  const [ownerId, setOwnerId] = useState(transitionId);
  if (ownerId !== transitionId) {
    setOwnerId(transitionId);
    setStepInputs(initStepInputs(descriptors));
  }
  return [stepInputs, setStepInputs] as const;
}

/** Заполнено ли всё, что спрашивает окно (иначе «Применить» недоступна). */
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
    if (descriptor.pickPeople) {
      if ((input.picks?.length ?? 0) === 0) return false;
      return (
        descriptor.assignee === null ||
        assigneeOf(input, SINGLE_STEP_KEY, descriptor.defaultAssignee) !== null
      );
    }
    if (descriptor.picks) {
      const picked = new Set(input.picks ?? []);
      if (picked.size === 0) return false;
      if (descriptor.assignee === null) return true;
      return descriptor.picks
        .filter((option) => picked.has(option.value))
        .every((option) => assigneeOf(input, option.value, option.assignee) !== null);
    }
    return (
      descriptor.assignee === null ||
      assigneeOf(input, SINGLE_STEP_KEY, descriptor.defaultAssignee) !== null
    );
  });
}

/** Тело `form.steps` (#463): у шага с формой задачи уходят значения шаблона с правками человека. */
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
