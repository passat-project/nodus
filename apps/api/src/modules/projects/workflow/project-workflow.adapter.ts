import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  isFinalState,
  Permission,
  PROJECT_EVENTS,
  type CustomFieldValue,
  type StageOutcome,
  type TaskSystemState,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  WorkflowActor,
  WorkflowActorSubject,
  WorkflowEntityAdapter,
  WorkflowEntityStage,
  WorkflowFormApplied,
  WorkflowFormMeta,
  WorkflowNumberTarget,
  WorkflowStageChangeMeta,
} from '../../../core/ports/workflow-entity.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { projectAudience } from '../project-audience.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { eventValue } from '../project-structure.values.js';
import { ProjectsRepository } from '../projects.repository.js';
import {
  applyProjectWorkflowForm,
  asProjectRecord,
  rolesOfProjectActor,
} from './project-workflow-adapter.helpers.js';

/** Размер пачки фонового переноса проектов при публикации маршрута. */
const MIGRATION_BATCH = 50;

/**
 * Адаптер проекта для единого движка «Процессы» (#856, ADR-0024):
 * отдаёт роли актора в проекте, факты для проверок, применяет поля окна,
 * переводит статус маршрута (синхронно поддерживая производный `status` и
 * `completedAt`), выдаёт номера по счётчикам и переносит проекты при публикации.
 */
@Injectable()
export class ProjectWorkflowAdapter implements WorkflowEntityAdapter {
  static readonly workflowCategory = 'project';
  readonly category = 'project';

  constructor(
    private readonly projects: ProjectsRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
    private readonly formulaRecalc: ProjectFormulaRecalcService,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
  ) {}

  /** Захват строки проекта `FOR UPDATE` для сериализации переходов и действий. */
  async lock(tx: TransactionClient, projectId: string): Promise<void> {
    await this.projects.lockForUpdate(tx, projectId);
  }

  /** Субъект и факты проекта для проверки условий и гейтов движка. */
  async subject(
    tx: TransactionClient,
    projectId: string,
    actor: WorkflowActor,
  ): Promise<WorkflowActorSubject> {
    const project = await this.projects.findById(projectId, tx);
    if (!project) throw DomainException.notFound('Project not found');
    const participantRows = await this.participants.rowsOfProject(projectId, tx);
    // Секретный проект не-участнику без `project.view_secret` — 404 без оракула (I8).
    if (
      project.visibility === 'secret' &&
      !participantRows.some((entry) => entry.userId === actor.id) &&
      !actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)
    ) {
      throw DomainException.notFound('Project not found');
    }
    const projectRoles = rolesOfProjectActor(project, participantRows, actor.id);
    const isMgmt = projectRoles.has('manager') || projectRoles.has('assistant');
    const hasManagePerm = actor.permissions.includes(Permission.PROJECT_MANAGE);
    const definitions = await this.customFields.definitions(
      { target: { kind: 'project_type', id: project.typeId } },
      tx,
    );
    return {
      workflowId: project.workflowId,
      typeId: project.typeId,
      stageId: project.stageId,
      roles: projectRoles,
      // Администратор с `project.manage` обходит условия «кто жмёт» (строго после проверки секретности).
      bypassConditions: hasManagePerm,
      // Руководство проекта, `project.manage` и `task.override_gate` могут обходить
      // проверки с обязательной причиной (кроме `override.mode = 'forbidden'`, G1).
      canOverrideGates:
        isMgmt || hasManagePerm || actor.permissions.includes(Permission.TASK_OVERRIDE_GATE),
      // При пустых условиях кнопки её по умолчанию жмёт руководство проекта.
      actsWithoutConditions: isMgmt,
      projectRoles,
      facts: {
        stageId: project.stageId,
        acceptRequired: false,
        creatorIsAssignee: false,
        openSubtasks: 0,
        reviewSubtasks: 0,
        checklistDone: 0,
        checklistTotal: 0,
        spentMinutes: 0,
        description: project.description,
        deadline: null,
        assigneeId: null,
        plannedMinutes: null,
        hasResult: false,
        resultFileCount: 0,
        customFields: asProjectRecord(project.customFields),
        activeCustomFieldIds: new Set(definitions.map((definition) => definition.id)),
        filledFields: { endDate: project.endsAt !== null },
      },
    };
  }

  /** Применение полей окна перехода/действия проекта: `description`, `endDate`, `customFields`. */
  applyForm(
    tx: TransactionClient,
    projectId: string,
    actor: WorkflowActor,
    input: TransitionFormInput,
    meta?: WorkflowFormMeta,
  ): Promise<WorkflowFormApplied> {
    return applyProjectWorkflowForm(
      {
        projects: this.projects,
        participants: this.participants,
        events: this.events,
        customFields: this.customFields,
        formulaCells: this.formulaCells,
        formulaRecalc: this.formulaRecalc,
      },
      tx,
      projectId,
      actor,
      input,
      meta,
    );
  }

  /**
   * Смена стадии маршрута проекта в транзакции движка:
   * синхронно обновляет `stageId`, `systemState`, `stateChangedAt`, производный
   * `status` и `completedAt`, а также эмитит `project.stage_changed`.
   */
  async applyStage(
    tx: TransactionClient,
    projectId: string,
    target: WorkflowEntityStage,
    actorId: string | null,
    meta: WorkflowStageChangeMeta,
  ): Promise<void> {
    const project = await this.projects.findById(projectId, tx);
    if (!project) throw DomainException.notFound('Project not found');
    // Архивный проект не двигается обычными кнопками и правилами; фоновая миграция
    // удаляемой стадии при публикации (`workflow_migration`) переносит и архивные,
    // сохраняя их `archivedAt` и производный `status = 'archived'`.
    if (project.archivedAt !== null && meta.cause !== 'workflow_migration') {
      throw new DomainException(
        ErrorCode.PROJECT_ARCHIVED,
        'Archived project cannot change stage',
        { projectId },
      );
    }
    const now = new Date();
    const nextFinal = isFinalState(target.systemState);
    const stayedFinal = isFinalState(project.systemState) && project.completedAt !== null;
    const completedAt = nextFinal ? (stayedFinal ? project.completedAt : now) : null;
    const derivedStatus =
      project.archivedAt !== null ? 'archived' : nextFinal ? 'completed' : 'active';

    const next = await this.projects.update(tx, projectId, {
      stageId: target.id,
      systemState: target.systemState,
      stateChangedAt: now,
      status: derivedStatus,
      completedAt,
    });

    const overridden = meta.overriddenGates?.length ? meta.overriddenGates : undefined;
    await this.events.emit(
      tx,
      PROJECT_EVENTS.STAGE_CHANGED,
      {
        projectId,
        typeId: next.typeId,
        workflowId: next.workflowId,
        fromStageId: project.stageId,
        ...(meta.fromStageName ? { fromStageName: meta.fromStageName.slice(0, 60) } : {}),
        toStageId: target.id,
        toStageName: target.name.slice(0, 60),
        fromSystemState: project.systemState as TaskSystemState,
        toSystemState: target.systemState as TaskSystemState,
        toStageOutcome: (target.outcome ?? null) as StageOutcome | null,
        transitionId: meta.transitionId,
        ...(meta.transitionName ? { transitionName: meta.transitionName.slice(0, 60) } : {}),
        cause: meta.cause,
        ...(meta.recordId ? { recordId: meta.recordId } : {}),
        ...(meta.comment ? { comment: meta.comment.slice(0, 2000) } : {}),
        ...(meta.commentLabel ? { commentLabel: meta.commentLabel.slice(0, 60) } : {}),
        ...(overridden ? { overriddenGates: overridden } : {}),
        ...(meta.overrideReason ? { overrideReason: meta.overrideReason.slice(0, 500) } : {}),
        ...(meta.adminBypass ? { adminBypass: true } : {}),
        audience: await projectAudience(this.participants, next, tx),
      },
      { actorId, aggregateType: 'project', aggregateId: projectId },
    );
  }

  /** Активные сотрудники, держащие указанные проектные роли. */
  async peopleOfRoles(
    tx: TransactionClient,
    projectId: string,
    roles: readonly string[],
  ): Promise<string[]> {
    const project = await this.projects.findById(projectId, tx);
    if (!project || roles.length === 0) return [];
    const rows = await this.participants.rowsOfProject(projectId, tx);
    const wanted = new Set(roles);
    const ids = new Set<string>();
    if (wanted.has('manager')) ids.add(project.managerId);
    if (wanted.has('assistant') && Array.isArray(project.assistantIds)) {
      for (const assistantId of project.assistantIds) {
        if (typeof assistantId === 'string') ids.add(assistantId);
      }
    }
    for (const row of rows) {
      if (row.source === 'manager' && wanted.has('manager')) ids.add(row.userId);
      if (row.source === 'assistant' && wanted.has('assistant')) ids.add(row.userId);
      if ((row.source === 'task' || row.source === 'member') && wanted.has('participant')) {
        ids.add(row.userId);
      }
      if (row.source === 'observer' && wanted.has('observer')) ids.add(row.userId);
    }
    if (ids.size === 0) return [];
    return this.profiles.filterActiveUserIds([...ids], tx);
  }

  /** Число проектов в каждой из указанных стадий (диалог публикации). */
  countByStages(
    stageIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Record<string, number>> {
    return this.projects.countByStages(stageIds, tx);
  }

  /** Фоновый перенос проектов архивируемой стадии при публикации маршрута. */
  async migrateStage(fromStageId: string, toStage: WorkflowEntityStage): Promise<number> {
    let moved = 0;
    let afterId: string | null = null;
    for (;;) {
      const batch = await this.projects.byStagePage(fromStageId, afterId, MIGRATION_BATCH);
      if (batch.length === 0) return moved;
      for (const row of batch) {
        const didMove = await this.txRunner.run(async (tx) => {
          const locked = await this.projects.lockForUpdate(tx, row.id);
          if (!locked || locked.stageId !== fromStageId) return false;
          await this.applyStage(tx, row.id, toStage, null, {
            transitionId: null,
            cause: 'workflow_migration',
            transitionName: 'Перенос статуса',
          });
          return true;
        });
        if (didMove) moved += 1;
      }
      afterId = batch[batch.length - 1]!.id;
      if (batch.length < MIGRATION_BATCH) return moved;
    }
  }

  /** Пересчёт `systemState` и производного `status` после смены группы стадии при публикации. */
  restateStage(stageId: string, systemState: string): Promise<number> {
    return this.projects.restateStage(stageId, systemState);
  }

  /** Место счёта проекта для пост-функции `assign_number { fieldId }`. */
  async numberTarget(tx: TransactionClient, projectId: string): Promise<WorkflowNumberTarget> {
    const project = await this.projects.findById(projectId, tx);
    if (!project) throw DomainException.notFound('Project not found');
    return {
      host: 'project',
      typeId: project.typeId,
      folders: [],
      projectId: null,
      portfolioId: project.portfolioId,
      projectTypeId: project.typeId,
      parentTaskId: null,
      sources: { self: asProjectRecord(project.customFields) },
    };
  }

  /** Запись выданных кнопкой номеров в атрибуты проекта. */
  async applyNumbers(
    tx: TransactionClient,
    projectId: string,
    actorId: string,
    numbers: Readonly<Record<string, string>>,
  ): Promise<void> {
    const project = await this.projects.findById(projectId, tx);
    if (!project) return;
    const current = asProjectRecord(project.customFields);
    const nextValues = { ...current, ...numbers };
    const next = await this.projects.update(tx, projectId, {
      customFields: nextValues as Prisma.InputJsonValue,
    });
    const fieldIds = Object.keys(numbers);
    if (fieldIds.length > 0) {
      await this.formulaRecalc.recalcProjectAfterValuesChange(tx, actorId, projectId, fieldIds);
    }
    await this.events.emit(
      tx,
      PROJECT_EVENTS.UPDATED,
      {
        projectId,
        fields: fieldIds.map((fieldId) => `cf.${fieldId}`),
        customFieldChanges: fieldIds.map((fieldId) => ({
          fieldId,
          from: eventValue((current[fieldId] as CustomFieldValue | null | undefined) ?? null),
          to: numbers[fieldId] ?? null,
        })),
        audience: await projectAudience(this.participants, next, tx),
      },
      { actorId, aggregateType: 'project', aggregateId: projectId },
    );
  }
}
