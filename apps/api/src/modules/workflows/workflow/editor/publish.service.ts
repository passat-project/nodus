/* eslint-disable nodus-internal/max-lines-warn -- публикация маршрута (#635): одна транзакция плана и применения */
import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  DEFAULT_TRANSITION_FORM,
  ErrorCode,
  normalizeTypeConfig,
  Permission,
  WORKFLOW_EVENTS,
  type AuthUser,
  type PublishWorkflowBody,
  type PublishWorkflowResult,
  type SaveWorkflowLayoutBody,
  type SaveWorkflowLayoutResult,
  type WorkflowDetail,
  type WorkflowDocument,
} from '@nodus/contracts';

import type { Prisma } from '../../../../generated/prisma/client.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import { EventBus } from '../../../../core/events/event-bus.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../../core/ports/role-membership.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../../custom-fields/ports/custom-field-registry.port.js';
import {
  FIELD_BINDING_TARGET_READER,
  type FieldBindingTargetReader,
} from '../../../projects/ports/field-binding-targets.port.js';
import { PROJECT_READER, type ProjectReader } from '../../../projects/ports/project-reader.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../../registries/ports/registry-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../ports/process-catalog-reader.port.js';
import {
  WORKFLOW_PRESS_ROUNDS_READER,
  type WorkflowPressRoundsReader,
} from '../../ports/workflow-press-rounds.port.js';
import { assertLetterCatalogEditable } from '../../catalog/letter-lock.js';
import { documentOf, publishedStartBranchesOf } from './document-of.js';
import { applyActionPlan } from './publish-actions.js';
import { assertPressPublishAllowed } from './press-publish-guard.js';
import {
  assertProjectEditorRegistryAccess,
  collectWorkflowRegistryRefs,
} from './publish-registry-checks.js';
import { liveLayout } from './layout.js';
import { assertPublishable } from './publish-checks.js';
import {
  assertCanEditWorkflow,
  assertHasAnyWorkflowManagePermission,
  resolveBranchesAndLayout,
  resolveRuleRefs,
} from './publish.helpers.js';
import { publishSnapshot } from './publish-snapshot.js';
import {
  missingMigrations,
  planWorkflowPublish,
  resolveDocId,
  resolveRules,
  type PlannerSnapshot,
  type WorkflowPublishPlan,
} from './publish-planner.js';
import { WorkflowPublishRepository } from './publish.repository.js';
import { ProcessTypesRepository } from '../../types/process-types.repository.js';
import { TaskTemplatesRepository } from '../../templates/task-templates.repository.js';
import { WorkflowRepository, type LoadedWorkflow } from '../workflow.repository.js';
import { assertWorkflowVisible } from './workflow-visibility.js';
import { WorkflowEntityRegistry } from '../engine/entity-adapter.registry.js';

const NO_RULES = { conditions: [], validators: [], steps: [] };

/**
 * Чтение и публикация маршрута (#378, ADR-0021; «Процессы» — ADR-0024).
 * Публикация — одна транзакция: блокировка строки, оптимистичная версия,
 * серверские проверки (uuid-принадлежность, цели переносов), план и
 * применение (архив вместо удаления), раскладка холста (общая для всех),
 * событие `workflow.published` — его outbox-обработчик ставит фоновый
 * перенос сущностей, который выполняет адаптер категории.
 */
@Injectable()
export class WorkflowEditorService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly workflows: WorkflowRepository,
    private readonly writes: WorkflowPublishRepository,
    private readonly eventBus: EventBus,
    private readonly adapters: WorkflowEntityRegistry,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
    private readonly types: ProcessTypesRepository,
    @Inject(WORKFLOW_PRESS_ROUNDS_READER) private readonly pressRounds: WorkflowPressRoundsReader,
    @Inject(FIELD_BINDING_TARGET_READER) private readonly nodeKinds: FieldBindingTargetReader,
    /** Шаблоны задач (#436): публикация шага «Создать задачи по шаблону»
     *  проверяет, что шаблон жив. */
    private readonly templates: TaskTemplatesRepository,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
    @Optional()
    @Inject(PROCESS_CATALOG_READER)
    private readonly catalog?: ProcessCatalogReader,
    @Optional()
    @Inject(PROJECT_READER)
    private readonly projects?: ProjectReader,
  ) {}

  /** GET /workflows/:id — документ живого маршрута + счётчики. Маршрут
   *  скрытого типа читателю без `workflow.manage` не отдаётся (#432). */
  async read(
    workflowId: string,
    user: Pick<AuthUser, 'id' | 'permissions'>,
  ): Promise<WorkflowDetail> {
    const workflow = await this.findTypeWorkflow(workflowId);
    const [row, category] = await Promise.all([
      this.workflows.load(workflowId),
      this.workflows.categoryOf(workflowId),
    ]);
    const typeIds = await this.typeIdsFor(workflowId, category);
    if (category !== 'project') {
      await assertWorkflowVisible(this.types, this.membership, typeIds, user);
    }
    // Скрытые значения формы, настройка обхода проверок (#635, #856) и счётчики
    // записей по стадиям — только настройщикам своей категории; обычному читателю
    // счётчики не отдаются, чтобы не раскрывать число секретных проектов/задач.
    const editPermission =
      category === 'project' ? Permission.PROJECT_SETUP_MANAGE : Permission.WORKFLOW_MANAGE;
    const existingRefs =
      category === 'project' && !user.permissions.includes(Permission.WORKFLOW_MANAGE)
        ? collectWorkflowRegistryRefs({
            transitions: row.transitions as never,
            actions: row.actions as never,
            rules: (Array.isArray(workflow.rules) ? workflow.rules : []) as never,
          })
        : null;
    const hasAdminOnlyElements =
      existingRefs !== null &&
      (existingRefs.ruleRefs.length > 0 ||
        existingRefs.ruleOwnerIds.some((ownerId) => ownerId !== user.id) ||
        existingRefs.hasOutsideProjectMutation ||
        existingRefs.hasOutsideProjectQuery);
    const reader = !user.permissions.includes(editPermission) || hasAdminOnlyElements;
    const stageEntityCounts = reader
      ? {}
      : await this.adapters.get(category).countByStages(
          row.stages.map((s) => s.id),
          undefined,
          user,
        );
    const refs = workflow.publishedById
      ? await this.profiles.findRefs([workflow.publishedById], undefined)
      : [];
    const requireAllRemovedStageMigrations =
      category === 'project' && !user.permissions.includes(Permission.PROJECT_VIEW_SECRET);
    return {
      id: workflowId,
      typeIds,
      version: workflow.version,
      publishedAt: workflow.publishedAt?.toISOString() ?? null,
      publishedBy: refs[0] ?? null,
      document: documentOf(
        row,
        workflow.layout,
        workflow.creation,
        {
          maskPresets: reader,
          maskOverride: reader,
        },
        workflow.rules,
        workflow.startBranches,
      ),
      stageEntityCounts,
      ...(requireAllRemovedStageMigrations ? { requireAllRemovedStageMigrations: true } : {}),
    };
  }

  /** POST /workflows/:id/publish — публикация документа. */
  async publish(
    user: AuthUser,
    workflowId: string,
    body: PublishWorkflowBody,
  ): Promise<PublishWorkflowResult> {
    // Отсекаем пользователей без прав настройки до открытия транзакции и FOR UPDATE (без 403/404-оракула).
    assertHasAnyWorkflowManagePermission(user);
    return this.txRunner.run(async (tx) => {
      await this.workflows.lockForUpdate(tx, workflowId);
      const workflow = await this.findTypeWorkflow(workflowId, tx);
      const category = await this.workflows.categoryOf(workflowId, tx);
      // Право на публикацию зависит от категории маршрута (#856): проекты —
      // `project.setup.manage`, задачи и письма — `workflow.manage`.
      assertCanEditWorkflow(category, user);
      // Каталог писем — только просмотр до #463/#464 (Р4).
      assertLetterCatalogEditable({
        category,
        direction: await this.workflows.letterDirectionOf(workflowId, tx),
      });
      if (workflow.version !== body.baseVersion) {
        throw new DomainException(
          ErrorCode.WORKFLOW_VERSION_CONFLICT,
          'Workflow was published by someone else',
          { currentVersion: workflow.version },
        );
      }
      // Форма создания и привязки атрибутов проверяются против типов маршрута (#432, #856).
      const typeIds = await this.typeIdsFor(workflowId, category, tx);
      const typeRows =
        category !== 'project' && typeIds.length > 0 ? await this.types.findByIds(typeIds, tx) : [];
      // Маршрут может обслуживать несколько типов: привязки проверяются по
      // всем (пересечение), нумерация нужна каждому типу, который реально
      // пойдёт по маршруту (#646).
      const numberingConfigured =
        typeRows.length > 0 &&
        typeRows.every((row) => Boolean(normalizeTypeConfig(row.config).numbering));
      const creationScopes = typeRows.map((row) => normalizeTypeConfig(row.config).creation);
      const loaded = await assertPublishable(
        {
          registry: this.customFields,
          profiles: this.profiles,
          types: this.types,
          workflows: this.workflows,
          nodeKinds: this.nodeKinds,
          templates: this.templates,
          registries: this.registries,
          catalog: this.catalog,
          projects: this.projects,
        },
        {
          document: body.document,
          category,
          typeIds,
          creationScopes,
          numberingConfigured,
          actor: user,
          migrations: body.migrations,
          savedStartBranches: workflow.startBranches,
          tx,
          load: () => this.workflows.load(workflowId, tx),
        },
      );
      // Симметрично `NodeKindsService.update` (#856): редактор без `workflow.manage` не может
      // перезаписать или стереть маршрут проекта, содержащий админские правила/шаги/реестры.
      if (category === 'project' && !user.permissions.includes(Permission.WORKFLOW_MANAGE)) {
        const existingRefs = collectWorkflowRegistryRefs({
          transitions: loaded.transitions as never,
          actions: loaded.actions as never,
          rules: (Array.isArray(workflow.rules) ? workflow.rules : []) as never,
        });
        await assertProjectEditorRegistryAccess(this.registries, existingRefs, user, tx, {
          customFields: this.customFields,
          nodeKinds: this.nodeKinds,
          catalog: this.catalog,
        });
      }

      const snapshot = await this.snapshotOf(tx, loaded, category);
      const plan = planWorkflowPublish(snapshot, body.document, body.migrations);
      await assertPressPublishAllowed(
        this.pressRounds,
        workflowId,
        loaded,
        body.document,
        plan,
        tx,
      );
      // Для маршрута проекта без `project.view_secret` требуем указать целевую стадию
      // переноса для ЛЮБОЙ удаляемой стадии и отдаём единый контракт `count` + `requiredMigrationIds`.
      const hideSecretProjectCounts =
        category === 'project' && !user.permissions.includes(Permission.PROJECT_VIEW_SECRET);
      const gaps = hideSecretProjectCounts
        ? plan.stageArchives
            .filter((a) => !body.migrations.some((m) => m.fromStageId === a.stageId))
            .map((a) => ({ stageId: a.stageId, count: 0 }))
        : missingMigrations(plan);
      if (gaps.length > 0) {
        const stages = hideSecretProjectCounts
          ? await (async () => {
              const visibleCounts = await this.adapters.get(category).countByStages(
                gaps.map((g) => g.stageId),
                tx,
                user,
              );
              return gaps.map((g) => ({
                stageId: g.stageId,
                count: visibleCounts[g.stageId] ?? 0,
              }));
            })()
          : gaps;
        throw new DomainException(
          ErrorCode.WORKFLOW_MIGRATION_REQUIRED,
          'Archived stages still have tasks',
          {
            stages,
            requiredMigrationIds: stages.map((s) => s.stageId),
          },
        );
      }

      const now = new Date();
      const created = await this.apply(tx, workflowId, body.document, plan, loaded, now);
      // Резолв `new:*` веток старта и слияние раскладки холста (#378, #1808 Р5).
      const { startBranchIds, resolvedBranches, layout } = resolveBranchesAndLayout({
        document: body.document,
        savedLayout: workflow.layout,
        savedStartBranches: workflow.startBranches,
        created,
      });
      const version = await this.writes.bumpVersion(tx, workflowId, {
        userId: user.id,
        at: now,
        layout: layout as Prisma.InputJsonValue,
        // Форма создания — часть документа: публикуется тем же шагом, что
        // стадии и кнопки (ADR-0024 п.5). `undefined` — поле не передано,
        // сохраняем существующее `workflows.creation`; явный `null` — сброс.
        ...(body.document.creation === undefined
          ? {}
          : { creation: body.document.creation as Prisma.InputJsonValue | null }),
        // Ветки старта (#1808): без раздела («старый» клиент) опубликованные не трогаем.
        ...(resolvedBranches === undefined
          ? {}
          : { startBranches: resolvedBranches as unknown as Prisma.InputJsonValue }),
        // Правила процесса (#448) — тоже часть документа: без раздела
        // («старый» клиент, скрипт по API) опубликованные правила не трогаем.
        ...(body.document.rules === undefined
          ? {}
          : {
              rules: resolveRuleRefs(body.document.rules, created.resolve) as Prisma.InputJsonValue,
            }),
      });
      // Включаем в `moves` все архивируемые стадии (с явной или fallback-целью из `apply`),
      // чтобы фоновый перенос подобрал сущности, успевшие попасть в стадию в окне гонки.
      const moves = created.archiveMoves;
      await this.eventBus.emit(
        tx,
        WORKFLOW_EVENTS.PUBLISHED,
        {
          workflowId,
          typeIds,
          version,
          category,
          moves,
          restates: plan.restates,
        },
        { actorId: user.id, aggregateType: 'workflow', aggregateId: workflowId },
      );
      // Для маршрута проекта без `project.view_secret` возвращаем в `scheduledMoves`
      // только число видимых пользователю проектов, не раскрывая число секретных.
      const movedCounts =
        category === 'project' &&
        plan.moves.length > 0 &&
        !user.permissions.includes(Permission.PROJECT_VIEW_SECRET)
          ? await this.adapters.get(category).countByStages(
              plan.moves.map((move) => move.fromStageId),
              tx,
              user,
            )
          : snapshot.taskCounts;
      return {
        version,
        publishedAt: now.toISOString(),
        scheduledMoves: plan.moves.reduce(
          (sum, move) => sum + (movedCounts[move.fromStageId] ?? 0),
          0,
        ),
        createdIds: {
          stages: Object.fromEntries(created.stages),
          transitions: Object.fromEntries(created.transitions),
          actions: Object.fromEntries(created.actions),
          ...(startBranchIds.size > 0 ? { startBranches: Object.fromEntries(startBranchIds) } : {}),
        },
      };
    });
  }

  /**
   * PUT /workflows/:id/layout — расстановка холста без новой версии
   * (вердикт владельца 20.10: перестановка «для красоты» версию не выпускает).
   * Записи элементов СЛИВАЮТСЯ с сохранёнными (элемент заменяется целиком,
   * остальные остаются): запрос, ушедший до чужой/своей публикации, не
   * затирает места только что опубликованных статусов. Под той же
   * блокировкой строки, что публикация, и по живым элементам на момент
   * записи — записей удалённых статусов и кнопок не остаётся.
   */
  async saveLayout(
    user: AuthUser,
    workflowId: string,
    body: SaveWorkflowLayoutBody,
  ): Promise<SaveWorkflowLayoutResult> {
    assertHasAnyWorkflowManagePermission(user);
    return this.txRunner.run(async (tx) => {
      await this.workflows.lockForUpdate(tx, workflowId);
      const workflow = await this.findTypeWorkflow(workflowId, tx);
      const category = await this.workflows.categoryOf(workflowId, tx);
      assertCanEditWorkflow(category, user);
      // Расстановка холста письма — тоже правка каталога (Р4).
      assertLetterCatalogEditable({
        category,
        direction: await this.workflows.letterDirectionOf(workflowId, tx),
      });
      const loaded = await this.workflows.load(workflowId, tx);
      const live = {
        stageIds: new Set(loaded.stages.map((s) => s.id)),
        transitionIds: new Set(loaded.transitions.map((t) => t.id)),
        branchIds: new Set(publishedStartBranchesOf(workflow.startBranches).map((b) => b.id)),
      };
      const current = liveLayout(workflow.layout, live);
      const mergedStartBranches = {
        ...(current.startBranches ?? {}),
        ...(body.layout.startBranches ?? {}),
      };
      const layout = liveLayout(
        {
          stages: { ...current.stages, ...body.layout.stages },
          transitions: { ...current.transitions, ...body.layout.transitions },
          ...((body.layout.start ?? current.start)
            ? { start: body.layout.start ?? current.start }
            : {}),
          ...(Object.keys(mergedStartBranches).length > 0
            ? { startBranches: mergedStartBranches }
            : {}),
        },
        live,
      );
      await this.writes.saveLayout(tx, workflowId, layout as Prisma.InputJsonValue);
      await this.eventBus.emit(
        tx,
        WORKFLOW_EVENTS.LAYOUT_CHANGED,
        { workflowId },
        { actorId: user.id, aggregateType: 'workflow', aggregateId: workflowId },
      );
      return { layout };
    });
  }

  /** Снимок живого маршрута для планировщика — вынесен в publish-snapshot.ts. */
  private snapshotOf(
    tx: TransactionClient,
    loaded: LoadedWorkflow,
    category: Awaited<ReturnType<WorkflowRepository['categoryOf']>>,
  ): Promise<PlannerSnapshot> {
    return publishSnapshot(tx, loaded, category, this.adapters);
  }

  /** Применение плана: создание (new:* → uuid), правки, архив с записью цели переноса. */
  private async apply(
    tx: TransactionClient,
    workflowId: string,
    document: WorkflowDocument,
    plan: WorkflowPublishPlan,
    loaded: LoadedWorkflow,
    now: Date,
  ) {
    const stages = new Map<string, string>();
    const transitions = new Map<string, string>();
    for (const { docId, ...stage } of plan.stageCreates) {
      stages.set(docId, await this.writes.createStage(tx, workflowId, stage));
    }
    for (const update of plan.stageUpdates) await this.writes.updateStage(tx, update);

    const resolve = (docId: string): string | undefined => resolveDocId(docId, stages);
    const rowOf = (write: WorkflowPublishPlan['transitionCreates'][number]) => ({
      name: write.name,
      fromStageId: write.fromStageId === null ? null : (resolve(write.fromStageId) ?? null),
      toStageId: resolve(write.toStageId)!,
      display: write.display,
      intent: write.intent,
      sortOrder: write.sortOrder,
      rules: resolveRules(
        document.transitions.find((t) => t.id === write.id)?.rules ?? NO_RULES,
        stages,
      ) as Prisma.InputJsonValue,
      form: (document.transitions.find((t) => t.id === write.id)?.form ??
        DEFAULT_TRANSITION_FORM) as Prisma.InputJsonValue,
      press: (document.transitions.find((t) => t.id === write.id)?.press ??
        null) as Prisma.InputJsonValue | null,
    });
    for (const write of plan.transitionCreates) {
      transitions.set(write.id, await this.writes.createTransition(tx, workflowId, rowOf(write)));
    }
    for (const write of plan.transitionUpdates) {
      await this.writes.updateTransition(tx, write.id, rowOf(write));
    }
    for (const { transitionId } of plan.transitionArchives) {
      await this.writes.archiveTransition(tx, transitionId, now);
    }
    // Для каждой архивируемой стадии вычисляем живую цель переноса (из явной миграции
    // либо fallback того же этапа / начальной стадии) и сохраняем в `migratedToStageId`.
    const explicitMoveMap = new Map(
      plan.moves.map((m) => [m.fromStageId, resolve(m.toDocId) ?? null]),
    );
    const loadedStageById = new Map(loaded.stages.map((s) => [s.id, s]));
    const fallbackTargetFor = (stageId: string): string | null => {
      const archived = loadedStageById.get(stageId);
      const sameState = archived
        ? document.stages.find((s) => s.systemState === archived.systemState)
        : undefined;
      const pickedDoc = sameState ?? document.stages.find((s) => s.isInitial) ?? document.stages[0];
      return pickedDoc ? (resolve(pickedDoc.id) ?? null) : null;
    };
    const archiveMoves: Array<{ fromStageId: string; toStageId: string }> = [];
    for (const { stageId } of plan.stageArchives) {
      const targetStageId = explicitMoveMap.get(stageId) ?? fallbackTargetFor(stageId);
      await this.writes.archiveStage(tx, stageId, now, targetStageId);
      if (targetStageId) archiveMoves.push({ fromStageId: stageId, toStageId: targetStageId });
    }

    // Действия (#633) — вынесено в publish-actions.ts (лимит размера файла).
    const actions = await applyActionPlan({
      writes: this.writes,
      tx,
      workflowId,
      document,
      plan,
      stages,
      now,
    });
    return { stages, transitions, actions, resolve, archiveMoves };
  }

  /** Типы-владельцы маршрута: для проектов читаем `projectTypes()` через порт (I3),
   *  для задач и писем — таблицу `workflow_scheme_entries`. */
  private async typeIdsFor(
    workflowId: string,
    category: 'task' | 'letter' | 'project',
    tx?: TransactionClient,
  ): Promise<string[]> {
    if (category === 'project') {
      const projectTypes = await this.nodeKinds.projectTypes(tx);
      return projectTypes.filter((type) => type.workflowId === workflowId).map((type) => type.id);
    }
    return this.workflows.typeIdsOf(workflowId, tx);
  }

  /** Редактору доступны только маршруты типов (`ownerId IS NULL`) — allow-list `task | letter | project`:
   *  личные доски «Моего плана», шаблон и экземплярные копии маршрутов проектов — 404 (security #378, #856, #38). */
  private async findTypeWorkflow(workflowId: string, tx?: TransactionClient) {
    const workflow = await this.workflows.findMeta(workflowId, tx);
    if (
      !workflow ||
      workflow.ownerId !== null ||
      !['task', 'letter', 'project'].includes(workflow.kind)
    ) {
      throw DomainException.notFound('Workflow not found');
    }
    return workflow;
  }
}
