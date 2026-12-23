import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import type { FormulaHostKind, FormulaNode } from '@nodus/contracts';
import { FORMULA_LIMITS } from '@nodus/contracts';
import type { FormulaRecord, FormulaResolver } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { DictionaryItemRef } from '../../dictionaries/ports/dictionary-reader.port.js';
import {
  EMPLOYEE_FORMULA_VALUES,
  type EmployeeFormulaRecord,
  type EmployeeFormulaValues,
} from '../../directory/ports/employee-formula-values.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import {
  REGISTRY_FORMULA_VALUES,
  type RegistryFormulaValues,
} from '../../registries/ports/registry-formula-values.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import {
  RECORD_VALUES_READER,
  type FormulaRecordData,
  type RecordReadOptions,
  type RecordValuesReader,
} from '../ports/record-values.port.js';
import type { FormulaPreviewOverride } from '../ports/formula-cells.port.js';
import { FORMULA_ENGINE, type FormulaEngine } from '../ports/formula-engine.port.js';
import { buildDepKeys, type FormulaDepKey } from './formula-dep-keys.js';
import { preloadEmployeeSources } from './formula-context.employees.js';
import {
  collectContextRecords,
  companyRecord,
  createFormulaResolver,
  filterVisibleParent,
  neededSources,
  resolveRefSource,
} from './formula-context.helpers.js';
import {
  folderChainOf,
  isSyntheticHostVisible,
  nearestFolderOf,
  preloadRegistryLookups,
  resolveNodeTasksAt,
  withOverride,
} from './formula-context.registries.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';
import { FormulaValuesService } from './formula-values.service.js';

/** Служебный нулевой UUID системного актора: не считается живым сотрудником для `current_user`. */
export const NIL_ACTOR_ID = '00000000-0000-0000-0000-000000000000';

/** Собранный контекст вычисления: резолвер движка + зависимости + хост. */
export interface FormulaContext {
  resolver: FormulaResolver;
  host: FormulaRecordData;
  /** Идентификатор действующего пользователя (отдельно от `visibilityActor` при `trustHost: true`). */
  actingUserId?: string;
  /** Ключи formula_deps: что должно измениться для пересчёта (Р4). */
  depKeys: FormulaDepKey[];
  /** Выборка агрегата превысила лимит записей (Р13 `selection_limit`). */
  overflowed: boolean;
  /** Конкретные источники выборки, превысившие лимит (BIZ-12: изоляция per-slot). */
  overflowedSources?: ReadonlySet<string>;
  /** Формула места хоста для атрибута (Р6): null — у привязки формулы нет. */
  placeFormula(fieldId: string): FormulaNode | null;
}

/** Кэш источников на одну операцию (#632, Р6 + PERF-02): список из N записей
 *  читает проект/срез папок/справочники/ВПР/активность пользователей один раз. */
export interface FormulaContextCache {
  records: Map<string, Promise<FormulaRecordData | null>>;
  nodes: Map<string, Promise<FormulaRecordData[]>>;
  items: Map<string, DictionaryItemRef>;
  registryLookups?: Map<string, Promise<{ rows: FormulaRecordData[]; overflowed: boolean }>>;
  dictionaryItems?: Map<string, Promise<DictionaryItemRef[]>>;
  activeUsers?: Map<string, boolean>;
  /** Кэш профилей сотрудников на время операции (1 батч-запрос без N+1, #1808 Р4). */
  employees?: Map<string, EmployeeFormulaRecord | null>;
}

export function createFormulaCache(): FormulaContextCache {
  return {
    records: new Map(),
    nodes: new Map(),
    items: new Map(),
    registryLookups: new Map(),
    dictionaryItems: new Map(),
    activeUsers: new Map(),
    employees: new Map(),
  };
}

export interface FormulaContextArgs {
  hostKind: FormulaHostKind;
  hostId: string;
  asts: readonly FormulaNode[];
  snapshot: FormulaRegistrySnapshot;
  /** Пользовательский путь (evaluate): невидимый хост = null (Р7). */
  actor?: ProjectActor;
  /** Доверенный системный хост (правила автоматизации #448, вложенные шаги `for_each`):
   *  сама запись-хозяин читается без фильтра прав на хост, а все внешние источники
   *  (родитель, связи, ссылки, ВПР) остаются под строгой фоновой изоляцией. */
  trustHost?: boolean;
  /** Dry-run переноса (move-preview): подмена места без записи в БД. */
  override?: FormulaPreviewOverride;
  /** Синтетический хост (префилл создания, Р12): записи ещё нет — контекст
   *  задаёт место (проект/папка/родитель), значения пустые. */
  hostData?: FormulaRecordData;
}

/**
 * Сборка контекста формулы (#632, Р6/Р7): батч-чтение источников (запись,
 * родитель, проект, срез папок, связанные, компания) и единственная точка
 * фильтрации видимости — резолверы портов. Движок не умеет читать мимо
 * резолвера, поэтому правила Р7 не обходятся ни одним путём вычисления:
 * PUT/evaluate/пересчёт/формула типа/префилл окна.
 */
@Injectable()
export class FormulaContextService {
  constructor(
    @Inject(RECORD_VALUES_READER) private readonly reader: RecordValuesReader,
    @Inject(FORMULA_ENGINE) private readonly engine: FormulaEngine,
    private readonly values: FormulaValuesService,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_FORMULA_VALUES))
    private readonly registries?: RegistryFormulaValues,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registryReader?: RegistryReader,
    @Optional()
    @Inject(forwardRef(() => EMPLOYEE_FORMULA_VALUES))
    private readonly employeeValues?: EmployeeFormulaValues,
  ) {}

  /** Контекст хоста; null — записи нет или она не видна актору (404). */
  async build(
    args: FormulaContextArgs,
    tx?: TransactionClient,
    cache: FormulaContextCache = createFormulaCache(),
  ): Promise<FormulaContext | null> {
    const { hostKind, hostId, asts, snapshot, actor, trustHost, override } = args;
    // Разделяем видимость источников (`visibilityActor`) и личность актёра (`actingUserId`, #1808 Р3):
    // при `trustHost: true` (шаги автоматизации, действия папок) сама запись-хост и связанные
    // источники остаются под строгой фоновой изоляцией, но действующий пользователь не теряется.
    const visibilityActor = trustHost ? undefined : actor;
    const actingUserId = actor && actor.id !== NIL_ACTOR_ID ? actor.id : undefined;
    // Опции выборок агрегатов (A7-1): актор нужен порту — у безпроектного
    // (личного) хоста выборка сужается до его зоны видимости.
    const selection: RecordReadOptions | undefined = visibilityActor
      ? { actor: visibilityActor }
      : undefined;
    const loaded =
      args.hostData ?? (await this.record(hostKind, hostId, visibilityActor, tx, cache, true));
    if (!loaded) return null;
    if (args.hostData && visibilityActor) {
      const visible = await isSyntheticHostVisible(
        loaded,
        visibilityActor,
        { record: this.record.bind(this), registryReader: this.registryReader },
        tx,
        cache,
      );
      if (!visible) return null;
    }
    const host = withOverride(loaded, override);

    const deps = asts.flatMap((ast) => this.engine.extractDeps(ast));
    const needed = neededSources(deps);

    const projectId = hostKind === 'project' ? host.id : host.projectId;
    const project =
      hostKind === 'project'
        ? host
        : projectId
          ? await this.record('project', projectId, undefined, tx, cache)
          : null;

    const nodes =
      needed.folders || needed.nodeTasks
        ? new Map(
            (projectId ? await this.projectNodes(projectId, tx, cache) : []).map((node) => [
              node.id,
              withOverride(node, override),
            ]),
          )
        : new Map<string, FormulaRecordData>();

    // SEC-08: передаём visibilityActor, чтобы задачи ограниченных типов проверялись через visibleTasksWhere.
    const parent =
      needed.parent && host.parentId
        ? await this.record('task', host.parentId, visibilityActor, tx, cache)
        : null;

    const overflowedSources = new Set<string>();
    const related = new Map<string, FormulaRecordData[]>();
    if (needed.subtasks) {
      const rows = await this.reader.subtasks(host.id, selection, tx);
      if (rows.length > FORMULA_LIMITS.selection) overflowedSources.add('subtasks');
      related.set('subtasks', rows);
    }
    if (needed.nodeTasks) {
      const nodeId = hostKind === 'node' ? host.id : host.nodeId;
      const folder = nodeId ? nodes.get(nodeId) : undefined;
      // Папка обязана принадлежать проекту хоста: аномальный nodeId из
      // чужих данных не должен приносить задачи чужого проекта (Р7).
      if (nodeId && folder) {
        // Задачи папки фильтруются проектом самой папки (A7-2): узел и его
        // задачи обязаны жить в одном проекте.
        const rows = await resolveNodeTasksAt(
          nodeId,
          folder.projectId,
          override,
          { nodeTasks: this.reader.nodeTasks.bind(this.reader), record: this.record.bind(this) },
          tx,
          cache,
        );
        if (rows.length > FORMULA_LIMITS.selection) overflowedSources.add('node_tasks');
        related.set('node_tasks', rows);
      }
    }
    for (const dep of deps) {
      if (dep.kind !== 'related' || dep.selector !== 'relations') continue;
      if (!dep.relation || !dep.direction || host.kind !== 'task') continue;
      // Связи: каждая пара вид+направление — своя выборка и свой ключ (Р2):
      // формула может агрегировать несколько видов связей сразу.
      const key = `relations:${dep.relation}:${dep.direction}`;
      if (related.has(key)) continue;
      const rows = await this.reader.relatedTasks(
        host.id,
        dep.relation,
        dep.direction,
        selection,
        tx,
      );
      if (rows.length > FORMULA_LIMITS.selection) overflowedSources.add(key);
      related.set(key, rows);
    }

    // Профили сотрудников (`current_user`, `record_user`, одиночные `ref_field(user)`, #1808 Р4) —
    // загружаем одним батчем ДО загрузки `enum`-справочников.
    cache.employees ??= new Map();
    const employees = await preloadEmployeeSources({
      employeeValues: this.employeeValues,
      host,
      actingUserId,
      needed,
      deps,
      snapshot,
      employeeCache: cache.employees,
      tx,
    });

    // Цели атрибутов-ссылок — предзагружаем ДО пачки справочников (иначе
    // enum/multienum у целевой записи не попадут в items и отдадутся UUID).
    const refCache = new Map<number, FormulaRecordData | null>();
    const refRecord = async (number: number): Promise<FormulaRecordData | null> => {
      if (employees.refEmployeeCache.has(number)) return null;
      const cached = refCache.get(number);
      if (cached !== undefined) return cached;
      const target = await resolveRefSource(
        host,
        number,
        snapshot,
        tx,
        cache,
        this,
        visibilityActor,
      );
      refCache.set(number, target);
      return target;
    };
    if (needed.refs) {
      for (const dep of deps) {
        // Системное поле цели ссылки (`{Ссылка · Название}`) тоже требует
        // предзагрузки цели — иначе резолвер всегда отдаёт null (Р2).
        if ((dep.kind === 'ref' || dep.kind === 'system') && dep.refField !== undefined) {
          await refRecord(dep.refField);
        }
      }
    }

    // Строки реестров для узлов ВПР (`registry_lookup`, #636) — предзагружаем
    // ДО `loadItems`, переиспользуя общий `cache` страницы (PERF-02).
    const { cache: registryLookupCache, overflowedKeys } = await preloadRegistryLookups(
      this.registries,
      deps,
      hostKind,
      host,
      visibilityActor,
      tx,
      cache,
    );
    for (const key of overflowedKeys) overflowedSources.add(key);
    const overflowed = overflowedSources.size > 0;

    const company = companyRecord(snapshot);

    // Фильтруем родителя один раз ДО загрузки справочников, чтобы скрытые
    // справочные значения не попадали в общий `cache.items` (Р7 + SEC-08).
    const visibleParentRow = filterVisibleParent(parent, host, Boolean(visibilityActor));

    // Справочники — одной пачкой по всем записям, которые увидят формулы
    // (включая предзагруженные цели атрибутов-ссылок и строки реестров ВПР).
    const records = collectContextRecords({
      host,
      project,
      parent: visibleParentRow,
      nodes,
      related,
      registryLookupCache,
      refCache,
      company,
      employees: employees.all,
    });
    const items = await this.values.loadItems(records, snapshot.byId, tx, cache.items);

    const toRecord = (data: FormulaRecordData | null): FormulaRecord | null =>
      data ? this.values.toRecord(data, snapshot.byNumber, items) : null;
    const toEmployeeRecord = (data: EmployeeFormulaRecord | null): FormulaRecord | null =>
      data ? this.values.toRecord(data, snapshot.byNumber, items) : null;
    const hostRecord = this.values.toRecord(host, snapshot.byNumber, items);

    const chainOf = (kindId: string) => folderChainOf(hostKind, host, nodes, kindId);
    const nearestFolder = (kindId: string) => nearestFolderOf(hostKind, host, nodes, kindId);

    const resolver = createFormulaResolver({
      hostRecord,
      visibleParent: () => visibleParentRow,
      nearestFolder,
      chainOf,
      project,
      company: this.values.toRecord(company, snapshot.byNumber, items),
      refCache,
      refEmployeeCache: employees.refEmployeeCache,
      currentUser: employees.currentUser,
      recordUsers: employees.recordUsers,
      related,
      registryLookupCache,
      toRecord,
      toEmployeeRecord,
    });

    return {
      resolver,
      host,
      ...(actingUserId ? { actingUserId } : {}),
      depKeys: buildDepKeys({
        host,
        hostKind,
        project,
        nodes,
        parent: visibleParentRow,
        related,
        asts,
        deps,
        snapshot,
      }),
      overflowed,
      overflowedSources,
      placeFormula: (fieldId: string) =>
        host.placeId
          ? (snapshot.bindingFormulas
              .get(host.placeId)
              ?.find((entry) => entry.definitionId === fieldId)?.ast ?? null)
          : null,
    };
  }

  /** Запись-источник с кэшем операции: один проект/родитель на страницу.
   *  Флаг `asHost` разделяет кэш чтения самого хоста и внешнего `ref_field`. */
  async record(
    kind: FormulaHostKind,
    id: string,
    actor: ProjectActor | undefined,
    tx: TransactionClient | undefined,
    cache: FormulaContextCache,
    asHost = false,
    refHost?: RecordReadOptions['refHost'],
  ): Promise<FormulaRecordData | null> {
    const refKey = refHost ? `${refHost.kind}:${refHost.id}` : '-';
    const key = `${kind}:${id}:${actor?.id ?? '-'}:${asHost ? 'h' : 's'}:${refKey}`;
    const cached = cache.records.get(key);
    if (cached) return cached;
    const opts: RecordReadOptions | undefined =
      actor || asHost || refHost
        ? {
            ...(actor ? { actor } : {}),
            ...(asHost ? { asHost: true } : {}),
            ...(refHost ? { refHost } : {}),
          }
        : undefined;
    const promise = this.reader.record(kind, id, opts, tx);
    cache.records.set(key, promise);
    return promise;
  }

  private async projectNodes(
    projectId: string,
    tx: TransactionClient | undefined,
    cache: FormulaContextCache,
  ): Promise<FormulaRecordData[]> {
    const cached = cache.nodes.get(projectId);
    if (cached) return cached;
    const promise = this.reader.projectNodes(projectId, tx);
    cache.nodes.set(projectId, promise);
    return promise;
  }
}
