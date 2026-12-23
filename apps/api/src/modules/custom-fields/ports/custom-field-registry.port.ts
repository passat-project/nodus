import type { InjectionToken } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import type {
  CustomFieldDefinition,
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';

/**
 * Порт реестра кастомных атрибутов для модулей-владельцев сущностей
 * (#431, ADR-0029, Р2). Владелец (tasks, письма, проекты, контрагенты)
 * НЕ читает `field_definitions` и НЕ валидирует значения сам: он зовёт
 * `prepareCreate`/`prepareUpdate` и пишет полученный JSONB в свою колонку.
 * Одна точка динамической валидации (I7) — здесь, а не в каждом модуле.
 *
 * Порядок в `changes` — порядок ключей патча; значения — уже проверенные
 * (тип, активные ссылки).
 */
export const CUSTOM_FIELD_REGISTRY: InjectionToken = 'CUSTOM_FIELD_REGISTRY';

/** Изменение значения для события `task.updated.customFieldChanges` (Р12). */
export interface RegistryFieldChange {
  fieldId: string;
  from: CustomFieldValue | null;
  to: CustomFieldValue | null;
}

/** Безопасная пара «подпись атрибута + значение» для поисковой проекции (#1395). */
export interface SearchableCustomAttr {
  label: string;
  value: string;
}

/** Извлечённые безопасные кастомные атрибуты для `keywords` и `payload.attrs` поиска (#1395). */
export interface SearchableCustomAttrsResult {
  keywords: string;
  attrs: SearchableCustomAttr[];
}

/**
 * Место сущности — критерий скопинга реестра (Р3 #631): тип процесса
 * (задачи/письма), тип проекта или вид папки. Реестр отдаёт только
 * атрибуты, привязанные к этому месту («Где используется»); XOR с пустым —
 * весь реестр (старые вызовы). Отдельной ветки `fieldIds` больше нет:
 * привязка вида папки — та же строка `field_bindings`.
 *
 * `{kind:'employee'}` (#814) — не место привязки, а вид значения: атрибуты
 * сотрудников действуют на всех сразу и привязок не имеют. id у него нет.
 */
export type RegistryTarget =
  | {
      kind: 'process_type' | 'project_type' | 'node_kind' | 'registry_kind' | 'resource_type';
      id: string;
    }
  | { kind: 'employee' };

/** Записываемое место (слоты форм бывают только у типов/видов). */
export type PlaceTarget = Exclude<RegistryTarget, { kind: 'employee' }>;

export interface RegistryScoping {
  target?: RegistryTarget;
}

export interface PrepareCreateArgs extends RegistryScoping {
  /** Значения, пришедшие от клиента (могут быть неполными). */
  input: CustomFieldValues;
  /** Автор сущности — источник умолчания «подразделение автора» (Р5). */
  authorId: string;
  /** Актёр запроса (#52, Р5 #631): значения-ссылки на записи проверяются
   *  на видимость актёру (скрытая цель = несуществующая). */
  actor: ProjectActor;
  /** Системная запись шагом процесса: проверяется существование цели-ссылки
   *  и принадлежность реестру без фильтрации по правам актора (#636). */
  trusted?: boolean;
  /** Точечный список атрибутов, для которых разрешена системная проверка
   *  существования цели-ссылки (формульные значения и `saveToField`); остальные
   *  поля проверяются строго по видимости `actor` (#636). */
  trustedFieldIds?: ReadonlySet<string>;
}

export interface PrepareUpdateArgs extends RegistryScoping {
  /** Текущие значения сущности (JSONB как есть). */
  current: CustomFieldValues;
  /** Патч: `null` удаляет ключ; непустые — проверяются. */
  patch: Record<string, CustomFieldValue | null>;
  /** Актёр запроса (#52, Р5 #631): проверка видимости значений-ссылок. */
  actor: ProjectActor;
  /** Системная запись (#632, Р4): значение формулы уже отфильтровано Р7 на
   *  источниках — повторная проверка видимости актёром-системой невозможна
   *  (у пересчёта нет пользователя). Тип и активность ссылок проверяются. */
  trusted?: boolean;
  /** Точечный список атрибутов с системной проверкой существования ссылки (#636). */
  trustedFieldIds?: ReadonlySet<string>;
}

/** Что читать из реестра: без `target` — весь реестр записей; `includeEmployeeOnly` — включая employee-only (#1808 Р2). */
export interface RegistryQuery extends RegistryScoping {
  /** Включать определения, привязанные только к карточке сотрудника (для проверки формул на публикации). */
  includeEmployeeOnly?: boolean;
  /** Гидрировать сводки счётчиков (`numbering`) — нужно только при публикации маршрута. */
  includeNumbering?: boolean;
}

export interface CustomFieldRegistry {
  /** Определения (весь реестр или место сущности). Порядок — карточки. */
  definitions(opts?: RegistryQuery, tx?: TransactionClient): Promise<CustomFieldDefinition[]>;

  /** Advisory-лок реестра (#646): мутации форм места берут его ДО чтения
   *  определений, чтобы конкурентное удаление атрибута не дало FK-ошибку
   *  (`P2003` → 400) вместо 404/422. Порядок локов — реестр → формы места. */
  lockRegistry(tx: TransactionClient): Promise<void>;

  /** Создание сущности: умолчания (невалидные пропускаются) + ввод
   *  (явное значение важнее) + проверка. Ошибка — 422 со списком полей. */
  prepareCreate(args: PrepareCreateArgs, tx?: TransactionClient): Promise<CustomFieldValues>;

  /** Правка: `null` удаляет ключ, проверяются ТОЛЬКО изменённые значения. */
  prepareUpdate(
    args: PrepareUpdateArgs,
    tx?: TransactionClient,
  ): Promise<{ next: CustomFieldValues; changes: RegistryFieldChange[] }>;

  /** Ссылки для показа значений детали (Р6): имена, аватары, архивность.
   *  actor (#52, Р5 #631): невидимые цели — name null. */
  refs(
    values: CustomFieldValues,
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<CustomFieldRef[]>;

  /** Ссылки пачкой по списку карт значений (#556, Р4): срез структуры
   *  проекта отдаёт значения всех папок одним набором ссылок (О2) — одна
   *  пачка запросов на вид ссылки вместо N+1 по папкам. Дедуп `kind:id`. */
  refsMany(
    valuesList: readonly CustomFieldValues[],
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<CustomFieldRef[]>;

  /** Слот формы места — привязка (Р3/Р10 #631): запись формы вида/типа
   *  добавляет привязки для слотов и снимает их только для СНЯТЫХ слотов
   *  (`removedFieldIds`). Привязка без слота законна — миграция сеет
   *  системные поля на все места, а диалог атрибута привязывает без слота;
   *  полная замена набора слотов снесла бы такие привязки (#646).
   *  project_type | node_kind — у типов процессов форм-слотов нет (окно
   *  создания живёт в маршруте). */
  syncPlaceBindings(
    target: PlaceTarget,
    fieldIds: readonly string[],
    removedFieldIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<void>;

  /** Идемпотентная допривязка системных атрибутов каталога (#464): работает
   *  для любого `RegistryTarget` (включая `process_type`), ничего не удаляет. */
  ensureBindings?(
    target: RegistryTarget,
    fieldIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<void>;

  /** Идемпотентная допривязка атрибутов каталога с опциональными `numberOnCreate`
   *  и `defaultFormula` (#557): не перезаписывает уже настроенную формулу. */
  ensureBindingConfigs?(
    target: RegistryTarget,
    configs: readonly {
      fieldId: string;
      numberOnCreate?: boolean;
      defaultFormula?: unknown;
    }[],
    tx?: TransactionClient,
  ): Promise<void>;

  /** Копирует привязки места вместе с `defaultFormula` и `numberOnCreate` при копировании типа. */
  copyPlaceBindings?(from: PlaceTarget, to: PlaceTarget, tx?: TransactionClient): Promise<void>;

  /** Создаёт (или переиспользует существующий типа `user`) атрибут сотрудника и привязывает к месту (#38 п.13). */
  createUserFieldForPlace?(
    args: { name: string; target: PlaceTarget; actorId: string },
    tx: TransactionClient,
  ): Promise<CustomFieldDefinition>;

  /**
   * Извлекает безопасные не-ссылочные кастомные атрибуты пачкой для индексации в поиске (#1395).
   * Белый список типов: `text`, `counter`, `number`, `money`, `link`, `enum`, `multienum`.
   * Ссылочные типы (`project`, `task`, `letter`, `user`, `department`, `counterparty`, `node`, `registry_row`)
   * строго исключаются, чтобы в поисковую проекцию не утекали названия скрытых сущностей.
   */
  extractSearchableAttrs?(
    valuesList: readonly CustomFieldValues[],
    tx?: TransactionClient,
  ): Promise<SearchableCustomAttrsResult[]>;
}

/** Приводит JSONB-поле сущности к безопасному словарю `CustomFieldValues` (#1395). */
export function asCustomFieldValues(raw: unknown): CustomFieldValues {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as CustomFieldValues;
}

/**
 * Лениво разрешает `CUSTOM_FIELD_REGISTRY` через `ModuleRef` (без циклического DI
 * между модулями-владельцами и `CustomFieldsPortsModule`) и извлекает безопасные
 * поисковые атрибуты пачкой (#1395).
 */
export async function extractSearchableAttrsViaModuleRef(
  moduleRef: ModuleRef | undefined,
  rawValuesList: readonly unknown[],
): Promise<SearchableCustomAttrsResult[]> {
  const empty = (): SearchableCustomAttrsResult[] =>
    rawValuesList.map(() => ({ keywords: '', attrs: [] }));
  if (!moduleRef || rawValuesList.length === 0) return empty();
  let registry: CustomFieldRegistry | undefined;
  try {
    registry = moduleRef.get<CustomFieldRegistry>(CUSTOM_FIELD_REGISTRY, { strict: false });
  } catch {
    return empty();
  }
  if (!registry?.extractSearchableAttrs) return empty();
  return registry.extractSearchableAttrs(rawValuesList.map(asCustomFieldValues));
}
