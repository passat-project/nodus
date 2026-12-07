import { toast } from 'sonner';
import {
  ErrorCode,
  defaultCreationForm,
  isTitleHidden,
  requiredCreateKeys,
  typeCreationFormOf,
  ui,
} from '@nodus/contracts';

import { ApiError } from '../api-client.js';
import { useCreateTask } from '../api/task-create.js';
import { isNumberConfirmCancelled, numberingErrorText } from '../custom-fields/number-confirm.js';
import { useCreatableProcessTypes } from '../api/process-types-api.js';
import { DEFAULT_TASK_TYPE_CODE } from '@nodus/contracts';
import { buildCreateBody, emptyDraft, type TaskCreatePrefill } from './task-create-draft.js';
import { openTaskCreate } from './task-create-store.js';
import { createFailureOf } from './task-create-errors.js';

/**
 * Быстрые входы (#432, Р10): плюсик колонки, плюсик доски проекта, строка
 * подзадачи. Решение «создать сразу или открыть окно» — по эффективной
 * форме типа быстрых входов (код `task`): если в ней
 * есть обязательный слот, окно нужно; скрытые значения окна не требуют —
 * их ставит сервер. Типы ещё не загружены — создаём: на отказ 422
 * PROCESS_TYPE_FIELDS_REQUIRED окно открывается с заполнением.
 */
export function useQuickCreate() {
  const create = useCreateTask();
  const { data: types } = useCreatableProcessTypes();

  /** Целевой тип быстрого входа: явный `typeId` (например, выбранная вкладка типа)
   *  или системный «Задача» по умолчанию (#432, #438). */
  const resolveType = (typeId?: string) =>
    (typeId ? types?.find((entry) => entry.id === typeId) : undefined) ??
    types?.find((entry) => entry.code === DEFAULT_TASK_TYPE_CODE) ??
    types?.[0];

  /** Маршрут входа без сети: 'create' — можно создавать сразу. */
  const route = (typeId?: string): 'create' | 'window' => {
    const type = resolveType(typeId);
    if (!type) return 'create';
    const form = typeCreationFormOf(type);
    return requiredCreateKeys(form).length > 0 || isTitleHidden(form) ? 'window' : 'create';
  };

  const run = (prefill: TaskCreatePrefill = {}): void => {
    if (route(prefill.typeId) === 'window') {
      openTaskCreate(prefill);
      return;
    }
    const type = resolveType(prefill.typeId);
    const form = type ? typeCreationFormOf(type) : defaultCreationForm('task');
    create.mutate(buildCreateBody(emptyDraft(prefill), prefill, form), {
      onSuccess: (task) => {
        prefill.onCreated?.(task);
        toast.success(ui.tasks.created);
      },
      onError: (error) => {
        // Номер (#630): «Вернуться и заполнить» — окно создания с введённым;
        // отказ выдачи (вне комплекта) — понятная причина тостом.
        if (isNumberConfirmCancelled(error)) {
          openTaskCreate(prefill);
          return;
        }
        const numbering = numberingErrorText(error);
        if (numbering) {
          toast.error(numbering);
          return;
        }
        // Тип требует обязательных полей — окно с уже введённым.
        if (error instanceof ApiError && error.code === ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED) {
          openTaskCreate(prefill);
          return;
        }
        if (
          error instanceof ApiError &&
          (error.code === ErrorCode.WORKFLOW_TRANSITION_BLOCKED ||
            error.code === ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED ||
            error.code === ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID)
        ) {
          // Создание в колонке не обходит условия кнопки (#402): показываем
          // причину; гейт, который можно закрыть полями, даём добрать в окне
          // создания, остальные отказы — только тост (форма их не исправит).
          const failure = createFailureOf(error);
          if (failure.message) toast.error(failure.message);
          const reasons = (error.details?.reasons ?? []) as { kind: string }[];
          if (
            error.code === ErrorCode.WORKFLOW_TRANSITION_BLOCKED &&
            reasons.some((r) => r.kind === 'fields_required')
          ) {
            openTaskCreate(prefill);
          }
          return;
        }
        const failure = createFailureOf(error);
        toast.error(
          failure.message ??
            (error instanceof ApiError && error.code === ErrorCode.PROCESS_TYPE_FORBIDDEN
              ? ui.taskCreate.forbidden
              : ui.taskCreate.submitFailed),
        );
      },
    });
  };

  return { route, run };
}
