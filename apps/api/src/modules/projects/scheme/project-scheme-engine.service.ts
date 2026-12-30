import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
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
  WORK_CALENDAR_READER,
  isSnapshotDayOff,
  type WorkCalendarReader,
} from '../../calendar/ports/work-calendar-reader.port.js';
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
  extractOptionLabelsFromDefinitions,
  findSchemeWorkOverride,
  prepareSchemeWorkPayload,
  resolveSchemeWorkAssignee,
} from './project-scheme-engine.helpers.js';
import {
  planFolderStartJobs,
  planProjectStartJobs,
  type PlannedSchemeWorkJob,
} from './project-scheme-start.helpers.js';
import { addWorkdays } from './scheme-graph.helpers.js';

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
    @Optional()
    @Inject(forwardRef(() => WORK_CALENDAR_READER))
    private readonly workCalendar?: WorkCalendarReader,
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
    const jobs = planProjectStartJobs({
      project,
      scheme,
      allNodes,
      projectValues: asSchemeRecord(project.customFields),
      fieldIdByNumber: new Map(defs.map((d) => [d.number, d.id] as const)),
    });
    return this.executePlannedJobsInTx({
      tx,
      project,
      allNodes,
      jobs,
      actorId,
      createdFolderTempMap,
      workOverrides,
    });
  }

  /**
   * Запускает стартовые работы и работы от текущего статуса проекта для вновь созданных папок
   * (#38 п.6, «Правила»): вызывается при ручном создании папки и повторном «Составе проекта».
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
    const jobs = planFolderStartJobs({
      project,
      scheme,
      allNodes,
      newFolderIds,
      projectValues: asSchemeRecord(project.customFields),
      fieldIdByNumber: new Map(defs.map((d) => [d.number, d.id] as const)),
    });
    return this.executePlannedJobsInTx({
      tx,
      project,
      allNodes,
      jobs,
      actorId,
      createdFolderTempMap,
      workOverrides,
    });
  }

  /** Последовательно создаёт запланированные работы с учётом переопределений стартовой формы. */
  private async executePlannedJobsInTx(p: {
    tx: TransactionClient;
    project: ProjectRow;
    allNodes: readonly ProjectNodeRow[];
    jobs: readonly PlannedSchemeWorkJob[];
    actorId: string;
    createdFolderTempMap?: ReadonlyMap<string, string>;
    workOverrides?: readonly ProjectCompositionWorkOverride[];
  }): Promise<string[]> {
    const createdIds: string[] = [];
    for (const job of p.jobs) {
      const ov = findSchemeWorkOverride(
        p.workOverrides,
        job.card.id,
        job.folder?.id ?? null,
        p.createdFolderTempMap,
      );
      const id = await this.createWorkForCardInTx({
        tx: p.tx,
        project: p.project,
        card: job.card,
        folder: job.folder,
        allNodes: p.allNodes,
        creatorId: p.actorId,
        source: job.source,
        stepId: job.stepId,
        valueKey: job.valueKey,
        overrideAssigneeId: ov?.assigneeId,
        overrideDeadline: ov?.deadline,
      });
      if (id) createdIds.push(id);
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

    const [definitions, calendarSnap] = await Promise.all([
      this.customFields.definitions({}, tx),
      this.workCalendar ? this.workCalendar.snapshot(tx) : Promise.resolve(null),
    ]);
    const prepared = prepareSchemeWorkPayload({
      project,
      card,
      folder,
      allNodes,
      fieldIdByNumber: new Map(definitions.map((d) => [d.number, d.id] as const)),
      optionLabels: extractOptionLabelsFromDefinitions(definitions),
      extraCustomFields: params.extraCustomFields,
      ...(calendarSnap
        ? { isDayOff: (isoDate: string) => isSnapshotDayOff(isoDate, calendarSnap) }
        : {}),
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
