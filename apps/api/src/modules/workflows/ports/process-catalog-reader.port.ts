import type { ProcessCategory, ProcessType, ProcessTypeRef } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Read-порт «Процессов» для модулей-владельцев сущностей (ADR-0012,
 * ADR-0024): гидратация типов и стадий в DTO, разрешение типа в маршрут с
 * проверкой категории/архива/скрытости, каталог стадий. Модуль-владелец
 * таблицы `process_types` / `workflows` / `workflow_stages` не трогает.
 */
export const PROCESS_CATALOG_READER = Symbol('PROCESS_CATALOG_READER');

/** Стадия маршрута в форме модуля-владельца (DTO `TaskStage` собирается им). */
export interface CatalogStage {
  id: string;
  workflowId: string;
  code: string | null;
  name: string;
  color: string;
  sortOrder: number;
  systemState: string;
  outcome: string | null;
  /** «Результат выдан» (#635). */
  resultIssued?: boolean;
  /** Поля «только чтение» на этом статусе (#557). */
  readOnlyFields?: string[];
  /** Стадии того же маршрута с переходом без обязательного окна (для массовой смены статуса, #1970). */
  bulkDirectFromStageIds?: string[];
  /** Стадии того же маршрута, откуда ведут только переходы с обязательным окном (#1970). */
  bulkFormOnlyFromStageIds?: string[];
  isInitial: boolean;
  archivedAt: Date | null;
}

/** Стадия в межтиповом каталоге (`GET /tasks/stages` без typeId). */
export interface CatalogStageWithType extends CatalogStage {
  typeId: string;
  typeName: string;
}

/** Минимальные флаги живой стадии (#435): перевод предикатов списков
 * (outcome / «результат выдан» / живость stage_id) в множества stage_id. */
export interface CatalogStageFlag {
  id: string;
  workflowId: string;
  /** Системный код стадии (например, `on_registration`, `ready_to_send`, `awaiting_close`, #465). */
  code?: string | null;
  sortOrder: number;
  systemState: string;
  outcome: string | null;
  resultIssued: boolean;
}

export interface ProcessCatalogReader {
  /** Тип по id (по умолчанию — системный «Стандартный») с маршрутом и
   *  опубликованной формой создания. `category` — ожидаемая категория
   *  сущности: тип чужой категории — 404 (задача не может идти по маршруту
   *  письма). `requireCreatable` — явный выбор типа при создании/смене.
   *  `actorId` — проверка доступа (#432, Р6): не видит тип — 403
   *  `PROCESS_TYPE_FORBIDDEN` с `reason: 'view'`, не может создавать —
   *  403 с `reason: 'not_creatable'`. Без `actorId` (внутренние вызовы, где
   *  доступ проверен выше) — прежнее поведение: скрытый тип — 409. */
  resolveType(
    typeId: string | undefined,
    opts: { category: ProcessCategory; requireCreatable?: boolean; actorId?: string },
  ): Promise<ProcessType>;

  /** Тип по id (живой или архивный) — настройки, смена типа, история. */
  typeById(id: string): Promise<ProcessType | null>;

  /** Категория типа процесса по id в активной транзакции (без лишних чтений мимо `tx`). */
  typeCategoryById?(id: string, tx?: TransactionClient): Promise<ProcessCategory | null>;

  /** Живой тип по системному коду (`letter-incoming`) — системные приёмы
   *  (#56: поллер почты создаёт письма типом по умолчанию, без пользователя).
   *  Чужая категория или архив — null. */
  resolveTypeByCode(code: string, opts: { category: ProcessCategory }): Promise<ProcessType | null>;

  /** Ссылки на типы пачкой (гидратация строк DTO). `live` — только живые:
   *  привязка атрибута к архивному типу — мёртвая настройка (#432). */
  typeRefs(ids: readonly string[], opts?: { live?: boolean }): Promise<ProcessTypeRef[]>;

  /** Живые стадии маршрута по порядку (выбор стадии при создании/смене типа). */
  liveStages(workflowId: string, tx?: TransactionClient): Promise<CatalogStage[]>;

  /** Стадии по id пачкой, включая архивные (гидратация DTO: история живёт). */
  stagesByIds(ids: readonly string[], tx?: TransactionClient): Promise<CatalogStage[]>;

  /** Живая стадия по id (цель переноса, смена типа); архивная — null. */
  findLiveStage(stageId: string, tx?: TransactionClient): Promise<CatalogStage | null>;

  /** Берёт `FOR SHARE` на маршруте в активной транзакции и возвращает живую стадию
   *  `preferredStageId` (или актуальную начальную `isInitial`, если `fallbackToInitial === true`).
   *  Сериализует создание/смену типа сущности с параллельной публикацией маршрута. */
  lockWorkflowAndStage?(
    tx: TransactionClient,
    workflowId: string,
    preferredStageId: string,
    fallbackToInitial?: boolean,
  ): Promise<CatalogStage | null>;

  /** Стадии одного типа (с typeId/typeName) или всех живых типов категории —
   *  межтиповой фильтр «Тип · Статус»; счётчики считает модуль-владелец.
   *  `viewerId` — только видимые смотрящему типы (#432, Р6): каталог стадий
   *  не раскрывает названия невидимых типов. */
  stagesCatalog(opts: {
    typeId?: string;
    category: ProcessCategory;
    viewerId?: string;
  }): Promise<CatalogStageWithType[]>;

  /** Живые стадии всех живых типов категории одним набором (#435):
   *  предикаты списков (outcome / result_issued / stage_is) переводятся в
   *  множества stage_id по этим флагам. Имена/цвета не нужны — только
   *  системные флаги, один запрос на категорию. */
  liveStageFlags(category: ProcessCategory): Promise<CatalogStageFlag[]>;

  /** Наборы типов задач с ограниченной видимостью для смотрящего (#437,
   *  ADR-0042 п.11): `restrictedTypeIds` — типы в режиме `restricted`, где у
   *  пользователя нет выбранной роли и он не администратор (ветки открытого
   *  проекта и `task.view_all` закрыты); `allowedRestrictedTypeIds` — типы в
   *  режиме `restricted`, где у пользователя есть выбранная роль или права
   *  администратора (видит все неконфиденциальные задачи типа). */
  taskVisibilityScope?(userId: string, tx?: TransactionClient): Promise<TaskTypeVisibilityScope>;

  /** Все типы задач (включая архивные) с `taskVisibility: 'restricted'` (#437):
   *  используется фоновыми агрегатами формул без актора, чтобы приватные задачи
   *  не утекали в общие хранимые ячейки открытых проектов. */
  restrictedTaskTypeIds?(): Promise<string[]>;

  /** Все типы задач (включая архивные) с ограниченной видимостью ИЛИ ограниченным `access.view` (#469). */
  nonPublicTaskTypeIds?(): Promise<string[]>;

  /** Виден ли тип процесса пользователю по `config.access.view` (#432/#437). */
  isTypeVisibleFor?(typeId: string, userId: string): Promise<boolean>;

  /** Архивные типы задач (`archivedAt != null`), видимые пользователю по `config.access.view` (W3-29). */
  archivedVisibleTaskTypeIds?(userId: string): Promise<string[]>;

  /** Сопоставление id стадий задач со всеми id типов процессов их маршрута (1:N, включая архивные, #469). */
  taskTypeIdsByStageIds?(stageIds: readonly string[]): Promise<Map<string, string[]>>;

  /** Доступен ли шаблон задачи редактору (без `workflow.manage`: `view`+`create` на тип + реестры в формулах). */
  canUseTaskTemplate?(
    templateId: string,
    actor: { id: string; permissions: readonly string[] },
    tx?: TransactionClient,
  ): Promise<boolean>;

  /** Доступен ли тип задачи редактору схемы проекта (без `workflow.manage`: `view`/`create`/`restricted`, #38). */
  canUseTaskTypeInScheme?(
    typeId: string,
    actor: { id: string; permissions: readonly string[] },
    requireCreate: boolean,
  ): Promise<boolean>;

  /** Идентификаторы живых переходов и действий маршрута (для проверки связей схемы проекта, #38). */
  workflowButtonsOf?(
    workflowId: string,
    tx?: TransactionClient,
  ): Promise<{ transitionIds: string[]; actionIds: string[] }>;
}

/** Срез видимости задач по типам для конкретного пользователя (#437). */
export interface TaskTypeVisibilityScope {
  restrictedTypeIds: string[];
  allowedRestrictedTypeIds: string[];
}
