import type {
  DeciderSource,
  FormLock,
  NumberHostKind,
  PressEntryState,
  ProjectRole,
  TransitionBlockReason,
  TransitionFormInput,
  TransitionWindowAccess,
  WorkflowActorRole,
  WorkflowDeciderFacts,
} from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';

/**
 * Порт адаптера сущности для движка «Процессов» (ADR-0024, паттерн
 * contributors ADR-0012). Модуль-владелец сущности (`tasks`, позже
 * `correspondence`) регистрирует адаптер своей категории: движок не знает ни
 * таблиц, ни прав, ни ролей сущности — он спрашивает адаптер «кто актор»,
 * «какие факты гейтов», «примени стадию» и «перенеси сущности публикации».
 *
 * Регистрация — `DiscoveryService` по статическому маркеру
 * `static readonly workflowCategory` (тот же приём, что `eventType` у
 * обработчиков событий): @Global-токен не складывается из двух модулей, а
 * адаптеру нужны доменные провайдеры своего модуля. Движок вызывает методы
 * адаптера В ТРАНЗАКЦИИ ВЫЗЫВАЮЩЕГО — чужие таблицы не пишет.
 */

/** Факты сущности для гейтов DoR/DoD и пост-функций route_if. Реестр
 *  валидаторов закрыт (`workflowValidatorSchema`); адаптер категории
 *  заполняет те факты, которые его сущность умеет считать. */
export interface WorkflowGateFacts {
  stageId: string;
  acceptRequired: boolean;
  /** Постановщик сам себе исполнитель — особый случай route_if (#378). */
  creatorIsAssignee: boolean;
  /** Живые подзадачи фазы open (работа не сдана). */
  openSubtasks: number;
  /** Живые подзадачи фазы review (на утверждении) — мешают в строгом
   *  режиме гейта no_open_subtasks (ADR-0020, дополнение 2). */
  reviewSubtasks: number;
  checklistDone: number;
  checklistTotal: number;
  spentMinutes: number;
  description: string;
  deadline: Date | null;
  assigneeId: string | null;
  plannedMinutes: number | null;
  hasResult: boolean;
  /** Живых вложений текущей ревизии итога (#380): гейт `result_files`. */
  resultFileCount: number;
  /** Значения кастомных атрибутов сущности (#431, Р7): ключ — id атрибута. */
  customFields: Readonly<Record<string, unknown>>;
  /** Все id атрибутов области, включая скрытые: скрытый в условии гейта
   *  допустим, а неизвестный/удалённый ключ перехода не блокирует. */
  activeCustomFieldIds: ReadonlySet<string>;
  /** Заполненность полей категории сверх задачных (письмо, #463: текст
   *  резолюции, исполнитель письма, проект, получатели, адресат; проект, #856:
   *  плановый срок завершения `endDate`). */
  filledFields?: Readonly<
    Partial<
      Record<'resolution' | 'executor' | 'project' | 'readers' | 'addressee' | 'endDate', boolean>
    >
  >;
}

/** Компактная сводка открытого раунда коллективной кнопки текущей стадии (#1360). */
export interface WorkflowActivePress {
  transitionId: string;
  transitionName: string;
  pressed: number;
  total: number;
  canSubmit: boolean;
  myState: PressEntryState | null;
}

/** Кто актор относительно сущности и что ему можно в маршруте. */
export interface WorkflowActorSubject {
  /** Маршрут, по которому сущность идёт сейчас. */
  workflowId: string;
  /** Тип процесса сущности: из его `config.numbering` движок берёт серию
   *  для пост-действия `assign_number` (#55). */
  typeId: string;
  /** Текущая стадия сущности. */
  stageId: string;
  /** Роли актора в словаре категории (задача — постановщик/ответственный/…). */
  roles: ReadonlySet<string>;
  /** Условия «кто» проходятся всегда (task.manage_any). */
  bypassConditions: boolean;
  /** Гейты можно обойти с причиной (task.override_gate). */
  canOverrideGates: boolean;
  /** Пустые условия «кто» означают «может» (постановщик/ответственный). */
  actsWithoutConditions: boolean;
  /** Права актора из токена — условия `permission` проверяет движок
   *  одинаково в `available` и `execute`; заполняет движок (адаптер прав
   *  портала не знает), поэтому поле необязательно у адаптера. */
  permissions?: readonly string[];
  /** Факты решающих (#433): кто актор вне задачи для этой сущности. Нет
   *  фактов — источники `decider_in` не совпадают (письма, чужие маршруты). */
  deciderFacts?: WorkflowDeciderFacts;
  /** Переходы текущей стадии, у которых ВСЕ источники решающих пусты (#433):
   *  показываются только с правом обхода и причиной. */
  vacantDeciderTransitionIds?: ReadonlySet<string>;
  /** Коллективная кнопка, которую актор сейчас вправе нажать (#434):
   *  показывается независимо от условий «кто» — источник сбора сам определяет
   *  участников; выполнить её напрямую движок не даст (pressCompletion). */
  pressTransitionIds?: ReadonlySet<string>;
  /** Сводка открытого раунда коллективной кнопки текущей стадии (#1360):
   *  прогресс и состояние текущего пользователя для карточки канбана. */
  activePress?: WorkflowActivePress;
  /** Права актора на заполнение разделов окна перехода (#1441): разделяет
   *  причины `blockedBy` на ввод в окне и внешние блокеры для главной кнопки. */
  windowAccess?: TransitionWindowAccess;
  /** Стадия последнего завершённого раунда сбора с участниками — возврат в неё открывает окно `pressReturn` (#1441). */
  completedPressStageId?: string | null;
  /** Роли актора в проекте записи (#635): политика обхода проверок «руководство
   *  проекта» (руководитель/помощники) и «роль в проекте». Запись без проекта
   *  (или модуль проектов выключен) — пусто/нет. */
  projectRoles?: ReadonlySet<ProjectRole>;
  /** Есть ли у сущности открытый раунд сбора (#434): false — источники не
   *  дали участников, коллективная кнопка работает как обычная (fallback). */
  pressRoundExists?: boolean;
  /** Актор — действующий участник открытого раунда сбора текущей стадии
   *  (`waiting | pressed | returned`, #464): для условия `press_participant`. */
  inOpenPress?: boolean;
  /** Переходы, выполняемые автоматикой (например, авто-вехи схемы проекта, #1416):
   *  исключаются из расчёта держателей ручных кнопок `awaitingOf`. */
  excludeAwaitingTransitionIds?: ReadonlySet<string>;
  /** Белый список переходов, которые реально готовы и ждут ручного нажатия
   *  (для проектов — только созревшие ручные вехи схемы, у которых завершились
   *  все входящие задачи, #1416). Если задан — все остальные переходы и действия
   *  исключаются из расчёта держателей. */
  includeAwaitingTransitionIds?: ReadonlySet<string>;
  facts: WorkflowGateFacts;
}

/** Стадия — то, что нужно для применения смены (данные модуля «Процессы»). */
export interface WorkflowEntityStage {
  id: string;
  /** Код системной стадии (null у пользовательских): письма различают
   *  «Не зарегистрировано» и «Ошибочно зарегистрировано» (#55, Р5).
   *  Необязателен — старые адаптеры его не читают. */
  code?: string | null;
  name: string;
  systemState: string;
  outcome: string | null;
  /** Признак зоны «результат выдан» целевой стадии по правилам маршрута (#557). */
  isResultIssued?: boolean;
}

/** Почему меняется стадия (поле `cause` событий сущности). */
export type WorkflowStageChangeCause = 'transition' | 'workflow_migration' | 'type_change';

export interface WorkflowStageChangeMeta {
  transitionId: string | null;
  cause: WorkflowStageChangeCause;
  /** Виды пройденных обходом гейтов (история и аудит). */
  overriddenGates?: string[];
  /** Текст причины обхода гейта (обязателен на API при обходе). */
  overrideReason?: string;
  /** Актор был решающим ЭТОГО перехода по состоянию до окна (#433):
   *  адаптер добавляет его наблюдателем без звука. */
  wasDeciderOfTransition?: boolean;
  /** Решающие нового статуса (#433): payload `task.stage_changed`. */
  deciderIds?: readonly string[];
  /** Роли кнопок-«действий» нового статуса (#1416): для уведомления нового держателя шага. */
  awaitingRoles?: readonly string[];
  /** Сотрудники ролей нового статуса (#1416): payload `task.stage_changed`. */
  roleActionUserIds?: readonly string[];
  /** Возврат в статус с коллективной кнопкой (#434, В2): кого вернуть. */
  pressReturnUserIds?: readonly string[];
  /** Строка общего журнала (#380): блок в чате пишется только с ней. */
  recordId?: string;
  /** Названия кнопки и исходного статуса — для блока перехода в чате. */
  transitionName?: string;
  /** Идентификатор последнего сдавшего участника сбора (при закрытии кворума снятием
   *  другого участника сохраняет авторство подписи на смене стадии). */
  lastPressedUserId?: string;
  fromStageName?: string;
  /** Текст раздела «Причина / комментарий» окна и его подпись. */
  comment?: string;
  commentLabel?: string;
  /** Номер, выданный пост-действием `assign_number` (#55): адаптер письма
   *  пишет регистрационные поля в той же транзакции. */
  numbering?: {
    seriesId: string;
    year: number;
    seq: number;
    /** «Вх-2026/118». */
    display: string;
    assignedAt: Date;
  };
  /** Итог, созданный переходом (файлы — по живым вложениям). */
  result?: { resultId: string; fileCount: number; messageCount: number };
  /** Что изменило окно перехода (дифф `applied.fields`): адаптеру нужно для
   *  полей события, зависящих от «было/стало». Задача берёт отсюда прежнего
   *  ответственного (`previousAssigneeId`, #741), письма не используют. */
  fieldChanges?: Readonly<Record<string, { from: unknown; to: unknown }>>;
  /** Переход выполнен в обход условий «кто» по администраторскому праву (`bypassConditions`, #856). */
  adminBypass?: boolean;
  /** Переход выполнен автоматикой (авто-веха схемы или правило, #1416), не ручным нажатием. */
  automation?: boolean;
}

/** Что применило окно перехода (#380): дифф полей, запись времени, ревизия
 *  итога. Движок кладёт это в журнал и в событие; адаптер — единственный,
 *  кто пишет поля сущности (ADR-0024 п.3). */
/** Место счётчика для кнопки `assign_number {fieldId}` (#630): структурный
 *  тип ядра, чтобы core не импортировал модуль атрибутов (направление
 *  modules → core). Совпадает с `NumberTarget` порта custom-fields. */
export interface WorkflowNumberTarget {
  host: NumberHostKind;
  typeId: string | null;
  folders: readonly { id: string; kindId: string }[];
  projectId: string | null;
  portfolioId: string | null;
  projectTypeId: string | null;
  parentTaskId: string | null;
  sources: {
    self: Readonly<Record<string, unknown>>;
    project?: Readonly<Record<string, unknown>> | null;
    parentTask?: Readonly<Record<string, unknown>> | null;
    folders?: readonly { kindId: string; values: Readonly<Record<string, unknown>> }[];
  };
}

export interface WorkflowFormApplied {
  /** Только реально изменённые поля: `{ deadline: { from, to } }`. */
  fields: Record<string, { from: unknown; to: unknown }>;
  timeEntryId: string | null;
  result: { resultId: string; fileCount: number; messageCount: number } | null;
}

export interface WorkflowActor {
  id: string;
  permissions: readonly string[];
}

/** Окно перехода для записи полей (#496, Р4, В10): ключи, которые окно
 *  пишет мимо замка записи. Считает движок по эффективному окну и фактам
 *  ДО окна — адаптер не пересобирает грамматику окон. */
export interface WorkflowFormMeta {
  writableKeys: ReadonlySet<string>;
  /** Завершение раунда сбора (#434): право записать итог даёт сама отметка,
   *  а не роль задачи (участник из «Все сотрудники» не соисполнитель). */
  pressCompletion?: boolean;
  /** Идентификатор последнего сдавшего участника сбора (при закрытии кворума снятием
   *  другого участника сохраняет авторство подписи за подписантом, а не за инициатором снятия). */
  lastPressedUserId?: string;
  /** Окно записано шагом кнопки/правила (#634): движок исполняет перевод от
   *  имени системы, поэтому раздел «Поля» применяется без права правки
   *  нажавшего — настройку задал автор маршрута. Остальные правила данных
   *  (формульные ячейки, замки, активные сотрудники) действуют как обычно. */
  automation?: true;
  /** Целевое системное состояние стадии перехода (`closed`, если переход может закрыть сущность, #2038). */
  targetSystemState?: string;
}

/** Нажатая кнопка для замков (#496, Р4): имя на момент нажатия — подпись
 *  «Закреплено после «Выдать в печать»». */
export interface WorkflowLockMeta {
  transitionId: string;
  transitionName: string;
  /** Целевое системное состояние стадии перехода (для отсечения внешних участников при закрытии, #2038). */
  targetSystemState?: string;
}

export interface WorkflowEntityAdapter {
  /** Категория типа процесса (`task` | `letter`) — ключ реестра адаптеров. */
  readonly category: string;

  /** Блокировка строки сущности на время транзакции (сериализация переходов). */
  lock(tx: TransactionClient, entityId: string): Promise<void>;

  /** Актор, роли и факты гейтов на момент вызова (внутри транзакции). */
  subject(
    tx: TransactionClient,
    entityId: string,
    actor: WorkflowActor,
    options?: { awaitingProbe?: boolean },
  ): Promise<WorkflowActorSubject>;

  /** Батч-чтение субъектов и фактов для страницы записей без N+1 (PERF-01). */
  subjectBatch?(
    tx: TransactionClient,
    entityIds: readonly string[],
    actor: WorkflowActor,
  ): Promise<Map<string, WorkflowActorSubject>>;

  /** Применить смену стадии в транзакции вызывающего (события, денормализации,
   *  проекции модуля-владельца — его забота). */
  applyStage(
    tx: TransactionClient,
    entityId: string,
    target: WorkflowEntityStage,
    actorId: string | null,
    meta: WorkflowStageChangeMeta,
  ): Promise<void>;

  /** Применить введённое в окне перехода (#380) в транзакции движка:
   *  поля, трудозатраты, ревизия итога. Права разделов перепроверяются
   *  здесь по свежим ролям; ошибка откатывает весь переход. */
  applyForm(
    tx: TransactionClient,
    entityId: string,
    actor: WorkflowActor,
    input: TransitionFormInput,
    meta?: WorkflowFormMeta,
  ): Promise<WorkflowFormApplied>;

  /** Замки, которые ставит нажатая кнопка (#496, Р4): окно перехода снова
   *  просит закреплённое поле и/или закрепляет его после нажатия. Адаптеры
   *  без замков метод не реализуют (письма). */
  applyLocks?(
    tx: TransactionClient,
    entityId: string,
    actorId: string,
    locks: readonly FormLock[],
    meta: WorkflowLockMeta,
  ): Promise<void>;

  /** Сколько сущностей в каждой из стадий (диалог публикации, мета списка). */
  /** Люди ролей записи (#463): обратная сторона `subject().roles` —
   *  держатели «требует моего действия» и источник сбора `role`. */
  peopleOfRoles?(
    tx: TransactionClient,
    entityId: string,
    roles: readonly string[],
  ): Promise<string[]>;

  /** Роль-держатель по умолчанию для action-кнопок без явных условий «кто видит» (#438):
   *  у задач — `'assignee'`, у писем — не задана (условие роли обязательно). */
  readonly defaultActionRole?: WorkflowActorRole;

  /** Список ролей-держателей по умолчанию для action-кнопок без условий (#1416):
   *  например, у проектов — `['manager', 'assistant']` (консистентно с `actsWithoutConditions`). */
  readonly defaultActionRoles?: readonly WorkflowActorRole[];

  /** Живые и видящие запись решающие по источникам `decider_in` (#438). */
  decidersOf?(
    tx: TransactionClient,
    entityId: string,
    sources: readonly DeciderSource[],
  ): Promise<string[]>;

  /** Ожидающие отметки открытого сбора (по очереди — только чья очередь). */
  pressWaiting?(tx: TransactionClient, entityId: string): Promise<string[]>;

  countByStages(
    stageIds: readonly string[],
    tx?: TransactionClient,
    actor?: { id: string; permissions: readonly string[] },
  ): Promise<Record<string, number>>;

  /** Фоновый перенос сущностей архивированной стадии (своя транзакция на
   *  сущность, пачки; идемпотентно — повтор ничего не находит). */
  migrateStage(fromStageId: string, toStage: WorkflowEntityStage): Promise<number>;

  /** Пересчёт сущностей стадии после смены её системной группы (фоном). */
  restateStage(stageId: string, systemState: string): Promise<number>;

  /** Место счётчика для кнопки `assign_number {fieldId}` (#630): папки,
   *  проект, родитель и значения источников. Адаптер знает своё дерево. */
  numberTarget?(
    tx: TransactionClient,
    entityId: string,
    actor: WorkflowActor,
  ): Promise<WorkflowNumberTarget>;

  /** Записать выданные номера в значения сущности (системная запись в tx). */
  applyNumbers?(
    tx: TransactionClient,
    entityId: string,
    actorId: string,
    numbers: Readonly<Record<string, string>>,
    meta?: { targetSystemState?: string },
  ): Promise<void>;

  /**
   * Дополнительные доменные причины блокировки перехода (например `scheme_milestone` у проекта),
   * проверяемые движком в `execute` ПОСЛЕ `canShow` и валидации допустимости перехода.
   */
  transitionGateReasons?(
    tx: TransactionClient,
    entityId: string,
    transition: { id: string; name: string },
    actor: WorkflowActor,
  ): Promise<TransitionBlockReason[]>;
}
