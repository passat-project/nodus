import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  customFieldIdOfKey,
  ErrorCode,
  PROJECT_EVENTS,
  type AuthUser,
  type CustomFieldType,
  type CustomFieldValue,
  type ExecuteActionBody,
  type ExecuteProjectActionResult,
  type ExecuteProjectTransitionResult,
  type ExecuteTransitionBody,
  type ProjectStage,
  type ProjectStagesQuery,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import {
  PROJECT_WORKFLOW_BRIDGE,
  type ProjectWorkflowBridge,
} from '../../workflows/ports/project-workflow-bridge.port.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import {
  WORKFLOW_STEP_INPUTS,
  type WorkflowStepInputsReader,
} from '../../workflows/ports/workflow-step-inputs.port.js';
import { projectAudience } from '../project-audience.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { ProjectTypesRepository } from '../project-types.repository.js';
import { ProjectsQueryService } from '../projects-query.service.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectsService } from '../projects.service.js';
import { ProjectSchemeMilestoneService } from '../scheme/project-scheme-milestone.service.js';

/** Типы системных слотов окна перехода/действия проекта для формул-префиллов. */
const PROJECT_SLOT_TYPES: Readonly<Record<string, CustomFieldType>> = {
  description: 'long_text',
  endDate: 'date',
};

/**
 * Прикладной сервис кнопок маршрута и действий проекта (#856):
 * каталог стадий (`GET /projects/stages`), список доступных кнопок с формульным
 * префиллом и окнами шагов, а также транзакционное выполнение перехода или действия.
 * В архивном проекте кнопки скрыты (`[]`), а попытка выполнить кнопку возвращает 422 `PROJECT_ARCHIVED`.
 */
@Injectable()
export class ProjectTransitionsService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly projects: ProjectsService,
    private readonly repo: ProjectsRepository,
    private readonly types: ProjectTypesRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly queries: ProjectsQueryService,
    private readonly events: EventBus,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Inject(WORKFLOW_STEP_INPUTS) private readonly stepInputs: WorkflowStepInputsReader,
    @Inject(PROJECT_WORKFLOW_BRIDGE) private readonly workflowBridge: ProjectWorkflowBridge,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly milestones?: ProjectSchemeMilestoneService,
  ) {
    this.logger.setContext(ProjectTransitionsService.name);
  }

  /** Каталог живых стадий всех (или выбранного) типов проектов для фильтра журнала. */
  async stagesCatalog(query: ProjectStagesQuery): Promise<ProjectStage[]> {
    const allTypes = await this.types.list(false);
    const filtered = query.typeId ? allTypes.filter((type) => type.id === query.typeId) : allTypes;
    return this.workflowBridge.stagesCatalog(
      filtered.map((type) => ({ id: type.id, name: type.name, workflowId: type.workflowId })),
    );
  }

  /** Доступные переходы видимого проекта (в архивном или секретном без участия — пусто). */
  async listTransitions(user: AuthUser, projectId: string): Promise<WorkflowTransition[]> {
    const row = await this.projects.assertVisible(user, projectId);
    if (row.archivedAt !== null) return [];
    if (row.visibility === 'secret' && !(await this.isSecretProjectMember(row, user.id))) {
      return [];
    }
    return this.txRunner.run((tx) => this.transitionsInTx(tx, projectId, user));
  }

  /** Доступные действия без смены статуса видимого проекта (в архивном или секретном без участия — пусто). */
  async listActions(user: AuthUser, projectId: string): Promise<WorkflowAction[]> {
    const row = await this.projects.assertVisible(user, projectId);
    if (row.archivedAt !== null) return [];
    if (row.visibility === 'secret' && !(await this.isSecretProjectMember(row, user.id))) {
      return [];
    }
    return this.txRunner.run((tx) => this.actionsInTx(tx, projectId, user));
  }

  /** Выполнить переход по маршруту проекта и вернуть обновлённую карточку и кнопки. */
  async executeTransition(
    user: AuthUser,
    projectId: string,
    transitionId: string,
    body: ExecuteTransitionBody,
  ): Promise<ExecuteProjectTransitionResult> {
    const visible = await this.projects.assertVisible(user, projectId);
    if (visible.archivedAt !== null) {
      throw new DomainException(
        ErrorCode.PROJECT_ARCHIVED,
        'Archived project cannot be transitioned',
        { projectId },
      );
    }
    const { transitions, actions, assignedNumbers } = await this.txRunner.run(async (tx) => {
      // Проверка вехи схемы проекта (#38 п.12): если веха ждёт работ, переход требует
      // явного обхода руководством проекта (или `project.manage`) с обязательной причиной.
      if (this.milestones) {
        const fresh = await this.repo.findById(projectId, tx);
        if (fresh) {
          await this.milestones.assertCanExecuteTransition(tx, fresh, transitionId, user, body);
        }
      }
      const execution = await this.engine.execute(
        tx,
        projectId,
        'project',
        user,
        { transitionId },
        {
          form: body.form,
          override: body.override,
          reason: body.reason,
          confirmEmptyNumberParts: body.confirmEmptyNumberParts,
        },
      );
      const [nextTransitions, nextActions] = await Promise.all([
        this.transitionsInTx(tx, projectId, user),
        this.actionsInTx(tx, projectId, user),
      ]);
      return {
        transitions: nextTransitions,
        actions: nextActions,
        assignedNumbers: execution.assignedNumbers,
      };
    });
    const project = await this.queries.detail(user, projectId);
    return {
      project,
      transitions,
      actions,
      ...(assignedNumbers ? { assignedNumbers } : {}),
    };
  }

  /** Нажать действие маршрута проекта без смены статуса. */
  async pressAction(
    user: AuthUser,
    projectId: string,
    actionId: string,
    body: ExecuteActionBody,
  ): Promise<ExecuteProjectActionResult> {
    const visible = await this.projects.assertVisible(user, projectId);
    if (visible.archivedAt !== null) {
      throw new DomainException(ErrorCode.PROJECT_ARCHIVED, 'Archived project cannot run actions', {
        projectId,
      });
    }
    const { transitions, actions } = await this.txRunner.run(async (tx) => {
      // Перепроверяем архивный статус под `FOR UPDATE` (защита от TOCTOU-гонки с архивацией).
      if (typeof this.repo.lockForUpdate === 'function') {
        const locked = await this.repo.lockForUpdate(tx, projectId);
        if (!locked) throw DomainException.notFound('Project not found');
        if (locked.archivedAt !== null) {
          throw new DomainException(
            ErrorCode.PROJECT_ARCHIVED,
            'Archived project cannot run actions',
            { projectId },
          );
        }
      }
      const pressed = await this.engine.pressAction(tx, projectId, 'project', user, actionId, {
        form: body.form,
        ...(body.override !== undefined ? { override: body.override } : {}),
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
        ...(body.confirmEmptyNumberParts !== undefined
          ? { confirmEmptyNumberParts: body.confirmEmptyNumberParts }
          : {}),
      });
      const fresh = await this.repo.findById(projectId, tx);
      if (fresh) {
        await this.events.emit(
          tx,
          PROJECT_EVENTS.ACTION_PRESSED,
          {
            projectId,
            actionId,
            actionName: pressed.actionName.slice(0, 60),
            stageName: pressed.stageName.slice(0, 60),
            recordId: pressed.recordId,
            ...(body.form?.comment ? { comment: body.form.comment.slice(0, 2000) } : {}),
            ...(pressed.commentLabel ? { commentLabel: pressed.commentLabel.slice(0, 60) } : {}),
            ...(pressed.overriddenGates?.length
              ? { overriddenGates: pressed.overriddenGates }
              : {}),
            ...(pressed.overrideReason
              ? { overrideReason: pressed.overrideReason.slice(0, 500) }
              : {}),
            ...(pressed.adminBypass ? { adminBypass: true } : {}),
            audience: await projectAudience(this.participants, fresh, tx),
          },
          { actorId: user.id, aggregateType: 'project', aggregateId: projectId },
        );
      }
      const [nextTransitions, nextActions] = await Promise.all([
        this.transitionsInTx(tx, projectId, user),
        this.actionsInTx(tx, projectId, user),
      ]);
      return { transitions: nextTransitions, actions: nextActions };
    });
    const project = await this.queries.detail(user, projectId);
    return { project, transitions, actions };
  }

  /** Сборка переходов в транзакции: формульные префиллы + дозаполнение шагов + вехи схемы. */
  private async transitionsInTx(
    tx: TransactionClient,
    projectId: string,
    user: AuthUser,
  ): Promise<WorkflowTransition[]> {
    const raw = await this.engine.available(tx, projectId, 'project', user);
    const prefilled = await this.applyPrefills(raw, projectId, user, tx);
    const decorated = await this.stepInputs.decorate(tx, { kind: 'project', id: projectId }, user, {
      transitions: prefilled,
      actions: [],
    });
    return this.milestones
      ? this.milestones.decorateTransitions(tx, projectId, user, decorated.transitions)
      : decorated.transitions;
  }

  /** Сборка действий в транзакции: формульные префиллы + дозаполнение шагов. */
  private async actionsInTx(
    tx: TransactionClient,
    projectId: string,
    user: AuthUser,
  ): Promise<WorkflowAction[]> {
    const raw = await this.engine.availableActions(tx, projectId, 'project', user);
    const prefilled = await this.applyPrefills(raw, projectId, user, tx);
    const decorated = await this.stepInputs.decorate(tx, { kind: 'project', id: projectId }, user, {
      transitions: [],
      actions: prefilled,
    });
    return decorated.actions;
  }

  private applyPrefills<T extends { form: WorkflowTransition['form'] }>(
    items: readonly T[],
    projectId: string,
    user: AuthUser,
    tx: TransactionClient,
  ): Promise<T[]> {
    return Promise.all(
      items.map(async (item) => {
        const prefill = await this.prefillFor(item.form, projectId, user, tx);
        return Object.keys(prefill).length > 0 ? { ...item, formPrefill: prefill } : item;
      }),
    );
  }

  /** Проверяет членство в секретном проекте (руководитель, помощник или строка участника). */
  private async isSecretProjectMember(
    row: { id: string; managerId: string; assistantIds: unknown },
    userId: string,
  ): Promise<boolean> {
    if (row.managerId === userId) return true;
    const assistants = Array.isArray(row.assistantIds) ? (row.assistantIds as string[]) : [];
    if (assistants.includes(userId)) return true;
    return typeof this.participants.hasRow === 'function'
      ? this.participants.hasRow(row.id, userId)
      : (await this.participants.rowsOfProject(row.id)).some((entry) => entry.userId === userId);
  }

  /** Вычисление формул-префиллов для раздела «Поля» окна перехода/действия. */
  private async prefillFor(
    form: WorkflowTransition['form'],
    projectId: string,
    user: AuthUser,
    tx: TransactionClient,
  ): Promise<Record<string, CustomFieldValue>> {
    const section = form?.sections.find((entry) => entry.kind === 'fields');
    if (section?.kind !== 'fields' || !section.formulas) return {};
    const prefill: Record<string, CustomFieldValue> = {};
    for (const [key, ast] of Object.entries(section.formulas)) {
      const fieldId = customFieldIdOfKey(key);
      const result = await this.cells.evaluate('project', projectId, ast, {
        actor: user,
        ...(fieldId ? { fieldId } : { fieldType: PROJECT_SLOT_TYPES[key] }),
        tx,
      });
      if (result.error) {
        this.logger.warn(
          { projectId, key, code: result.error.code },
          'Формула-префилл окна проекта не посчитана',
        );
        continue;
      }
      if (result.value !== null) prefill[key] = result.value;
    }
    return prefill;
  }
}
