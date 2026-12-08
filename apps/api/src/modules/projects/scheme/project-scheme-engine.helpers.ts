import {
  customFieldIdOfKey,
  ui,
  type ProjectCompositionWorkOverride,
  type ProjectSchemeCard,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectRow } from '../projects.repository.js';
import type { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import { evalSchemeTextFormula } from './scheme-formula.helpers.js';

/** Приводит произвольный JSONB к плоскому объекту. */
export function asSchemeRecord(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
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

/** Собирает формульный контекст и значения кастомных полей создаваемой задачи схемы. */
export function prepareSchemeWorkPayload(params: {
  project: ProjectRow;
  card: ProjectSchemeCard;
  folder: ProjectNodeRow | null;
  allNodes: readonly ProjectNodeRow[];
  fieldIdByNumber: ReadonlyMap<number, string>;
  extraCustomFields?: Record<string, unknown>;
}): { title: string; description: string; customFields: Record<string, unknown> } {
  const { project, card, folder, allNodes, fieldIdByNumber, extraCustomFields } = params;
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
  };
  const title = evalSchemeTextFormula(card.title, formulaCtx);
  const description = card.description ? evalSchemeTextFormula(card.description, formulaCtx) : '';

  const customFields: Record<string, unknown> = { ...(extraCustomFields ?? {}) };
  for (const write of card.fields) {
    const fieldId = customFieldIdOfKey(write.field);
    if (!fieldId) continue;
    if (write.value.kind === 'value') {
      customFields[fieldId] = write.value.value;
    } else if (write.value.kind === 'formula') {
      customFields[fieldId] = evalSchemeTextFormula(write.value.formula, formulaCtx);
    }
  }

  return { title, description, customFields };
}

/** Разрешает исполнителя задачи схемы: override → роль → фолбэк на РП с пометкой (#38 п.13). */
export async function resolveSchemeWorkAssignee(params: {
  tx: TransactionClient;
  project: ProjectRow;
  card: ProjectSchemeCard;
  overrideAssigneeId: string | null | undefined;
  participants: ProjectParticipantsRepository;
  roleResolver: ProjectRoleResolverService;
}): Promise<{ assigneeId: string; fallbackNote: string | null }> {
  const { tx, project, card, overrideAssigneeId, participants, roleResolver } = params;
  if (overrideAssigneeId) {
    return { assigneeId: overrideAssigneeId, fallbackNote: null };
  }
  if (card.assignee.kind === 'project_role') {
    if (card.assignee.role === 'manager') {
      return { assigneeId: project.managerId, fallbackNote: null };
    }
    const rows = await participants.rowsOfProject(project.id, tx);
    const role = card.assignee.role;
    const match = rows.find((r) =>
      role === 'assistant'
        ? r.source === 'assistant'
        : role === 'observer'
          ? r.source === 'observer'
          : r.source === 'member' || r.source === 'task',
    );
    if (match) return { assigneeId: match.userId, fallbackNote: null };
    return {
      assigneeId: project.managerId,
      fallbackNote: ui.projectScheme.roles.fallbackAssigneeNote.replace('{role}', role),
    };
  }
  if (card.assignee.kind === 'project_type_role') {
    const resolved = await roleResolver.resolveForProject(project.id, card.assignee.fieldId, tx);
    if (resolved.userId) return { assigneeId: resolved.userId, fallbackNote: null };
    return {
      assigneeId: project.managerId,
      fallbackNote: ui.projectScheme.roles.fallbackAssigneeNote.replace(
        '{role}',
        resolved.roleName ?? card.name,
      ),
    };
  }
  return {
    assigneeId: project.managerId,
    fallbackNote: ui.projectScheme.roles.fallbackAssigneeNote.replace('{role}', card.name),
  };
}
