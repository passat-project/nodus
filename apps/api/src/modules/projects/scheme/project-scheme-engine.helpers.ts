import {
  customFieldIdOfKey,
  ui,
  type CustomFieldDefinition,
  type ProjectCompositionWorkOverride,
  type ProjectRole,
  type ProjectSchemeCard,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectRow } from '../projects.repository.js';
import type { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import {
  evalSchemeDescriptionFormula,
  evalSchemeFieldFormula,
  evalSchemeTextFormula,
} from './scheme-formula.helpers.js';

export {
  collectEffectiveStartCards,
  collectStageTriggeredFolderCards,
} from './project-scheme-graph-auto.helpers.js';

/** Приводит произвольный JSONB к плоскому объекту. */
export function asSchemeRecord(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/** Извлекает карту подписей значений справочников (`optionId -> label`) из определений атрибутов. */
export function extractOptionLabelsFromDefinitions(
  definitions: readonly CustomFieldDefinition[],
): Map<string, string> {
  const labels = new Map<string, string>();
  for (const def of definitions) {
    const settings = def.settings as { options?: { id?: string; label?: string }[] } | undefined;
    if (!Array.isArray(settings?.options)) continue;
    for (const opt of settings.options) {
      if (typeof opt?.id === 'string' && typeof opt?.label === 'string') {
        labels.set(opt.id, opt.label);
      }
    }
  }
  return labels;
}

/** Ищет переопределение исполнителя/срока из стартовой формы по `(cardId, folderNodeId)`. */
export function findSchemeWorkOverride(
  overrides: readonly ProjectCompositionWorkOverride[] | undefined,
  cardId: string,
  folderNodeId: string | null,
  tempToReal: ReadonlyMap<string, string> | undefined,
): ProjectCompositionWorkOverride | undefined {
  if (!overrides?.length) return undefined;
  return overrides.find((item) => {
    if (item.cardId !== cardId) return false;
    if (folderNodeId === null) {
      return !item.folderNodeId && !item.folderTempId;
    }
    if (item.folderNodeId === folderNodeId) return true;
    if (item.folderTempId && tempToReal?.get(item.folderTempId) === folderNodeId) return true;
    return false;
  });
}

/** Собирает формульный контекст и значения кастомных полей создаваемой задачи схемы (#38 п.2). */
export function prepareSchemeWorkPayload(params: {
  project: ProjectRow;
  card: ProjectSchemeCard;
  folder: ProjectNodeRow | null;
  allNodes: readonly ProjectNodeRow[];
  fieldIdByNumber: ReadonlyMap<number, string>;
  optionLabels?: ReadonlyMap<string, string>;
  extraCustomFields?: Record<string, unknown>;
  /** Признак выходного дня по производственному календарю компании (#2061). */
  isDayOff?: (isoDate: string) => boolean;
}): { title: string; description: string; customFields: Record<string, unknown> } {
  const {
    project,
    card,
    folder,
    allNodes,
    fieldIdByNumber,
    optionLabels,
    extraCustomFields,
    isDayOff,
  } = params;
  const byNodeId = new Map(allNodes.map((n) => [n.id, n] as const));
  const ancestors: { name: string; kindId: string; values?: Record<string, unknown> }[] = [];
  let curr = folder?.parentId ? byNodeId.get(folder.parentId) : undefined;
  let guard = 0;
  while (curr && guard < 16) {
    ancestors.push({
      name: curr.name,
      kindId: curr.kindId,
      values: asSchemeRecord(curr.customFields),
    });
    curr = curr.parentId ? byNodeId.get(curr.parentId) : undefined;
    guard += 1;
  }

  const formulaCtx = {
    cardName: card.name,
    folder: folder
      ? { name: folder.name, kindId: folder.kindId, values: asSchemeRecord(folder.customFields) }
      : null,
    ancestors,
    project: { name: project.name, values: asSchemeRecord(project.customFields) },
    fieldIdByNumber,
    optionLabels,
    ...(isDayOff ? { isDayOff } : {}),
  };
  const title = evalSchemeTextFormula(card.title, formulaCtx);
  const description = card.description
    ? evalSchemeDescriptionFormula(card.description, formulaCtx)
    : '';

  const customFields: Record<string, unknown> = { ...(extraCustomFields ?? {}) };
  for (const write of card.fields) {
    const fieldId = customFieldIdOfKey(write.field);
    if (!fieldId) continue;
    if (write.value.kind === 'value') {
      customFields[fieldId] = write.value.value;
    } else if (write.value.kind === 'formula') {
      customFields[fieldId] = evalSchemeFieldFormula(write.value.formula, formulaCtx);
    }
  }

  return { title, description, customFields };
}

/**
 * Общий хелпер резолва встроенной роли проекта (`manager | assistant | participant | observer`):
 * - фильтрует неактивных/уволенных пользователей через `profiles.filterActiveUserIds` (включая `manager`);
 * - в секретном проекте исключает `observer` (не может быть исполнителем задачи по ADR-0030).
 */
export async function resolveBuiltInProjectRoleUserId(params: {
  project: Pick<ProjectRow, 'id' | 'managerId' | 'visibility'>;
  role: ProjectRole;
  participants: ProjectParticipantsRepository;
  profiles?: UserProfileReader;
  tx?: TransactionClient;
}): Promise<string | null> {
  const { project, role, participants, profiles, tx } = params;
  if (role === 'manager') {
    if (!profiles) return project.managerId;
    const active = await profiles.filterActiveUserIds([project.managerId], tx);
    return active.includes(project.managerId) ? project.managerId : null;
  }
  if (role === 'observer' && project.visibility === 'secret') return null;

  const rows = await participants.rowsOfProject(project.id, tx);
  const candidateIds = rows
    .filter((r) =>
      role === 'assistant'
        ? r.source === 'assistant'
        : role === 'observer'
          ? r.source === 'observer'
          : r.source === 'member' || r.source === 'task',
    )
    .map((r) => r.userId);
  if (candidateIds.length === 0) return null;
  if (!profiles) return candidateIds[0] ?? null;
  const active = new Set(await profiles.filterActiveUserIds(candidateIds, tx));
  return candidateIds.find((id) => active.has(id)) ?? null;
}

/** Выбирает активного резервного исполнителя: активный РП → активный помощник → `project.managerId`. */
async function resolveFallbackAssigneeId(params: {
  tx: TransactionClient;
  project: ProjectRow;
  participants: ProjectParticipantsRepository;
  profiles?: UserProfileReader;
}): Promise<string> {
  const activeManager = await resolveBuiltInProjectRoleUserId({
    project: params.project,
    role: 'manager',
    participants: params.participants,
    profiles: params.profiles,
    tx: params.tx,
  });
  if (activeManager) return activeManager;
  const activeAssistant = await resolveBuiltInProjectRoleUserId({
    project: params.project,
    role: 'assistant',
    participants: params.participants,
    profiles: params.profiles,
    tx: params.tx,
  });
  return activeAssistant ?? params.project.managerId;
}

/** Разрешает исполнителя задачи схемы: override → роль → фолбэк на активного РП/помощника с пометкой (#38 п.13). */
export async function resolveSchemeWorkAssignee(params: {
  tx: TransactionClient;
  project: ProjectRow;
  card: ProjectSchemeCard;
  overrideAssigneeId: string | null | undefined;
  participants: ProjectParticipantsRepository;
  roleResolver: ProjectRoleResolverService;
  profiles?: UserProfileReader;
}): Promise<{ assigneeId: string; fallbackNote: string | null }> {
  const { tx, project, card, overrideAssigneeId, participants, roleResolver, profiles } = params;
  if (overrideAssigneeId) {
    return { assigneeId: overrideAssigneeId, fallbackNote: null };
  }
  if (card.assignee.kind === 'project_role') {
    const uid = await resolveBuiltInProjectRoleUserId({
      project,
      role: card.assignee.role,
      participants,
      profiles,
      tx,
    });
    if (uid) return { assigneeId: uid, fallbackNote: null };
    return {
      assigneeId: await resolveFallbackAssigneeId({ tx, project, participants, profiles }),
      fallbackNote: ui.projectScheme.roles.fallbackAssigneeNote.replace(
        '{role}',
        card.assignee.role,
      ),
    };
  }
  if (card.assignee.kind === 'project_type_role') {
    const resolved = await roleResolver.resolveForProject(project.id, card.assignee.fieldId, tx);
    if (resolved.userId) return { assigneeId: resolved.userId, fallbackNote: null };
    return {
      assigneeId:
        resolved.effectiveUserId ??
        (await resolveFallbackAssigneeId({ tx, project, participants, profiles })),
      fallbackNote: ui.projectScheme.roles.fallbackAssigneeNote.replace(
        '{role}',
        resolved.roleName ?? card.name,
      ),
    };
  }
  return {
    assigneeId: await resolveFallbackAssigneeId({ tx, project, participants, profiles }),
    fallbackNote: ui.projectScheme.roles.fallbackAssigneeNote.replace('{role}', card.name),
  };
}
