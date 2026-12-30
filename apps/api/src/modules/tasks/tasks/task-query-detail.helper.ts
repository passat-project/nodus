/* eslint-disable nodus-internal/max-lines-warn -- единая сборка TaskDetail (поля, права, вложения, переходы) в одном хелпере (#1961) */
import {
  attachmentPreviewKind,
  customFieldIdOfKey,
  effectiveTaskCreationForm,
  extractActorTokens,
  isFinalState,
  isLockableKey,
  isPdfDerivativeCandidate,
  normalizeTypeConfig,
  requiredCreateKeys,
  type AuthUser,
  type FilterGroup,
  type ProjectRef,
  type TaskAttachment,
  type TaskChainNode,
  type TaskDetail,
  type TaskStagesQuery,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import {
  DOCUMENT_URL_TTL_SECONDS,
  type SignedUrlService,
} from '../../../core/crypto/signed-url.service.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import { buildStageFlagIndex } from '../../../core/lists/list-ext-sql.js';
import type { FileObjectReader } from '../../../core/ports/file-object-reader.port.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import type { ChatMessageAccess } from '../../chat/message-access.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { NodeRefReader } from '../../projects/ports/node-ref-reader.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { SavedViewReader } from '../../views/ports/saved-view-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import {
  actorRoles,
  buildTaskAccessOptions,
  canManageTaskPress,
  taskAccess,
} from '../access/task-access.js';
import type { TaskProjectRights } from '../access/task-project-rights.js';
import { visibleTasksWhere, type Viewer } from '../access/task-visibility.js';
import { hydrateTaskResultFiles, toTaskResultDto } from '../activity/result-files.helper.js';
import type { RelationsRepository } from '../activity/relations.repository.js';
import type { ResultsRepository } from '../activity/results.repository.js';
import type { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { resolveTaskDefaultTabs } from './task-default-tabs.helper.js';
import { buildTaskAwaiting, pressViewToAwaitingRound } from './task-awaiting.helper.js';
import { selfChainNode, type TaskDtoMapper } from './task-dto.mapper.js';
import { detailFieldLocks, detailLockKeys, detailLockUserIds } from './task-field-locks.dto.js';
import { taskFilterSqlSpec, taskStagesBaseWhereSql } from './task-filter-sql.js';
import { withFormulaState } from './task-formula-state.js';
import { resolveTaskDetailClosedProject } from './task-detail-closed-project.helper.js';
import type { TaskListRow } from './task-row.js';
import type { TasksQueryRepository } from './tasks-query.repository.js';
import type { TasksRepository } from './tasks.repository.js';

/** Зависимости для сборки детальной карточки задачи `TaskDetail`. */
export interface TaskDetailAssembleDeps {
  reads: TasksQueryRepository;
  results: ResultsRepository;
  mapper: TaskDtoMapper;
  catalog: ProcessCatalogReader;
  messages: ChatMessageAccess;
  customFields: CustomFieldRegistry;
  formulas: FormulaCells;
  press: WorkflowPress;
  relations?: RelationsRepository;
  registries?: RegistryReader;
  savedViews?: SavedViewReader;
  nodeRefs?: NodeRefReader;
  projectRights?: TaskProjectRights;
  projects?: ProjectReader;
  attachments?: TaskAttachmentsRepository;
  fileReader?: FileObjectReader;
  signedUrls?: SignedUrlService;
  projectsRefsFor: (
    user: Pick<AuthUser, 'id' | 'permissions'>,
    rows: readonly { projectId: string | null }[],
  ) => Promise<Map<string, ProjectRef>>;
}

/** Зависимости для построения SQL-фильтра счётчиков стадий задач. */
export interface TaskStagesSqlDeps {
  customFields: CustomFieldRegistry;
  catalog: ProcessCatalogReader;
  savedViews?: SavedViewReader;
  actorResolver?: FilterActorResolver;
}

/** Узел «сообщение чата» цепочки — по правам смотрящего (security-гейт #37). */
async function buildChatMessageNode(
  messages: ChatMessageAccess,
  messageId: string,
  viewerId: string,
): Promise<TaskChainNode> {
  const snap = await messages.snapshot(messageId, viewerId);
  if (!snap) return { kind: 'chat_message', ref: 'Чат', label: 'Сообщение чата' };
  return {
    kind: 'chat_message',
    ref: snap.conversationTitle ?? 'Чат',
    label: snap.excerpt || 'Сообщение чата',
    entityId: snap.conversationId,
  };
}

/** Собирает полный DTO карточки задачи `TaskDetail` с формулами, замками, цепочкой и вкладками. */
export async function assembleTaskDetail(
  user: AuthUser,
  viewer: Viewer,
  row: NonNullable<Awaited<ReturnType<TasksRepository['findOne']>>>,
  subtasksLimit: number,
  deps: TaskDetailAssembleDeps,
): Promise<TaskDetail> {
  const [full, children, result, resultsCount, attachmentRows] = await Promise.all([
    deps.reads.findDetail(row.id),
    deps.reads.listSubtasks(row.id, visibleTasksWhere(viewer, 'all'), subtasksLimit, user.id),
    deps.results.findCurrent(row.id),
    deps.results.countByTask ? deps.results.countByTask(row.id) : Promise.resolve(0),
    deps.attachments ? deps.attachments.findByTask(row.id) : Promise.resolve([]),
  ]);
  const observerIds = row.participants.filter((p) => p.role === 'observer').map((p) => p.userId);
  const type = await deps.catalog.typeById(row.typeId);
  // Замки записи (#496, Р10): только ключи ТЕКУЩЕГО типа.
  const boundFieldIds = new Set(
    (
      await deps.customFields.definitions({
        target: { kind: 'process_type', id: row.typeId },
      })
    ).map((definition) => definition.id),
  );
  const baseRoles = actorRoles(row, user.id);
  const roles = deps.projectRights
    ? await deps.projectRights.supplement(baseRoles, user.id, row.projectId)
    : baseRoles;
  const accessOpts =
    typeof deps.projectRights?.accessOptions === 'function'
      ? await deps.projectRights.accessOptions(user, row, viewer)
      : buildTaskAccessOptions(row, viewer);
  const baseAccess = taskAccess(roles, user.permissions, accessOpts);
  const lockKeys = detailLockKeys(row.fieldLocks, boundFieldIds);
  const refs = await deps.mapper.refs([
    ...deps.mapper.userIdsOf([row as unknown as TaskListRow, ...children]),
    ...observerIds,
    ...(result ? [result.authorId] : []),
    ...attachmentRows.map((a) => a.uploadedById),
    ...detailLockUserIds(row.fieldLocks, lockKeys),
  ]);
  const projectRefs = await deps.projectsRefsFor(user, [row, ...children]);
  const cardConfig = normalizeTypeConfig(type?.config);
  const projectRef = row.projectId ? (projectRefs.get(row.projectId) ?? null) : null;
  const { access, visibleProjectId, parentVisible, externalParticipantIds } =
    await resolveTaskDetailClosedProject({
      user,
      viewer,
      row,
      access: baseAccess,
      projectRef,
      projects: deps.projects,
      reads: deps.reads,
    });
  const rowsForMap = [row as unknown as TaskListRow, ...children];
  const visibleParentIds = new Set(
    parentVisible && row.parentId ? [row.id, row.parentId] : [row.id],
  );
  const catalog = await deps.mapper.catalogOf(rowsForMap, visibleParentIds);
  const defaultTabs = await resolveTaskDefaultTabs(
    cardConfig.defaultTabs,
    { id: row.id, projectId: visibleProjectId, nodeId: visibleProjectId ? row.nodeId : null },
    user,
    visibleTasksWhere(viewer, 'all'),
    { relations: deps.relations, registries: deps.registries, savedViews: deps.savedViews },
  );
  const layout = {
    hiddenBlocks: cardConfig.card.hiddenBlocks,
    roleLabels: cardConfig.card.roleLabels,
    requiredKeys: type
      ? requiredCreateKeys(effectiveTaskCreationForm(type, row.creationBranchId))
      : [],
    defaultTabs,
  };
  const origin = [
    ...((full.origin as TaskChainNode[] | null) ?? []).filter((n) => n.kind !== 'chat_message'),
    ...(full.source === 'chat_message' && full.sourceId
      ? [await buildChatMessageNode(deps.messages, full.sourceId, user.id)]
      : []),
  ];
  const [withFormulasParent, ...withFormulasChildren] = await withFormulaState(
    deps.formulas,
    rowsForMap.map((item) =>
      deps.mapper.toListItem(item, refs, catalog, projectRefs, visibleParentIds),
    ),
    { registry: deps.customFields, actor: user },
  );
  const stageReadOnlyKeys = (catalog.stages.get(row.stageId)?.readOnlyFields ?? []).filter((k) => {
    const cfId = customFieldIdOfKey(k);
    return isLockableKey(k) && (cfId === null || boundFieldIds.has(cfId));
  });
  const visibleNodeId = visibleProjectId ? row.nodeId : null;
  // Загружаем полный путь папок с иконками видов одним рекурсивным запросом (с фолбэком на refs в тестах, #2068).
  let nodePath: TaskDetail['nodePath'];
  let nodeRefInfo: TaskDetail['nodeRef'];
  if (visibleNodeId && deps.nodeRefs) {
    if (typeof deps.nodeRefs.pathOf === 'function') {
      const path = await deps.nodeRefs.pathOf(visibleNodeId);
      if (path.length > 0) {
        nodePath = path;
        nodeRefInfo = path[path.length - 1];
      }
    } else {
      const ref = (await deps.nodeRefs.refs([visibleNodeId]))[0];
      if (ref) {
        nodeRefInfo = { id: ref.id, name: ref.name };
        nodePath = [nodeRefInfo];
      }
    }
  }
  // Гидратация живых вложений задачи (#495): удалённые в корзину файлы автоматически фильтруются.
  const attachments: TaskAttachment[] = [];
  if (attachmentRows.length > 0 && deps.fileReader && deps.signedUrls) {
    const fileRefsList = await deps.fileReader.refs(attachmentRows.map((a) => a.fileId));
    const fileRefById = new Map(fileRefsList.map((ref) => [ref.id, ref]));
    for (const att of attachmentRows) {
      const fileRef = fileRefById.get(att.fileId);
      if (!fileRef) continue;
      const previewKind = attachmentPreviewKind(fileRef.name, fileRef.mime);
      attachments.push({
        id: att.id,
        fileId: att.fileId,
        name: fileRef.name,
        mime: fileRef.mime,
        size: fileRef.size,
        previewKind,
        url: deps.signedUrls.fileContentUrl(att.fileId, {
          ...(fileRef.version !== undefined ? { version: fileRef.version } : {}),
          ttlSeconds: DOCUMENT_URL_TTL_SECONDS,
        }),
        pdfUrl:
          previewKind === 'office' && isPdfDerivativeCandidate(fileRef.name)
            ? deps.signedUrls.fileDerivativeUrl(att.fileId, 'pdf')
            : null,
        uploadedBy: deps.mapper.ref(refs, att.uploadedById),
        canDelete:
          access.canDeleteAnyAttachment ||
          (access.canUploadAttachments && att.uploadedById === user.id),
        createdAt: att.createdAt.toISOString(),
      });
    }
  }
  const resultFilesById = result ? await hydrateTaskResultFiles(row.id, [result], deps) : new Map();
  // Управлять раундом сбора отметок (возврат/исключение) может полный владелец
  // либо ответственный активной задачи, но НЕ соисполнитель — даже с `task.assignee_edit` (#1961).
  const press = await deps.press.viewForRecord(
    'task',
    full.id,
    full.stageId,
    user.id,
    canManageTaskPress(roles, user.permissions, accessOpts),
  );
  // Собираем сводку ожидающих решения карточки с учётом уже загруженного `press` (#2018).
  const awaitingRefs = new Map(refs);
  if (press && !press.completed) {
    const missingPressUserIds = press.entries
      .filter((entry) => entry.state !== 'excluded' && !awaitingRefs.has(entry.userId))
      .map((entry) => entry.userId);
    if (missingPressUserIds.length > 0) {
      const extraRefs = await deps.mapper.refs(missingPressUserIds);
      for (const [uid, ref] of extraRefs) awaitingRefs.set(uid, ref);
    }
  }
  const detailHolders =
    (row as { actionHolders?: readonly { userId: string }[] }).actionHolders ?? [];
  const detailAwaiting = buildTaskAwaiting({
    systemState: row.systemState,
    stageId: row.stageId,
    actionHolderUserIds: detailHolders.map((h) => h.userId),
    pressRound: pressViewToAwaitingRound(press),
    refs: awaitingRefs,
  });
  return {
    ...withFormulasParent!,
    awaiting: detailAwaiting,
    parentId: parentVisible ? withFormulasParent!.parentId : null,
    workflowId: full.workflowId,
    description: full.description,
    observers: observerIds.map((uid) => deps.mapper.ref(refs, uid)),
    ...(externalParticipantIds.length > 0 ? { externalParticipantIds } : {}),
    checklist: full.checklist.map((c) => ({ id: c.id, text: c.text, done: c.done })),
    subtasks: withFormulasChildren,
    chain: [
      ...origin,
      selfChainNode({ ...row, stageName: catalog.stages.get(row.stageId)?.name ?? row.stageId }),
    ],
    plannedMinutes: full.plannedMinutes,
    acceptRequired: full.acceptRequired,
    result: result
      ? toTaskResultDto(
          result,
          deps.mapper.ref(refs, result.authorId),
          resultFilesById,
          access,
          user.id,
          { isClosed: isFinalState(row.systemState) },
        )
      : null,
    resultsCount: resultsCount || (result ? 1 : 0),
    completedAt: full.completedAt?.toISOString() ?? null,
    customFieldRefs: withFormulasParent?.customFieldRefs ?? [],
    layout,
    fieldLocks: detailFieldLocks(
      row.fieldLocks,
      lockKeys,
      user,
      row.creatorId,
      (key) => {
        if (key.startsWith('cf.')) return access.canEditCustomFields;
        if (key === 'assignee') return access.canDelegate;
        if (key === 'coexecutors' || key === 'observers') return access.canManageParticipants;
        return access.canEdit;
      },
      (uid) => deps.mapper.ref(refs, uid),
    ),
    ...(stageReadOnlyKeys.length > 0 ? { stageReadOnlyKeys } : {}),
    nodeRef: visibleNodeId && nodeRefInfo ? { id: nodeRefInfo.id, name: nodeRefInfo.name } : null,
    ...(nodePath && nodePath.length > 0 ? { nodePath } : {}),
    access,
    attachments,
    press,
    createdAt: full.createdAt.toISOString(),
  };
}

/** SQL `WHERE` для счётчиков стадий с `filterTree`/`viewId` (идентичен `TasksExtService.list`). */
export async function buildTaskStagesSqlWhere(
  user: AuthUser,
  viewer: Viewer,
  q: TaskStagesQuery,
  now: Date,
  deps: TaskStagesSqlDeps,
  unreadTaskIds?: readonly string[],
): Promise<Prisma.Sql> {
  const [defs, stageFlags] = await Promise.all([
    deps.customFields.definitions(),
    deps.catalog.liveStageFlags('task'),
  ]);
  const parts = taskStagesBaseWhereSql(user, viewer, q, now, unreadTaskIds);
  const viewTree: FilterGroup | null =
    q.viewId && deps.savedViews
      ? await deps.savedViews.resolveFilterTree(q.viewId, 'task', user, {
          ...(q.projectId ? { projectId: q.projectId } : {}),
        })
      : null;
  const tokens = extractActorTokens([viewTree, q.filterTree]);
  const resolvedActors =
    tokens.length > 0 && deps.actorResolver
      ? await deps.actorResolver.resolveTokens(user, tokens)
      : EMPTY_RESOLVED_ACTORS;
  const filterSpec = taskFilterSqlSpec(
    new Map(defs.map((d) => [d.id, d])),
    buildStageFlagIndex(stageFlags),
    viewer.hiddenProjectIds,
  );
  const pushTree = (tree: FilterGroup, tolerateUnknownCustomFields: boolean) =>
    parts.push(
      filterTreeSql(tree, filterSpec, resolvedActors, now, { tolerateUnknownCustomFields }),
    );
  if (viewTree) pushTree(viewTree, true);
  if (q.filterTree) pushTree(q.filterTree, false);
  return Prisma.join(parts, ' AND ');
}
