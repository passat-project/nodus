import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  isFinalState,
  Permission,
  PROJECT_EVENTS,
  type CustomFieldValue,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { resolveProjectPeopleOfRoles } from './project-workflow-roles.js';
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
import { ProjectHoldersService } from '../holders/project-holders.service.js';
import { ProjectSchemeMilestoneService } from '../scheme/project-scheme-milestone.service.js';
import { eventValue } from '../project-structure.values.js';
import { ProjectsRepository } from '../projects.repository.js';
import {
  applyProjectWorkflowForm,
  asProjectRecord,
  buildProjectStageChangedPayload,
  resolveReadyManualMilestoneIds,
  rolesOfProjectActor,
} from './project-workflow-adapter.helpers.js';

/** Размер пачки фонового переноса проектов при публикации маршрута. */
const MIGRATION_BATCH = 50;
/** Системный субъект `awaitingOf` (внутренний расчёт держателей без HTTP-актора, #1416). */
const AWAITING_NOBODY_ID = '00000000-0000-0000-0000-000000000000';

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
  /** При пустых условиях «кто видит» ручную кнопку проекта ждёт руководство (руководитель и помощники, #1416). */
  readonly defaultActionRoles = ['manager', 'assistant'] as const;

  constructor(
    private readonly projects: ProjectsRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
    private readonly formulaRecalc: ProjectFormulaRecalcService,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() private readonly holders?: ProjectHoldersService,
    @Optional() private readonly milestones?: ProjectSchemeMilestoneService,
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
    options?: { awaitingProbe?: boolean },
  ): Promise<WorkflowActorSubject> {
    const project = await this.projects.findById(projectId, tx);
    if (!project) throw DomainException.notFound('Project not found');
    const participantRows = await this.participants.rowsOfProject(projectId, tx);
    const projectRoles = rolesOfProjectActor(project, participantRows, actor.id);
    // Секретный проект (#856): не-участнику без `project.view_secret` — 404 без оракула;
    // надзору (`project.view_secret`, не участнику) нажатие кнопок маршрута запрещено (403).
    // Для внутреннего read-only расчёта держателей (`awaitingOf` с явным флагом `awaitingProbe`
    // и пустыми правами системного субъекта) проверку секретности пропускаем — чтение
    // счётчиков и списка проверяет видимость проекта отдельно (#1416).
    const isAwaitingProbe =
      options?.awaitingProbe === true &&
      actor.id === AWAITING_NOBODY_ID &&
      actor.permissions.length === 0;
    if (!isAwaitingProbe && project.visibility === 'secret' && projectRoles.size === 0) {
      if (!actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
        throw DomainException.notFound('Project not found');
      }
      throw DomainException.forbidden('Only secret project members can run workflow actions');
    }
    const isMgmt = projectRoles.has('manager') || projectRoles.has('assistant');
    const hasManagePerm = actor.permissions.includes(Permission.PROJECT_MANAGE);
    const definitions = await this.customFields.definitions(
      { target: { kind: 'project_type', id: project.typeId } },
      tx,
    );
    // В расчёте держателей «Требует внимания» проекта (#1416) участвуют ТОЛЬКО
    // созревшие ручные вехи схемы (`evalRes.ready === true`).
    const readyManualMilestoneIds = isAwaitingProbe
      ? await resolveReadyManualMilestoneIds(tx, project, this.milestones)
      : undefined;
    return {
      workflowId: project.workflowId,
      typeId: project.typeId,
      stageId: project.stageId,
      roles: projectRoles,
      // Администратор с `project.manage` обходит условия «кто жмёт» (строго после проверки секретности).
      bypassConditions: hasManagePerm,
      // Руководство проекта и `project.manage` могут обходить проверки маршрута проекта
      // с обязательной причиной (кроме `override.mode = 'forbidden'`, #856, G1).
      canOverrideGates: isMgmt || hasManagePerm,
      // При пустых условиях кнопки её по умолчанию жмёт руководство проекта.
      actsWithoutConditions: isMgmt,
      projectRoles,
      includeAwaitingTransitionIds: readyManualMilestoneIds,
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
      ...(meta.cause !== 'workflow_migration'
        ? { lastStageChangeVia: meta.automation ? 'automation' : 'manual' }
        : {}),
      status: derivedStatus,
      completedAt,
    });

    const awaitingUserIds =
      meta.cause !== 'workflow_migration' && this.holders
        ? (await this.holders.recompute(tx, projectId)).awaiting
        : undefined;
    const payload = buildProjectStageChangedPayload({
      projectId,
      prev: project,
      next,
      target,
      meta,
      awaitingUserIds,
      audience: await projectAudience(this.participants, next, tx),
    });
    await this.events.emit(tx, PROJECT_EVENTS.STAGE_CHANGED, payload, {
      actorId,
      aggregateType: 'project',
      aggregateId: projectId,
    });
  }

  /** Активные сотрудники, держащие указанные проектные роли. */
  peopleOfRoles(
    tx: TransactionClient,
    projectId: string,
    roles: readonly string[],
  ): Promise<string[]> {
    return resolveProjectPeopleOfRoles(
      { projects: this.projects, participants: this.participants, profiles: this.profiles },
      tx,
      projectId,
      roles,
    );
  }

  /** Число проектов в каждой из указанных стадий (для редактора без `project.view_secret` — только видимые). */
  countByStages(
    stageIds: readonly string[],
    tx?: TransactionClient,
    actor?: { id: string; permissions: readonly string[] },
  ): Promise<Record<string, number>> {
    const visibleForUserId =
      actor && !actor.permissions.includes(Permission.PROJECT_VIEW_SECRET) ? actor.id : undefined;
    return this.projects.countByStages(stageIds, tx, visibleForUserId);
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
