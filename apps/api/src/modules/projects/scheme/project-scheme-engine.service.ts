import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  isFinalState,
  PROJECT_EVENTS,
  projectSchemeOf,
  type ProjectCompositionWorkOverride,
  type ProjectSchemeCard,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  WORKFLOW_TASK_CREATOR,
  type WorkflowTaskCreator,
} from '../../../core/ports/workflow-step-target.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import { projectAudience } from '../project-audience.js';
import { ProjectNodesRepository, type ProjectNodeRow } from '../project-nodes.repository.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { ProjectsRepository, type ProjectRow } from '../projects.repository.js';
import { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import {
  asSchemeRecord,
  collectEffectiveStartCards,
  extractOptionLabelsFromDefinitions,
  findSchemeWorkOverride,
  prepareSchemeWorkPayload,
  resolveSchemeWorkAssignee,
} from './project-scheme-engine.helpers.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import { addWorkdays, groupNodesByTreeNodeId } from './scheme-graph.helpers.js';

/** Параметры запуска конкретной карточки работы схемы (#38 п.2–6). */
export interface RunSchemeCardParams {
  tx: TransactionClient;
  project: ProjectRow;
  card: ProjectSchemeCard;
  /** Папка области (`null` — работа уровня проекта). */
  folder: ProjectNodeRow | null;
  /** Все папки проекта (для вычисления формул по предкам). */
  allNodes: readonly ProjectNodeRow[];
  /** Постановщик задачи: нажавший (для формы/кнопки) или руководитель проекта (для авто). */
  creatorId: string;
  /** Источник `record_origins`. */
  source: { kind: 'project' | 'node' | 'task'; id: string };
  /** Ключ шага и дедупликации (`'start'` или `edge:<edgeId>`). */
  stepId: string;
  /** Ключ значения для дедупликации (`folderId`, `targetFolderId` и т.п.). */
  valueKey: string | null;
  /** Явное переопределение исполнителя (из стартовой формы или окна кнопки). */
  overrideAssigneeId?: string | null;
  /** Явное переопределение срока (из стартовой формы или окна кнопки). */
  overrideDeadline?: string | null;
  /** Дополнительные поля задачи (например `targetFolderField`, `recipientField` из связи «по кнопке»). */
  extraCustomFields?: Record<string, unknown>;
  /** Задача-родитель (для `place === 'source_subtask'`). */
  parentTaskId?: string | null;
  /** Задача для связи (для `place === 'source_related'`). */
  relatedTaskId?: string | null;
  /** Узел, куда положить задачу (по умолчанию `folder?.id ?? null`). */
  targetNodeId?: string | null;
  /** Режим дедупликации: `'always'` (по умолчанию), `'open_only'` (`untilClosed`), `'none'`. */
  dedupeMode?: 'always' | 'open_only' | 'none';
}

/**
 * Движок создания работ по схеме проекта (#38 п.2–6, п.16):
 * - создаёт стартовые работы (карточки без входящих связей) при создании проекта и папок;
 * - создаёт работы по связям «сама» и «по кнопке» через штатный порт `WORKFLOW_TASK_CREATOR`
 *   (с происхождением `RecordOrigin.ownerKind = 'scheme'`);
 * - при пустом источнике роли без окна назначает руководителя проекта с пометкой
 *   в описании задачи и в истории проекта (#38 п.13).
 */
@Injectable()
export class ProjectSchemeEngineService {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly nodes: ProjectNodesRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly roleResolver: ProjectRoleResolverService,
    private readonly eventBus: EventBus,
    @Inject(WORKFLOW_TASK_CREATOR) private readonly taskCreator: WorkflowTaskCreator,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Optional() @Inject(TASK_ORIGIN_READER) private readonly taskOrigins?: TaskOriginReader,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
  ) {}

  /**
   * Запускает стартовые работы при создании проекта (#38 п.6, п.11, п.16):
   * карточки без входящих связей (включая прозрачный проброс от выключенных стартовых карточек).
   */
  async startForProjectInTx(
    tx: TransactionClient,
    projectId: string,
    actorId: string,
    createdFolderTempMap?: ReadonlyMap<string, string>,
    workOverrides?: readonly ProjectCompositionWorkOverride[],
  ): Promise<string[]> {
    const project = await this.projects.findById(projectId, tx);
    if (!project || project.archivedAt !== null) return [];
    const scheme = projectSchemeOf(project.schemeJson);
    if (scheme.cards.length === 0) return [];

    const [allNodes, defs] = await Promise.all([
      this.nodes.listByProject(projectId, tx),
      this.customFields.definitions({}, tx),
    ]);
    const fieldIdByNumber = new Map(defs.map((d) => [d.number, d.id] as const));
    const projectValues = asSchemeRecord(project.customFields);
    const nodesByTreeNodeId = groupNodesByTreeNodeId(allNodes);
    const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));
    const effectiveCards = collectEffectiveStartCards(
      scheme,
      projectValues,
      nodesByTreeNodeId,
      fieldIdByNumber,
    );
    if (effectiveCards.length === 0) return [];

    const createdIds: string[] = [];
    for (const card of effectiveCards) {
      if (card.areaId === null) {
        const override = findSchemeWorkOverride(workOverrides, card.id, null, createdFolderTempMap);
        const id = await this.createWorkForCardInTx({
          tx,
          project,
          card,
          folder: null,
          allNodes,
          creatorId: actorId,
          source: { kind: 'project', id: project.id },
          stepId: 'start',
          valueKey: 'project',
          overrideAssigneeId: override?.assigneeId,
          overrideDeadline: override?.deadline,
        });
        if (id) createdIds.push(id);
        continue;
      }
      const area = areaById.get(card.areaId);
      if (!area || !evaluateSchemeCondition(area.condition, projectValues, fieldIdByNumber))
        continue;
      for (const folder of allNodes) {
        if (folder.treeNodeId !== area.treeNodeId) continue;
        const override = findSchemeWorkOverride(
          workOverrides,
          card.id,
          folder.id,
          createdFolderTempMap,
        );
        const id = await this.createWorkForCardInTx({
          tx,
          project,
          card,
          folder,
          allNodes,
          creatorId: actorId,
          source: { kind: 'node', id: folder.id },
          stepId: 'start',
          valueKey: folder.id,
          overrideAssigneeId: override?.assigneeId,
          overrideDeadline: override?.deadline,
        });
        if (id) createdIds.push(id);
      }
    }
    return createdIds;
  }

  /**
   * Запускает стартовые работы для вновь созданных папок (#38 п.6, «Правила»):
   * вызывается при ручном создании папки и при повторном запуске «Состава проекта».
   */
  async startForFoldersInTx(
    tx: TransactionClient,
    projectId: string,
    newFolderIds: readonly string[],
    actorId: string,
    createdFolderTempMap?: ReadonlyMap<string, string>,
    workOverrides?: readonly ProjectCompositionWorkOverride[],
  ): Promise<string[]> {
    if (newFolderIds.length === 0) return [];
    const project = await this.projects.findById(projectId, tx);
    if (!project || project.archivedAt !== null) return [];
    const scheme = projectSchemeOf(project.schemeJson);
    if (scheme.cards.length === 0) return [];

    const [allNodes, defs] = await Promise.all([
      this.nodes.listByProject(projectId, tx),
      this.customFields.definitions({}, tx),
    ]);
    const fieldIdByNumber = new Map(defs.map((d) => [d.number, d.id] as const));
    const newSet = new Set(newFolderIds);
    const newFolders = allNodes.filter((n) => newSet.has(n.id) && n.treeNodeId !== null);
    if (newFolders.length === 0) return [];

    const projectValues = asSchemeRecord(project.customFields);
    const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));
    const nodesByTreeNodeId = groupNodesByTreeNodeId(allNodes);
    const startCards = collectEffectiveStartCards(
      scheme,
      projectValues,
      nodesByTreeNodeId,
      fieldIdByNumber,
    ).filter((c) => c.areaId !== null);
    if (startCards.length === 0) return [];

    const createdIds: string[] = [];
    for (const folder of newFolders) {
      for (const card of startCards) {
        const area = card.areaId ? areaById.get(card.areaId) : undefined;
        if (!area || area.treeNodeId !== folder.treeNodeId) continue;
        if (!evaluateSchemeCondition(area.condition, projectValues, fieldIdByNumber)) continue;
        const override = findSchemeWorkOverride(
          workOverrides,
          card.id,
          folder.id,
          createdFolderTempMap,
        );
        const id = await this.createWorkForCardInTx({
          tx,
          project,
          card,
          folder,
          allNodes,
          creatorId: actorId,
          source: { kind: 'node', id: folder.id },
          stepId: 'start',
          valueKey: folder.id,
          overrideAssigneeId: override?.assigneeId,
          overrideDeadline: override?.deadline,
        });
        if (id) createdIds.push(id);
      }
    }
    return createdIds;
  }

  /**
   * Создаёт одну задачу по карточке работы схемы (с настраиваемой дедупликацией по `record_origins`).
   * Возвращает `taskId` или `null`, если задача уже была создана для этой пары.
   */
  async createWorkForCardInTx(params: RunSchemeCardParams): Promise<string | null> {
    const { tx, project, card, folder, allNodes } = params;
    const dedupeMode = params.dedupeMode ?? 'always';
    // Защита от дублей на уровне `(cardId, stepId, valueKey)` (#38 «Правила», п.4).
    if (dedupeMode !== 'none' && this.taskOrigins?.projectSchemeTasks) {
      const existing = await this.taskOrigins.projectSchemeTasks(project.id, tx);
      const dup = existing.some(
        (t) =>
          t.originCardId === card.id &&
          t.originStepId === params.stepId &&
          (t.originValueKey ?? null) === (params.valueKey ?? null) &&
          (dedupeMode === 'always' ||
            !isFinalState(t.systemState as Parameters<typeof isFinalState>[0])),
      );
      if (dup) return null;
    }

    const definitions = await this.customFields.definitions({}, tx);
    const prepared = prepareSchemeWorkPayload({
      project,
      card,
      folder,
      allNodes,
      fieldIdByNumber: new Map(definitions.map((d) => [d.number, d.id] as const)),
      optionLabels: extractOptionLabelsFromDefinitions(definitions),
      extraCustomFields: params.extraCustomFields,
    });
    const { assigneeId, fallbackNote } = await resolveSchemeWorkAssignee({
      tx,
      project,
      card,
      overrideAssigneeId: params.overrideAssigneeId,
      participants: this.participants,
      roleResolver: this.roleResolver,
      profiles: this.profiles,
    });
    const description = fallbackNote
      ? [prepared.description, fallbackNote].filter(Boolean).join('\n\n')
      : prepared.description;
    const deadline =
      params.overrideDeadline !== undefined
        ? params.overrideDeadline
        : card.deadline.kind === 'workdays'
          ? addWorkdays(new Date(), card.deadline.days).toISOString()
          : null;
    const nodeId = params.targetNodeId !== undefined ? params.targetNodeId : (folder?.id ?? null);

    const created = await this.taskCreator.create(tx, {
      typeId: card.typeId,
      title: prepared.title,
      ...(description ? { description } : {}),
      projectId: project.id,
      nodeId,
      parentId: card.place === 'source_subtask' ? (params.parentTaskId ?? null) : null,
      assigneeId,
      deadline,
      customFields: prepared.customFields,
      creatorId: params.creatorId,
      origin: {
        sourceKind: params.source.kind,
        sourceId: params.source.id,
        ownerKind: 'scheme',
        ownerId: card.id,
        ownerName: card.name,
        stepId: params.stepId,
        valueKey: params.valueKey,
      },
      ...(card.place === 'source_related' && params.relatedTaskId
        ? { relation: { kind: card.relation ?? 'relates', toTaskId: params.relatedTaskId } }
        : {}),
    });

    const audience = [
      ...new Set([
        ...(await projectAudience(this.participants, project, tx)),
        ...(assigneeId ? [assigneeId] : []),
      ]),
    ];
    await this.eventBus.emit(
      tx,
      PROJECT_EVENTS.SCHEME_TRIGGERED,
      {
        projectId: project.id,
        cardId: card.id,
        cardName: card.name,
        taskId: created.id,
        folderId: nodeId,
        ...(fallbackNote ? { fallbackNote } : {}),
        audience,
      },
      { actorId: params.creatorId, aggregateType: 'project', aggregateId: project.id },
    );
    return created.id;
  }
}
