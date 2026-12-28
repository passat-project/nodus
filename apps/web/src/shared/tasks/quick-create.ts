import { toast } from 'sonner';
import {
  DEFAULT_TASK_TYPE_CODE,
  ErrorCode,
  TASK_TITLE_MAX_LENGTH,
  defaultCreationForm,
  hasCreationPreset,
  isTitleHidden,
  requiredCreateKeys,
  typeConfigOf,
  typeCreationFormOf,
  ui,
} from '@nodus/contracts';

import { ApiError } from '../api-client.js';
import { useCreateTask } from '../api/task-create.js';
import { isNumberConfirmCancelled, numberingErrorText } from '../custom-fields/number-confirm.js';
import { useCreatableProcessTypes } from '../api/process-types-api.js';
import { buildCreateBody, emptyDraft, type TaskCreatePrefill } from './task-create-draft.js';
import { openTaskCreate } from './task-create-store.js';
import { createFailureOf } from './task-create-errors.js';
import { projectForType } from './task-create-scope.js';
import { useProjectPlaces } from './use-project-places.js';

/**
 * Быстрые входы (#432, Р10; #1390): плюсик колонки, плюсик доски проекта, строка
 * подзадачи. Решение «создать сразу или открыть окно» — по эффективной
 * форме типа и его `creationScope`: если есть обязательный слот, скрытое
 * название, требование папки или неоднозначный обязательный проект (без
 * скрытого пресета `project`), окно нужно; единственный проект типа
 * подставляется сам. Типы ещё не загружены — создаём: на отказ 422
 * обязательных полей/проекта/папки окно открывается с заполнением.
 */
export function useQuickCreate() {
  const create = useCreateTask();
  const { data: types } = useCreatableProcessTypes();
  const projectPlaces = useProjectPlaces();

  /** Целевой тип быстрого входа: явный `typeId` (например, выбранная вкладка типа)
   *  или системный «Задача» по умолчанию (#432, #438). */
  const resolveType = (typeId?: string) =>
    (typeId ? types?.find((entry) => entry.id === typeId) : undefined) ??
    types?.find((entry) => entry.code === DEFAULT_TASK_TYPE_CODE) ??
    types?.[0];

  /** Определяет подставляемый проект и нужно ли открывать окно вместо быстрого POST. */
  const planFor = (prefill: TaskCreatePrefill) => {
    const type = resolveType(prefill.typeId);
    if (!type) return { mode: 'create' as const, type: undefined, prefill };
    // При наличии условных веток старта форма и стартовый статус определяются
    // на сервере по сотруднику и месту — всегда открываем окно (#1808 Р9).
    if ((type.startBranches?.length ?? 0) > 0) {
      return { mode: 'window' as const, type, prefill };
    }
    const form = typeCreationFormOf(type);
    if (requiredCreateKeys(form).length > 0 || isTitleHidden(form)) {
      return { mode: 'window' as const, type, prefill };
    }
    const scope = typeConfigOf(type).creation;
    if (scope.folderKindId !== null && !prefill.nodeId && !prefill.parentId) {
      return { mode: 'window' as const, type, prefill };
    }
    const autoProjectId = prefill.projectId ? null : projectForType(type, undefined, projectPlaces);
    const effectivePrefill = autoProjectId ? { ...prefill, projectId: autoProjectId } : prefill;
    const needsProjectChoice =
      !scope.withoutProject &&
      !hasCreationPreset(form, 'project') &&
      !effectivePrefill.projectId &&
      !effectivePrefill.parentId;
    return {
      mode: needsProjectChoice ? ('window' as const) : ('create' as const),
      type,
      prefill: effectivePrefill,
    };
  };

  /** Маршрут входа без сети: 'create' — можно создавать сразу. */
  const route = (typeId?: string): 'create' | 'window' => planFor({ typeId }).mode;

  /** Выполняет быстрое создание: возвращает `true`, если задача создана или открыто окно создания, и `false` при ошибке (#1969). */
  const run = (prefill: TaskCreatePrefill = {}): Promise<boolean> => {
    const plan = planFor(prefill);
    if (plan.mode === 'window') {
      openTaskCreate(plan.prefill);
      return Promise.resolve(true);
    }
    const form = plan.type ? typeCreationFormOf(plan.type) : defaultCreationForm('task');
    const trimmedTitle = (plan.prefill.title ?? '').trim();
    if (!isTitleHidden(form) && trimmedTitle.length > TASK_TITLE_MAX_LENGTH) {
      toast.error(ui.taskCreate.titleTooLong);
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      create.mutate(buildCreateBody(emptyDraft(plan.prefill), plan.prefill, form), {
        onSuccess: (task) => {
          plan.prefill.onCreated?.(task);
          toast.success(ui.tasks.created);
          resolve(true);
        },
        onError: (error) => {
          // Номер (#630): «Вернуться и заполнить» — окно создания с введённым;
          // отказ выдачи (вне комплекта) — понятная причина тостом.
          if (isNumberConfirmCancelled(error)) {
            openTaskCreate(plan.prefill);
            resolve(true);
            return;
          }
          const numbering = numberingErrorText(error);
          if (numbering) {
            toast.error(numbering);
            resolve(false);
            return;
          }
          // Тип требует обязательных полей, проекта или папки — открываем окно с введённым.
          if (
            error instanceof ApiError &&
            (error.code === ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED ||
              error.code === ErrorCode.PROCESS_TYPE_PROJECT_REQUIRED ||
              error.code === ErrorCode.PROCESS_TYPE_FOLDER_KIND_REQUIRED)
          ) {
            openTaskCreate(plan.prefill);
            resolve(true);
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
              openTaskCreate(plan.prefill);
              resolve(true);
              return;
            }
            resolve(false);
            return;
          }
          const failure = createFailureOf(error);
          toast.error(
            failure.message ??
              (error instanceof ApiError && error.code === ErrorCode.PROCESS_TYPE_FORBIDDEN
                ? ui.taskCreate.forbidden
                : ui.taskCreate.submitFailed),
          );
          resolve(false);
        },
      });
    });
  };

  return { route, run };
}
