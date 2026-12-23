import type { CreationFieldKey, CreationForm, CustomFieldDefinition } from '@nodus/contracts';
import { creationSlots, customFieldIdOfKey } from '@nodus/contracts';

import {
  applyFormulaPrefill,
  withNode,
  withTitle,
  withValue,
  type TaskCreateDraft,
} from './task-create-draft.js';

/**
 * Модель автозаполнения и ручных правок черновика окна создания задачи (#437, #496, #632, #1808):
 * подстановка подразделения автора, очистка полей при смене ветки старта,
 * слияние формульного префилла без затирания ручного ввода.
 */

/** Ключ названия в трассе префилла: человек тронул — формула не затирает. */
export const TITLE_KEY = 'title';

/** Следы автозаполнения и ручных правок окна создания (сбрасываются при открытии). */
export interface TaskCreateTrackingRefs {
  autoFilled: Record<string, unknown>;
  touched: Set<string>;
  autoTitle: string | null;
  autoType: string | null;
}

/** Создаёт чистый набор следов автозаполнения и ручных правок. */
export function createTrackingRefs(): TaskCreateTrackingRefs {
  return { autoFilled: {}, touched: new Set(), autoTitle: null, autoType: null };
}

/**
 * Значения по умолчанию «подразделение автора» для видимых слотов окна создания (#437):
 * если у атрибута настроено `defaultValue.kind === 'author_department'` и у пользователя
 * задано подразделение, поле предзаполняется сразу в окне (с возможностью поменять руками).
 */
export function authorDepartmentPrefill(
  form: CreationForm,
  definitions: readonly CustomFieldDefinition[],
  departmentId: string | null | undefined,
): Record<string, string> {
  if (!departmentId) return {};
  const byId = new Map(definitions.map((definition) => [definition.id, definition]));
  const result: Record<string, string> = {};
  for (const slot of creationSlots(form)) {
    if (slot.preset !== null || slot.formula) continue;
    const fieldId = customFieldIdOfKey(slot.key);
    if (!fieldId) continue;
    const definition = byId.get(fieldId);
    if (definition?.defaultValue?.kind === 'author_department') {
      result[slot.key] = departmentId;
    }
  }
  return result;
}

/** Применяет автоподстановку «подразделение автора» к нетронутым пустым полям черновика. */
export function applyAuthorDepartmentDefaults(
  draft: TaskCreateDraft,
  defaults: Record<string, string>,
  touched: ReadonlySet<string>,
): TaskCreateDraft {
  let next = draft;
  for (const [key, value] of Object.entries(defaults)) {
    if (touched.has(key) || next.values[key] !== undefined) continue;
    next = withValue(next, key as CreationFieldKey, value);
  }
  return next;
}

/**
 * При смене активной ветки старта сохраняет введённые значения общих видимых слотов
 * и очищает поля, отсутствующие в новой форме создания (#1808 Р9).
 * Поле `project` всегда сохраняется в `draft.values` как контекст места для
 * `useResolvedCreation` (при наличии пресета `project` в активной форме
 * `buildCreateBody` и `resolveEffectiveProjectContext` его игнорируют — это
 * исключает цикл ре-рендеров между веткой по проекту и пресетом `project`).
 */
export function pruneDraftForForm(draft: TaskCreateDraft, nextForm: CreationForm): TaskCreateDraft {
  const allowed = new Set<string>(
    creationSlots(nextForm)
      .filter((slot) => slot.preset === null)
      .map((slot) => slot.key),
  );
  const nextValues: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(draft.values)) {
    if (allowed.has(key) || key === 'project') {
      nextValues[key] = value;
    }
  }
  return { ...draft, values: nextValues };
}

/**
 * Применяет формульные значения и формульное название к черновику, не затирая
 * поля и название, уже отредактированные пользователем (#496, #632).
 */
export function mergeFormulaPrefillIntoDraft(
  prev: TaskCreateDraft,
  values: Record<string, unknown>,
  refs: TaskCreateTrackingRefs,
): TaskCreateDraft {
  const { title: formulaTitle, ...slotValues } = values;
  const applied = applyFormulaPrefill(prev, slotValues, {
    auto: refs.autoFilled,
    touched: refs.touched,
  });
  refs.autoFilled = applied.auto;
  const titleUntouched =
    !refs.touched.has(TITLE_KEY) && (prev.title === '' || prev.title === refs.autoTitle);
  if (typeof formulaTitle === 'string' && titleUntouched) {
    refs.autoTitle = formulaTitle;
    return withTitle(applied.draft, formulaTitle);
  }
  return applied.draft;
}

/**
 * Обновляет значение слота при ручной правке пользователем:
 * помечает ключ как тронутый, снимает авто-префилл и сбрасывает узел при смене проекта.
 */
export function applyManualFieldChange(
  draft: TaskCreateDraft,
  key: CreationFieldKey,
  value: unknown,
  refs: TaskCreateTrackingRefs,
): TaskCreateDraft {
  refs.touched.add(key);
  delete refs.autoFilled[key];
  const next = withValue(draft, key, value);
  return key === 'project' && value !== draft.values.project ? withNode(next, null) : next;
}
