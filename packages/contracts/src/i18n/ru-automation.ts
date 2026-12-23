import { creationScopeStrings } from './ru-automation-creation-scope.js';
import { entryStrings } from './ru-automation-entry.js';
import { creationStrings, typeSettingsStrings } from './ru-automation-forms.js';
import { conditionStrings } from './ru-automation-condition.js';
import { deciderStrings } from './ru-automation-deciders.js';
import { problemStrings } from './ru-automation-problems.js';
import { intentStrings } from './ru-automation-intent.js';
import { outcomeStrings } from './ru-automation-outcome.js';
import { pressStrings } from './ru-press.js';
import { publishPreviewStrings } from './ru-automation-publish.js';
import { settingsStrings } from './ru-automation-settings.js';
import { stepsStrings } from './ru-automation-steps.js';
import { templateStrings } from './ru-automation-templates.js';
import { rulesUiStrings } from './ru-automation-rules-ui.js';

/** UI-строки раздела «Автоматизация» (#378, эпик #377; «Процессы» — #428,
 *  ADR-0024): библиотека типов процессов, редактор маршрутов на холсте,
 *  публикация. Секция вынесена из ru.ts (лимит строк, I5). */
export const automationStrings = {
  ...outcomeStrings,
  ...publishPreviewStrings,
  ...conditionStrings,
  ...settingsStrings,
  /** Вкладки раздела; «Права доступа» — общая матрица прав (#379, ADR-0034). */
  tabProcesses: 'Процессы',
  /** Реестр атрибутов — кастомных полей сущностей (#431, ADR-0029). */
  tabFields: 'Атрибуты',
  /** Типы ресурсов компании (#470): правила, форма бронирования и доступ. */
  tabResources: 'Ресурсы',
  /** Кнопка «+» группы «Задачи» единой колонки (#857). */
  newType: 'Новый тип',
  badgeSystem: 'Системный',
  badgeHidden: 'Скрыт',
  archiveGroup: 'Архив',
  statStages: ['статус', 'статуса', 'статусов'],
  statButtons: ['кнопка', 'кнопки', 'кнопок'],
  /** Единый вход «Процессы» (#857): четыре группы колонки, страница
   *  «Без проекта», дорожка типа, метки строк о местах создания (#665). */
  entry: entryStrings,
  /** Диалог создания типа. */
  createTitle: 'Новый процесс',
  fieldName: 'Название',
  fieldNamePlaceholder: 'Например: Задание сметчикам',
  fieldIcon: 'Значок',
  fieldColor: 'Цвет',
  fieldDescription: 'Описание для сотрудников',
  fieldCategory: 'Что это',
  categoryTask: 'Задача',
  categoryLetter: 'Письмо',
  categoryProject: 'Проект',
  fieldDirection: 'Направление',
  directionIncoming: 'Входящее',
  directionOutgoing: 'Исходящее',
  directionOutgoingLocked: 'Исходящие откроются вместе с исходящей корреспонденцией',
  letterBaseHint: 'Новый тип письма начнётся с копии маршрута выбранного типа',
  fieldBase: 'Основа маршрута',
  baseCopy: 'Копия типа',
  baseSimple: 'Простой: Ожидает → В работе → Завершена',
  createSubmit: 'Создать',
  nameTaken: 'Тип с таким названием уже существует',
  createdHint:
    'Тип скрыт от сотрудников. Настройте маршрут, опубликуйте и включите «Доступен при создании задач».',
  /** Шапка типа над холстом. */
  chipPublishedAt: 'Опубликовано',
  chipDraft: 'Есть неопубликованные изменения',
  creatableToggle: 'Доступен при создании',
  menuCopyType: 'Копировать тип',
  menuSettingsType: 'Настройки типа…',
  archiveSystemLocked: 'Системный тип нельзя убрать в архив',
  /** Настройки типа (#432, В6): «Основное», «Доступ», «Карточка», «Пульс». */
  typeSettings: typeSettingsStrings,
  workflowUnavailable: 'Маршрут недоступен',
  createFirstType: 'Создайте первый процесс',
  /** Группы статусов — пять смысловых категорий (системные фазы задачи):
   *  подпись в узле холста и выбор в панели статуса. */
  bands: {
    backlog: 'Ожидание',
    active: 'В работе',
    paused: 'Пауза',
    done: 'Утверждение',
    closed: 'Итог',
  },
  bandHints: {
    backlog: 'задачу поставили, работа не начата',
    active: 'идёт работа',
    paused: 'работа начата и стоит / отложена',
    done: 'работа сдана и ждёт утверждения — ещё не завершена',
    closed: 'итог: выполнена, отменена или отклонена',
  },
  addStage: 'Добавить статус',
  newStageName: 'Новый статус',
  /** Действие — кнопка без смены статуса (#633). */
  newActionName: 'Новое действие',
  startNode: 'Создание',
  initialMark: 'Начальный',
  stageAria: 'Статус',
  bandAria: 'группа',
  /** Метка кнопки из любого статуса на холсте (реф Jira/Трекер). */
  anyStatus: 'Любой статус',
  stageTasksCount: 'Карточек в статусе',
  /** Доступность холста (aria React Flow). */
  canvasControls: 'Масштаб схемы',
  canvasHandle: 'Точка подключения',
  canvasNodeHint: 'Enter или пробел — выбрать статус, Delete — удалить, Esc — снять выбор',
  canvasEdgeHint: 'Enter или пробел — выбрать кнопку, Delete — удалить, Esc — снять выбор',
  canvasNodeMoved: 'Статус сдвинут',
  bendHint: 'Потяните, чтобы отодвинуть стрелку; двойной клик — вернуть на место',
  edgeCurveMenuAria: 'Режим отображения связи',
  edgeCurveOrthogonal: 'Прямые углы',
  edgeCurveBezier: 'Плавная дуга',
  readOnly: 'Только просмотр',
  zoomIn: 'Приблизить',
  zoomOut: 'Отдалить',
  fitView: 'Вписать',
  tidyUp: 'Упорядочить',
  undo: 'Отменить',
  redo: 'Повторить',
  moveUp: 'Выше',
  moveDown: 'Ниже',
  publish: 'Опубликовать',
  discard: 'Уйти',
  /** Строка инструментов: «Добавить переход» (поповер «Откуда / Куда»). */
  addTransitionLabel: 'Добавить переход',
  problemsChip: 'Проблемы',
  problemsFixFirst: 'Исправьте проблемы:',
  pressHeldTasks: 'Задачи, которые держат кнопку',
  /** Инспектор статуса. */
  isInitial: 'Начальный статус',
  isInitialHint: 'Новая карточка создаётся в этом статусе',
  /** «Результат выдан» (#635, §11): отметка статуса в редакторе. */
  resultIssued: 'Результат выдан',
  resultIssuedHint: 'С этого статуса результат считается выданным, хотя работа ещё не закрыта',
  /** Поля «только чтение» на статусе (#557, ADR-0037 п.4). */
  readOnlyFields: 'Поля только для чтения',
  readOnlyFieldsHint:
    'Выбранные поля нельзя изменить вручную, пока запись находится в этом статусе',
  addTransitionTitle: 'Новая кнопка перехода',
  addTransitionSubmit: 'Добавить',
  deleteStage: 'Удалить статус',
  layoutSaveFailed: 'Не удалось сохранить расстановку схемы — повторим при следующем изменении',
  /** Инспектор кнопки. */
  transitionName: 'Название кнопки',
  fromStage: 'Откуда',
  toStage: 'Куда',
  whoSeesHint: 'Сотрудники с правом «Управлять любой задачей» видят все кнопки',
  whoSeesHintProject: 'Сотрудники с правом «Управлять проектами» видят все кнопки',
  /** Роли условий «кто» по категориям (#55, Р6, #856): задачи, письма и проекты. */
  roles: {
    creator: 'Постановщик',
    assignee: 'Исполнитель',
    coexecutor: 'Соисполнители',
    observer: 'Наблюдатели',
    registrar: 'Регистратор',
    addressee: 'Адресат',
    executor: 'Исполнитель письма',
    resolver: 'Расписавший',
    author: 'Автор',
    participant: 'Участники обсуждения',
    reader: 'Получатели ознакомления',
    manager: 'Руководитель проекта',
    assistant: 'Помощники',
  },
  /** Решающие (#433): строки вынесены в ru-automation-deciders.ts. */
  ...deciderStrings,
  /** Шаблоны задач и шаг «Создать задачи по шаблону» (#436). */
  templates: templateStrings,
  /** Вкладка «Правила» (#448): интерфейс. */
  rulesUi: rulesUiStrings,
  /** Шаги кнопок и правил (#634): строки — ru-automation-steps.ts. */
  ...stepsStrings,
  /** Типы и маршруты писем до #463/#464 — только просмотр (В4, Р4). */
  letterCatalogLocked: 'Маршрут письма настраивает система — правка откроется позже',
  letterCatalogLockedShort: 'Настраивает система',
  roleCreatorAssignee: 'Постановщик = исполнитель',
  conditionsHint:
    'Если условие не выполнено, кнопка видна, но приглушена; при нажатии сотрудник увидит, чего не хватает',
  validators: {
    no_open_subtasks: 'Нет незавершённых подзадач',
    checklist_complete: 'Чек-лист выполнен',
    time_logged: 'Есть трудозатраты',
    result_present: 'Есть итог',
    fields_required: 'Заполнены поля',
    result_files: 'Приложены файлы итога',
    records: 'Проверка по записям',
    formula: 'Формула-проверка',
  },
  requirableFields: {
    description: 'Описание',
    deadline: 'Срок',
    assignee: 'Исполнитель',
    plannedMinutes: 'Плановое время',
    // Поля письма (#463).
    resolution: 'Текст резолюции',
    executor: 'Исполнитель письма',
    project: 'Проект',
    observers: 'Наблюдатели',
    readers: 'Получатели ознакомления',
    addressee: 'Адресат',
    // Поля проекта (#856).
    endDate: 'Крайний срок',
  },
  /** Раздел «Окно перехода» инспектора кнопки (#380). */
  window: {
    enable: 'Открывать окно',
    titleLabel: 'Заголовок окна',
    titleHint: 'По умолчанию — название кнопки',
    titlePlaceholder: 'Название кнопки',
    sections: {
      registration: 'Регистрация',
      fields: 'Поля задачи',
      time: 'Трудозатраты',
      result: 'Итог',
      result_files: 'Файлы итога',
      result_messages: 'Сообщения из чата как итог',
      comment: 'Причина / комментарий',
      delivery_mail: 'Отправка по электронной почте',
      delivery_other: 'Отправка иным способом',
      confirm_actor: 'Подтверждение подписавшего',
      project_composition: 'Поля состава проекта',
      folder_tree_preview: 'Дерево структуры',
      starter_works: 'Стартовые работы',
      page_break: 'Новая страница',
    },
    registrationHint:
      'Корреспондент, подписант, их № и дата, тема, способ поступления, проект, адресат, срок ответа и атрибуты типа',
    fieldsHint: 'Поле обязательно, если оно есть в условии «Заполнены поля»',
    /** Подгруппа атрибутов в разделе «Поля» (#431). */
    customFieldsGroup: 'Атрибуты',
    customFieldsEmpty: 'Атрибутов пока нет — создайте их во вкладке «Атрибуты»',
    fieldsLimit: 'В окне можно выбрать не больше 12 полей',
    timeHint: 'Раздел обязателен, если у кнопки включено условие «Есть трудозатраты»',
    resultHint: 'Раздел обязателен, если у кнопки включено условие «Есть итог»',
    filesHint: 'При минимуме от 1 появляется условие «Приложены файлы итога»',
    messagesHint: 'Исполнитель отмечает сообщения чата задачи как отчёт',
    commentHint: 'Подпись видна в окне и в блоке перехода в чате',
    label: 'Подпись',
    labelPlaceholder: 'Например: Акт выполненных работ',
    required: 'Обязательно',
    gateHint: 'Без заполненного блока кнопка не переведёт задачу',
    minFiles: 'Минимум файлов',
    mode: 'Когда показывать',
    modeIfEmpty: 'Если ещё не списаны',
    modeIfEmptyShort: 'Если пусто',
    modeIfEmptyHint: 'Показывать раздел, только когда время ещё не внесено',
    modeAlways: 'Всегда',
    modeAlwaysShort: 'Всегда',
    modeAlwaysHint: 'Показывать раздел в каждом переходе',
    preview: 'Посмотреть окно',
    summaryOff: 'Выключено',
    summaryOn: 'Включено',
    summaryEmpty: 'Разделы не выбраны',
  },
  deleteTransition: 'Удалить кнопку',
  press: pressStrings.automation,
  creation: creationStrings,
  /** «Где создаётся» (#665): одна связь «тип процесса × место создания»,
   *  показанная с двух сторон — в типе проекта и в типе задачи/письма. */
  creationScope: creationScopeStrings,
  /** Правая панель редактора (#378 ред. 2): разделы с переходом внутрь. */
  panel: {
    assignNumberHint:
      'Номер запишется в поле при нажатии. Если номер уже есть — кнопка его не меняет',
    assignNumberField: 'Какие номера выдать',
    assignNumberNoFields:
      'У типа нет атрибута-счётчика — создайте его на вкладке «Атрибуты» и привяжите к этому типу',
    ...intentStrings,
    back: 'Назад',
    /** Шапка панели — вид элемента (название — первое поле, не дублируется). */
    kindStage: 'Статус',
    kindTransition: 'Кнопка перехода',
    kindAction: 'Действие',
    kindStart: 'Создание',
    kindStartBranch: 'Ветка старта',
    startBranchesTitle: 'Условные ветки старта',
    startBranchesHint:
      'Проверяются сверху вниз — сработает первая подходящая; если ни одна не подошла, задача пойдёт по маршруту «По умолчанию»',
    startBranchesEmpty:
      'Веток старта пока нет — все задачи идут в начальный статус по основной форме',
    startBranchAdd: 'Добавить ветку',
    startBranchDefault: 'По умолчанию',
    startBranchCustomFormBadge: 'Своя форма',
    startBranchName: 'Название ветки',
    startBranchNamePlaceholder: 'Например: Неполная ставка',
    startBranchTargetStage: 'Стартовый статус',
    startBranchCondition: 'Условие ветки',
    startBranchConditionHint:
      'Формула должна возвращать «Истина» или «Ложь» (например: Текущий пользователь · {Ставка} < 1)',
    startBranchConditionDialogTitle: 'Условие ветки старта',
    startBranchConditionDialogHint:
      'Проверяется при создании задачи — если формула вернёт «Истина», сработает эта ветка',
    startBranchConditionPreviewHint: 'Результат условия: «Истина» или «Ложь»',
    startBranchFormMode: 'Форма создания',
    startBranchFormShared: 'Общая форма',
    startBranchFormCustom: 'Своя форма',
    startBranchFormCustomHint: 'Отдельная форма создания только для этой ветки',
    startBranchFormCustomSelfHint:
      'Условие зависит от полей самой заявки — форма открывается до ввода полей, поэтому доступна только общая форма',
    startBranchOpenForm: 'Настроить форму ветки',
    startBranchOpenDefaultForm: 'Открыть основную форму',
    startBranchDelete: 'Удалить ветку',
    startBranchDeleteTitle: 'Удалить ветку старта?',
    startBranchDeleteHint: 'Условие ветки будет удалено. Существующие задачи не изменятся.',
    startBranchDeleteCustomHint:
      'Условие и отдельная форма создания этой ветки будут удалены. Существующие задачи не изменятся.',
    startBranchMoveUp: 'Выше по приоритету',
    startBranchMoveDown: 'Ниже по приоритету',
    startBranchLimit: 'Максимум 10 веток старта',
    stageGroup: 'Группа статуса',
    stageGroupWhy: 'От группы зависят просрочка, колонки «Канбана» и отчёты',
    canAnyFrom: 'Можно перейти из любого статуса',
    canAnyFromHint: 'На схеме — метка «Любой статус» со стрелкой в этот статус',
    anyButtonSummary: 'Кнопка из любого статуса',
    sectionButtons: 'Кнопки из статуса',
    noButtons: 'Нет кнопок',
    moreButtons: 'ещё',
    fromAnyStatus: 'из любого статуса',
    display: 'Как показывать',
    displaySegments: { primary: 'Главная', button: 'Обычная', menu: 'Редкая' },
    sectionWhoSees: 'Кто видит',
    sectionConditions: 'Условия перехода',
    /** Тот же раздел у действия (#633 + #635): статус не меняется — не
     *  «переход», а условия и проверки самой кнопки. */
    sectionActionConditions: 'Условия действия',
    sectionRules: 'Особые правила',
    sectionWindow: 'Окно перехода',
    nobody: 'Никто',
    noConditions: 'Без условий',
    noRules: 'Нет',
    /** Действие — кнопка без смены статуса (#633). */
    sectionActions: 'Действия',
    actionsLead: 'Кнопки, которые не меняют статус',
    noActions: 'Нет действий',
    addActionLabel: 'Добавить действие',
    moreActions: 'ещё',
    actionName: 'Название действия',
    actionStage: 'Статус',
    actionAtAny: 'В любом статусе',
    actionAtAnyHint:
      'Кроме завершённых и отменённых: в закрытой записи действие работает, только если поставлено на этот статус явно',
    actionWindow: 'Окно действия',
    deleteAction: 'Удалить действие',
    actionSteps: 'Шаги действия',
    actionStepsEmpty: 'Шаги не настроены',
    actionNeedsFormOrSteps: 'Действию нужно окно или шаги — иначе публикация остановится с ошибкой',
    /** Подгруппа атрибутов гейта «Заполнены поля» (#431): подпись
     *  группы — общая с окном, здесь только лимит условия. */
    gateFieldsLimit: 'В условии можно выбрать не больше 20 полей',
    conditionsLead: 'Что должно быть готово, чтобы кнопка сработала',
    allowReviewSubtasks: 'Подзадачи на утверждении не мешают',
    validatorHints: {
      no_open_subtasks: 'Все подзадачи завершены или отменены',
      checklist_complete: 'Все пункты чек-листа отмечены',
      time_logged: 'Есть хотя бы одна запись времени',
      result_present: 'Заполнен итог задачи',
      fields_required: 'Выбранные поля карточки заполнены',
      result_files: 'К итогу приложено не меньше файлов, чем задано в окне',
    },
    routeIfToggle: 'Пропускать утверждение',
    routeIfHint: 'Кнопка сразу перейдёт в выбранный статус, когда условие выполнено',
    routeIfCondition: 'Условие пропуска',
    routeIfConditionCreator: 'Постановщик сам исполнитель',
    routeIfConditionApprover: 'Утверждающий сам сдал задачу',
    routeIfConditionHints: {
      approver_is_actor: 'Задачу сдал тот, кто должен утверждать, — шаг утверждения пропускается',
      creator_is_assignee: 'Постановщик и исполнитель — один сотрудник',
    },
    routeIfTarget: 'Сразу перейти в',
    routeIfSummaryCreator: 'Постановщик = исполнитель →',
    routeIfSummaryApprover: 'Утверждающий сам сдал →',
  },
  /** Тексты проблем схемы (код → строка; UI — чип и список). */
  problems: problemStrings,
} as const;
