import {
  isFinalState,
  projectFolderTreeOf,
  type ProjectSchemeCard,
  type ProjectSchemeEdge,
  type StepPickOption,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import type { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import type { SchemeButtonContext } from './project-scheme-buttons.helpers.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import { resolveScopedTargetFolders } from './scheme-graph.helpers.js';

/**
 * Построение списка папок-получателей для источника `scheme_areas` связей «по кнопке» (#38 п.4, п.8):
 * вынесено из `project-scheme-buttons.helpers.ts` для соблюдения I5 (≤ 300 строк).
 */

/** Определяет ответственного за папку-получателя: ответственный главной работы папки или роль карточки. */
export async function resolveFolderRecipientUserId(params: {
  ctx: SchemeButtonContext;
  folder: ProjectNodeRow;
  card: ProjectSchemeCard;
  resolveRole: (fieldId: string) => Promise<string | null>;
}): Promise<string | null> {
  const { ctx, folder, card, resolveRole } = params;
  for (let i = ctx.allTasks.length - 1; i >= 0; i -= 1) {
    const t = ctx.allTasks[i]!;
    if (t.nodeId !== folder.id) continue;
    if (t.outcome === 'cancelled' || t.outcome === 'rejected') continue;
    if (t.assigneeId) return t.assigneeId;
  }
  const folderAreaIds = folder.treeNodeId
    ? new Set(ctx.scheme.areas.filter((a) => a.treeNodeId === folder.treeNodeId).map((a) => a.id))
    : new Set<string>();
  const mainCard = ctx.scheme.cards.find(
    (c) => c.areaId !== null && folderAreaIds.has(c.areaId) && c.enabled !== false,
  );
  const assigneeRule = mainCard?.assignee ?? card.assignee;
  if (assigneeRule.kind === 'project_type_role') return resolveRole(assigneeRule.fieldId);
  if (assigneeRule.kind === 'project_role' && assigneeRule.role === 'manager') {
    return ctx.project.managerId;
  }
  return null;
}

/** Собирает полный список `StepPickOption` для источника `scheme_areas` с предвыбором и пометкой «уже выдано». */
export async function buildSchemeAreaPickOptions(params: {
  tx: TransactionClient;
  ctx: SchemeButtonContext;
  edge: ProjectSchemeEdge;
  card: ProjectSchemeCard;
  actor: { id: string; permissions: readonly string[] };
  roleResolver: ProjectRoleResolverService;
  profiles: UserProfileReader;
  taskRefs?: TaskRefReader;
}): Promise<StepPickOption[]> {
  const { tx, ctx, edge, card, actor, roleResolver, profiles, taskRefs } = params;
  const { candidates, previousPickedFolderIds, defaultAreaSet, openByFolder, openTaskIds } =
    collectSchemeAreaCandidates(ctx, edge, card);

  const userIds = new Set<string>();
  const recipientByFolder = new Map<string, string | null>();
  const resolveRole = (fieldId: string) =>
    roleResolver.resolveRoleUserId(ctx.project.id, fieldId, tx);
  for (const { folder } of candidates) {
    const uid = await resolveFolderRecipientUserId({ ctx, folder, card, resolveRole });
    recipientByFolder.set(folder.id, uid);
    if (uid) userIds.add(uid);
  }

  const [refs, visibleOpen] = await Promise.all([
    userIds.size > 0 ? profiles.findRefs([...userIds], tx) : Promise.resolve([]),
    openTaskIds.size > 0 && taskRefs
      ? taskRefs.visibleForMany([...openTaskIds], actor)
      : Promise.resolve(new Set<string>()),
  ]);
  const nameById = new Map(refs.map((r) => [r.id, r.displayName] as const));

  return candidates.map(({ folder, areaId }) => {
    const uid = recipientByFolder.get(folder.id) ?? null;
    const open = openByFolder.get(folder.id);
    const issued = open
      ? visibleOpen.has(open.id)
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
      assignee: uid ? { id: uid, name: nameById.get(uid) ?? '' } : null,
      issued,
      defaultChecked,
    };
  });
}

/** Собирает кандидатов-папок, прежних получателей и открытые выдачи по связи `edge`. */
function collectSchemeAreaCandidates(
  ctx: SchemeButtonContext,
  edge: ProjectSchemeEdge,
  card: ProjectSchemeCard,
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

  const previousPickedFolderIds = new Set<string>();
  if (card.quantity.reusePreviousOnRepeat && ctx.sourceFolder) {
    for (const t of ctx.allTasks) {
      if (t.originCardId !== card.id || !t.originValueKey) continue;
      const folderPart = t.originValueKey.split(':')[1];
      if (folderPart && ctx.nodesById.has(folderPart)) previousPickedFolderIds.add(folderPart);
    }
  }

  const candidates: { folder: ProjectNodeRow; areaId: string }[] = [];
  const seen = new Set<string>();
  for (const area of allowedAreas) {
    if (!evaluateSchemeCondition(area.condition, ctx.projectValues)) continue;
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

  const openTaskIds = new Set<string>();
  const openByFolder = new Map<string, ProjectSchemeTaskRow>();
  if (card.quantity.untilClosed && ctx.sourceTask) {
    const prefix = `${ctx.sourceTask.id}:`;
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
