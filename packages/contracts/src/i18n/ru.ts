import { absencesStrings } from './ru-absences.js';
import { appearanceStrings } from './ru-appearance.js';
import { calendarStrings } from './ru-calendar.js';
import { accessStrings } from './ru-access.js';
import { authStrings } from './ru-auth.js';
import { desktopStrings } from './ru-desktop.js';
import { assistantStrings } from './ru-assistant.js';
import { automationStrings } from './ru-automation.js';
import { cardTabsStrings } from './ru-card-tabs.js';
import { chatStrings } from './ru-chat.js';
import { lettersStrings } from './ru-correspondence.js';
import { counterpartiesStrings } from './ru-crm.js';
import { customFieldsStrings } from './ru-custom-fields.js';
import { durationStrings } from './ru-duration.js';
import { formulasStrings } from './ru-formulas.js';
import { formsStrings } from './ru-forms.js';
import { homeStrings } from './ru-home.js';
import { employeesStrings } from './ru-employees.js';
import { filesStrings } from './ru-files.js';
import { kbStrings } from './ru-kb.js';
import { mailStrings } from './ru-mail.js';
import { mobileStrings } from './ru-mobile.js';
import { richTextStrings } from './ru-rich-text.js';
import { notificationsStrings } from './ru-notifications.js';
import { taskCreateStrings } from './ru-task-create.js';
import { tasksStrings } from './ru-tasks.js';
import { nodeKindsStrings } from './ru-node-kinds.js';
import { structureStrings } from './ru-structure.js';
import { projectsStrings } from './ru-projects.js';
import { projectSchemeStrings } from './ru-project-scheme.js';
import { searchStrings } from './ru-search.js';
import { portalSettingsStrings } from './ru-settings.js';
import { registriesStrings } from './ru-registries.js';
import { reportsStrings } from './ru-reports.js';
import { whatsNewStrings } from './ru-whats-new.js';

/** Русские строки кодов ошибок — в ru-errors.ts (I5: словарь вырос). */
export { errorMessages } from './ru-errors.js';

/** Галерея дизайн-системы `/dev/ui` (#257) — отдельный экспорт: см. шапку
 *  ru-dev-ui.ts (строки не должны уезжать в прод-бандл вместе с `ui`). */
export { devUiStrings } from './ru-dev-ui.js';

/** Списки с расширением (#435) и универсальные фильтры (#1319). */
export { listSystemFieldLabel, listsStrings } from './ru-lists.js';
export { filtersStrings } from './ru-filters.js';
import { listsStrings as listsUiStrings } from './ru-lists.js';
import { filtersStrings as filtersUiStrings } from './ru-filters.js';

/**
 * Русские UI-строки портала (I15: компоненты не содержат хард-строк).
 * Терминология — русская деловая (ux-principles.md): без англицизмов.
 * I5-обоснование: плоский словарь строк по модулям (данные, не god-object);
 * единая точка терминологии — объект `ui`; доменные части свыше лимита строк
 * выносятся в соседние файлы-словари (ru-correspondence.ts) и собираются здесь.
 */
export const ui = {
  common: {
    create: 'Создать',
    save: 'Сохранить',
    cancel: 'Отмена',
    close: 'Закрыть',
    closeTab: 'Закрыть вкладку',
    back: 'Назад',
    you: 'Вы',
    search: 'Поиск',
    add: 'Добавить',
    remove: 'Убрать',
    showAll: 'Показать все',
    notSet: 'Не задано',
    noDeadline: 'Без срока',
    pickDate: 'Выберите дату',
    online: 'онлайн',
    offline: 'не в сети',
    away: 'отошёл',
    empty: 'Пока пусто',
    loading: 'Загрузка…',
    sendError: 'Не удалось отправить, попробуйте ещё раз',
    saveError: 'Не удалось сохранить изменение',
    loadError: 'Не удалось загрузить — обновите страницу',
    retry: 'Повторить',
    skipToContent: 'Перейти к содержимому',
    viewSettings: 'Настроить вид',
    viewFields: 'Отображаемые поля',
    /** Заголовок секции параметров отображения таблицы в шестерёнке (#1836). */
    viewDisplay: 'Отображение',
    /** Переключатель переноса длинного текста в ячейках таблицы (#1836). */
    wrapTableText: 'Перенос текста',
    /** Команды закрепления, автоподбора и скрытия конкретной колонки таблицы (#1836). */
    pinColumn: 'Закрепить слева',
    unpinColumn: 'Открепить',
    unpinAllColumns: 'Открепить все колонки',
    pinColumnOverflow:
      'Закрепление приостановлено: не хватает ширины экрана — сузьте закреплённые колонки',
    autoFitColumn: 'Подогнать ширину',
    hideColumn: 'Скрыть колонку',
    /** Пункт сброса только ширин колонок без сброса состава и порядка (#1836). */
    resetColumnWidths: 'Сбросить ширину колонок',
    /** Подписи кнопок горизонтальной прокрутки широких таблиц и досок (#1836). */
    scrollLeft: 'Прокрутить влево',
    scrollRight: 'Прокрутить вправо',
    /** Заголовок шапки панели видимости карточки канбана (#1426). */
    viewCardFields: 'Поля карточки',
    /** Пункт и шапка шага атрибутов выбранного типа в панели видимости канбана (#1426). */
    viewTypeAttributes: 'Атрибуты типа',
    resetView: 'Сбросить настройки',
    addField: 'Добавить поле',
    resizePanel: 'Изменить ширину панели',
    copyError: 'Не удалось скопировать',
    linkOpenError: 'Не удалось открыть ссылку',
    open: 'Открыть',
    resizeColumn: 'Изменить ширину колонки',
    copyLink: 'Копировать ссылку',
    linkCopied: 'Ссылка скопирована',
    selectAll: 'Выбрать все строки',
    selectRow: 'Выбрать строку',
    clearSelection: 'Снять выделение',
    bulkLimit: 'За один раз можно изменить не больше записей:',
    rowMenu: 'Действия строки',
    /** Заголовок и доступное имя колонки разделов окна настроек типа (#857). */
    sections: 'Разделы',
    /** Окна настроек типов (#857): один образец заголовка для задачи, письма,
     *  проекта и папки; действия с архивом — те же в окне и в меню «⋯» строки. */
    typeSettings: {
      title: {
        task: 'Настройки типа задачи',
        letter: 'Настройки типа письма',
        project: 'Настройки типа проекта',
        folder: 'Настройки типа папки',
      },
      archive: 'Архивировать тип',
      restore: 'Вернуть тип',
    },
    dateToday: 'Сегодня',
    dateYesterday: 'Вчера',
    dateTomorrow: 'Завтра',
    dateEndOfWeek: 'В конце недели',
    dateInAWeek: 'Через неделю',
    dateEndOfMonth: 'В конце месяца',
    timeLabel: 'Время',
    timePlaceholder: 'ЧЧ:ММ',
    pickYear: 'Выбрать год',
    /** Формат диапазона дат в шапке таймлайна (общий для отсутствий и ресурсов). */
    weekRange: (from: string, to: string): string => `${from} – ${to}`,
    /** Диапазон чисел одного месяца: тире без пробелов — «7–13 декабря». */
    dayRange: (from: string | number, to: string): string => `${from}–${to}`,
    prevMonth: 'Предыдущий месяц',
    nextMonth: 'Следующий месяц',
    prevYears: 'Предыдущие годы',
    nextYears: 'Следующие годы',
    weekdaysShort: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'],
    of: 'из',
    searchPlaceholder: 'Поиск',
    sizeB: 'Б',
    sizeKb: 'КБ',
    sizeMb: 'МБ',
    sizeGb: 'ГБ',
    sizeTb: 'ТБ',
    errorTitle: 'Что-то пошло не так',
    errorDescription:
      'Попробуйте обновить страницу. Если ошибка повторяется — сообщите администратору.',
    notFoundTitle: 'Страница не найдена',
    notFoundDescription: 'Такого адреса нет или раздел был перемещён.',
    backHome: 'Вернуться на главную',
    reload: 'Обновить страницу',
    /** Аватарки (#186): общие строки чата и профиля сотрудника. */
    avatarUpload: 'Загрузить фото',
    avatarChange: 'Сменить фото',
    avatarRemove: 'Убрать фото',
    avatarTooLarge: 'Фото больше 10 МБ не поддерживается — выберите поменьше',
    avatarBadFormat: 'Нужно изображение: PNG, JPEG или WebP',
    avatarSaved: 'Фото обновлено',
  },
  /** Области вкладок карточек (#746): сплит/merge, меню, объявления. */
  cardTabs: {
    split: 'Разделить область вкладок',
    merge: 'Соединить области',
    moveLeft: 'Переместить влево',
    moveRight: 'Переместить вправо',
    moveToArea: 'Переместить в другую область',
    openBeside: 'Открыть рядом',
    mergeAreas: 'Соединить области',
    hideTab: 'Скрыть вкладку',
    maxAreas: 'Пока максимум две области',
    areaCollapsed: 'Вторая область свёрнута — не хватает ширины',
    panelHidden: 'Панель скрыта — расширьте карточку',
    areaLabel: 'Область вкладок {n}',
    resize: 'Изменить ширину областей',
    reordered: 'Вкладка «{tab}» перемещена: позиция {index}',
    movedToArea: 'Вкладка «{tab}» перемещена в область {area}',
    openedBeside: 'Вкладка «{tab}» открыта рядом',
    merged: 'Области соединены',
    hidden: 'Вкладка «{tab}» скрыта',
    splitDone: 'Создана вторая область вкладок',
    focusArea: 'Область {n}',
  },
  /** Локальные поиск и фильтры списков (строка инструментов журнала/вкладки;
   *  панель фильтра выезжает из поисковой строки — отдельной кнопки нет,
   *  модель Битрикс24; глобальный «Умный поиск» — лупа в топбаре). */
  filters: {
    reset: 'Сбросить',
    save: 'Сохранить фильтр',
    savePlaceholder: 'Название фильтра',
    pin: 'Применять по умолчанию',
    unpin: 'Не применять по умолчанию',
    deletePreset: 'Удалить фильтр',
    dateFrom: 'С',
    dateTo: 'По',
    numberFrom: 'От',
    numberTo: 'До',
    /** Заголовок группы фильтров «Атрибуты» (кастомные поля, #431). */
    groupFields: 'Атрибуты',
    groupIndicators: 'Показатели',
    any: 'Все',
    yes: 'Да',
    notFound: 'Ничего не найдено',
  },
  /** Списки с расширением (#435): группировка/итоги/вид/CSV в панели фильтра,
   *  вкладки-списки карточки проекта, статусы выгрузки. */
  lists: listsUiStrings,
  nav: {
    home: 'Главная',
    tasks: 'Задачи',
    letters: 'Корреспонденция',
    crm: 'CRM',
    counterparties: 'Контрагенты',
    projects: 'Проекты',
    calendar: 'Календарь',
    chat: 'Мессенджер',
    company: 'Компания',
    reports: 'Отчёты',
    automation: 'Автоматизация',
    collapse: 'Свернуть меню',
    expand: 'Развернуть меню',
    settings: 'Настройки',
    editOrder: 'Изменить порядок',
    applyForAll: 'Применить для всех',
    customizeDone: 'Применить',
    customizeForAll: 'Для всех',
    resetDefault: 'Вернуть по умолчанию',
    hiddenSection: 'Скрытое',
    dragToReorder: 'Перетащить для изменения порядка',
  },
  topbar: {
    searchHint: 'Ctrl+K',
    smartSearch: 'Умный поиск',
    smartSearchHint: 'Ищет по смыслу: задачи, письма, проекты, чаты, люди',
    notifications: 'Уведомления',
    notificationsEmpty: 'Новых уведомлений нет',
    profile: 'Профиль',
    logout: 'Выйти',
    themeToLight: 'Светлая тема',
    themeToDark: 'Тёмная тема',
    appearance: 'Оформление и тема',
    downloadApp: 'Скачать приложение',
    downloadAppHint: 'Приложение Nodus для Windows',
    downloadAppForWindows: 'Скачать для Windows',
    updateApp: 'Обновить приложение',
    updateAppRestart: 'Обновить и перезапустить',
    updateAvailable: 'Доступна новая версия',
    updateDownloading: 'Загружается обновление',
    updateNone: 'Новых версий нет',
  },
  appearance: appearanceStrings,
  assistant: assistantStrings,
  auth: authStrings,
  /** Экран «открывается в приложении» (#1126): адрес портала открыт в
   *  обычном браузере — страница передаёт ссылку приложению. */
  handoff: {
    title: 'Nodus',
    subtitle: 'Корпоративный портал',
    lead: 'Эта ссылка открывается в приложении Nodus',
    hint: 'Если приложение не открылось само, нажмите кнопку ниже.',
    openInApp: 'Открыть в приложении',
    openInBrowser: 'Открыть в браузере',
    notInstalled: 'Приложение ещё не установлено?',
  },
  home: homeStrings,
  tasks: tasksStrings,
  /** Единое окно создания задачи (#432) — своя секция: строки окна общие
   *  для всех входов (страница задач, карточка сотрудника, чат, канбан). */
  taskCreate: taskCreateStrings,
  /** Дерево проекта (#467, ADR-0030) — своя секция: вкладка «Структура». */
  structure: structureStrings,
  /** Виды папок как настраиваемые типы (#556) — панель и группа. */
  nodeKinds: nodeKindsStrings,
  automation: automationStrings,
  absences: absencesStrings,
  /** Раздел «Календарь» и ресурсы компании (#470, эпик #475). */
  calendar: calendarStrings,
  access: accessStrings,
  customFields: customFieldsStrings,
  /** Настройки портала (#558, эпик #869): файловые серверы и будущие разделы. */
  portalSettings: portalSettingsStrings,
  /** Формулы в ячейках атрибутов (#632): редактор, ячейка, колонки, перенос. */
  formulas: formulasStrings,
  /** Конструктор окон ввода и замок записи (#496). */
  forms: formsStrings,
  letters: lettersStrings,
  counterparties: counterpartiesStrings,
  projects: projectsStrings,
  /** Дерево папок, стартовая форма со страницами, схема работ и роли проекта (#468, #38). */
  projectScheme: projectSchemeStrings,
  registries: registriesStrings,
  /** Раздел «Отчёты» и BI-конструктор (#1466, эпик #40). */
  reports: reportsStrings,
  /** Вкладки карточки из источников (#637): реестры, списки, чаты, связи. */
  cardSourceTabs: cardTabsStrings,
  kb: kbStrings,
  mail: mailStrings,
  richText: richTextStrings,
  search: searchStrings,
  chat: chatStrings,
  files: filesStrings,
  notifications: notificationsStrings,
  whatsNew: whatsNewStrings,
  employees: employeesStrings,
  /** Отладочная точка сокета (`?wsdebug=1`, #104) — не продуктовый индикатор. */
  wsDebug: {
    connectedLabel: 'WS: подключено',
    disconnectedLabel: 'WS: нет соединения',
    connectedHint: 'WS-сокет подключён (?wsdebug=1)',
    disconnectedHint: 'WS-сокет отключён — реконнект/фолбэк (?wsdebug=1)',
    popupBadge: 'Попапы',
    popupBadgeHint: 'Журнал решений по попапам оболочки (?wsdebug=1, #811)',
    popupTitle: 'Попапы: последние решения',
    popupEmpty: 'Решений пока нет',
    popupHint: 'Сверху новые. Оболочка: журнал в %LOCALAPPDATA%\\by.nodus.desktop\\logs.',
    popupClear: 'Очистить',
    popupReason: {
      not_shell: 'не оболочка',
      invalid_payload: 'событие не разобрано',
      own: 'своё сообщение',
      read: 'уже прочитано',
      not_active: 'гейт пропустил',
      looking: 'чат на виду — тишина',
      muted: 'беседа заглушена',
      snoozed: 'беседа отложена',
      thread_wait: 'тред: не наблюдатель',
      sent: 'попап запрошен',
      rejected: 'оболочка отклонила',
    },
  },
  desktop: desktopStrings,
  duration: durationStrings,
  /** Универсальные фильтры, операторы и выборщик субъектов (#1319). */
  universalFilters: filtersUiStrings,
  /** Мобильная адаптация и устанавливаемый PWA (#1283). */
  mobile: mobileStrings,
} as const;

export type UiStrings = typeof ui;
