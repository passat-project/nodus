import { Inject, Injectable } from '@nestjs/common';
import {
  splitTransitionBlockers,
  ui,
  type AuthUser,
  type TaskListItem,
  type TaskPrimaryAction,
  type TransitionBlockReason,
  type TransitionWindowAccess,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { WorkflowActivePress } from '../../../core/ports/workflow-entity.port.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';

/** Права по умолчанию при вызове без контекста прав: все гейты считаются внешними. */
const NO_WINDOW_ACCESS: TransitionWindowAccess = {
  canEdit: false,
  canLogTime: false,
  canCheck: false,
};

/** Короткая текстовая причина блокировки для тултипа главной кнопки на карточке (#438). */
function blockReasonText(reason: TransitionBlockReason | undefined): string | null {
  if (!reason) return null;
  const gate = ui.tasks.gate;
  switch (reason.kind) {
    case 'no_open_subtasks':
      return gate.no_open_subtasks;
    case 'checklist_complete':
      return gate.checklist_complete;
    case 'fields_required':
      return gate.fields_required;
    case 'time_logged':
      return gate.time_logged;
    case 'result_present':
      return gate.result_present;
    case 'result_files':
      return gate.result_files;
    case 'records':
      return reason.title ?? gate.records;
    case 'formula':
      return reason.title ?? gate.formula;
    case 'decider_vacant':
      return gate.decider_vacant;
    case 'scheme_milestone':
      return reason.title ?? gate.scheme_milestone;
    default:
      return ui.tasks.transitionBlocked;
  }
}

/** Объединяет все уникальные тексты внешних причин блокировки для тултипа (#1441). */
function blockReasonsText(reasons: readonly TransitionBlockReason[]): string | null {
  if (reasons.length === 0) return null;
  const texts = [
    ...new Set(
      reasons
        .map((reason) => blockReasonText(reason))
        .filter((text): text is string => Boolean(text)),
    ),
  ];
  return texts.length > 0 ? texts.join('; ') : null;
}

/** Приоритет выбора кнопки на карточке: сначала `primary`, затем `button`, затем `menu`;
 *  среди равных по `display` — без внешних блокеров выше заблокированной, затем мгновенная выше окна (#1441). */
function pickBest<T extends { display: string; blockedBy: readonly TransitionBlockReason[] }>(
  items: readonly T[],
  access: TransitionWindowAccess,
): T | undefined {
  if (items.length === 0) return undefined;
  const rank = (display: string) => (display === 'primary' ? 0 : display === 'button' ? 1 : 2);
  const externalCount = (item: T) =>
    splitTransitionBlockers(item.blockedBy, access).external.length;
  return [...items].sort((a, b) => {
    const r = rank(a.display) - rank(b.display);
    if (r !== 0) return r;
    const ea = externalCount(a) > 0 ? 1 : 0;
    const eb = externalCount(b) > 0 ? 1 : 0;
    if (ea !== eb) return ea - eb;
    const ba = a.blockedBy.length > 0 ? 1 : 0;
    const bb = b.blockedBy.length > 0 ? 1 : 0;
    return ba - bb;
  })[0];
}

/** Выбирает одну главную кнопку-действие для карточки канбана (#438, #1360, #1441). */
export function selectPrimaryAction(
  transitions: readonly WorkflowTransition[],
  actions: readonly WorkflowAction[],
  pressTransitionIds: ReadonlySet<string> = new Set(),
  activePress?: WorkflowActivePress | null,
  windowAccess: TransitionWindowAccess = NO_WINDOW_ACCESS,
  completedPressStageId?: string | null,
): TaskPrimaryAction | null {
  // 1. Активный открытый раунд коллективного нажатия на текущей стадии (#1360):
  //    отдаётся и когда актор может проголосовать сейчас, и когда он уже нажал
  //    и ждёт остальных — коллективный переход не должен падать в обычный transition.
  if (activePress) {
    const pressTransition = transitions.find((t) => t.id === activePress.transitionId);
    const otherTransitions = transitions.filter((t) => t.id !== activePress.transitionId);
    const hasMore = otherTransitions.length + actions.length > 0;
    return {
      kind: 'press',
      id: activePress.transitionId,
      name: pressTransition?.name ?? activePress.transitionName,
      needsForm: true,
      blocked: false,
      blockedReason: null,
      hasMore,
      ...(pressTransition
        ? {
            toStageState: pressTransition.toStageState,
            toStageOutcome: pressTransition.toStageOutcome,
          }
        : {}),
      press: {
        pressed: activePress.pressed,
        total: activePress.total,
        canSubmit: activePress.canSubmit,
        myState: activePress.myState,
      },
    };
  }

  // Кроме главной кнопки есть ещё хотя бы один переход или действие — показать стрелочку split-кнопки.
  const hasMore = transitions.length + actions.length > 1;

  // 1b. Фолбэк для вызовов без батч-сводки раунда (только множество доступных id).
  const press = transitions.find((t) => pressTransitionIds.has(t.id));
  if (press) {
    return {
      kind: 'press',
      id: press.id,
      name: press.name,
      needsForm: true,
      blocked: false,
      blockedReason: null,
      hasMore,
      toStageState: press.toStageState,
      toStageOutcome: press.toStageOutcome,
    };
  }

  // 2. Переход с назначением «действие» (`intent === 'action'`).
  const actionTransitions = transitions.filter((t) => (t.intent ?? 'action') === 'action');
  const bestTransition = pickBest(actionTransitions, windowAccess);
  if (bestTransition) {
    const { windowFixable, external } = splitTransitionBlockers(
      bestTransition.blockedBy,
      windowAccess,
    );
    const isPressReturn = Boolean(
      completedPressStageId && bestTransition.toStageId === completedPressStageId,
    );
    const needsForm =
      Boolean(bestTransition.form?.enabled) ||
      (bestTransition.stepInputs?.length ?? 0) > 0 ||
      windowFixable.length > 0 ||
      isPressReturn;
    return {
      kind: 'transition',
      id: bestTransition.id,
      name: bestTransition.name,
      needsForm,
      blocked: external.length > 0,
      blockedReason: blockReasonsText(external),
      hasMore,
      toStageState: bestTransition.toStageState,
      toStageOutcome: bestTransition.toStageOutcome,
    };
  }

  // 3. Действие без смены статуса с назначением «действие» (`intent === 'action'`).
  const actionButtons = actions.filter((a) => (a.intent ?? 'service') === 'action');
  const bestAction = pickBest(actionButtons, windowAccess);
  if (bestAction) {
    const { windowFixable, external } = splitTransitionBlockers(bestAction.blockedBy, windowAccess);
    const needsForm =
      Boolean(bestAction.form?.enabled) ||
      (bestAction.stepInputs?.length ?? 0) > 0 ||
      windowFixable.length > 0;
    return {
      kind: 'action',
      id: bestAction.id,
      name: bestAction.name,
      needsForm,
      blocked: external.length > 0,
      blockedReason: blockReasonsText(external),
      hasMore,
    };
  }

  return null;
}

/**
 * Обогащение страницы карточек канбана главной кнопкой-действием (`primaryAction`, #438):
 * вызывается только при `includePrimaryAction=true`. Использует батч-движок
 * `availableBundleBatch` без удержания длинной транзакции БД (PERF-01).
 */
@Injectable()
export class TaskPrimaryActionService {
  constructor(
    private readonly txRunner: TransactionRunner,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
  ) {}

  /** Возвращает новый массив задач с заполненным `primaryAction` для текущего пользователя. */
  async attach(user: AuthUser, items: readonly TaskListItem[]): Promise<TaskListItem[]> {
    if (items.length === 0) return [];
    const actor = { id: user.id, permissions: user.permissions };

    // Быстрый батч-путь без транзакции на чтение (не удерживает соединение пула БД, PERF-01).
    if (this.engine.availableBundleBatch && typeof this.txRunner.read === 'function') {
      const bundles = await this.txRunner.read((db) =>
        this.engine.availableBundleBatch!(
          db,
          items.map((item) => item.id),
          'task',
          actor,
        ),
      );
      return items.map((item) => {
        const bundle = bundles.get(item.id);
        return {
          ...item,
          primaryAction: bundle
            ? selectPrimaryAction(
                bundle.transitions,
                bundle.actions,
                bundle.pressTransitionIds,
                bundle.activePress,
                bundle.windowAccess,
                bundle.completedPressStageId,
              )
            : null,
        };
      });
    }

    const actionsByTask = await this.txRunner.run(async (tx) => {
      const map = new Map<string, TaskPrimaryAction | null>();
      if (this.engine.availableBundleBatch) {
        const bundles = await this.engine.availableBundleBatch(
          tx,
          items.map((item) => item.id),
          'task',
          actor,
        );
        for (const item of items) {
          const bundle = bundles.get(item.id);
          map.set(
            item.id,
            bundle
              ? selectPrimaryAction(
                  bundle.transitions,
                  bundle.actions,
                  bundle.pressTransitionIds,
                  bundle.activePress,
                  bundle.windowAccess,
                  bundle.completedPressStageId,
                )
              : null,
          );
        }
        return map;
      }
      for (const item of items) {
        const [transitions, actions, pressIds] = await Promise.all([
          this.engine.available(tx, item.id, 'task', actor),
          this.engine.availableActions(tx, item.id, 'task', actor),
          this.press.submittableTransitionIds(tx, 'task', item.id, user.id),
        ]);
        map.set(item.id, selectPrimaryAction(transitions, actions, pressIds));
      }
      return map;
    });
    return items.map((item) => ({
      ...item,
      primaryAction: actionsByTask.get(item.id) ?? null,
    }));
  }
}
