import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import type { ConditionSubject, CustomFieldType } from '@nodus/contracts';
import { CONDITION_LIMITS, customFieldIdOfKey } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import {
  PROJECT_FORMULA_VALUES,
  type ProjectFormulaValues,
} from '../../projects/ports/project-formula-values.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  LETTER_FORMULA_VALUES,
  type LetterFormulaValues,
} from '../../correspondence/ports/letter-formula-values.port.js';
import {
  REGISTRY_FORMULA_VALUES,
  type RegistryFormulaValues,
} from '../../registries/ports/registry-formula-values.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  TASK_FORMULA_VALUES,
  type TaskFormulaValues,
} from '../../tasks/ports/task-formula-values.port.js';
import { CUSTOM_FIELD_REGISTRY, type CustomFieldRegistry } from './custom-field-registry.port.js';
import {
  capSelection,
  conditionRecordFromFormula,
  conditionRecordFromSnapshot,
  singleSelection,
  type ConditionHost,
  type ConditionRecordData,
  type ConditionRecordsReader,
  type ConditionSelection,
} from './condition-records.port.js';

/** Типы атрибутов-ссылок → вид записи-цели (ref_field, #635/#636). */
const REF_FIELD_KINDS: Partial<
  Record<CustomFieldType, 'task' | 'letter' | 'project' | 'node' | 'registry_row'>
> = {
  task: 'task',
  letter: 'letter',
  project: 'project',
  node: 'node',
  registry_row: 'registry_row',
};

/**
 * Композиция портов владельцев в читателя общей выборки (#635): субъект
 * условия (подзадачи, связи, задачи папки/проекта, папки проекта, проект,
 * записи по ссылке, происхождение задачи) превращается в запросы к
 * владельцам данных (I3); полный состав выборок дают владельцы, custom-fields
 * семантики не знает. Папки типа (`folder_type_tasks`) досчитываются здесь:
 * папки проекта фильтруются по виду, задачи читаются по каждой папке.
 *
 * Хозяин-папка (`node`, правила #448/#38) считается по её проекту: `self` —
 * сама папка, `folder_tasks` — задачи этой папки, `project_tasks` /
 * `project_folders` / `folder_type_tasks` / `project` / `ref_field` — от её
 * проекта, `created_from_this` — задачи, созданные шагами из самой папки;
 * задачи-относительные субъекты (`parent_task`, `subtasks`, `relations`) и
 * `created_source` у папки пусты.
 */
@Injectable()
export class ConditionRecordsProvider implements ConditionRecordsReader {
  constructor(
    @Inject(TASK_FORMULA_VALUES) private readonly tasks: TaskFormulaValues,
    @Inject(PROJECT_FORMULA_VALUES) private readonly projects: ProjectFormulaValues,
    @Inject(LETTER_FORMULA_VALUES) private readonly letters: LetterFormulaValues,
    @Inject(PROJECT_READER) private readonly projectsReader: ProjectReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly registry: CustomFieldRegistry,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_FORMULA_VALUES))
    private readonly registries?: RegistryFormulaValues,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registryReader?: RegistryReader,
  ) {}

  async selection(
    host: ConditionHost,
    subject: ConditionSubject,
    tx?: TransactionClient,
  ): Promise<ConditionSelection> {
    const hostRow = await this.hostRow(host, tx);
    if (!hostRow) return capSelection([]);
    switch (subject.kind) {
      case 'self':
        return singleSelection([hostRow]);
      case 'parent_task':
        return host.kind === 'task' && hostRow.parentId !== null
          ? await this.tasks.conditionTasks({ kind: 'one', id: hostRow.parentId }, tx)
          : capSelection([]);
      case 'subtasks':
        return host.kind === 'task'
          ? await this.tasks.conditionTasks({ kind: 'subtasks_of', taskId: host.id }, tx)
          : capSelection([]);
      case 'relations':
        return host.kind === 'task'
          ? await this.tasks.conditionTasks(
              {
                kind: 'related_of',
                taskId: host.id,
                relation: subject.relation,
                direction: subject.direction,
              },
              tx,
            )
          : capSelection([]);
      case 'folder_tasks': {
        // Папка-хозяин: её задачи — это задачи самой папки, а не её
        // «текущей папки» (у записи задачи папка — `nodeId`).
        const nodeId =
          host.kind === 'task' ? hostRow.nodeId : host.kind === 'node' ? hostRow.id : null;
        return nodeId !== null
          ? await this.tasks.conditionTasks(
              { kind: 'node_tasks', nodeId, projectId: hostRow.projectId },
              tx,
            )
          : capSelection([]);
      }
      case 'project_tasks':
        return hostRow.projectId !== null
          ? await this.tasks.conditionTasks(
              { kind: 'project_tasks', projectId: hostRow.projectId },
              tx,
            )
          : capSelection([]);
      case 'project_folders': {
        if (hostRow.projectId === null) return capSelection([]);
        const nodes = await this.projects.conditionNodes(hostRow.projectId, tx);
        // Фильтр по виду сужает множество, но переполнение «все папки»
        // всё равно переполняет выборку — потолок честный (fail-closed).
        const filtered = subject.folderTypeId
          ? nodes.records.filter((node) => node.typeId === subject.folderTypeId)
          : nodes.records;
        return { records: filtered, overflowed: nodes.overflowed };
      }
      case 'folder_type_tasks': {
        if (hostRow.projectId === null) return capSelection([]);
        const nodes = await this.projects.conditionNodes(hostRow.projectId, tx);
        const folders = nodes.records
          .filter((node) => node.typeId === subject.folderTypeId)
          .map((node) => node.id);
        // Один запрос по всем папкам вида с общим потолком (#635): N+1 по
        // папкам выносил потолок из request-пути.
        const tasks = await this.tasks.conditionTasks(
          { kind: 'nodes_tasks', nodeIds: folders, projectId: hostRow.projectId },
          tx,
        );
        return { records: tasks.records, overflowed: nodes.overflowed || tasks.overflowed };
      }
      case 'project': {
        if (hostRow.projectId === null) return capSelection([]);
        const project = await this.projects.conditionProject(hostRow.projectId, tx);
        return singleSelection(project ? [project] : []);
      }
      case 'ref_field':
        return this.refFieldRecords(hostRow, subject.field, tx);
      case 'created_from_this':
        // Задачи, созданные шагами из этой записи (#635, #436): источник —
        // сама запись-хост; `ownerId` сужает до одной кнопки/правила.
        return this.tasks.conditionTasks(
          {
            kind: 'created_from',
            sourceKind: host.kind,
            sourceId: host.id,
            ...(subject.ownerId ? { ownerId: subject.ownerId } : {}),
          },
          tx,
        );
      case 'created_source': {
        // Запись, из которой создана эта задача (#635, #436): вид источника
        // знает `record_origins` (читает владелец таблицы — tasks), саму
        // запись отдаёт её модуль-владелец (I3). Письмо и папка шагом не
        // создаются — у них источника нет (публикация такой субъект
        // отвергает).
        if (host.kind !== 'task') return capSelection([]);
        const origin = await this.tasks.conditionOrigin(host.id, tx);
        if (!origin) return capSelection([]);
        switch (origin.kind) {
          case 'task':
            return this.tasks.conditionTasks({ kind: 'ids', ids: [origin.id] }, tx);
          case 'letter': {
            const letter = await this.letters.conditionLetter(origin.id, tx);
            return singleSelection(letter ? [letter] : []);
          }
          case 'project':
          case 'node':
            return singleSelection(
              await this.projects.conditionRecords(origin.kind, [origin.id], tx, {
                excludeSecretExceptProjectId: hostRow.projectId,
              }),
            );
        }
        return capSelection([]);
      }
      case 'replies':
        // Зарегистрированные ответы на письмо (#463): связь «ответ на» знает
        // модуль писем.
        return host.kind === 'letter'
          ? capSelection(await this.letters.conditionReplies(host.id, tx))
          : capSelection([]);
      case 'registry_rows': {
        // Строки реестра в заданной рамке (#636): честный квантор #635 с потолком
        // CONDITION_LIMITS.selection + 1 для честного переполнения и изоляцией чужих проектов на `all`.
        if (!this.registries) return capSelection([]);
        const rows = await this.registries.rowsInScope(
          subject.registryId,
          subject.scope,
          {
            hostKind: host.kind,
            hostId: host.id,
            projectId: hostRow.projectId,
            nodeId: host.kind === 'node' ? hostRow.id : hostRow.nodeId,
          },
          {
            limit: CONDITION_LIMITS.selection + 1,
            unrestricted: true,
            isolateHostProject: true,
          },
          tx,
        );
        return capSelection(rows.map(conditionRecordFromFormula));
      }
    }
  }

  async visibleOf(
    records: readonly ConditionRecordData[],
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<ReadonlySet<string>> {
    const visible = new Set<string>();
    const idsOf = (kind: ConditionRecordData['kind']): string[] =>
      records.filter((record) => record.kind === kind).map((record) => record.id);
    const taskIds = idsOf('task');
    if (taskIds.length > 0) {
      for (const id of await this.tasks.visibleTaskIds(taskIds, actor, tx)) visible.add(id);
    }
    const letterIds = idsOf('letter');
    if (letterIds.length > 0) {
      for (const id of await this.letters.visibleLetterIds(letterIds, actor, tx)) visible.add(id);
    }
    const registryRowIds = idsOf('registry_row');
    if (registryRowIds.length > 0 && this.registryReader) {
      const refs = await this.registryReader.rowRefsFor(actor, registryRowIds, tx);
      for (const ref of refs) visible.add(ref.id);
    }
    // Проект и папка видны актору через видимость их проекта (секретные —
    // только участие/view_secret, тот же ридер, что у карточки проекта).
    const projectIds = new Set<string>();
    for (const record of records) {
      if (record.kind === 'project') projectIds.add(record.id);
      if (record.kind === 'node' && record.projectId !== null) projectIds.add(record.projectId);
    }
    if (projectIds.size > 0) {
      const refs = await this.projectsReader.refsFor(actor, [...projectIds]);
      const visibleProjects = new Set(refs.map((ref) => ref.id));
      for (const record of records) {
        if (record.kind === 'project' && visibleProjects.has(record.id)) visible.add(record.id);
        if (
          record.kind === 'node' &&
          record.projectId !== null &&
          visibleProjects.has(record.projectId)
        ) {
          visible.add(record.id);
        }
      }
    }
    return visible;
  }

  private async hostRow(
    host: ConditionHost,
    tx?: TransactionClient,
  ): Promise<ConditionRecordData | null> {
    if (host.kind === 'task') {
      const { records } = await this.tasks.conditionTasks({ kind: 'one', id: host.id }, tx);
      return records[0] ?? null;
    }
    if (host.kind === 'project') {
      // Проект-хозяин (#856): читается напрямую без межпроектной фильтрации видимости.
      return this.projects.conditionProject(host.id, tx);
    }
    if (host.kind === 'node') {
      // Папка-хозяин (#856): читается напрямую без межпроектной фильтрации видимости.
      return this.projects.conditionNode(host.id, tx);
    }
    if (host.kind === 'registry_row') {
      const row = this.registries
        ? await this.registries.record(host.id, { unrestricted: true }, tx)
        : null;
      if (row) return conditionRecordFromFormula(row);
      // После физического удаления (`registry_row_deleted`) используем снимок контекста из события.
      return host.snapshot ? conditionRecordFromSnapshot(host.id, host.snapshot) : null;
    }
    return this.letters.conditionLetter(host.id, tx);
  }

  /** Записи по ссылке из поля-ссылки (#635): вид цели — тип атрибута,
   *  значение — uuid; пустое/несовместимое поле — пустая выборка. Значение
   *  одно — выборка единичная, потолка не превышает. */
  private async refFieldRecords(
    hostRow: ConditionRecordData,
    field: string,
    tx?: TransactionClient,
  ): Promise<ConditionSelection> {
    const fieldId = customFieldIdOfKey(field);
    if (fieldId === null) return capSelection([]);
    const definitions = await this.registry.definitions({}, tx);
    const definition = definitions.find((entry) => entry.id === fieldId);
    if (!definition) return capSelection([]);
    const targetKind = REF_FIELD_KINDS[definition.type];
    if (!targetKind) return capSelection([]);
    const value = hostRow.values[fieldId];
    if (typeof value !== 'string') return capSelection([]);
    switch (targetKind) {
      case 'task':
        return this.tasks.conditionTasks({ kind: 'ids', ids: [value] }, tx);
      case 'letter': {
        const letter = await this.letters.conditionLetter(value, tx);
        return singleSelection(letter ? [letter] : []);
      }
      case 'project':
      case 'node':
        return singleSelection(
          await this.projects.conditionRecords(targetKind, [value], tx, {
            excludeSecretExceptProjectId: hostRow.kind === 'letter' ? null : hostRow.projectId,
          }),
        );
      case 'registry_row': {
        const row = this.registries
          ? await this.registries.record(value, { unrestricted: true }, tx)
          : null;
        return singleSelection(row ? [conditionRecordFromFormula(row)] : []);
      }
    }
  }
}
