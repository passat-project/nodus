import {
  projectSchemeOf,
  type AuthUser,
  type PreviewStartWorksBody,
  type PreviewStartWorksResponse,
  type ProjectSchemeCard,
  type ProjectType,
  type StartWorkPreviewItem,
} from '@nodus/contracts';

import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectRow } from '../projects.repository.js';
import type { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import {
  collectEffectiveStartCards,
  collectStageTriggeredFolderCards,
  extractOptionLabelsFromDefinitions,
  resolveBuiltInProjectRoleUserId,
} from './project-scheme-engine.helpers.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import { evalSchemeTextFormula } from './scheme-formula.helpers.js';
import {
  addWorkdays,
  groupNodesByTreeNodeId,
  type SchemeProjectNodeLike,
} from './scheme-graph.helpers.js';

/** Зависимости расчёта превью стартовых работ (`POST /projects/scheme/preview-start`, #38 п.16). */
export interface PreviewStartWorksDeps {
  participants: ProjectParticipantsRepository;
  roleResolver: ProjectRoleResolverService;
  profiles: UserProfileReader;
  customFields: CustomFieldRegistry;
  catalog?: ProcessCatalogReader;
}

/**
 * Вычисляет список стартовых работ (карточек без входящих связей) для страницы
 * «Исполнители и сроки» стартовой формы создания проекта или повторного состава (#38 п.16).
 */
export async function buildStartWorksPreview(
  deps: PreviewStartWorksDeps,
  user: AuthUser,
  type: ProjectType,
  project: ProjectRow | null,
  body: PreviewStartWorksBody,
): Promise<PreviewStartWorksResponse> {
  const scheme = project ? projectSchemeOf(project.schemeJson) : projectSchemeOf(type.scheme);
  const projectValues: Record<string, unknown> = {
    ...(project?.customFields && typeof project.customFields === 'object'
      ? (project.customFields as Record<string, unknown>)
      : {}),
    ...(body.customFields ?? {}),
  };
  const secretMembers =
    project?.visibility === 'secret'
      ? new Set(
          (await deps.participants.rowsOfProject(project.id))
            .filter((r) => r.source !== 'observer')
            .map((r) => r.userId),
        )
      : null;

  const definitions = await deps.customFields.definitions({});
  const fieldIdByNumber = new Map(definitions.map((d) => [d.number, d.id] as const));
  const optionLabels = extractOptionLabelsFromDefinitions(definitions);
  const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));
  const roleByFieldId = new Map((type.roles ?? []).map((r) => [r.fieldId, r] as const));
  const previewNodes: SchemeProjectNodeLike[] = body.folders.map((f) => ({
    id: f.tempId,
    name: f.name ?? '',
    treeNodeId: f.treeNodeId,
    parentId: f.parentTempId ?? f.parentNodeId ?? null,
    kindId: '',
  }));
  const nodesByTreeNodeId = groupNodesByTreeNodeId(previewNodes);
  // Используем `collectEffectiveStartCards` плюс (для идущего проекта) карточки,
  // которые запускаются от текущего статуса проекта при добавлении новых папок.
  const baseStartCards = collectEffectiveStartCards(
    scheme,
    projectValues,
    nodesByTreeNodeId,
    fieldIdByNumber,
  );
  const stageCards = project
    ? collectStageTriggeredFolderCards(
        scheme,
        project.stageId,
        projectValues,
        nodesByTreeNodeId,
        fieldIdByNumber,
      ).map((item) => item.card)
    : [];
  const startCards = [
    ...new Map([...baseStartCards, ...stageCards].map((c) => [c.id, c] as const)).values(),
  ];
  if (startCards.length === 0) return { items: [] };

  const taskTypeNames = new Map<string, string>();
  for (const card of startCards) {
    if (taskTypeNames.has(card.typeId)) continue;
    const t = deps.catalog ? await deps.catalog.typeById(card.typeId) : null;
    taskTypeNames.set(card.typeId, t?.name ?? card.name);
  }

  const now = new Date();
  const items: StartWorkPreviewItem[] = [];
  const userIdsToHydrate = new Set<string>();
  const folderByTemp = new Map(body.folders.map((f) => [f.tempId, f] as const));

  const resolveCardAssignee = async (
    card: ProjectSchemeCard,
  ): Promise<{ userId: string | null; roleName: string | null }> => {
    if (card.assignee.kind === 'ask') return { userId: null, roleName: null };
    if (card.assignee.kind === 'project_role') {
      if (card.assignee.role === 'manager') {
        return { userId: project?.managerId ?? user.id, roleName: null };
      }
      if (!project) return { userId: null, roleName: null };
      const uid = await resolveBuiltInProjectRoleUserId({
        project,
        role: card.assignee.role,
        participants: deps.participants,
        profiles: deps.profiles,
      });
      return { userId: uid, roleName: null };
    }
    const role = roleByFieldId.get(card.assignee.fieldId);
    if (!role) return { userId: null, roleName: null };
    const resolvedId = await deps.roleResolver.resolveForTypePreview(
      role,
      projectValues,
      secretMembers,
    );
    return { userId: resolvedId, roleName: role.name };
  };

  const pushItem = async (
    card: ProjectSchemeCard,
    folder: (typeof body.folders)[number] | null,
  ): Promise<void> => {
    const { userId, roleName } = await resolveCardAssignee(card);
    if (userId) userIdsToHydrate.add(userId);
    const ancestors: { name: string; kindId: string; values?: Record<string, unknown> }[] = [];
    let curr = folder?.parentTempId ? folderByTemp.get(folder.parentTempId) : undefined;
    let guard = 0;
    while (curr && guard < 16) {
      ancestors.push({ name: curr.name ?? '', kindId: curr.kindId, values: curr.customFields });
      curr = curr.parentTempId ? folderByTemp.get(curr.parentTempId) : undefined;
      guard += 1;
    }
    const title = evalSchemeTextFormula(card.title, {
      cardName: card.name,
      folder: folder
        ? { name: folder.name ?? '', kindId: folder.kindId, values: folder.customFields }
        : null,
      ancestors,
      project: { name: project?.name ?? '', values: projectValues },
      fieldIdByNumber,
      optionLabels,
    });
    const defaultDeadline =
      card.deadline.kind === 'workdays' ? addWorkdays(now, card.deadline.days).toISOString() : null;
    items.push({
      cardId: card.id,
      cardName: card.name,
      taskTypeId: card.typeId,
      taskTypeName: taskTypeNames.get(card.typeId) ?? card.name,
      title,
      folderTempId: folder?.tempId ?? null,
      folderNodeId: null,
      folderName: folder?.name ?? null,
      defaultAssignee: userId ? { id: userId, name: '' } : null,
      assigneeRequired: card.assignee.kind === 'ask' || userId === null,
      roleName,
      defaultDeadline,
      askDeadline: card.deadline.kind === 'ask',
    });
  };

  for (const card of startCards) {
    if (card.areaId === null) {
      if (!project) await pushItem(card, null);
      continue;
    }
    const area = areaById.get(card.areaId);
    if (!area || !evaluateSchemeCondition(area.condition, projectValues, fieldIdByNumber)) continue;
    for (const folder of body.folders) {
      if (folder.treeNodeId === area.treeNodeId) await pushItem(card, folder);
    }
  }

  if (userIdsToHydrate.size > 0) {
    const refs = await deps.profiles.findRefs([...userIdsToHydrate]);
    const nameById = new Map(refs.map((r) => [r.id, r.displayName] as const));
    for (const item of items) {
      if (item.defaultAssignee) {
        item.defaultAssignee = {
          id: item.defaultAssignee.id,
          name: nameById.get(item.defaultAssignee.id) ?? '',
        };
      }
    }
  }

  return { items };
}
