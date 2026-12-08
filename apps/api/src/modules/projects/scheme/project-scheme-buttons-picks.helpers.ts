import {
  customFieldIdOfKey,
  isFinalState,
  projectFolderTreeOf,
  type ProjectSchemeCard,
  type ProjectSchemeEdge,
  type StepPickOption,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { OrgStructureReader } from '../../../core/ports/org-structure.port.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import { secretAllowedUserIds } from './project-scheme-buttons-desc.helpers.js';
import type { SchemeButtonContext } from './project-scheme-buttons.helpers.js';
import { resolveBuiltInProjectRoleUserId } from './project-scheme-engine.helpers.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import { resolveScopedTargetFolders } from './scheme-graph.helpers.js';

/**
 * Построение списков вариантов (`scheme_areas`, `departments`, `field`) для связей «по кнопке» (#38 п.4, п.8):
 * учитывает видимость конфиденциальных задач, активность сотрудников и изоляцию секретных проектов.
 */

/** Определяет ответственного за папку-получателя: видимая главная работа папки или роль карточки. */
export async function resolveFolderRecipientUserId(params: {
  tx?: TransactionClient;
  ctx: SchemeButtonContext;
  folder: ProjectNodeRow;
  card: ProjectSchemeCard;
  resolveRole: (fieldId: string) => Promise<string | null>;
  participants: ProjectParticipantsRepository;
  profiles?: UserProfileReader;
  /** Множество видимых актору задач (если передано — конфиденциальные невидимые задачи не читаются). */
  visibleTaskIds?: ReadonlySet<string>;
  /** Для секретного проекта — множество допустимых активных не-наблюдателей. */
  allowedUserIds?: ReadonlySet<string> | null;
}): Promise<string | null> {
  const {
    tx,
    ctx,
    folder,
    card,
    resolveRole,
    participants,
    profiles,
    visibleTaskIds,
    allowedUserIds,
  } = params;
  for (let i = ctx.allTasks.length - 1; i >= 0; i -= 1) {
    const t = ctx.allTasks[i]!;
    if (t.nodeId !== folder.id) continue;
    if (t.outcome === 'cancelled' || t.outcome === 'rejected') continue;
    if (visibleTaskIds && !visibleTaskIds.has(t.id)) continue;
    if (t.assigneeId && (!allowedUserIds || allowedUserIds.has(t.assigneeId))) {
      return t.assigneeId;
    }
  }
  const folderAreaIds = folder.treeNodeId
    ? new Set(ctx.scheme.areas.filter((a) => a.treeNodeId === folder.treeNodeId).map((a) => a.id))
    : new Set<string>();
  const mainCard = ctx.scheme.cards.find(
    (c) => c.areaId !== null && folderAreaIds.has(c.areaId) && c.enabled !== false,
  );
  const assigneeRule = mainCard?.assignee ?? card.assignee;
  if (assigneeRule.kind === 'project_type_role') return resolveRole(assigneeRule.fieldId);
  if (assigneeRule.kind === 'project_role') {
    return resolveBuiltInProjectRoleUserId({
      project: ctx.project,
      role: assigneeRule.role,
      participants,
      profiles,
      tx,
    });
  }
  return null;
}

/** Собирает полный список `StepPickOption` для источника `scheme_areas` с фильтрацией видимости. */
export async function buildSchemeAreaPickOptions(params: {
  tx: TransactionClient;
  ctx: SchemeButtonContext;
  edge: ProjectSchemeEdge;
  card: ProjectSchemeCard;
  sourceRecordId: string;
  actor: { id: string; permissions: readonly string[] };
  roleResolver: ProjectRoleResolverService;
  participants: ProjectParticipantsRepository;
  profiles: UserProfileReader;
  taskRefs?: TaskRefReader;
  /** Исполнитель карточки по умолчанию (подставляется в окно при `assignToPicked === false`). */
  defaultAssignee?: { id: string; name: string } | null;
}): Promise<StepPickOption[]> {
  const {
    tx,
    ctx,
    edge,
    card,
    sourceRecordId,
    actor,
    roleResolver,
    participants,
    profiles,
    taskRefs,
    defaultAssignee,
  } = params;
  const { candidates, previousPickedFolderIds, defaultAreaSet, openByFolder, openTaskIds } =
    collectSchemeAreaCandidates(ctx, edge, card, sourceRecordId);

  // Фильтруем все задачи в папках-кандидатах по видимости актору (fail-closed: без taskRefs — пусто).
  const candidateFolderIds = new Set(candidates.map((c) => c.folder.id));
  const candidateTaskIds = ctx.allTasks
    .filter((t) => t.nodeId !== null && candidateFolderIds.has(t.nodeId))
    .map((t) => t.id);
  const allToCheck = [...new Set([...openTaskIds, ...candidateTaskIds])];
  const visibleTasks =
    allToCheck.length > 0 && taskRefs
      ? await taskRefs.visibleForMany(allToCheck, actor)
      : new Set<string>();

  const allowedUserIds = await secretAllowedUserIds(tx, ctx.project, participants, profiles);

  const userIds = new Set<string>();
  const recipientByFolder = new Map<string, string | null>();
  const resolveRole = (fieldId: string) =>
    roleResolver.resolveRoleUserId(ctx.project.id, fieldId, tx);
  for (const { folder } of candidates) {
    const uid = await resolveFolderRecipientUserId({
      tx,
      ctx,
      folder,
      card,
      resolveRole,
      participants,
      profiles,
      visibleTaskIds: visibleTasks,
      allowedUserIds,
    });
    recipientByFolder.set(folder.id, uid);
    if (uid) userIds.add(uid);
  }

  const refs = userIds.size > 0 ? await profiles.findRefs([...userIds], tx) : [];
  const nameById = new Map(refs.map((r) => [r.id, r.displayName] as const));

  const assignToPicked = card.quantity.kind === 'per_pick' && card.quantity.assignToPicked;
  return candidates.map(({ folder, areaId }) => {
    const uid = recipientByFolder.get(folder.id) ?? null;
    const open = openByFolder.get(folder.id);
    const issued = open
      ? visibleTasks.has(open.id)
        ? { taskId: open.id, name: open.title }
        : { taskId: null, name: null }
      : null;
    const defaultChecked =
      previousPickedFolderIds.size > 0
        ? previousPickedFolderIds.has(folder.id)
        : defaultAreaSet.has(areaId);
    const parentName = folder.parentId ? ctx.nodesById.get(folder.parentId)?.name : null;
    return {
      value: folder.id,
      label: parentName ? `${parentName} · ${folder.name}` : folder.name,
      assignee: assignToPicked
        ? uid
          ? { id: uid, name: nameById.get(uid) ?? '' }
          : null
        : (defaultAssignee ?? null),
      issued,
      defaultChecked,
    };
  });
}

/** Собирает варианты для источника `departments` (`card.quantity.source === 'departments'`, #38 п.4). */
export async function buildSchemeDepartmentPickOptions(params: {
  tx: TransactionClient;
  departmentIds: readonly string[];
  org?: OrgStructureReader;
  profiles: UserProfileReader;
  allowedUserIds?: ReadonlySet<string> | null;
  issuedByValue?: ReadonlyMap<string, { taskId: string | null; name: string | null }>;
  assignToPicked?: boolean;
  defaultAssignee?: { id: string; name: string } | null;
}): Promise<StepPickOption[]> {
  if (!params.org || params.departmentIds.length === 0) return [];
  const [depts, heads] = await Promise.all([
    params.org.departmentRefs(params.departmentIds, params.tx),
    params.org.headsOf(params.departmentIds, params.tx),
  ]);
  const headIds = [...new Set([...heads.values()].filter(Boolean))];
  const activeHeadIds = new Set<string>(
    headIds.length > 0 ? await params.profiles.filterActiveUserIds(headIds, params.tx) : [],
  );
  const refs =
    activeHeadIds.size > 0 ? await params.profiles.findRefs([...activeHeadIds], params.tx) : [];
  const nameById = new Map(refs.map((r) => [r.id, r.displayName] as const));

  return depts.map((dept) => {
    const headId = heads.get(dept.id);
    const activeHead =
      headId &&
      activeHeadIds.has(headId) &&
      (!params.allowedUserIds || params.allowedUserIds.has(headId))
        ? headId
        : null;
    return {
      value: dept.id,
      label: dept.name,
      assignee:
        params.assignToPicked === false
          ? (params.defaultAssignee ?? null)
          : activeHead
            ? { id: activeHead, name: nameById.get(activeHead) ?? '' }
            : null,
      issued: params.issuedByValue?.get(dept.id) ?? null,
      defaultChecked: false,
    };
  });
}

/** Собирает варианты для источника `field` (`card.quantity.source === 'field'`, #38 п.4). */
export function buildSchemeFieldPickOptions(
  ctx: SchemeButtonContext,
  fieldKey: string,
  issuedByValue?: ReadonlyMap<string, { taskId: string | null; name: string | null }>,
  defaultAssignee?: { id: string; name: string } | null,
): StepPickOption[] {
  const cfId = customFieldIdOfKey(fieldKey) ?? fieldKey;
  const sourceValues = {
    ...ctx.projectValues,
    ...(ctx.sourceFolder?.customFields && typeof ctx.sourceFolder.customFields === 'object'
      ? (ctx.sourceFolder.customFields as Record<string, unknown>)
      : {}),
    ...(ctx.sourceTask?.customFields ?? {}),
  };
  const raw = sourceValues[cfId];
  const values = Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === 'string' && v.length > 0)
    : typeof raw === 'string' && raw.length > 0
      ? [raw]
      : [];
  return [...new Set(values)].map((val) => ({
    value: val,
    label: ctx.optionLabels.get(val) ?? val,
    assignee: defaultAssignee ?? null,
    issued: issuedByValue?.get(val) ?? null,
    defaultChecked: true,
  }));
}

/** Собирает разрешённых кандидатов-папок, прежних получателей (в рамках текущего поддерева) и открытые выдачи. */
export function collectSchemeAreaCandidates(
  ctx: SchemeButtonContext,
  edge: ProjectSchemeEdge,
  card: ProjectSchemeCard,
  sourceRecordId?: string,
) {
  if (card.quantity.kind !== 'per_pick') {
    return {
      candidates: [] as { folder: ProjectNodeRow; areaId: string }[],
      previousPickedFolderIds: new Set<string>(),
      defaultAreaSet: new Set<string>(),
      openByFolder: new Map<string, ProjectSchemeTaskRow>(),
      openTaskIds: new Set<string>(),
    };
  }

  const folderTree = projectFolderTreeOf(ctx.project.folderTreeJson);
  const allowedAreaIds = card.quantity.areaIds;
  const allowedAreas =
    allowedAreaIds && allowedAreaIds.length > 0
      ? ctx.scheme.areas.filter((a) => allowedAreaIds.includes(a.id))
      : ctx.scheme.areas;
  const defaultAreaSet = new Set(card.quantity.defaultAreaIds ?? []);

  const candidates: { folder: ProjectNodeRow; areaId: string }[] = [];
  const seen = new Set<string>();
  for (const area of allowedAreas) {
    if (!evaluateSchemeCondition(area.condition, ctx.projectValues, ctx.fieldIdByNumber)) continue;
    const scoped = resolveScopedTargetFolders({
      folderTree,
      allNodes: ctx.allNodes,
      sourceFolderId: ctx.sourceFolder?.id ?? null,
      targetTreeNodeId: area.treeNodeId,
    }) as ProjectNodeRow[];
    for (const folder of scoped) {
      if (ctx.sourceFolder && folder.id === ctx.sourceFolder.id) continue;
      if (seen.has(folder.id)) continue;
      seen.add(folder.id);
      candidates.push({ folder, areaId: area.id });
    }
  }

  // Прежних получателей учитываем строго в пределах текущих кандидатов (и исходной папки, если задана),
  // чтобы выдача в одном здании не сбрасывала отметки по умолчанию в другом здании.
  const previousPickedFolderIds = new Set<string>();
  if (card.quantity.reusePreviousOnRepeat && ctx.sourceFolder) {
    for (const t of ctx.allTasks) {
      if (t.originCardId !== card.id || t.originStepId !== `edge:${edge.id}` || !t.originValueKey) {
        continue;
      }
      const folderPart = t.originValueKey.split(':')[1];
      if (folderPart && seen.has(folderPart)) previousPickedFolderIds.add(folderPart);
    }
  }

  const openTaskIds = new Set<string>();
  const openByFolder = new Map<string, ProjectSchemeTaskRow>();
  const effectiveSourceId = sourceRecordId ?? ctx.sourceTask?.id;
  if (card.quantity.untilClosed && effectiveSourceId) {
    const prefix = `${effectiveSourceId}:`;
    for (const t of ctx.allTasks) {
      if (
        t.originCardId === card.id &&
        t.originStepId === `edge:${edge.id}` &&
        t.originValueKey?.startsWith(prefix) &&
        !isFinalState(t.systemState as Parameters<typeof isFinalState>[0])
      ) {
        openByFolder.set(t.originValueKey.slice(prefix.length), t);
        openTaskIds.add(t.id);
      }
    }
  }

  return { candidates, previousPickedFolderIds, defaultAreaSet, openByFolder, openTaskIds };
}
