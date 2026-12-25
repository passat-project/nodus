import { useEffect, useMemo, useState } from 'react';
import type {
  CustomFieldDefinition,
  ProjectDetail,
  TransitionBlockReason,
  WorkflowAction,
  WorkflowTransition,
} from '@nodus/contracts';
import { ErrorCode, splitTransitionBlockers, ui } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import {
  BlockedTransitionDialog,
  BlockedWorkflowTransitionDialog,
} from '../../../shared/workflow/transition-window/blocked-transition-dialog.js';
import type { GateDetailsHost } from '../../../shared/workflow/transition-window/gate-details.js';
import {
  TransitionWindow,
  type WindowSource,
} from '../../../shared/workflow/transition-window/transition-window.js';
import type {
  TransitionWindowContext,
  TransitionWindowError,
} from '../../../shared/workflow/transition-window/window-context.js';
import {
  useExecuteProjectTransition,
  usePressProjectAction,
} from '../api/project-transitions-api.js';
import { projectSectionRenderer } from './project-transition-composition.js';

/** Контекст окна перехода/действия для карточки проекта (#856):
 *  описание, крайний срок `endDate` и атрибуты проекта (`module = 'project'`). */
export function projectWindowContextOf(
  project: ProjectDetail,
  customFieldDefinitions: readonly CustomFieldDefinition[] = [],
): TransitionWindowContext {
  return {
    entityId: project.id,
    conversationId: null,
    currentStageName: project.stage.name,
    fields: {
      description: project.description ?? '',
      deadline: null,
      endDate: project.endDate ?? null,
      assigneeId: null,
      plannedMinutes: null,
      customFields: { ...project.customFields },
    },
    spentMinutes: 0,
    lastResult: null,
    // Поля окна кнопки правит нажавший её пользователь — сервер проверяет
    // права кнопки и блокировки формульных ячеек.
    access: { canEdit: project.archivedAt === null, canLogTime: false, canCheck: false },
    submission: null,
    scope: 'entity',
    customFieldDefinitions: [...customFieldDefinitions],
    customFieldRefs: [...project.customFieldRefs],
  };
}

/** Ошибка окна перехода/действия проекта (422 — пустые обязательные разделы, 409 — гейты). */
function toProjectWindowError(error: unknown): TransitionWindowError | null {
  if (!(error instanceof ApiError)) return null;
  if (
    error.code === ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID &&
    Array.isArray(error.details?.missing)
  ) {
    return { missing: error.details.missing.filter((m): m is string => typeof m === 'string') };
  }
  if (
    error.code === ErrorCode.WORKFLOW_TRANSITION_BLOCKED &&
    Array.isArray(error.details?.reasons)
  ) {
    return { reasons: error.details.reasons as TransitionBlockReason[] };
  }
  return null;
}

/** Преобразует действие проекта без смены статуса в источник для `TransitionWindow`. */
function actionWindowSourceOf(action: WorkflowAction): WindowSource {
  return {
    id: action.id,
    name: action.name,
    form: action.form,
    ...(action.formPrefill ? { formPrefill: action.formPrefill } : {}),
    ...(action.stepInputs ? { stepInputs: action.stepInputs } : {}),
    validators: action.validators,
    blockedBy: action.blockedBy,
    canOverride: action.canOverride ?? false,
  };
}

/** Контекст детализации проверок проекта (названия незаполненных полей и записи-нарушители). */
function projectGateHostOf(definitions: readonly CustomFieldDefinition[]): GateDetailsHost {
  return {
    task: { subtasks: [], checklistDone: 0, checklistTotal: 0 },
    definitions,
  };
}

/**
 * Запуск кнопок-переходов маршрута проекта (#856):
 * - переход с окном или формами шагов → `TransitionWindow` с пробросом `override`;
 * - заблокированный переход без окна → `BlockedWorkflowTransitionDialog` с деталями и обходом;
 * - свободный переход без окна → сразу на сервер.
 */
export function useProjectTransitionRunner(project: ProjectDetail) {
  const execute = useExecuteProjectTransition(project.id);
  const { data: definitions = [] } = useCustomFieldDefinitions('project');
  const [open, setOpen] = useState<WorkflowTransition | null>(null);
  const [blocked, setBlocked] = useState<WorkflowTransition | null>(null);
  useEffect(() => {
    setOpen(null);
    setBlocked(null);
  }, [project.id]);
  const gate = useMemo(() => projectGateHostOf(definitions), [definitions]);
  const renderSection = useMemo(() => projectSectionRenderer(project), [project]);

  const close = () => {
    setOpen(null);
    setBlocked(null);
    execute.reset();
  };

  const run = (
    transition: WorkflowTransition,
    opts?: {
      onDialogOpened?: () => void;
      onInstantSuccess?: () => void;
      onInstantError?: () => void;
    },
  ) => {
    if (execute.isPending) return;
    execute.reset();
    if (transition.form || (transition.stepInputs?.length ?? 0) > 0) {
      opts?.onDialogOpened?.();
      setOpen(transition);
      return;
    }
    if (transition.blockedBy.length > 0) {
      const { windowFixable, external } = splitTransitionBlockers(transition.blockedBy, {
        canEdit: project.archivedAt === null,
        canLogTime: false,
        canCheck: false,
      });
      opts?.onDialogOpened?.();
      // Если все причины закрываются вводом в окне — открываем TransitionWindow (#1453).
      if (windowFixable.length > 0 && external.length === 0) setOpen(transition);
      else setBlocked(transition);
      return;
    }
    execute.mutate(
      { transition, body: {} },
      opts?.onInstantSuccess || opts?.onInstantError
        ? { onSuccess: opts.onInstantSuccess, onError: opts.onInstantError }
        : undefined,
    );
  };

  const dialog = (
    <>
      {open ? (
        <TransitionWindow
          open
          mode="live"
          transition={open}
          context={projectWindowContextOf(project, definitions)}
          gate={gate}
          renderSection={renderSection}
          submitting={execute.isPending}
          error={toProjectWindowError(execute.error)}
          onCancel={close}
          onSubmit={(body, override) => {
            const payload = override ? { ...body, ...override } : body;
            execute.mutate({ transition: open, body: payload }, { onSuccess: close });
          }}
        />
      ) : null}
      <BlockedWorkflowTransitionDialog
        transition={blocked}
        submitting={execute.isPending}
        gate={gate}
        onClose={close}
        onOverride={(transition, reason) =>
          execute.mutate({ transition, body: { override: true, reason } }, { onSuccess: close })
        }
      />
    </>
  );

  return {
    run,
    dialog,
    runningId: execute.isPending ? (execute.variables?.transition.id ?? null) : null,
  };
}

/**
 * Запуск действий маршрута проекта без смены статуса (#856):
 * - действие с окном или формами шагов → `TransitionWindow`;
 * - заблокированное действие без окна → `BlockedTransitionDialog` с деталями проверок;
 * - свободное действие без окна → сразу на сервер.
 */
export function useProjectActionRunner(project: ProjectDetail) {
  const press = usePressProjectAction(project.id);
  const { data: definitions = [] } = useCustomFieldDefinitions('project');
  const [open, setOpen] = useState<WorkflowAction | null>(null);
  const [blocked, setBlocked] = useState<WorkflowAction | null>(null);
  useEffect(() => {
    setOpen(null);
    setBlocked(null);
  }, [project.id]);
  const gate = useMemo(() => projectGateHostOf(definitions), [definitions]);
  const renderSection = useMemo(() => projectSectionRenderer(project), [project]);

  const close = () => {
    setOpen(null);
    setBlocked(null);
    press.reset();
  };

  const run = (action: WorkflowAction, opts?: { onDialogOpened?: () => void }) => {
    if (press.isPending) return;
    press.reset();
    if (action.form || (action.stepInputs?.length ?? 0) > 0) {
      opts?.onDialogOpened?.();
      setOpen(action);
      return;
    }
    if (action.blockedBy.length > 0) {
      const { windowFixable, external } = splitTransitionBlockers(action.blockedBy, {
        canEdit: project.archivedAt === null,
        canLogTime: false,
        canCheck: false,
      });
      opts?.onDialogOpened?.();
      // Вводные гейты (поля) без внешних блокеров открывают окно ввода даже при form === null (#1453).
      if (windowFixable.length > 0 && external.length === 0) setOpen(action);
      else setBlocked(action);
      return;
    }
    press.mutate({ action, body: {} });
  };

  const dialog = (
    <>
      {open ? (
        <TransitionWindow
          open
          mode="live"
          transition={actionWindowSourceOf(open)}
          context={projectWindowContextOf(project, definitions)}
          gate={gate}
          renderSection={renderSection}
          submitting={press.isPending}
          {...(open.stepInputs?.some((d) => d.form !== null || d.rows)
            ? {}
            : { submitLabel: ui.common.save })}
          error={toProjectWindowError(press.error)}
          onCancel={close}
          onSubmit={(body, override) => {
            const payload = override ? { ...body, ...override } : body;
            press.mutate({ action: open, body: payload }, { onSuccess: close });
          }}
        />
      ) : null}
      <BlockedTransitionDialog
        title={blocked?.name ?? null}
        reasons={blocked?.blockedBy ?? []}
        canOverride={blocked?.canOverride ?? false}
        submitting={press.isPending}
        gate={gate}
        onClose={close}
        onOverride={(reason) => {
          if (!blocked) return;
          press.mutate({ action: blocked, body: { override: true, reason } }, { onSuccess: close });
        }}
      />
    </>
  );

  return {
    run,
    dialog,
    runningId: press.isPending ? (press.variables?.action.id ?? null) : null,
  };
}
