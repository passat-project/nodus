import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  NODE_LIMITS,
  PROJECT_EVENTS,
  projectFolderTreeOf,
  type FolderTreeNode,
  type NodeKind,
  type ProjectCompositionInput,
  type ProjectFolderTree,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import {
  NUMBER_ISSUE,
  numberingFailureException,
  type NumberIssue,
} from '../custom-fields/ports/number-issue.port.js';
import { FolderIndicatorRecalcService } from './indicators/folder-indicator-recalc.service.js';
import { NodeFormPolicy } from './node-form.policy.js';
import type { ProjectActor } from './ports/project-reader.port.js';
import { projectAudience } from './project-audience.js';
import { buildCompositionPlan, type PlannedCompositionFolder } from './project-composition-plan.js';
import { ProjectFormulaRecalcService } from './project-formula-recalc.service.js';
import { NodeKindsRepository } from './project-node-kinds.repository.js';
import { ProjectNodesRepository, type ProjectNodeRow } from './project-nodes.repository.js';
import { ProjectParticipantsRepository } from './project-participants.repository.js';
import { assertKindAlive } from './project-structure.guards.js';
import { childrenByParent, orderKeyFor } from './project-structure.tree.js';
import { nodeNumberTarget } from './project-structure.values.js';
import { ProjectTypesRepository } from './project-types.repository.js';
import { ProjectsRepository } from './projects.repository.js';
import { ProjectSchemeEngineService } from './scheme/project-scheme-engine.service.js';

/** Результат атомарного создания состава папок проекта. */
export interface CompositionApplyResult {
  /** Все реально созданные папки проекта. */
  createdNodes: ProjectNodeRow[];
  /** Карта `tempId -> nodeId` (для новых и дедуплицированных папок; нужна #38 для workOverrides). */
  tempIdToNodeId: Map<string, string>;
  /** Сколько папок пропущено как уже существующие. */
  skippedExistingCount: number;
}

/**
 * Транзакционный сервис создания состава папок по дереву проекта (#468 п.6–8).
 *
 * Вызывается:
 * - из `ProjectsService.create` (при создании проекта с формой «Состав проекта» или для корневых узлов `always`),
 * - из шага каталога `create_folders_from_tree` (кнопка/действие проекта, например «В проектирование» / «Дополнить состав»),
 * - из `ProjectStructureService.createMany` (автосоздание вложенных узлов `always` при ручном создании родителя).
 */
@Injectable()
export class ProjectCompositionService {
  constructor(
    private readonly eventBus: EventBus,
    private readonly projects: ProjectsRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly nodes: ProjectNodesRepository,
    private readonly kinds: NodeKindsRepository,
    private readonly types: ProjectTypesRepository,
    private readonly policy: NodeFormPolicy,
    private readonly formulaRecalc: ProjectFormulaRecalcService,
    @Inject(NUMBER_ISSUE) private readonly numberIssue: NumberIssue,
    @Optional() private readonly indicatorRecalc?: FolderIndicatorRecalcService,
    @Optional() private readonly schemeEngine?: ProjectSchemeEngineService,
  ) {}

  /**
   * Атомарно создаёт папки состава в уже открытой транзакции.
   * Ошибка в любой папке откатывает всю транзакцию и называет папку в `details.folderName`.
   */
  async applyCompositionInTx(
    tx: TransactionClient,
    actor: ProjectActor,
    projectId: string,
    input: ProjectCompositionInput,
    opts: { includeRootAlways?: boolean; emitSummaryEvent?: boolean; startWorks?: boolean } = {},
  ): Promise<CompositionApplyResult> {
    const locked = await this.nodes.lockStructure(tx, projectId);
    if (!locked) throw DomainException.notFound('Project not found');
    if (locked.status === 'archived') {
      throw new DomainException(
        ErrorCode.PROJECT_ARCHIVED,
        'Archived project structure cannot be modified',
        { projectId },
      );
    }
    const folderTree = projectFolderTreeOf(locked.folderTreeJson);
    if (!folderTree || folderTree.length === 0) {
      return { createdNodes: [], tempIdToNodeId: new Map(), skippedExistingCount: 0 };
    }
    const project = await this.projects.findById(projectId, tx);
    if (!project) throw DomainException.notFound('Project not found');

    const existingNodes = await this.nodes.listByProject(projectId, tx);
    const plan = buildCompositionPlan({
      folderTree,
      existingNodes,
      inputFolders: input.folders,
      includeRootAlways: opts.includeRootAlways ?? false,
    });

    const result = await this.executePlan(tx, actor, project, existingNodes, plan.items);

    // Запуск стартовых работ схемы для вновь созданных папок (#38 п.6, п.16 — например из кнопки «В проектирование» / «Дополнить состав»).
    if (opts.startWorks !== false && result.createdNodes.length > 0 && this.schemeEngine) {
      await this.schemeEngine.startForFoldersInTx(
        tx,
        projectId,
        result.createdNodes.map((n) => n.id),
        actor.id,
        result.tempIdToNodeId,
        input.workOverrides,
      );
    }

    if (result.createdNodes.length > 0 && opts.emitSummaryEvent !== false) {
      await this.eventBus.emit(
        tx,
        PROJECT_EVENTS.COMPOSITION_CREATED,
        {
          projectId,
          foldersCreated: result.createdNodes.length,
          audience: await projectAudience(this.participants, project, tx),
        },
        { actorId: actor.id, aggregateType: 'project', aggregateId: projectId },
      );
    }

    return { ...result, skippedExistingCount: plan.skippedExistingCount };
  }

  /**
   * Автосоздание дочерних папок с режимом `always` для конкретной родительской папки
   * (или корня проекта при `parentNodeId = null`, #468 «Правила»).
   */
  async createAlwaysChildrenInTx(
    tx: TransactionClient,
    actor: ProjectActor,
    projectId: string,
    folderTree: ProjectFolderTree | null,
    parentNodeId: string | null,
    parentTreeNodeId: string | null,
  ): Promise<ProjectNodeRow[]> {
    if (!folderTree || folderTree.length === 0) return [];
    const directAlways = folderTree.filter(
      (n) => n.parentId === parentTreeNodeId && n.mode === 'always',
    );
    if (directAlways.length === 0) return [];

    const inputFolders = this.collectAlwaysItems(folderTree, directAlways, parentNodeId, null);
    const res = await this.applyCompositionInTx(
      tx,
      actor,
      projectId,
      { folders: inputFolders },
      { includeRootAlways: false, emitSummaryEvent: false, startWorks: false },
    );
    return res.createdNodes;
  }

  /** Рекурсивно собирает `always`-ветки в плоский список с защитой от циклов и глубины. */
  private collectAlwaysItems(
    folderTree: ProjectFolderTree,
    nodes: readonly FolderTreeNode[],
    parentNodeId: string | null,
    parentTempId: string | null,
    counter = { seq: 0 },
    visited: ReadonlySet<string> = new Set(),
    depth = 1,
  ): ProjectCompositionInput['folders'] {
    if (depth > NODE_LIMITS.depth) return [];
    const out: ProjectCompositionInput['folders'] = [];
    for (const node of nodes) {
      if (visited.has(node.id)) continue;
      counter.seq += 1;
      const tempId = `always_${counter.seq}`;
      out.push({
        tempId,
        ...(parentNodeId ? { parentNodeId } : {}),
        ...(parentTempId ? { parentTempId } : {}),
        treeNodeId: node.id,
        kindId: node.kindId,
        name: node.name,
      });
      const children = folderTree.filter((c) => c.parentId === node.id && c.mode === 'always');
      if (children.length > 0 && depth < NODE_LIMITS.depth) {
        const nextVisited = new Set(visited);
        nextVisited.add(node.id);
        out.push(
          ...this.collectAlwaysItems(
            folderTree,
            children,
            null,
            tempId,
            counter,
            nextVisited,
            depth + 1,
          ),
        );
      }
    }
    return out;
  }

  /** Исполняет упорядоченный план создания папок в транзакции. */
  private async executePlan(
    tx: TransactionClient,
    actor: ProjectActor,
    project: {
      id: string;
      typeId: string;
      portfolioId: string | null;
      customFields: unknown;
      managerId: string;
      assistantIds: Prisma.JsonValue;
    },
    initialNodes: readonly ProjectNodeRow[],
    items: readonly PlannedCompositionFolder[],
  ): Promise<{ createdNodes: ProjectNodeRow[]; tempIdToNodeId: Map<string, string> }> {
    const tempIdToNodeId = new Map<string, string>();
    const createdNodes: ProjectNodeRow[] = [];
    const liveTree: ProjectNodeRow[] = [...initialNodes];
    const kindCache = new Map<string, NodeKind>();
    const nodeAudience = [
      ...new Set([...(await projectAudience(this.participants, project, tx)), actor.id]),
    ];

    for (const item of items) {
      if (item.existingNodeId) {
        tempIdToNodeId.set(item.tempId, item.existingNodeId);
        continue;
      }
      const parentId = item.parentTempId
        ? (tempIdToNodeId.get(item.parentTempId) ?? null)
        : item.parentNodeId;
      try {
        let kind = kindCache.get(item.kindId);
        if (!kind) {
          // У проекта своя копия дерева (ADR-0065 п.9): проверяем только активность вида.
          kind = await assertKindAlive(this.kinds, this.types, tx, project.typeId, item.kindId, {
            skipTypeKindCheck: true,
          });
          kindCache.set(item.kindId, kind);
        }
        const values = await this.policy.prepareCreate(
          kind,
          { customFields: item.customFields },
          actor.id,
          actor,
          tx,
        );
        const numberPlan = await this.numberIssue.planOnCreate(
          tx,
          nodeNumberTarget(project, liveTree, parentId, kind.id, values),
          {
            source: 'create',
            values,
            confirmEmpty: true,
            actorId: actor.id,
          },
        );
        if (!numberPlan.ok) throw numberingFailureException(numberPlan.failure);

        const siblings = childrenByParent(liveTree).get(parentId) ?? [];
        const node = await this.nodes.create(tx, {
          projectId: project.id,
          parentId,
          kindId: kind.id,
          treeNodeId: item.treeNode.id,
          name: item.name,
          order: orderKeyFor(
            siblings.map((s) => s.order),
            null,
            'end',
          ),
          customFields: values as Prisma.InputJsonValue,
        });
        const numbers = await numberPlan.issue(tx, node.id);
        if (Object.keys(numbers).length > 0) {
          const withNumbers = { ...values, ...numbers };
          await this.nodes.update(tx, node.id, {
            customFields: withNumbers as Prisma.InputJsonValue,
          });
          node.customFields = withNumbers as never;
        }
        await this.formulaRecalc.materializeBindings?.(
          tx,
          actor.id,
          'node',
          project.id,
          node.id,
          node.kindId,
        );
        if ((kind.indicators?.length ?? 0) > 0 && this.indicatorRecalc) {
          const res = await this.indicatorRecalc.recalcNode(tx, project.id, node.id, actor.id, {
            emitEvent: false,
          });
          node.indicatorValues = res.values as unknown as Prisma.JsonValue;
        }
        liveTree.push(node);
        createdNodes.push(node);
        tempIdToNodeId.set(item.tempId, node.id);

        await this.eventBus.emit(
          tx,
          PROJECT_EVENTS.NODE_CREATED,
          {
            projectId: project.id,
            nodeId: node.id,
            parentId: node.parentId,
            kindId: node.kindId,
            name: node.name,
            audience: nodeAudience,
          },
          { actorId: actor.id, aggregateType: 'project_node', aggregateId: node.id },
        );
      } catch (err) {
        if (err instanceof DomainException) {
          throw new DomainException(
            err.code,
            err.message,
            {
              ...(err.details ?? {}),
              folderName: item.name,
            },
            err.httpStatus,
          );
        }
        throw err;
      }
    }
    return { createdNodes, tempIdToNodeId };
  }
}
