import {
  checkProjectScheme,
  ErrorCode,
  Permission,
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
import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { NodeKindsRepository } from '../project-node-kinds.repository.js';
import { extractOptionLabelsFromDefinitions } from './project-scheme-engine.helpers.js';
import {
  assertNoRestrictedAutoMilestonesAdded,
  schemeCardContextSnapshot,
} from './scheme-instance.helpers.js';

export { mergeFiredEdgeIds, validateInstanceFolderTreeOrThrow } from './scheme-instance.helpers.js';

/** Проверяет доступность карточек и авто-вех схемы копируемого типа проекта без `workflow.manage`. */
export async function assertCopySourceSchemeAllowed(params: {
  actor: { id: string; permissions: readonly string[] };
  sourceScheme: ProjectSchemeDocument;
  workflowDoc?: WorkflowDocument | WorkflowDetail['document'] | null;
  catalog?: ProcessCatalogReader;
}): Promise<void> {
  if (params.actor.permissions.includes(Permission.WORKFLOW_MANAGE)) return;
  for (const card of params.sourceScheme.cards) {
    if (!params.catalog?.canUseTaskTypeInScheme) {
      throw DomainException.forbidden('Task type access checker unavailable for project scheme');
    }
    const ok = await params.catalog.canUseTaskTypeInScheme(
      card.typeId,
      params.actor,
      card.createdBy === 'scheme',
    );
    if (!ok) throw DomainException.forbidden('Task type is not accessible for project scheme');
  }
  if (params.sourceScheme.milestones.some((m) => m.autoApply)) {
    if (!params.workflowDoc) {
      throw DomainException.forbidden('Workflow checker unavailable for project scheme copy');
    }
    assertNoRestrictedAutoMilestonesAdded({
      user: params.actor,
      previousScheme: { areas: [], cards: [], edges: [], milestones: [] },
      nextScheme: params.sourceScheme,
      transitions: params.workflowDoc.transitions,
      stages: params.workflowDoc.stages,
    });
  }
}

/** Зависимости для сборки `ProjectSchemeValidationFacts` (#38 п.18). */
export interface SchemeValidationDeps {
  customFields: CustomFieldRegistry;
  nodeKinds: NodeKindsRepository;
  catalog?: ProcessCatalogReader;
  dictionaries?: DictionaryReader;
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
    /** Актёр сохранения (для проверки доступа к типам задач без `workflow.manage`, #38 security). */
    actor?: { id: string; permissions: readonly string[] };
    /** Предыдущая версия схемы (уже существующие карточки с тем же `typeId` и `createdBy` не перепроверяются). */
    previousScheme?: ProjectSchemeDocument;
  },
  tx?: TransactionClient,
): Promise<ProjectSchemeProblem[]> {
  // Проверка матрицы доступа типов задач (`canView`/`canCreate`/`restricted`) ДО валидации стадий (без оракула).
  if (params.actor && !params.actor.permissions.includes(Permission.WORKFLOW_MANAGE)) {
    const prevScheme = params.previousScheme;
    const prevById = new Map((prevScheme?.cards ?? []).map((c) => [c.id, c] as const));
    for (const card of params.scheme.cards) {
      const prev = prevById.get(card.id);
      const onlyDisabledOrMoved =
        Boolean(prev) &&
        !(prev!.enabled === false && card.enabled !== false) &&
        schemeCardContextSnapshot(prevScheme, prev!) ===
          schemeCardContextSnapshot(params.scheme, card);
      if (onlyDisabledOrMoved) continue;
      if (!deps.catalog?.canUseTaskTypeInScheme) {
        throw DomainException.forbidden('Task type access checker unavailable for project scheme');
      }
      const allowed = await deps.catalog.canUseTaskTypeInScheme(
        card.typeId,
        params.actor,
        card.createdBy === 'scheme',
      );
      if (!allowed) {
        throw DomainException.forbidden('Task type is not accessible for project scheme');
      }
    }
  }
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

  // Собираем живые значения справочников для проверки `missing_option` (#38 п.18).
  const referencedOptionIds = [
    ...new Set((params.folderTree ?? []).flatMap((node) => node.allowedOptionIds ?? [])),
  ];
  let activeOptionIds: Set<string> | undefined;
  if (referencedOptionIds.length > 0 && deps.dictionaries) {
    const [dictItems, defLabels] = await Promise.all([
      deps.dictionaries.itemRefs(referencedOptionIds, tx),
      Promise.resolve(extractOptionLabelsFromDefinitions(definitions)),
    ]);
    activeOptionIds = new Set<string>([
      ...defLabels.keys(),
      ...dictItems.filter((item) => item.isActive).map((item) => item.id),
    ]);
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
    ...(activeOptionIds ? { activeOptionIds } : {}),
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

/**
 * Проверяет неизменяемость пройденных/сработавших элементов схемы идущего проекта (#38 п.15):
 * - сработавшие карточки (`firedCardIds`) нельзя удалять и нельзя менять `typeId`/`areaId`/`createdBy`,
 *   а у их области — удалять область или менять её `treeNodeId`;
 * - сработавшие связи (`firedEdgeIds`, включая `by_button`) нельзя удалять и нельзя менять
 *   `source`/`target`/`mode` (разрешается только выключение `enabled: false` и геометрия);
 * - полностью пройденные карточки (`completedCardIds`) нельзя изменять по сути.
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
  const prevEdges = new Map(params.previous.edges.map((e) => [e.id, e] as const));
  const nextAreas = new Map(params.next.areas.map((a) => [a.id, a] as const));
  const prevAreas = new Map(params.previous.areas.map((a) => [a.id, a] as const));

  for (const cardId of params.firedCardIds) {
    const prev = prevCards.get(cardId);
    const next = nextCards.get(cardId);
    if (!next) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Fired scheme card cannot be deleted; disable it instead',
        { cardId },
        409,
      );
    }
    if (
      prev &&
      (prev.typeId !== next.typeId ||
        prev.areaId !== next.areaId ||
        prev.createdBy !== next.createdBy)
    ) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Fired scheme card type, area or creator mode cannot be changed',
        { cardId },
        409,
      );
    }
    if (prev?.areaId) {
      const prevArea = prevAreas.get(prev.areaId);
      const nextArea = nextAreas.get(prev.areaId);
      if (prevArea && (!nextArea || nextArea.treeNodeId !== prevArea.treeNodeId)) {
        throw new DomainException(
          ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
          'Area of a fired scheme card cannot be removed or rebound to another folder tree node',
          { cardId, areaId: prev.areaId },
          409,
        );
      }
    }
  }
  for (const edgeId of params.firedEdgeIds) {
    const prev = prevEdges.get(edgeId);
    const next = nextEdges.get(edgeId);
    if (!next) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Fired scheme edge cannot be deleted; disable it instead',
        { edgeId },
        409,
      );
    }
    if (
      prev &&
      (prev.mode !== next.mode ||
        JSON.stringify(prev.source) !== JSON.stringify(next.source) ||
        JSON.stringify(prev.target) !== JSON.stringify(next.target))
    ) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Fired scheme edge source, target or mode cannot be changed; disable it instead',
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
