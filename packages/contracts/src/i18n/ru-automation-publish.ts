/**
 * Строки предпросмотра публикации и подсказок имён (#430) — вынесены из
 * `ru-automation.ts` (I5): файл уже на пределе, а это самостоятельный блок.
 */
export const publishPreviewStrings = {
  publishWarnings: 'Проверьте перед публикацией:',
  /** Предпросмотр публикации (#430): кого затронет изменение. */
  publishAffectedTitle: 'Кого затронет',
  publishAffectedTypes: 'Типы',
  publishAffectedNoTypes: 'Маршрут пока не используется',
  publishAffectedInFlight: 'В полёте',
  publishAffectedNoTasks: 'Нет задач',
  publishAffectedNoLetters: 'Нет писем',
  publishAffectedNoProjects: 'Нет проектов',
  publishAffectedTasks: ['задача', 'задачи', 'задач'],
  publishAffectedLetters: ['письмо', 'письма', 'писем'],
  publishAffectedProjects: ['проект', 'проекта', 'проектов'],
  /** Подсказки имён статусов (#430). */
  stageNameSuggestTitle: 'Имена из других маршрутов',
  stageNameSuggestEmpty: 'В этом этапе пока нет других имён',
  stageNameSuggestLoading: 'Загружаем имена…',
  stageNameSuggestFree: 'Можно ввести своё имя',
  stageNameSuggestCreate: 'Создать новое имя',
  stageNameSuggestRoutes: ['маршрут', 'маршрута', 'маршрутов'],
  /** Публикация маршрута и черновик (вынесены из ru-automation.ts по лимиту I5). */
  publishTitle: 'Публикация маршрута',
  buttonsChangedForms: ['кнопка изменена', 'кнопки изменены', 'кнопок изменено'],
  stagesChangedForms: ['статус изменён', 'статуса изменены', 'статусов изменено'],
  /** Склонения сводки публикации по действиям без смены статуса (#1966). */
  statActions: ['действие', 'действия', 'действий'],
  actionsChangedForms: ['действие изменено', 'действия изменены', 'действий изменено'],
  /** Склонения сводки публикации по правилам автоматизации (#1966). */
  statRules: ['правило', 'правила', 'правил'],
  rulesChangedForms: ['правило изменено', 'правила изменены', 'правил изменено'],
  rulesEnabledForms: ['правило включено', 'правила включены', 'правил включено'],
  rulesDisabledForms: ['правило выключено', 'правила выключены', 'правил выключено'],
  publishRulesOrderChanged: 'изменён порядок правил',
  publishLayoutChanged: 'изменена расстановка',
  /** Публикация формы создания типа (#432): отдельная строка сводки. */
  publishCreationChanged: 'изменена форма создания',
  publishNothingChanged: 'Изменений нет',
  publishMigrateTo: 'перенести в',
  publishRestateNote: '«Канбан» сотрудников обновится',
  publishedToast: 'Маршрут опубликован',
  movingTasksToast: 'Переносим карточки…',
  /** 422 WORKFLOW_MIGRATION_REQUIRED: задачи появились после открытия редактора. */
  publishMigrationsAppeared:
    'Пока вы правили схему, в удаляемых статусах появились задачи — выберите, куда их перенести',
  /** 422 WORKFLOW_INVALID: проверка сервера строже живой проверки редактора. */
  publishServerProblems: 'Сервер не принял схему:',
  conflictTitle: 'Маршрут уже изменили',
  conflictLoad: 'Загрузить свежую версию',
  conflictCancel: 'Отмена',
  /** Черновик (localStorage). */
  draftContinue: 'Продолжить черновик от',
  draftReset: 'Сбросить',
  draftStale: 'Черновик устарел — маршрут опубликовали позже',
  unsavedTitle: 'Есть неопубликованные изменения',
  unsavedBody: 'Уйти без публикации? Черновик останется на этом компьютере.',
  /** Диалог «Схема маршрута» из карточки задачи. */
  routeViewOfType: 'Маршрут типа',
  openInEditor: 'Открыть в редакторе',
} as const;
