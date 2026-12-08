import {
  checkFolderTree,
  checkProjectScheme,
  ErrorCode,
  type FolderTreeNode,
  type ProjectSchemeDocument,
  type ProjectSchemeProblem,
  type ProjectSchemeValidationFacts,
  type ProjectTypeRole,
  type SchemeTaskTypeFacts,
  type WorkflowDetail,
  type WorkflowDocument,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { NodeKindsRepository } from '../project-node-kinds.repository.js';

/** Зависимости для сборки `ProjectSchemeValidationFacts` (#38 п.18). */
export interface SchemeValidationDeps {
  customFields: CustomFieldRegistry;
  nodeKinds: NodeKindsRepository;
  catalog?: ProcessCatalogReader;
}

/**
 * Собирает факты среды и прогоняет общую проверку `checkProjectScheme` (#38 п.18).
 * При наличии хотя бы одной проблемы уровня `error` выбрасывает 422 `PROJECT_SCHEME_INVALID`.
 */
export async function validateProjectSchemeOrThrow(
  deps: SchemeValidationDeps,
  params: {
    projectTypeId: string;
    folderTree: readonly FolderTreeNode[] | null;
    roles: readonly ProjectTypeRole[];
    workflowDoc: WorkflowDocument | WorkflowDetail['document'];
    scheme: ProjectSchemeDocument;
  },
  tx?: TransactionClient,
): Promise<ProjectSchemeProblem[]> {
  const [definitions, kinds] = await Promise.all([
    deps.customFields.definitions({}, tx),
    deps.nodeKinds.list(),
  ]);
  const folderActionIdsByKind = new Map<string, ReadonlySet<string>>();
  for (const kind of kinds) {
    const actions = kind.actions ?? [];
    folderActionIdsByKind.set(kind.id, new Set(actions.map((a) => a.id)));
  }

  const taskTypes = new Map<string, SchemeTaskTypeFacts>();
  if (deps.catalog) {
    const neededTypeIds = [...new Set(params.scheme.cards.map((c) => c.typeId))];
    for (const typeId of neededTypeIds) {
      const type = await deps.catalog.typeById(typeId);
      if (!type || type.archivedAt !== null || type.category !== 'task') continue;
      const scope = type.config.creation;
      const allowedInProjectType = !scope.excludedProjectTypeIds.includes(params.projectTypeId);
      const stages = await deps.catalog.liveStages(type.workflowId);
      const stageIds = new Set<string>(stages.map((s) => s.id));
      // Переходы и действия типа задачи берём из документа его маршрута, если доступен.
      const transitionIds = new Set<string>();
      const actionIds = new Set<string>();
      const wfDetail = deps.catalog.workflowButtonsOf
        ? await deps.catalog.workflowButtonsOf(type.workflowId, tx)
        : null;
      if (wfDetail) {
        for (const id of wfDetail.transitionIds) transitionIds.add(id);
        for (const id of wfDetail.actionIds) actionIds.add(id);
      }
      taskTypes.set(typeId, {
        id: typeId,
        allowedInProjectType,
        folderKindId: scope.folderKindId,
        stageIds,
        transitionIds,
        actionIds,
      });
    }
  }

  const facts: ProjectSchemeValidationFacts = {
    folderTree: params.folderTree,
    roles: params.roles,
    projectStages: params.workflowDoc.stages.map((s) => ({
      id: s.id,
      isInitial: s.isInitial,
    })),
    projectTransitions: params.workflowDoc.transitions.map((t) => ({
      id: t.id,
      fromStageId: t.fromStageId,
      toStageId: t.toStageId,
    })),
    projectActionIds: new Set((params.workflowDoc.actions ?? []).map((a) => a.id)),
    folderActionIdsByKind,
    taskTypes,
    activeFieldIds: new Set(definitions.map((d) => d.id)),
    activeFieldNumbers: new Set(definitions.map((d) => d.number)),
  };

  const problems = checkProjectScheme(params.scheme, facts);
  const errors = problems.filter((p) => p.severity === 'error');
  if (errors.length > 0) {
    throw new DomainException(
      ErrorCode.PROJECT_SCHEME_INVALID,
      'Project scheme has validation errors',
      { problems },
    );
  }
  return problems;
}

/** Проверяет дерево папок идущего проекта на валидность видов и полей-списков (#468, #38 п.15). */
export async function validateInstanceFolderTreeOrThrow(
  deps: Pick<SchemeValidationDeps, 'customFields' | 'nodeKinds'>,
  projectId: string,
  folderTree: readonly FolderTreeNode[],
  tx?: TransactionClient,
): Promise<void> {
  const [kinds, defs] = await Promise.all([
    deps.nodeKinds.list(),
    deps.customFields.definitions({}, tx),
  ]);
  const listFieldIds = new Set(
    defs.filter((d) => d.type === 'enum' || d.type === 'multienum').map((d) => d.id),
  );
  const treeProblems = checkFolderTree(folderTree, {
    knownKindIds: new Set(kinds.map((k) => k.id)),
    activeKindIds: new Set(kinds.filter((k) => !k.archivedAt).map((k) => k.id)),
    listFieldIds,
  });
  if (treeProblems.length > 0) {
    throw new DomainException(
      ErrorCode.PROJECT_FOLDER_TREE_INVALID,
      'Project folder tree is invalid',
      { projectId, problems: treeProblems },
    );
  }
}

/**
 * Проверяет неизменяемость пройденных/сработавших элементов схемы идущего проекта (#38 п.15):
 * - сработавшие карточки (`firedCardIds`) и связи (`firedEdgeIds`) нельзя удалить (только выключить `enabled: false`);
 * - полностью пройденные карточки (`completedCardIds`) нельзя изменять по сути (кроме `position`/`portsCollapsed`/`enabled`).
 */
export function assertInstanceSchemePassedUnchanged(params: {
  previous: ProjectSchemeDocument;
  next: ProjectSchemeDocument;
  firedCardIds: readonly string[];
  completedCardIds: readonly string[];
  firedEdgeIds: readonly string[];
}): void {
  const nextCards = new Map(params.next.cards.map((c) => [c.id, c] as const));
  const prevCards = new Map(params.previous.cards.map((c) => [c.id, c] as const));
  const nextEdges = new Map(params.next.edges.map((e) => [e.id, e] as const));

  for (const cardId of params.firedCardIds) {
    if (!nextCards.has(cardId)) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Fired scheme card cannot be deleted; disable it instead',
        { cardId },
        409,
      );
    }
  }
  for (const edgeId of params.firedEdgeIds) {
    if (!nextEdges.has(edgeId)) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Fired scheme edge cannot be deleted; disable it instead',
        { edgeId },
        409,
      );
    }
  }
  for (const cardId of params.completedCardIds) {
    const prev = prevCards.get(cardId);
    const next = nextCards.get(cardId);
    if (!prev || !next) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Completed scheme card cannot be removed',
        { cardId },
        409,
      );
    }
    // Для пройденной карточки допускаются только визуальные правки (позиция/свёрнутость/выключение).
    const core = (c: typeof prev) =>
      JSON.stringify({
        areaId: c.areaId,
        typeId: c.typeId,
        name: c.name,
        title: c.title,
        description: c.description,
        fields: c.fields,
        deadline: c.deadline,
        assignee: c.assignee,
        createdBy: c.createdBy,
        quantity: c.quantity,
        place: c.place,
        relation: c.relation,
        joinMode: c.joinMode,
        condition: c.condition,
      });
    if (core(prev) !== core(next)) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Completed scheme card settings cannot be modified',
        { cardId },
        409,
      );
    }
  }
}
