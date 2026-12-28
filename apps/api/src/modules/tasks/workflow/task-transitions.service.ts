import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type {
  AuthUser,
  CustomFieldType,
  CustomFieldValue,
  ExecuteTransitionBody,
  ExecuteTransitionResult,
  ExecuteActionBody,
  WorkflowAction,
  WorkflowTransition,
} from '@nodus/contracts';
import { TASK_EVENTS, customFieldIdOfKey, CUSTOM_FIELD_LIMITS } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import {
  WORKFLOW_STEP_INPUTS,
  type WorkflowStepInputsReader,
} from '../../workflows/ports/workflow-step-inputs.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  actorRoles,
  audienceIds,
  buildTaskAccessOptions,
  taskAccess,
} from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { TaskHoldersService } from '../holders/task-holders.service.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { TasksService } from '../tasks/tasks.service.js';

/** Тип стандартного поля окна — для материализации формулы-префилла (Р12). */
const SLOT_TYPES: Readonly<Record<string, CustomFieldType>> = {
  description: 'long_text',
  deadline: 'datetime',
  assignee: 'user',
  plannedMinutes: 'number',
};

/**
 * Входная грамматика системного слота окна (A8-5): префилл не подставляет
 * заведомо невалидное — сабмит отверг бы значение 422 на поле, которое
 * человек не трогал. Плановое время — `int 1..100 000` (тело перехода).
 */
function slotValueFits(key: string, value: CustomFieldValue): boolean {
  if (key !== 'plannedMinutes') return true;
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= CUSTOM_FIELD_LIMITS.duration
  );
}

/**
 * Сценарии API «кнопки маршрута» задачи (ADR-0020; движок — модуль
 * «Процессы», ADR-0024): видимость задачи, подготовка личных маршрутов,
 * транзакция, ответ. Сам порядок «замок → субъект → условия → гейты →
 * обход → смена стадии» ведёт WORKFLOW_ENGINE в этой транзакции; здесь —
 * только задачная обвязка.
 */
@Injectable()
export class TaskTransitionsService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly query: TasksQueryService,
    private readonly taskService: TasksService,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Inject(WORKFLOW_STEP_INPUTS) private readonly stepInputs: WorkflowStepInputsReader,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    private readonly events: EventBus,
    private readonly logger: PinoLogger,
    @Optional() private readonly holders?: TaskHoldersService,
    @Optional() private readonly projectRights?: TaskProjectRights,
    @Optional() private readonly tasksRepo?: TasksRepository,
  ) {
    this.logger.setContext(TaskTransitionsService.name);
  }

  /** GET /tasks/:id/transitions — кнопки маршрута видимой задачи. Формульные
   *  слоты окна получают посчитанный префилл (Р12): значение видно сразу,
   *  человек может поправить, в тело уйдёт значением. */
  async listFor(user: AuthUser, taskId: string): Promise<WorkflowTransition[]> {
    await this.query.visibleRow(user, taskId);
    return this.txRunner.run(async (tx) =>
      this.buttonsFor(tx, taskId, user, await this.engine.available(tx, taskId, 'task', user)),
    );
  }

  /** GET /tasks/:id/actions — действия без смены статуса (#633), видимые
   *  актору. Шагов у них нет: действие с шагами пока не исполняется.
   *  Формульные слоты окна получают префилл — как у кнопки-перехода. */
  async listActionsFor(user: AuthUser, taskId: string): Promise<WorkflowAction[]> {
    await this.query.visibleRow(user, taskId);
    return this.txRunner.run(async (tx) =>
      this.actionsFor(
        tx,
        taskId,
        user,
        await this.engine.availableActions(tx, taskId, 'task', user),
      ),
    );
  }

  /** Кнопки карточки для клиента: префилл формульных слотов окна (#632) и
   *  окно дозаполнения шагов создания задач (#436) — одна точка, чтобы
   *  кэш веба не разошёлся с первым открытием панели. */
  private async buttonsFor(
    tx: TransactionClient,
    taskId: string,
    user: AuthUser,
    transitions: readonly WorkflowTransition[],
  ): Promise<WorkflowTransition[]> {
    const prefilled = await this.withPrefill(transitions, taskId, user, tx);
    const decorated = await this.stepInputs.decorate(tx, { kind: 'task', id: taskId }, user, {
      transitions: prefilled,
      actions: [],
    });
    return decorated.transitions;
  }

  /** То же для действий (#633): окно действия — тот же конструктор полей. */
  private async actionsFor(
    tx: TransactionClient,
    taskId: string,
    user: AuthUser,
    actions: readonly WorkflowAction[],
  ): Promise<WorkflowAction[]> {
    const prefilled = await this.withActionPrefill(actions, taskId, user, tx);
    const decorated = await this.stepInputs.decorate(tx, { kind: 'task', id: taskId }, user, {
      transitions: [],
      actions: prefilled,
    });
    return decorated.actions;
  }

  /** Префилл формульных слотов: ошибка/пусто — слот остаётся пустым (Р13).
   *  Ошибка расчёта пишется в лог (A8-6), но переход не блокируется. */
  private async withPrefill(
    transitions: readonly WorkflowTransition[],
    taskId: string,
    user: AuthUser,
    tx: TransactionClient,
  ): Promise<WorkflowTransition[]> {
    return Promise.all(
      transitions.map(async (transition) => {
        const prefill = await this.prefillFor(transition.form, taskId, user, tx);
        return Object.keys(prefill).length > 0
          ? { ...transition, formPrefill: prefill }
          : transition;
      }),
    );
  }

  /** То же для действий (#633): окно действия — тот же конструктор полей. */
  private async withActionPrefill(
    actions: readonly WorkflowAction[],
    taskId: string,
    user: AuthUser,
    tx: TransactionClient,
  ): Promise<WorkflowAction[]> {
    return Promise.all(
      actions.map(async (action) => {
        const prefill = await this.prefillFor(action.form, taskId, user, tx);
        return Object.keys(prefill).length > 0 ? { ...action, formPrefill: prefill } : action;
      }),
    );
  }

  /** Посчитанные значения формульных слотов окна (общие для перехода и
   *  действия): пустой объект — формул нет или все слоты пусты. */
  private async prefillFor(
    form: WorkflowTransition['form'],
    taskId: string,
    user: AuthUser,
    tx: TransactionClient,
  ): Promise<Record<string, CustomFieldValue>> {
    const section = form?.sections.find((entry) => entry.kind === 'fields');
    if (section?.kind !== 'fields' || !section.formulas) return {};
    const prefill: Record<string, CustomFieldValue> = {};
    for (const [key, ast] of Object.entries(section.formulas)) {
      const fieldId = customFieldIdOfKey(key);
      const result = await this.cells.evaluate('task', taskId, ast, {
        actor: user,
        ...(fieldId ? { fieldId } : { fieldType: SLOT_TYPES[key] }),
        tx,
      });
      if (result.error) {
        this.logger.warn(
          { taskId, key, code: result.error.code },
          'Формула-префилл окна не посчитана',
        );
        continue;
      }
      if (result.value === null) continue;
      if (!slotValueFits(key, result.value)) {
        this.logger.warn({ taskId, key }, 'Формула-префилл окна не подходит грамматике поля');
        continue;
      }
      prefill[key] = result.value;
    }
    return prefill;
  }

  /** POST /tasks/:id/transitions/:transitionId — выполнить кнопку. Личные
   *  маршруты держателей готовятся ДО транзакции (ensurePersonal). В ответе
   *  — новые кнопки нажавшего: панель процесса обновляется одним ходом. */
  async executeFor(
    user: AuthUser,
    taskId: string,
    transitionId: string,
    body: ExecuteTransitionBody,
  ): Promise<ExecuteTransitionResult> {
    const viewer =
      typeof this.query.viewer === 'function' ? await this.query.viewer(user) : undefined;
    const row = await this.query.visibleRow(user, taskId, undefined, viewer);
    // Новый ответственный из окна — только если актор вправе делегировать
    // (с учётом руководства проекта `projectRights`, W3-14, #1961; сначала право, потом проверка пользователя).
    const baseRoles = actorRoles(row, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, row.projectId)
      : baseRoles;
    const accessOpts =
      typeof this.projectRights?.accessOptions === 'function'
        ? await this.projectRights.accessOptions(user, row, viewer)
        : buildTaskAccessOptions(row, viewer);
    const access = taskAccess(roles, user.permissions, accessOpts);
    const assigneeId = access.canDelegate ? body.form?.fields?.assigneeId : undefined;
    if (assigneeId) await this.taskService.assertActiveUsers([assigneeId]);
    let assignedNumbers: { fieldId: string; display: string }[] | undefined;
    const transitions = await this.txRunner.runRetryable(async (tx) => {
      // Единый порядок блокировок (#541): проект → задача. Иначе переход
      // (задача уже под FOR UPDATE движка) и правка задачи (проект → задача)
      // дают deadlock 40P01. Взаимные циклы шагов (#1109) — повтор транзакции.
      if (row.projectId) await this.projects.lockProject(tx, row.projectId);
      // Прямое нажатие коллективной кнопки в обход сбора закрывает движок:
      // при открытом раунде обычный переход отклоняется (ADR-0025 п.5).
      const execution = await this.engine.execute(tx, taskId, 'task', user, { transitionId }, body);
      assignedNumbers = execution.assignedNumbers;
      // Синхронный пересчёт «Моих действий» в той же транзакции (#438):
      // сразу после нажатия кнопки задача уходит/приходит в счётчик и доску.
      if (this.holders) await this.holders.recompute(tx, taskId);
      // Кнопки после действия уезжают в кэш веба — с тем же префиллом, что
      // и в listFor: иначе следующее окно откроется с пустыми слотами.
      return this.buttonsFor(
        tx,
        taskId,
        user,
        await this.engine.available(tx, taskId, 'task', user),
      );
    });
    return {
      task: await this.taskService.listItem(user, taskId),
      transitions,
      ...(assignedNumbers ? { assignedNumbers } : {}),
    };
  }

  /** POST /tasks/:id/actions/:actionId/press — нажать «Действие» (#633):
   *  данные окна пишутся, запись уходит в журнал, статус не меняется. */
  async pressActionFor(
    user: AuthUser,
    taskId: string,
    actionId: string,
    body: ExecuteActionBody,
  ): Promise<ExecuteTransitionResult> {
    const viewer =
      typeof this.query.viewer === 'function' ? await this.query.viewer(user) : undefined;
    const row = await this.query.visibleRow(user, taskId, undefined, viewer);
    // Проверяем нового ответственного с учётом прав руководства проекта (W3-14, W3-15, #1961).
    const baseRoles = actorRoles(row, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, row.projectId)
      : baseRoles;
    const accessOpts =
      typeof this.projectRights?.accessOptions === 'function'
        ? await this.projectRights.accessOptions(user, row, viewer)
        : buildTaskAccessOptions(row, viewer);
    const access = taskAccess(roles, user.permissions, accessOpts);
    const assigneeId = access.canDelegate ? body.form?.fields?.assigneeId : undefined;
    if (assigneeId) await this.taskService.assertActiveUsers([assigneeId]);
    const transitions = await this.txRunner.runRetryable(async (tx) => {
      // Канонический порядок блокировок (W3-09): проект → задача.
      if (row.projectId) await this.projects.lockProject(tx, row.projectId);
      const pressed = await this.engine.pressAction(tx, taskId, 'task', user, actionId, {
        form: body.form,
        ...(body.override !== undefined ? { override: body.override } : {}),
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
        ...(body.confirmEmptyNumberParts !== undefined
          ? { confirmEmptyNumberParts: body.confirmEmptyNumberParts }
          : {}),
      });
      // Читаем свежую задачу ПОСЛЕ шагов действия для актуальной аудитории и номера (W3-15).
      const fresh = this.tasksRepo ? await this.tasksRepo.findWithParticipants(taskId, tx) : row;
      // Журнал и лента задачи видят нажатие как событие (I3): статус тот же,
      // поэтому отдельное событие, а не stage_changed.
      const audience = await filterActiveTaskAudience(this.projects, fresh, audienceIds(fresh), tx);
      await this.events.emit(
        tx,
        TASK_EVENTS.ACTION_PRESSED,
        {
          taskId,
          number: fresh.number,
          audience,
          actionId,
          actionName: pressed.actionName,
          stageName: pressed.stageName,
          recordId: pressed.recordId,
          ...(body.form?.comment ? { comment: body.form.comment.slice(0, 2000) } : {}),
          ...(pressed.commentLabel ? { commentLabel: pressed.commentLabel.slice(0, 60) } : {}),
          ...(pressed.result ? { result: pressed.result } : {}),
        },
        { actorId: user.id, aggregateType: 'task', aggregateId: taskId },
      );
      if (this.holders) await this.holders.recompute(tx, taskId);
      return this.buttonsFor(
        tx,
        taskId,
        user,
        await this.engine.available(tx, taskId, 'task', user),
      );
    });
    return { task: await this.taskService.listItem(user, taskId), transitions };
  }
}
