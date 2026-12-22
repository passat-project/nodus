/* eslint-disable nodus-internal/max-lines-warn -- создание проекта (#630): место счёта и запись — одна транзакция */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  customFieldKey,
  ErrorCode,
  isFinalState,
  Permission,
  PROJECT_EVENTS,
  PROJECT_LIMITS,
  SYSTEM_FIELD_IDS,
  effectiveProjectTypeForm,
  missingProjectFields,
  projectSchemeOf,
  type AuthUser,
  type CreateProjectBody,
  type ProjectDetail,
  type ProjectSecretPreview,
  type TaskSystemState,
  type UpdateProjectBody,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../core/privacy/ai-privacy-context.js';
import { EventBus } from '../../core/events/event-bus.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import type { ProjectFacts } from './project-access.js';
import { projectAudience } from './project-audience.js';
import { ProjectFormulaRecalcService } from './project-formula-recalc.service.js';
import { clientOf, codeOf, legacyToAttributes } from './project-legacy-fields.js';
import { buildUpdatePatch } from './project-update-patch.js';
import { ProjectsQueryService } from './projects-query.service.js';
import { ProjectGroupsRepository } from './project-groups.repository.js';
import { ProjectMembersService } from './project-members.service.js';
import { ProjectParticipantsRepository } from './project-participants.repository.js';
import { ProjectTypesRepository } from './project-types.repository.js';
import { ProjectsRepository, type ProjectRow } from './projects.repository.js';
import { ProjectSecretPreviewService } from './project-secret-preview.service.js';
import { assertCreateCompositionAllowed } from './project-composition-plan.helpers.js';
import { ProjectCompositionService } from './project-composition.service.js';
import { ProjectSchemeEngineService } from './scheme/project-scheme-engine.service.js';
import { remapProjectSchemeIds } from './scheme/scheme-remap.js';
import {
  NUMBER_ISSUE,
  numberingFailureException,
  type NumberIssue,
} from '../custom-fields/ports/number-issue.port.js';
import {
  PROJECT_WORKFLOW_BRIDGE,
  type ProjectWorkflowBridge,
} from '../workflows/ports/project-workflow-bridge.port.js';

const DEFAULT_VISIBILITY = 'open' as const;

/**
 * Ядро модуля (#52): журнал, карточка, создание, правка полей, статусы и
 * передача руководства. Участие — ProjectMembersService; события — outbox
 * в той же транзакции (I9). Права на мутации полей — руководство проекта
 * (руководитель + помощники) или project.manage (вердикт 29.10).
 */
@Injectable()
export class ProjectsService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly repo: ProjectsRepository,
    private readonly types: ProjectTypesRepository,
    private readonly groups: ProjectGroupsRepository,
    private readonly participantsRepo: ProjectParticipantsRepository,
    private readonly members: ProjectMembersService,
    private readonly queries: ProjectsQueryService,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    // Снятие формулы ячейки при обычной записи значения (Р5 #632).
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
    private readonly formulaRecalc: ProjectFormulaRecalcService,
    @Inject(NUMBER_ISSUE) private readonly numberIssue: NumberIssue,
    private readonly secretPreviewService: ProjectSecretPreviewService,
    @Inject(PROJECT_WORKFLOW_BRIDGE) private readonly workflowBridge: ProjectWorkflowBridge,
    @Optional() private readonly composition?: ProjectCompositionService,
    @Optional() private readonly schemeEngine?: ProjectSchemeEngineService,
  ) {}

  async create(user: AuthUser, body: CreateProjectBody): Promise<ProjectDetail> {
    const managerId = body.managerId ?? user.id;
    const assistantIds = [...new Set(body.assistantIds ?? [])].filter((id) => id !== managerId);
    if (assistantIds.length > PROJECT_LIMITS.assistants) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Too many assistants');
    }
    // Наблюдатели задаются сразу при создании (вердикт 07.11.2026); руководство
    // наблюдателем быть не может — его ряд сильнее и уже есть.
    const observerIds = [...new Set(body.observers ?? [])].filter(
      (id) => id !== managerId && !assistantIds.includes(id),
    );
    const people = [...new Set([managerId, ...assistantIds, ...observerIds])];
    if ((await this.profiles.filterActiveUserIds(people)).length !== people.length) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Unknown or inactive user');
    }
    const type = await this.types.findActive(body.typeId);
    if (!type) throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Unknown project type');
    if (body.portfolioId && !(await this.groups.find(body.portfolioId))) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Unknown portfolio');
    }
    // Видимость по умолчанию — всегда открытая (#738, вердикт владельца 10.11):
    // настройки «видимость новых проектов» больше нет, секретный проект —
    // только явный выбор в форме.
    const visibility = body.visibility ?? DEFAULT_VISIBILITY;
    const id = await this.txRunner.run(async (tx) => {
      // Загружаем определения типа ДО подмешивания legacy-полей (BIZ-14): если
      // посевной атрибут `projectCode`/`projectClient` удалён — он не попадёт в `input`.
      const boundDefinitions = await this.customFields.definitions(
        { target: { kind: 'project_type', id: body.typeId } },
        tx,
      );
      const allowedFieldIds =
        boundDefinitions.length > 0 ? new Set(boundDefinitions.map((d) => d.id)) : undefined;
      const input = legacyToAttributes(body, body.customFields ?? {}, allowedFieldIds);
      const customFields = await this.customFields.prepareCreate(
        {
          input,
          authorId: user.id,
          actor: user,
          target: { kind: 'project_type', id: body.typeId },
        },
        tx,
      );
      // Обязательные слоты формы типа — после умолчаний (Р10): сервер —
      // истина, как у задач и папок. Форма — эффективная: слот удалённого
      // атрибута не блокирует создание (#646).
      const effectiveForm = effectiveProjectTypeForm(type, boundDefinitions);
      assertCreateCompositionAllowed(effectiveForm, type.folderTree, body.composition);
      const missing = missingProjectFields(effectiveForm, {
        customFields,
      });
      if (missing.length > 0) {
        throw new DomainException(
          ErrorCode.PROJECT_FIELDS_REQUIRED,
          'Required project fields are missing',
          {
            typeId: type.id,
            fields: missing.map(customFieldKey),
            reason: 'create',
          },
        );
      }
      // Счётчики «при создании» (#630): портфель/тип — место счёта;
      // отказ — проект не создаётся, номера не тратятся.
      const numberPlan = await this.numberIssue.planOnCreate(
        tx,
        {
          host: 'project',
          typeId: body.typeId,
          folders: [],
          projectId: null,
          portfolioId: body.portfolioId ?? null,
          projectTypeId: body.typeId,
          parentTaskId: null,
          sources: { self: customFields },
        },
        {
          source: 'create',
          values: customFields,
          confirmEmpty: body.confirmEmptyNumberParts === true,
          actorId: user.id,
        },
      );
      if (!numberPlan.ok) throw numberingFailureException(numberPlan.failure);
      // Собственная копия маршрута и схемы для каждого проекта (#38 п.14, ADR-0065 п.9):
      // правка схемы типа не затрагивает идущие проекты; статусы сохраняют `sourceStageId`.
      const projectId = randomUUID();
      let instanceWorkflowId = type.workflowId;
      let instanceStageId: string;
      let instanceSystemState: TaskSystemState;
      let instanceScheme = type.scheme;
      if (typeof this.workflowBridge.copyProjectWorkflow === 'function') {
        const copied = await this.workflowBridge.copyProjectWorkflow(
          tx,
          type.workflowId,
          'project-instance',
          undefined,
          { ownerId: projectId, trackSourceStages: true },
        );
        instanceWorkflowId = copied.workflowId;
        const initialStage = await this.workflowBridge.findStage(copied.initialStageId, tx);
        instanceStageId = copied.initialStageId;
        instanceSystemState = initialStage?.systemState ?? 'active';
        instanceScheme = remapProjectSchemeIds(
          projectSchemeOf(type.scheme),
          copied.stageIdMap,
          copied.transitionIdMap,
          copied.actionIdMap,
        );
      } else {
        const initialStage = await this.workflowBridge.initialStageOf(type.workflowId, tx);
        instanceStageId = initialStage.id;
        instanceSystemState = initialStage.systemState;
      }
      const now = new Date();
      const initialFinal = isFinalState(instanceSystemState);
      const row = await this.repo.create(
        {
          id: projectId,
          name: body.name,
          description: body.description ?? '',
          color: body.color ?? 'blue',
          typeId: body.typeId,
          workflowId: instanceWorkflowId,
          stageId: instanceStageId,
          systemState: instanceSystemState,
          stateChangedAt: now,
          status: initialFinal ? 'completed' : 'active',
          completedAt: initialFinal ? now : null,
          portfolioId: body.portfolioId ?? null,
          managerId,
          assistantIds: assistantIds as Prisma.InputJsonValue,
          visibility,
          creatorId: user.id,
          startedAt: body.startDate ? new Date(body.startDate) : null,
          endsAt: body.endDate ? new Date(body.endDate) : null,
          customFields: customFields as Prisma.InputJsonValue,
          // Копия дерева папок и перемапленной схемы работ типа в новый проект (#468, #38).
          folderTreeJson:
            type.folderTree !== null && type.folderTree !== undefined
              ? (type.folderTree as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          schemeJson: (instanceScheme ?? {}) as unknown as Prisma.InputJsonValue,
        },
        tx,
      );
      const numbers = await numberPlan.issue(tx, row.id);
      if (Object.keys(numbers).length > 0) {
        await this.repo.update(tx, row.id, {
          customFields: { ...customFields, ...numbers } as Prisma.InputJsonValue,
        });
      }
      // BIZ-08: материализуем формулы привязки типа при создании проекта.
      await this.formulaRecalc.materializeBindings?.(
        tx,
        user.id,
        'project',
        row.id,
        row.id,
        row.typeId,
      );
      await this.members.syncManagement(tx, row.id, { managerId, assistantIds }, { notify: false });
      if (observerIds.length > 0) {
        await this.participantsRepo.add(
          tx,
          observerIds.map((userId) => ({
            projectId: row.id,
            userId,
            source: 'observer' as const,
            observerKind: 'invited',
          })),
        );
      }
      // Создатель, назначивший руководство другим, — наблюдатель-создатель
      // (Т5); создатель-руководитель уже в составе источником manager.
      if (managerId !== user.id) {
        await this.participantsRepo.add(tx, [
          { projectId: row.id, userId: user.id, source: 'observer', observerKind: 'creator' },
        ]);
      }
      await this.eventBus.emit(
        tx,
        PROJECT_EVENTS.CREATED,
        {
          projectId: row.id,
          name: row.name,
          code: codeOf(customFields),
          managerId,
          assistantIds,
          clientId: clientOf(customFields),
          visibility,
          typeId: row.typeId,
          observerIds,
          audience: [...new Set([user.id, managerId, ...assistantIds, ...observerIds])],
        },
        { actorId: user.id, aggregateType: 'project', aggregateId: row.id },
      );
      // Создание стартового состава папок или корневых узлов «Всегда» (#468).
      let tempIdToNodeId: Map<string, string> | undefined;
      if (this.composition) {
        if (body.composition && body.composition.folders.length > 0) {
          const compRes = await this.composition.applyCompositionInTx(
            tx,
            user,
            row.id,
            body.composition,
            {
              includeRootAlways: true,
              startWorks: false,
            },
          );
          tempIdToNodeId = compRes.tempIdToNodeId;
        } else if (type.folderTree && type.folderTree.length > 0) {
          await this.composition.createAlwaysChildrenInTx(
            tx,
            user,
            row.id,
            type.folderTree,
            null,
            null,
          );
        }
      }
      // Стартовые работы схемы проекта (карточки без входящих связей уровня проекта и стартовых папок, #38 п.6, п.16).
      if (this.schemeEngine) {
        await this.schemeEngine.startForProjectInTx(
          tx,
          row.id,
          user.id,
          tempIdToNodeId,
          body.composition?.workOverrides,
        );
      }
      return row.id;
    });
    return this.queries.detail(user, id);
  }

  /** Превью перевода в секретный (#541): руководство проекта или
   *  project.manage; проверка — в ProjectSecretPreviewService. */
  secretPreview(user: AuthUser, id: string): Promise<ProjectSecretPreview> {
    return this.secretPreviewService.secretPreview(user, id);
  }

  async update(user: AuthUser, id: string, body: UpdateProjectBody): Promise<ProjectDetail> {
    const { row } = await this.loadForManage(user, id);
    // Архив — заморозка: поля правит только project.manage (Р1/Т6); вернуть
    // в работу руководитель может статусным действием.
    if (row.status === 'archived' && !user.permissions.includes(Permission.PROJECT_MANAGE)) {
      throw DomainException.forbidden('Archived project fields are managed by project.manage');
    }
    // Патч строится В ТРАНЗАКЦИИ по свежей строке под FOR UPDATE (#646):
    // иначе два параллельных PATCH теряют значения JSONB друг друга, а
    // PATCH поверх cleanup воскрешает ключ удалённого атрибута.
    const { patch } = await this.txRunner.run(async (tx) => {
      const locked = await this.repo.lockForUpdate(tx, id);
      if (!locked) throw DomainException.notFound('Project not found');
      const fresh = await this.repo.findById(id, tx);
      if (!fresh) throw DomainException.notFound('Project not found');
      // Права руководства, секретность и архив перепроверяются по СВЕЖЕЙ
      // строке под FOR UPDATE (#705): между loadForManage и замком актёра
      // могли снять с роли, а проект — архивировать или закрыть.
      await this.assertManageLocked(user, id, locked, tx);
      const built = await buildUpdatePatch(
        {
          groups: this.groups,
          profiles: this.profiles,
          types: this.types,
          customFields: this.customFields,
          formulaCells: this.formulaCells,
        },
        user,
        fresh,
        this.factsOf(fresh),
        body,
        tx,
      );
      // Уход в секретность: штат считаем ДО записи visibility (#541): под
      // секретным гейтом решающие отфильтровались бы. Затем в этой же
      // транзакции носители ролей и решающие становятся участниками —
      // переход не отбирает уже выданную работу.
      const secretStaffing =
        built.patch.visibility === 'secret' ? await this.members.staffingOf(id, tx) : null;
      const next = await this.repo.update(tx, id, built.patch);
      if (built.assistantIds !== null) {
        await this.members.syncManagement(
          tx,
          id,
          { managerId: next.managerId, assistantIds: built.assistantIds },
          { visibility: next.visibility, actor: user },
        );
      }
      if (secretStaffing) {
        await this.members.convertForSecret(tx, id, secretStaffing);
      }
      // Раскрытие: ручной состав секретного снимается в той же транзакции —
      // состав открытого проекта живёт из задач (#714); строка истории о
      // смене видимости получит системную причину очистки (#699).
      if (built.patch.visibility === 'open') {
        await this.members.dropManualRoster(tx, id);
      }
      const nextValues =
        (built.patch.customFields as Prisma.JsonValue | undefined) ?? fresh.customFields;
      // Синхронный пересчёт формул проекта в той же tx (#632): ответ PATCH
      // несёт свежие значения — обработчик опаздывает на цикл диспетчера.
      const changedFieldIds = built.fields
        .filter((field) => field.startsWith('cf.'))
        .map((field) => field.slice(3));
      if (changedFieldIds.length > 0) {
        await this.formulaRecalc.recalcProjectAfterValuesChange(tx, user.id, id, changedFieldIds);
      }
      // Правка без реальных отличий (окно отправляет форму целиком) — не
      // событие: история не пересказывает тело запроса (#699).
      if (built.fields.length > 0) {
        await this.eventBus.emit(
          tx,
          PROJECT_EVENTS.UPDATED,
          {
            projectId: id,
            fields: built.fields,
            ...(built.patch.name !== undefined ? { name: built.patch.name } : {}),
            ...(built.fields.some((field) => field === `cf.${SYSTEM_FIELD_IDS.projectCode}`)
              ? { code: codeOf(nextValues) }
              : {}),
            ...(built.fields.some((field) => field === `cf.${SYSTEM_FIELD_IDS.projectClient}`)
              ? {
                  clientId: clientOf(nextValues),
                  previousClientId: clientOf(fresh.customFields),
                }
              : {}),
            ...(built.customFieldChanges.length > 0
              ? { customFieldChanges: built.customFieldChanges }
              : {}),
            audience: [
              ...new Set([...(await projectAudience(this.participantsRepo, next, tx)), user.id]),
            ],
          },
          { actorId: user.id, aggregateType: 'project', aggregateId: id },
        );
      }
      return { patch: built.patch };
    });
    if (patch.visibility === 'open') {
      await this.members.recomputeTaskSource(id);
    }
    return this.queries.detail(user, id);
  }

  factsOf(row: ProjectRow): ProjectFacts {
    return {
      managerId: row.managerId,
      assistantIds: Array.isArray(row.assistantIds) ? (row.assistantIds as string[]) : [],
      visibility: row.visibility as ProjectFacts['visibility'],
      status: row.status as ProjectFacts['status'],
      systemState: row.systemState as TaskSystemState,
      archivedAt: row.archivedAt,
    };
  }

  /** Видимость карточки: секретный — участие или view_secret; открытый —
   *  всем. 404 без оракула (Т1). */
  async assertVisible(user: AuthUser, id: string): Promise<ProjectRow> {
    const row = await this.repo.findById(id);
    if (!row) throw DomainException.notFound('Project not found');
    if (AiPrivacyContext.shouldExcludeConfidential() && row.visibility !== 'open') {
      throw DomainException.notFound('Project not found');
    }
    if (row.visibility === 'secret') {
      const mine = await this.participantsRepo.hasRow(id, user.id);
      if (!mine && !user.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
        throw DomainException.notFound('Project not found');
      }
    }
    return row;
  }

  /** Проект + проверка прав управления (поля/статусы): используют и lifecycle-действия. */
  async loadForManage(user: AuthUser, id: string) {
    const row = await this.assertVisible(user, id);
    const rows = await this.participantsRepo.rowsOfProject(id);
    this.requireManagement(user, rows);
    return { row };
  }

  /**
   * Гард управления по СВЕЖЕЙ строке проекта под `FOR UPDATE` (#705): между
   * проверкой до транзакции и захватом строки проект могли архивировать или
   * снять актёра с роли руководства — мутация обязана опираться на состояние
   * под замком, а не на прочитанное раньше. Возвращает провалидированную
   * строку: гард и данные для дальнейших проверок — из одного чтения (#875).
   *
   * `archived: 'forbid'` — структура (узлы/формулы папок): архив запирает её
   * безусловно, как `loadForStructureManage`; по умолчанию — поля проекта
   * (архив правит только `project.manage`).
   */
  async assertManageLocked<T extends { status: string; visibility: string }>(
    user: AuthUser,
    id: string,
    locked: T | null,
    tx: TransactionClient,
    opts: { archived?: 'allow-manage' | 'forbid' } = {},
  ): Promise<T> {
    if (!locked) throw DomainException.notFound('Project not found');
    if (locked.status === 'archived') {
      if (opts.archived === 'forbid') {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', {
          projectId: id,
        });
      }
      if (!user.permissions.includes(Permission.PROJECT_MANAGE)) {
        throw DomainException.forbidden('Archived project fields are managed by project.manage');
      }
    }
    const rows = await this.participantsRepo.rowsOfProject(id, tx);
    // Секретность тоже читаем под замком: перевод open→secret между гардом и
    // транзакцией не должен пропустить постороннего к записи (#705).
    if (
      locked.visibility === 'secret' &&
      !rows.some((p) => p.userId === user.id) &&
      !user.permissions.includes(Permission.PROJECT_VIEW_SECRET)
    ) {
      throw DomainException.notFound('Project not found');
    }
    this.requireManagement(user, rows);
    return locked;
  }

  /** Руководство проекта (manager/assistant) или глобальное project.manage. */
  private requireManagement(
    user: AuthUser,
    rows: readonly { userId: string; source: string }[],
  ): void {
    const isManagement = rows.some(
      (p) => p.userId === user.id && (p.source === 'manager' || p.source === 'assistant'),
    );
    if (!isManagement && !user.permissions.includes(Permission.PROJECT_MANAGE)) {
      throw DomainException.forbidden('Only project management can edit the project');
    }
  }
}
