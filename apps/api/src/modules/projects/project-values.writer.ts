import { Inject, Injectable } from '@nestjs/common';
import {
  PROJECT_EVENTS,
  SYSTEM_FIELD_IDS,
  projectFolderTreeOf,
  type AuthUser,
  type CustomFieldValue,
  type CustomFieldValues,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { EventBus } from '../../core/events/event-bus.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import { projectAudience } from './project-audience.js';
import { ProjectNodesRepository } from './project-nodes.repository.js';
import { ProjectParticipantsRepository } from './project-participants.repository.js';
import { ProjectsRepository } from './projects.repository.js';
import { assertNodeCellsWritable } from './project-structure-formulas.js';
import {
  assertTreeNodeFieldFormulaAllowed,
  assertTreeUpdateFields,
} from './project-composition-plan.helpers.js';
import { eventValue, valuesOf } from './project-structure.values.js';

/**
 * Писатель значений формул проекта и папки (#632, Р4/Р5): единственная точка
 * материализации результата — merge ОДНОГО ключа `custom_fields` под локом
 * строки (проект — `FOR UPDATE`, папка — advisory-лок структуры + лок узла),
 * проверка значения — порт реестра в режиме `trusted` (видимость источников
 * уже отфильтрована резолверами Р7, пользователя у пересчёта нет).
 *
 * Событие хоста эмитится штатным payload (`project.updated` с `cf.<id>`,
 * `project.node_updated` с `customFieldChanges`) — каскад пересчёта идёт теми
 * же событиями, что у обычной правки, и затухает на неизменившихся
 * значениях (шум-контроль Р4). Возврат `false` — значение не изменилось.
 */
@Injectable()
export class ProjectValuesWriter {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly nodes: ProjectNodesRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly eventBus: EventBus,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly registry: CustomFieldRegistry,
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
  ) {}

  /** Замок проекта в порядке «хост → ячейки»: его берут и save формулы, и
   *  пересчёт ДО записи `formula_cells`, иначе конкурентный PATCH ловит 40P01.
   *  Возвращает свежую строку под `FOR UPDATE` — гарды мутаций перепроверяют
   *  по ней архив и руководство (#705). */
  async lockProject(
    tx: TransactionClient,
    projectId: string,
  ): Promise<{ id: string; visibility: string; status: string } | null> {
    return this.projects.lockForUpdate(tx, projectId);
  }

  /** Замок папки (структура проекта → строка узла) — тот же порядок, что у
   *  PATCH папки. */
  async lockNode(tx: TransactionClient, projectId: string, nodeId: string): Promise<void> {
    await this.nodes.lockStructure(tx, projectId);
    await this.nodes.lockNode(tx, projectId, nodeId);
  }

  /** Проверяет, что на поле папки разрешено вешать/снимать формулу (не `presetFields` и не ограниченный `listFieldId`, SEC-3.1). */
  async assertNodeFieldFormulaAllowed(
    tx: TransactionClient,
    projectId: string,
    nodeId: string,
    fieldId: string,
  ): Promise<void> {
    const [project, node] = await Promise.all([
      this.projects.findById(projectId, tx),
      this.nodes.findInProject(projectId, nodeId, tx),
    ]);
    if (!project || !node) return;
    assertTreeNodeFieldFormulaAllowed(
      projectFolderTreeOf(project.folderTreeJson),
      node.treeNodeId,
      fieldId,
      node.name,
    );
  }

  /** Значение формулы/шага в атрибутах проекта (Р4): `false` — без изменений.
   *  `trusted` по умолчанию `true` (пересчёт формул); шаг процесса передаёт `false`
   *  для констант из конфигурации, чтобы ссылки проходили проверку видимости. */
  async writeProject(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    fieldId: string,
    value: CustomFieldValue | null,
    opts: { trusted?: boolean; formulaWrite?: boolean; formulaDepth?: number } = {},
  ): Promise<boolean> {
    return this.writeProjectBatch(tx, actorId, projectId, { [fieldId]: value }, opts);
  }

  /** Батчевая запись нескольких формульных значений проекта в 1 UPDATE + 1 событие (W10-10). */
  async writeProjectBatch(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    patch: Record<string, CustomFieldValue | null>,
    opts: { trusted?: boolean; formulaWrite?: boolean; formulaDepth?: number } = {},
  ): Promise<boolean> {
    if (Object.keys(patch).length === 0) return false;
    if (!(await this.lockProject(tx, projectId))) return false;
    const fresh = await this.projects.findById(projectId, tx);
    if (!fresh) return false;
    const prepared = await this.registry.prepareUpdate(
      {
        current: (fresh.customFields ?? {}) as CustomFieldValues,
        patch,
        actor: systemActor(actorId, fresh.creatorId),
        target: { kind: 'project_type', id: fresh.typeId },
        trusted: opts.trusted ?? true,
      },
      tx,
    );
    if (prepared.changes.length === 0) return false;
    const next = await this.projects.update(tx, projectId, {
      customFields: prepared.next as Prisma.InputJsonValue,
    });
    const cfChanges = prepared.changes.map((change) => ({
      fieldId: change.fieldId,
      from: eventValue(change.from),
      to: eventValue(change.to),
    }));
    const clientChange = cfChanges.find(
      (change) => change.fieldId === SYSTEM_FIELD_IDS.projectClient,
    );
    await this.eventBus.emit(
      tx,
      PROJECT_EVENTS.UPDATED,
      {
        projectId,
        fields: prepared.changes.map((change) => `cf.${change.fieldId}`),
        customFieldChanges: cfChanges,
        ...(clientChange
          ? {
              clientId:
                typeof clientChange.to === 'string' && clientChange.to.length > 0
                  ? clientChange.to
                  : null,
              previousClientId:
                typeof clientChange.from === 'string' && clientChange.from.length > 0
                  ? clientChange.from
                  : null,
            }
          : {}),
        // Пересчёт формулы — не правка человека: история пометит строку
        // «Автоматически» (#699).
        automatic: true,
        ...((opts.formulaWrite ?? opts.trusted !== false) ? { formulaWrite: true } : {}),
        ...(opts.formulaDepth !== undefined ? { formulaDepth: opts.formulaDepth } : {}),
        // Аудитория — состояние ПОСЛЕ правки и в той же tx (#646).
        audience: await projectAudience(this.participants, next, tx),
      },
      { actorId, aggregateType: 'project', aggregateId: projectId },
    );
    return true;
  }

  /** Значение формулы в атрибутах папки (Р4): `false` — без изменений.
   *  `includeActor=false` — каскадный пересчёт: актёр-триггер не входит
   *  в аудиторию node_updated, если не видит проект (security #632). */
  async writeNode(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    nodeId: string,
    fieldId: string,
    value: CustomFieldValue | null,
    opts: {
      includeActor?: boolean;
      trusted?: boolean;
      formulaWrite?: boolean;
      formulaDepth?: number;
    } = {},
  ): Promise<boolean> {
    return this.writeNodeBatch(tx, actorId, projectId, nodeId, { [fieldId]: value }, opts);
  }

  /** Батчевая запись нескольких формульных значений папки в 1 UPDATE + 1 событие (W10-10). */
  async writeNodeBatch(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    nodeId: string,
    patch: Record<string, CustomFieldValue | null>,
    opts: {
      includeActor?: boolean;
      trusted?: boolean;
      formulaWrite?: boolean;
      formulaDepth?: number;
    } = {},
  ): Promise<boolean> {
    if (Object.keys(patch).length === 0) return false;
    await this.lockNode(tx, projectId, nodeId);
    const node = await this.nodes.findInProject(projectId, nodeId, tx);
    if (!node) return false;
    const prepared = await this.registry.prepareUpdate(
      {
        current: valuesOf(node),
        patch,
        actor: systemActor(actorId, null),
        target: { kind: 'node_kind', id: node.kindId },
        trusted: opts.trusted ?? true,
      },
      tx,
    );
    if (prepared.changes.length === 0) return false;
    // Защита `presetFields` и `allowedOptionIds` узла дерева в единой точке записи (SEC-4.1).
    const project = await this.projects.findById(projectId, tx);
    assertTreeUpdateFields(
      projectFolderTreeOf(project?.folderTreeJson),
      node.treeNodeId,
      prepared.next as Record<string, unknown>,
      node.name,
    );
    await this.nodes.update(tx, nodeId, {
      customFields: prepared.next as Prisma.InputJsonValue,
    });
    await this.eventBus.emit(
      tx,
      PROJECT_EVENTS.NODE_UPDATED,
      {
        projectId,
        nodeId,
        fields: prepared.changes.map((change) => `cf.${change.fieldId}`),
        customFieldChanges: prepared.changes.map((change) => ({
          fieldId: change.fieldId,
          from: eventValue(change.from),
          to: eventValue(change.to),
        })),
        ...((opts.formulaWrite ?? opts.trusted !== false) ? { formulaWrite: true } : {}),
        ...(opts.formulaDepth !== undefined ? { formulaDepth: opts.formulaDepth } : {}),
        // Адресная рассылка участникам проекта (#632): без аудитории gateway
        // молча выбрасывает событие — правка атрибутов папки и пересчёт её
        // формул не видны никому (дерево и формулы наследников до F5).
        // Актёр — только при прямой правке: каскадный пересчёт от чужой
        // правки не раскрывает ему проект (security #632).
        ...(project
          ? {
              audience: [
                ...new Set([
                  ...(await projectAudience(this.participants, project, tx)),
                  ...(opts.includeActor === false || !actorId ? [] : [actorId]),
                ]),
              ],
            }
          : {}),
      },
      { actorId, aggregateType: 'project_node', aggregateId: nodeId },
    );
    return true;
  }

  /** Запись пользовательских полей окна действия папки (#865, security):
   *  валидирует ссылки от имени реального `user` БЕЗ `trusted: true` (нет оракула
   *  существования и привязки чужих секретных записей) и блокирует перезапись
   *  формульных ячеек (`assertNodeCellsWritable`). */
  async writeNodeUserPatch(
    tx: TransactionClient,
    user: AuthUser,
    projectId: string,
    nodeId: string,
    patch: Record<string, CustomFieldValue | null>,
  ): Promise<boolean> {
    if (Object.keys(patch).length === 0) return false;
    const node = await this.nodes.findInProject(projectId, nodeId, tx);
    if (!node) return false;
    const prepared = await this.registry.prepareUpdate(
      {
        current: valuesOf(node),
        patch,
        actor: user,
        target: { kind: 'node_kind', id: node.kindId },
      },
      tx,
    );
    if (prepared.changes.length === 0) return false;
    await assertNodeCellsWritable(this.formulaCells, tx, nodeId, prepared.changes);
    // Проверяем ограничения узла дерева (`presetFields`, `allowedOptionIds`) до записи (SEC-3.2).
    const project = await this.projects.findById(projectId, tx);
    assertTreeUpdateFields(
      projectFolderTreeOf(project?.folderTreeJson),
      node.treeNodeId,
      prepared.next as Record<string, unknown>,
      node.name,
    );
    await this.nodes.update(tx, nodeId, {
      customFields: prepared.next as Prisma.InputJsonValue,
    });
    await this.eventBus.emit(
      tx,
      PROJECT_EVENTS.NODE_UPDATED,
      {
        projectId,
        nodeId,
        fields: prepared.changes.map((change) => `cf.${change.fieldId}`),
        customFieldChanges: prepared.changes.map((change) => ({
          fieldId: change.fieldId,
          from: eventValue(change.from),
          to: eventValue(change.to),
        })),
        ...(project
          ? {
              audience: [
                ...new Set([...(await projectAudience(this.participants, project, tx)), user.id]),
              ],
            }
          : {}),
      },
      { actorId: user.id, aggregateType: 'project_node', aggregateId: nodeId },
    );
    return true;
  }
}

/** Системный актёр записи формулы: у пересчёта пользователя нет (Р4). */
function systemActor(
  actorId: string | null,
  fallbackId: string | null,
): { id: string; permissions: readonly string[] } {
  return { id: actorId ?? fallbackId ?? '00000000-0000-0000-0000-000000000000', permissions: [] };
}
