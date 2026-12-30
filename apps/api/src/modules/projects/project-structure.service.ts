/* eslint-disable nodus-internal/max-lines-warn -- дерево проекта (#630): создание пачки и смена вида с номерами — одна транзакция */
import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  PROJECT_EVENTS,
  nodeFormKey,
  projectFolderTreeOf,
  type AuthUser,
  type CreateProjectNodeBody,
  type CustomFieldValues,
  type ProjectNode,
  type ProjectStructureResponse,
  type UpdateProjectNodeBody,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { EventBus } from '../../core/events/event-bus.js';
import { CHAT_NODE_READER, type ChatNodeReader } from '../chat/ports/chat-node-reader.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
  type RegistryFieldChange,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import { REGISTRY_READER, type RegistryReader } from '../registries/ports/registry-reader.port.js';
import {
  TASK_PROJECT_READER,
  type TaskProjectReader,
} from '../tasks/ports/task-project-reader.port.js';
import { NodeFormPolicy } from './node-form.policy.js';
import { loadForStructureManage, nodeAudienceOf } from './project-structure.access.js';
import {
  assertTreeUpdateFields,
  prepareTreeCreateFields,
} from './project-composition-plan.helpers.js';
import {
  assertKindAlive,
  assertNodeRemovable,
  assertParent,
  assertTreePlacement,
  kindOf,
  planSubtreeTreeNodeUpdates,
} from './project-structure.guards.js';
import { ProjectCompositionService } from './project-composition.service.js';
import { ProjectSchemeEngineService } from './scheme/project-scheme-engine.service.js';
import { nodeToDto } from './project-structure.mapper.js';
import { assertNodeCellsWritable } from './project-structure-formulas.js';
import {
  applyScalarNodePatch,
  assertCreateBatchLimits,
  buildNodeUpdatedPayload,
  mergeValuesForNumberPlan,
  nodeNumberTarget,
  valuesOf,
} from './project-structure.values.js';
import { ProjectFormulaEvents } from './project-formula-events.js';
import {
  NUMBER_ISSUE,
  numberingFailureException,
  type NumberIssue,
} from '../custom-fields/ports/number-issue.port.js';
import { ProjectFormulaRecalcService } from './project-formula-recalc.service.js';
import { FolderIndicatorHydratorService } from './indicators/folder-indicator-hydrator.service.js';
import { FolderIndicatorRecalcService } from './indicators/folder-indicator-recalc.service.js';
import { NodeKindsRepository } from './project-node-kinds.repository.js';
import { ProjectNodesRepository, type ProjectNodeRow } from './project-nodes.repository.js';
import { ProjectTypesRepository } from './project-types.repository.js';
import { ProjectsService } from './projects.service.js';
import { childrenByParent, nodeInvalid, orderKeyFor } from './project-structure.tree.js';

/**
 * Дерево проекта (#467, #556; ADR-0030 «Дополнение»): папки со свободной
 * вложенностью, задачи — листья (порт TASK_PROJECT_READER). Права — как у
 * правки полей (руководство или project.manage), архив — 400. Мутации — под
 * advisory-локом структуры, события project.node_* — outbox в той же tx (I9);
 * срез папок без курсора (≤1000) — исключение ADR-0030.
 *
 * Значения атрибутов папки: форма и проверка — NodeFormPolicy (одна точка),
 * ссылки — одна пачка `refsMany` на срез (О2); папка для правки читается
 * ВНУТРИ транзакции после лока (F2). Перенос — ProjectStructureMoveService,
 * DTO — mapper, чистые расчёты — project-structure.tree.ts.
 */
@Injectable()
export class ProjectStructureService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly projects: ProjectsService,
    private readonly nodes: ProjectNodesRepository,
    private readonly kinds: NodeKindsRepository,
    private readonly types: ProjectTypesRepository,
    private readonly policy: NodeFormPolicy,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly registry: CustomFieldRegistry,
    @Inject(TASK_PROJECT_READER) private readonly taskReader: TaskProjectReader,
    // Формулы ячеек папок (#632): состояние для DTO и снятие при записи (Р5).
    @Inject(FORMULA_CELLS) private readonly formulas: FormulaCells,
    private readonly formulaRecalc: ProjectFormulaRecalcService,
    private readonly formulaEvents: ProjectFormulaEvents,
    @Inject(NUMBER_ISSUE) private readonly numberIssue: NumberIssue,
    @Optional() private readonly indicatorHydrator?: FolderIndicatorHydratorService,
    @Optional() private readonly indicatorRecalc?: FolderIndicatorRecalcService,
    @Optional() private readonly composition?: ProjectCompositionService,
    @Optional() private readonly schemeEngine?: ProjectSchemeEngineService,
    @Optional() @Inject(CHAT_NODE_READER) private readonly chatNodes?: ChatNodeReader,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
  ) {}

  /** GET /projects/:id/structure: папки (плоско, по order) + rollups + виды +
   *  ссылки значений одной пачкой (О2). */
  async structure(user: AuthUser, projectId: string): Promise<ProjectStructureResponse> {
    const projectRow = await this.projects.assertVisible(user, projectId);
    const [rows, rollups, kinds] = await Promise.all([
      this.nodes.listByProject(projectId),
      this.taskReader.nodeRollups(projectId, user),
      this.kinds.list(),
    ]);
    const byNode = new Map(rollups.map((rollup) => [rollup.nodeId, rollup]));
    // Формульное состояние всех папок среза — одним запросом (Р9). Ссылки —
    // по ЭФФЕКТИВНЫМ значениям: значение формулы вида не лежит в строке,
    // иначе имя ссылки в дереве было бы «Запись недоступна».
    const formulas = await this.formulas.stateFor(
      'node',
      rows.map((row) => row.id),
      undefined,
      new Map(rows.map((row) => [row.id, row.kindId])),
      user,
    );
    const customFieldRefs = await this.registry.refsMany(
      rows.map((row) => ({ ...valuesOf(row), ...(formulas.get(row.id)?.values ?? {}) })),
      user,
    );
    const [indicatorsByNode, safeKinds] = await Promise.all([
      this.indicatorHydrator
        ? this.indicatorHydrator.hydrateMany(user, rows, kinds)
        : Promise.resolve(undefined),
      this.indicatorHydrator
        ? this.indicatorHydrator.sanitizeKindsForUser(user, kinds)
        : Promise.resolve(kinds),
    ]);
    const kindFormulaById = new Map(kinds.map((k) => [k.id, k.titleFormula ?? null]));
    return {
      nodes: rows.map((row) =>
        nodeToDto(
          row,
          byNode.get(row.id) ?? null,
          formulas.get(row.id),
          indicatorsByNode?.get(row.id),
          kindFormulaById.get(row.kindId),
        ),
      ),
      kinds: safeKinds,
      customFieldRefs,
      folderTree: projectFolderTreeOf(projectRow.folderTreeJson),
    };
  }

  async create(
    user: AuthUser,
    projectId: string,
    body: CreateProjectNodeBody,
  ): Promise<ProjectNode> {
    const created = await this.createMany(user, projectId, {
      parentId: body.parentId ?? null,
      kindId: body.kindId,
      treeNodeId: body.treeNodeId ?? null,
      names: [body.name],
      description: body.description,
      code: body.code,
      customFields: body.customFields,
      confirmEmptyNumberParts: body.confirmEmptyNumberParts,
    });
    return created[0]!;
  }

  /** Пакетное создание («Здания: поз. 1–3»): лимиты — на пакет целиком.
   *  Значения атрибутов общие; шифр у пачки один (первая папка) — при
   *  обязательном шифре вида пачка отклоняется (422, В1). */
  async createMany(
    user: AuthUser,
    projectId: string,
    body: {
      parentId: string | null;
      kindId: string;
      treeNodeId?: string | null;
      names: string[];
      /** Системное описание папки (#2068). */
      description?: string;
      code?: string;
      customFields?: CustomFieldValues;
      confirmEmptyNumberParts?: true;
    },
  ): Promise<ProjectNode[]> {
    const { row: project } = await loadForStructureManage(this.projects, user, projectId);
    const stageData = await this.indicatorRecalc?.prefetchStageData?.();
    const { created, kind, states } = await this.txRunner.run(async (tx) => {
      // Гард до транзакции мог устареть (#875): архив/снятие руководства
      // между проверкой и локом — решение принимаем по свежей строке, как #705.
      const lockedRow = await this.nodes.lockStructure(tx, projectId);
      const locked = await this.projects.assertManageLocked(user, projectId, lockedRow, tx, {
        archived: 'forbid',
      });
      const tree = await this.nodes.listByProject(projectId, tx);
      const parent = assertParent(tree, body.parentId);
      const parentRow = parent ? (tree.find((entry) => entry.id === parent.id) ?? null) : null;
      // Закон создания по дереву папок проекта (#468 п.3, ADR-0065 п.9).
      const folderTree = projectFolderTreeOf(lockedRow?.folderTreeJson);
      const resolvedTreeNodeId = assertTreePlacement(
        folderTree,
        parentRow,
        body.kindId,
        body.treeNodeId,
      );
      const kind = await assertKindAlive(this.kinds, this.types, tx, locked.typeId, body.kindId, {
        skipTypeKindCheck: resolvedTreeNodeId !== null,
      });
      const siblings = assertCreateBatchLimits(tree, parent, body.names.length);
      // Пресеты узла дерева накладываются поверх клиентского ввода, а `allowedOptionIds`
      // проверяется на сервере (API-first, I2, SEC-2.1).
      const mergedInputFields = prepareTreeCreateFields(
        folderTree,
        resolvedTreeNodeId,
        body.customFields,
        body.names[0] ?? '',
      );
      // Умолчания формы и обязательные слоты (код — атрибут) — одна точка (Р6).
      const values = await this.policy.prepareCreate(
        kind,
        { code: body.code ?? null, customFields: mergedInputFields },
        user.id,
        user,
        tx,
      );
      // Счётчики «при создании» (#630): место пачки — общий родитель; нет
      // места — 409 до создания, номера не тратятся.
      const target = nodeNumberTarget(
        { ...project, typeId: locked.typeId },
        tree,
        parent?.id ?? null,
        kind.id,
        values as Record<string, unknown>,
      );
      const numberPlan = await this.numberIssue.planOnCreate(tx, target, {
        source: 'create',
        values: values as Record<string, unknown>,
        confirmEmpty: body.confirmEmptyNumberParts === true,
        actorId: user.id,
      });
      if (!numberPlan.ok) throw numberingFailureException(numberPlan.failure);
      const meta = { actorId: user.id, aggregateType: 'project_node' };
      const created: ProjectNodeRow[] = [];
      const createdWithAlwaysIds: string[] = [];
      for (const name of body.names) {
        const orders = [...siblings.map((s) => s.order), ...created.map((s) => s.order)];
        const node = await this.nodes.create(tx, {
          projectId,
          parentId: parent?.id ?? null,
          kindId: kind.id,
          treeNodeId: resolvedTreeNodeId,
          name,
          ...(body.description !== undefined ? { description: body.description } : {}),
          order: orderKeyFor(orders, null, 'end'),
          customFields: values as Prisma.InputJsonValue,
        });
        const numbers = await numberPlan.issue(tx, node.id);
        if (Object.keys(numbers).length > 0) {
          const withNumbers = { ...(values as Record<string, unknown>), ...numbers };
          await this.nodes.update(tx, node.id, {
            customFields: withNumbers as Prisma.InputJsonValue,
          });
          node.customFields = withNumbers as never;
        }
        // BIZ-08: материализуем формулы привязки вида и показатели (#865) сразу при создании папки.
        await this.formulaRecalc.materializeBindings?.(
          tx,
          user.id,
          'node',
          projectId,
          node.id,
          node.kindId,
        );
        if ((kind.indicators?.length ?? 0) > 0 && this.indicatorRecalc) {
          const res = await this.indicatorRecalc.recalcNode(tx, projectId, node.id, user.id, {
            emitEvent: false,
            stageData,
          });
          node.indicatorValues = res.values as unknown as Prisma.JsonValue;
        }
        created.push(node);
        createdWithAlwaysIds.push(node.id);
        const audience = await nodeAudienceOf(this.formulaEvents, tx, projectId, user.id);
        await this.eventBus.emit(
          tx,
          PROJECT_EVENTS.NODE_CREATED,
          {
            projectId,
            nodeId: node.id,
            parentId: node.parentId,
            kindId: node.kindId,
            name: node.name,
            audience,
          },
          { ...meta, aggregateId: node.id },
        );
        // Автосоздание дочерних папок с режимом «Всегда» (#468 «Правила»).
        if (resolvedTreeNodeId && this.composition) {
          const alwaysCreated = await this.composition.createAlwaysChildrenInTx(
            tx,
            user,
            projectId,
            folderTree,
            node.id,
            resolvedTreeNodeId,
          );
          for (const child of alwaysCreated) createdWithAlwaysIds.push(child.id);
        }
      }
      // Запуск стартовых работ схемы для созданных вручную папок и их `always`-детей (#38 п.6).
      if (this.schemeEngine && createdWithAlwaysIds.length > 0) {
        await this.schemeEngine.startForFoldersInTx(tx, projectId, createdWithAlwaysIds, user.id);
      }
      // Формульное состояние новых папок — сразу в DTO: иначе карточка
      // показывает формулу типа, но остаётся редактируемой до перезагрузки.
      const states = await this.formulas.stateFor(
        'node',
        created.map((node) => node.id),
        tx,
        new Map(created.map((node) => [node.id, node.kindId])),
        user,
      );
      return { created, kind, states };
    });
    const hydrated = this.indicatorHydrator
      ? await this.indicatorHydrator.hydrateMany(user, created, [kind])
      : undefined;
    return created.map((node) =>
      nodeToDto(node, null, states.get(node.id), hydrated?.get(node.id), kind.titleFormula),
    );
  }

  /** Правка папки: имя/шифр(null очищает)/вид/значения атрибутов. Смена вида
   *  значения прежнего вида не стирает — они скрываются (Р6, В10). */
  async update(
    user: AuthUser,
    projectId: string,
    nodeId: string,
    body: UpdateProjectNodeBody,
  ): Promise<ProjectNode> {
    const { row: project } = await loadForStructureManage(this.projects, user, projectId);
    const stageData = await this.indicatorRecalc?.prefetchStageData?.();
    const { nextRow, kind, formulas, updatedIndicators } = await this.txRunner.run(async (tx) => {
      const lockedRow = await this.nodes.lockStructure(tx, projectId);
      const locked = await this.projects.assertManageLocked(user, projectId, lockedRow, tx, {
        archived: 'forbid',
      });
      const tree = await this.nodes.listByProject(projectId, tx);
      // Чтение ВНУТРИ tx после лока (F2): гонка двух PATCH сериализуется.
      // Строковый лок узла — против bulk-уборки значений удалённого атрибута
      // (у неё другой advisory-ключ): иначе запись вернула бы стёртый ключ.
      await this.nodes.lockNode(tx, projectId, nodeId);
      const node = await this.nodes.findInProject(projectId, nodeId, tx);
      if (!node) throw nodeInvalid(nodeId);
      const kindChanged = body.kindId !== undefined && body.kindId !== node.kindId;
      const folderTree = projectFolderTreeOf(lockedRow?.folderTreeJson);
      let nextTreeNodeId: string | null | undefined;
      let subtreeUpdates: { id: string; treeNodeId: string }[] = [];
      if (kindChanged && node.treeNodeId) {
        const parentRow = node.parentId
          ? (tree.find((entry) => entry.id === node.parentId) ?? null)
          : null;
        nextTreeNodeId = assertTreePlacement(folderTree, parentRow, body.kindId!);
        if (nextTreeNodeId && nextTreeNodeId !== node.treeNodeId) {
          subtreeUpdates = planSubtreeTreeNodeUpdates(folderTree, tree, node.id, nextTreeNodeId);
        }
      }
      const kind = kindChanged
        ? await assertKindAlive(this.kinds, this.types, tx, locked.typeId, body.kindId!, {
            skipTypeKindCheck: nextTreeNodeId !== undefined && nextTreeNodeId !== null,
          })
        : await kindOf(this.kinds, tx, node.kindId);
      const patch: {
        name?: string;
        description?: string;
        kindId?: string;
        treeNodeId?: string | null;
        customFields?: Prisma.InputJsonValue;
      } = {};
      let numberPlan: Awaited<ReturnType<NumberIssue['planOnCreate']>> | null = null;
      if (kindChanged) {
        // Значения патча (без null-очисток) видны номеру: поле, заполненное
        // в том же окне, не считается пустой вставкой (#630, code-review).
        const planValues = mergeValuesForNumberPlan(node, body.customFields);
        numberPlan = await this.numberIssue.planOnCreate(
          tx,
          nodeNumberTarget(
            { ...project, typeId: locked.typeId },
            tree,
            node.parentId,
            kind.id,
            planValues,
          ),
          {
            source: 'type_change',
            values: planValues,
            confirmEmpty: body.confirmEmptyNumberParts === true,
            actorId: user.id,
          },
        );
        if (!numberPlan.ok) throw numberingFailureException(numberPlan.failure);
      }
      let pendingLockCheck: RegistryFieldChange[] = [];
      const fields: string[] = [];
      let changes: RegistryFieldChange[] = [];
      if (body.code !== undefined || body.customFields !== undefined || kindChanged) {
        const prepared = await this.policy.prepareUpdate(
          kind,
          { customFields: valuesOf(node) },
          { code: body.code, customFields: body.customFields },
          { authorId: user.id, actor: user, kindChanged },
          tx,
        );
        // Проверка блокировки — ПОСЛЕ nodes.update ниже (вид мог смениться в
        // этом же патче: место для формул привязок смотрится по НОВОМУ виду,
        // иначе kindId+значение обходили бы блокировку ячейки, TOCTOU).
        // Бросок откатывает транзакцию целиком — запись не остаётся.
        assertTreeUpdateFields(
          folderTree,
          nextTreeNodeId !== undefined ? nextTreeNodeId : node.treeNodeId,
          prepared.values as Record<string, unknown>,
          body.name ?? node.name,
        );
        pendingLockCheck = prepared.changes;
        patch.customFields = prepared.values as Prisma.InputJsonValue;
        changes = prepared.changes;
        fields.push(...changes.map((change) => nodeFormKey(change.fieldId)));
      }
      applyScalarNodePatch(patch, fields, node, {
        name: body.name,
        description: body.description,
        kindId: kind.id,
        kindChanged,
        nextTreeNodeId,
      });
      if (numberPlan?.ok) {
        const numbers = await numberPlan.issue(tx, node.id);
        if (Object.keys(numbers).length > 0) {
          patch.customFields = {
            ...((patch.customFields as Record<string, unknown> | undefined) ??
              (valuesOf(node) as Record<string, unknown>)),
            ...numbers,
          } as Prisma.InputJsonValue;
        }
      }
      let updatedIndicators: Record<string, unknown> | undefined;
      if (Object.keys(patch).length > 0 || fields.length > 0 || subtreeUpdates.length > 0) {
        await this.nodes.update(tx, node.id, patch);
        for (const u of subtreeUpdates)
          await this.nodes.update(tx, u.id, { treeNodeId: u.treeNodeId });
        // Формульная блокировка по фактическому (возможно новому) виду папки.
        await assertNodeCellsWritable(this.formulas, tx, nodeId, pendingLockCheck);
        if (changes.length > 0) {
          await this.formulaRecalc.recalcNodeAfterValuesChange(
            tx,
            user.id,
            projectId,
            node.id,
            changes.map((change) => change.fieldId),
          );
        } else if (patch.kindId !== undefined && patch.kindId !== node.kindId) {
          // Смена вида без правки значений: материализуем формулы привязки нового вида.
          await this.formulaRecalc.materializeBindings(
            tx,
            user.id,
            'node',
            projectId,
            node.id,
            patch.kindId,
          );
        }
        if (patch.kindId !== undefined && patch.kindId !== node.kindId && this.indicatorRecalc) {
          const res = await this.indicatorRecalc.recalcNode(tx, projectId, node.id, user.id, {
            emitEvent: false,
            stageData,
          });
          updatedIndicators = res.values as Record<string, unknown>;
        }
        await this.eventBus.emit(
          tx,
          PROJECT_EVENTS.NODE_UPDATED,
          buildNodeUpdatedPayload({
            projectId,
            nodeId: node.id,
            fields,
            audience: await nodeAudienceOf(this.formulaEvents, tx, projectId, user.id),
            patch,
            changes,
          }),
          { actorId: user.id, aggregateType: 'project_node', aggregateId: node.id },
        );
      }
      // Формульное состояние папки для DTO по актуальному виду (значок fx и бейдж ошибки, Р9).
      const effectiveKindId = patch.kindId ?? node.kindId;
      const formulas = (
        await this.formulas.stateFor(
          'node',
          [node.id],
          tx,
          new Map([[node.id, effectiveKindId]]),
          user,
        )
      ).get(node.id);
      const nextRow = updatedIndicators
        ? ({ ...node, ...patch, indicatorValues: updatedIndicators } as ProjectNodeRow)
        : ({ ...node, ...patch } as ProjectNodeRow);
      return { nextRow, kind, formulas, updatedIndicators };
    });
    const hydrated =
      updatedIndicators && this.indicatorHydrator
        ? (await this.indicatorHydrator.hydrateMany(user, [nextRow], [kind])).get(nextRow.id)
        : undefined;
    return nodeToDto(nextRow, null, formulas, hydrated, kind.titleFormula);
  }

  /** Удаление пустой папки насовсем (архивации папок нет, вердикт 30.10). */
  async remove(user: AuthUser, projectId: string, nodeId: string): Promise<void> {
    await loadForStructureManage(this.projects, user, projectId);
    await this.txRunner.run(async (tx) => {
      const locked = await this.nodes.lockStructure(tx, projectId);
      await this.projects.assertManageLocked(user, projectId, locked, tx, { archived: 'forbid' });
      const node = await this.nodes.findInProject(projectId, nodeId, tx);
      if (!node) throw nodeInvalid(nodeId);
      const [tree, rollups] = await Promise.all([
        this.nodes.listByProject(projectId, tx),
        this.taskReader.nodeRollups(projectId, undefined, tx),
      ]);
      const hasChildren = (childrenByParent(tree).get(node.id) ?? []).length > 0;
      const hasTasks = (rollups.find((e) => e.nodeId === node.id)?.taskCount ?? 0) > 0;
      const hasChatMessages = () =>
        this.chatNodes?.hasLiveMessages(node.id, tx) ?? Promise.resolve(false);
      const hasRegistryRows = () =>
        this.registries?.hasRowsForNode?.(node.id, tx) ?? Promise.resolve(false);
      await assertNodeRemovable(
        { hasChildren, hasTasks, hasChatMessages, hasRegistryRows },
        nodeId,
      );
      await this.nodes.remove(tx, node.id);
      const audience = await nodeAudienceOf(this.formulaEvents, tx, projectId, user.id);
      await this.eventBus.emit(
        tx,
        PROJECT_EVENTS.NODE_DELETED,
        { projectId, nodeId: node.id, parentId: node.parentId, audience },
        { actorId: user.id, aggregateType: 'project_node' as const, aggregateId: node.id },
      );
    });
  }
}
