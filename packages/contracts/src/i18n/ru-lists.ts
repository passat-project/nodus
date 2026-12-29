import type { ListEntity, ListSystemField, ListViewLevel } from '../lists/list-view.schemas.js';

/**
 * Строки списков с расширением (#435): заголовки колонок системных полей
 * (CSV-выгрузка и панель фильтра) и названия уровней сохранённых настроек.
 * Терминология — русская деловая (ux-principles.md); один словарь на все
 * сущности списков (задачи/письма/папки), расхождения — в PER_ENTITY.
 */

const BASE: Record<ListSystemField, string> = {
  number: 'Номер',
  title: 'Название',
  stage: 'Статус',
  deadline: 'Срок',
  createdAt: 'Создано',
  assignee: 'Ответственный',
  type: 'Тип',
  project: 'Проект',
  folder: 'Папка',
  decidedBy: 'Кто решил',
  decidedAt: 'Когда решили',
  awaiting: 'Ожидает решения',
  systemState: 'Состояние',
  completedAt: 'Дата завершения',
  creator: 'Постановщик',
  outcome: 'Итог',
  resultIssued: 'Результат выдан',
  regNumber: 'Регистрационный номер',
  regDate: 'Дата регистрации',
  correspondent: 'Корреспондент',
  subject: 'Тема',
  sentAt: 'Дата отправки',
  executor: 'Исполнитель письма',
  resolver: 'Расписавший',
  author: 'Автор',
  signedBy: 'Подписал',
  receiptMethod: 'Способ поступления',
  sendMethod: 'Способ отправки',
  assignmentsCount: 'Поручения',
  spentMinutes: 'Часы',
  name: 'Название',
  kind: 'Вид папки',
  task: 'Задача',
  code: 'Шифр',
  portfolio: 'Портфель',
  archived: 'В архиве',
  manager: 'Руководитель',
  participant: 'Участник',
  fullName: 'ФИО',
  email: 'Почта',
  department: 'Подразделение',
  position: 'Должность',
  status: 'Статус',
  user: 'Сотрудник',
  hasAbsence: 'Есть отсутствия',
  dateFrom: 'Дата с',
  dateTo: 'Дата по',
  shortName: 'Краткое название',
  unp: 'УНП',
  address: 'Адрес',
  rsvpStatus: 'Мой ответ',
  organizer: 'Организатор',
  attendee: 'Участник',
  resource: 'Ресурс',
  visibility: 'Приватность',
  repeating: 'Повторение',
  typeId: 'Тип ресурса',
  resourceId: 'Ресурс',
  holderUserId: 'Держатель',
  ownerUserId: 'Ответственный',
  resourceStatus: 'Статус ресурса',
  openEnded: 'До возврата',
  linkedToMeeting: 'Связана со встречей',
  module: 'Раздел',
  owner: 'Владелец',
  mimeGroup: 'Тип файла',
  sizeBytes: 'Размер',
};

/** Переопределения по сущности (одно слово «Ответственный» у письма —
 *  адресат; у папки kind уже в базе). */
const PER_ENTITY: Partial<Record<ListEntity, Partial<Record<ListSystemField, string>>>> = {
  letter: {
    assignee: 'Адресат',
    stage: 'Статус маршрута',
    deadline: 'Срок ответа',
  },
};

/** Заголовок колонки системного поля для сущности списка. */
export function listSystemFieldLabel(entity: ListEntity, field: ListSystemField): string {
  return PER_ENTITY[entity]?.[field] ?? BASE[field];
}

/** Название уровня сохранённого фильтра (общий словарь UI и CSV-пометок). */
export const LIST_VIEW_LEVEL_LABELS: Record<ListViewLevel, string> = {
  personal: 'Личный фильтр',
  project: 'Общий фильтр проекта',
  type_default: 'Список типа по умолчанию',
  company: 'Общий фильтр',
};

export const listsStrings = {
  listViewLevelLabels: LIST_VIEW_LEVEL_LABELS,
  /** Ячейки логических атрибутов в CSV-выгрузке. */
  boolLabels: { true: 'да', false: 'нет' } as Record<'true' | 'false', string>,
  /** Заголовок колонки удалённого атрибута (список не ломается, #435). */
  removedFieldLabel: 'Удалённый атрибут',
  /** Имена сущностей списков (имя файла выгрузки, подписи). */
  listEntityLabels: {
    task: 'Задачи',
    letter: 'Письма',
    folder: 'Папки',
    registry_row: 'Строки реестра',
    project: 'Проекты',
    employee: 'Сотрудники',
    absence: 'Отсутствия',
    counterparty: 'Контрагенты',
    meeting: 'Встречи',
    resource_booking: 'Бронирования ресурсов',
    resource_type: 'Типы ресурсов',
    storage: 'Хранилище',
  } as Record<ListEntity, string>,
  /** Панель фильтра с расширением (#435): группировка, итоги, вид, CSV. */
  panel: {
    groupBy: 'Группировка',
    groupNone: 'Без группировки',
    groupWithoutValue: 'Без значения',
    totals: 'Итоги',
    addTotal: 'Добавить итог',
    totalCount: 'Количество',
    filled: 'Заполнено',
    sum: 'Сумма',
    min: 'Минимум',
    max: 'Максимум',
    ancestorFieldPrefix: 'Папка выше: ',
    groupWithoutKind: 'Без «{kind}»',
    folderListEmptyTitle: 'Подходящих папок нет',
    folderListEmptyHint:
      'В этом проекте пока нет папок, подходящих под условия списка. Добавьте папки в «Структуре» или измените фильтр.',
    totalValue: 'Значение',
    exportCsv: 'Выгрузить CSV',
    saveView: 'Сохранить как вид',
    viewNamePlaceholder: 'Название вида',
    savedViews: 'Сохранённые виды',
    deleteView: 'Удалить вид',
    viewDeleted: 'Вид удалён',
    viewSaved: 'Вид сохранён',
    saveViewError: 'Не удалось сохранить вид',
    rowsCount: 'записей',
    totalsRow: 'Итог',
    sortHint: 'Сортировка по колонке — на сервере',
  },
  /** Вкладки-списки карточки проекта (#435): создание из «+». */
  tabs: {
    addList: 'Новый список',
    addListTitle: 'Новый список',
    whatToShow: 'Что показывать',
    entityTask: 'Задачи этого проекта',
    entityLetter: 'Письма проекта',
    entityFolder: 'Папки проекта',
    tabName: 'Название вкладки',
    tabNamePlaceholder: 'Например, Переработки',
    access: 'Кому доступна вкладка',
    accessPersonal: 'Личная — только мне',
    accessPersonalHint: 'Вкладку видите только вы',
    accessProject: 'Общая — всему проекту',
    accessProjectHint: 'Вкладку видят все участники проекта',
    conditions: 'Условия',
    saveTab: 'Создать список',
    saveTabError: 'Не удалось сохранить вкладку',
    listTab: 'Список',
    deleteTab: 'Удалить вкладку-список',
    saveChanges: 'Сохранить изменения списка',
    changesSaved: 'Список обновлён',
    saveChangesError: 'Нет прав менять этот список',
    configure: 'Условия, колонки, группировка и итоги вкладки можно менять в её панели фильтра',
    editSettings: 'Редактировать настройки списка',
    editListTitle: 'Редактирование списка',
    saveTabEdit: 'Сохранить изменения',
    saveTabEditError: 'Не удалось сохранить изменения списка',
    /** Меню списка в строке инструментов вкладки (#1076): одно место для
     *  настройки и удаления — вместо карандаша рядом с карандашом проекта. */
    menu: 'Список',
    menuEdit: 'Настроить список…',
    menuDelete: 'Удалить список…',
    deleteTitle: 'Удалить список?',
    deleteLeadProject: 'Вкладка исчезнет у всех участников проекта. Сами записи не удаляются',
    deleteLeadPersonal: 'Вкладка исчезнет. Сами записи не удаляются',
    deleteConfirm: 'Удалить',
    deleted: 'Список удалён',
    restore: 'Вернуть',
    restoreError: 'Не удалось вернуть список',
    deleteError: 'Не удалось удалить список',
    /** Несохранённые правки вкладки: кнопки появляются, только когда вид изменён. */
    resetChanges: 'Сбросить',
    saveChangesShort: 'Сохранить',
  },
  /** Выгрузка CSV (#435): статусы фоновой очереди в тостах. */
  export: {
    preparing: 'Готовим выгрузку CSV…',
    ready: 'Файл CSV готов',
    failed: 'Выгрузка не удалась',
    downloadHint: 'Файл скачается автоматически',
  },
};
