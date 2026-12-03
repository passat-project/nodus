import { Inject, Injectable } from '@nestjs/common';
import type {
  AuthUser,
  CustomFieldDefinition,
  CustomFieldRef,
  CustomFieldValue,
  RegistryRow,
  UserRef,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import type { RegistryRecord } from './registries.repository.js';
import type { RegistryRowRecord } from './registry-rows.repository.js';

/** Вычисляет человекочитаемую подпись строки реестра (для ссылок, пикеров и поиска). */
export function computeRegistryRowDisplayTitle(
  registry: Pick<RegistryRecord, 'titleFieldId' | 'name'>,
  customFields: Record<string, CustomFieldValue>,
  definitions: readonly CustomFieldDefinition[],
  rowId: string,
): string {
  const byId = new Map(definitions.map((d) => [d.id, d]));
  const parts: string[] = [];

  if (registry.titleFieldId) {
    const val = customFields[registry.titleFieldId];
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
    if (typeof val === 'number') return String(val);
  }

  const counterDef = definitions.find((d) => d.type === 'counter');
  if (counterDef) {
    const v = customFields[counterDef.id];
    if (typeof v === 'string' && v.trim().length > 0) parts.push(v.trim());
  }
  const textDef = definitions.find(
    (d) => (d.type === 'text' || d.type === 'long_text') && d.id !== counterDef?.id,
  );
  if (textDef) {
    const v = customFields[textDef.id];
    if (typeof v === 'string' && v.trim().length > 0) {
      parts.push(v.trim().slice(0, 80));
    }
  }
  if (parts.length > 0) return parts.join(' · ');

  for (const [fieldId, val] of Object.entries(customFields)) {
    if (!byId.has(fieldId)) continue;
    if (typeof val === 'string' && val.trim().length > 0) return val.trim().slice(0, 80);
    if (typeof val === 'number') return String(val);
  }
  return `${registry.name} #${rowId.slice(0, 8)}`;
}

/** Собирает id ссылок, реально встречающихся в значениях одной строки, для фильтрации общего пула refs. */
function collectRowRefIds(values: Record<string, CustomFieldValue>): Set<string> {
  const ids = new Set<string>();
  for (const val of Object.values(values)) {
    if (typeof val === 'string') {
      ids.add(val);
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string') ids.add(item);
      }
    }
  }
  return ids;
}

/**
 * Гидратор DTO строк реестра (#636):
 * - батчево вычисляет свежие формулы колонок через `FORMULA_CELLS.stateFor`
 *   (колонка-формула «из записи по ссылке» всегда свежая без правки строки!);
 * - гидрирует контекст (`project`, `node`, `task`) строго по видимости актора;
 * - батчево гидрирует `customFieldRefs` через `CUSTOM_FIELD_REGISTRY.refsMany` (без N+1!).
 */
@Injectable()
export class RegistryRowsHydrator {
  constructor(
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly cfRegistry: CustomFieldRegistry,
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
  ) {}

  async hydrateMany(
    user: AuthUser,
    registry: RegistryRecord,
    rows: readonly RegistryRowRecord[],
    definitions: readonly CustomFieldDefinition[],
    tx?: TransactionClient,
  ): Promise<RegistryRow[]> {
    if (rows.length === 0) return [];

    const userIds = new Set<string>();
    const projectIds = new Set<string>();
    const taskIds = new Set<string>();
    const places = new Map<string, string | null>();
    for (const row of rows) {
      userIds.add(row.createdBy);
      if (row.voidedById) userIds.add(row.voidedById);
      if (row.projectId) projectIds.add(row.projectId);
      if (row.taskId) taskIds.add(row.taskId);
      places.set(row.id, registry.id);
    }

    const [userRefs, projectRefs, taskRefs, visibleTasks, formulaStates] = await Promise.all([
      this.profiles.findRefs([...userIds], tx),
      projectIds.size > 0 ? this.projects.refsFor(user, [...projectIds]) : Promise.resolve([]),
      taskIds.size > 0 ? this.tasks.refs([...taskIds]) : Promise.resolve([]),
      taskIds.size > 0
        ? this.tasks.visibleForMany([...taskIds], user)
        : Promise.resolve(new Set<string>()),
      this.formulaCells.stateFor(
        'registry_row',
        rows.map((r) => r.id),
        tx,
        places,
      ),
    ]);

    const userMap = new Map<string, UserRef>(userRefs.map((u) => [u.id, u]));
    const projectMap = new Map(projectRefs.map((p) => [p.id, p]));
    const taskMap = new Map(
      taskRefs.filter((t) => visibleTasks.has(t.id) && !t.deleted).map((t) => [t.id, t]),
    );

    // Сливаем сохранённые значения и свежие формулы привязок/ячеек.
    const mergedList: Record<string, CustomFieldValue>[] = rows.map((row) => {
      const base = (row.customFields ?? {}) as Record<string, CustomFieldValue>;
      const state = formulaStates.get(row.id);
      if (!state) return base;
      const merged: Record<string, CustomFieldValue> = { ...base };
      for (const [fid, val] of Object.entries(state.values)) {
        if (val !== null && val !== undefined) merged[fid] = val as CustomFieldValue;
        else delete merged[fid];
      }
      return merged;
    });

    // Одна пачка гидратации ссылок на всю страницу (без N+1).
    const allRefs = await this.cfRegistry.refsMany(mergedList, user, tx);
    const refsById = new Map<string, CustomFieldRef[]>();
    for (const ref of allRefs) {
      const list = refsById.get(ref.id) ?? [];
      list.push(ref);
      refsById.set(ref.id, list);
    }

    return rows.map((row, idx) => {
      const cf = mergedList[idx]!;
      const rowRefIds = collectRowRefIds(cf);
      const rowRefs: CustomFieldRef[] = [];
      for (const rid of rowRefIds) {
        const matched = refsById.get(rid);
        if (matched) rowRefs.push(...matched);
      }

      const createdBy: UserRef = userMap.get(row.createdBy) ?? {
        id: row.createdBy,
        displayName: '',
        avatarUrl: null,
      };
      const voidedBy: UserRef | null = row.voidedById
        ? (userMap.get(row.voidedById) ?? {
            id: row.voidedById,
            displayName: '',
            avatarUrl: null,
          })
        : null;
      const proj = row.projectId ? projectMap.get(row.projectId) : undefined;
      const task = row.taskId ? taskMap.get(row.taskId) : undefined;
      const formulaState = formulaStates.get(row.id);

      return {
        id: row.id,
        registryId: row.registryId,
        projectId: row.projectId,
        nodeId: row.nodeId,
        taskId: row.taskId,
        letterId: row.letterId,
        context: {
          project: proj ? { id: proj.id, name: proj.name } : null,
          node: row.nodeId ? { id: row.nodeId, name: '' } : null,
          task: task ? { id: task.id, number: task.number ?? 0, title: task.name } : null,
          letter: null,
        },
        customFields: cf,
        customFieldRefs: rowRefs,
        ...(formulaState && Object.keys(formulaState.formulas).length > 0
          ? { customFieldFormulas: formulaState.formulas }
          : {}),
        displayTitle: computeRegistryRowDisplayTitle(registry, cf, definitions, row.id),
        createdBy,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        voidedAt: row.voidedAt ? row.voidedAt.toISOString() : null,
        voidedBy,
        voidReason: row.voidReason,
      };
    });
  }
}
