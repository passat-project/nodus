/**
 * Русские строки управления иерархией задач (родительская задача, привязка
 * существующих подзадач, перенос ветки, DnD) и связанными задачами (#1965).
 * Вынесено в отдельный файл по порогу размера I5.
 */
export const taskHierarchyStrings = {
  /** Поле «Родительская задача» в карточке задачи. */
  parentField: 'Родительская задача',
  parentPick: 'Выбрать родительскую задачу',
  parentChange: 'Сменить родителя',
  parentDetach: 'Сделать самостоятельной',
  parentClosedHint: 'У закрытой задачи нельзя менять родителя — сначала верните её в работу',
  parentUpdated: 'Родительская задача обновлена',
  parentDetached: 'Задача стала самостоятельной',

  /** Привязка и открепление подзадач в карточке и левой панели. */
  subtaskAttachExisting: 'Привязать',
  subtaskAttachExistingHint: 'Привязать существующую задачу как подзадачу',
  subtaskAttachExistingTitle: 'Привязать существующие подзадачи',
  subtaskDetach: 'Открепить подзадачу',
  subtaskAttachedOne: 'Подзадача привязана',
  subtaskAttachedMany: 'Привязано подзадач:',
  subtaskAttachPartial: 'Часть задач не удалось привязать:',

  /** Меню узла и drag-and-drop в левой панели «Подзадачи». */
  branchMenuAddSubtask: 'Создать подзадачу',
  branchMenuAttachSubtask: 'Привязать существующую подзадачу',
  branchMenuChangeParent: 'Сменить родителя',
  branchMenuMakeStandalone: 'Сделать самостоятельной',
  branchDropStandalone: 'Перетащите сюда, чтобы сделать самостоятельной',

  /** Большое окно выбора задач (`TaskPickerDialog`). */
  pickerSearchPlaceholder: 'Поиск по названию, номеру или проекту',
  pickerCurrentProject: 'Текущий проект',
  pickerEmptyTitle: 'Задачи не найдены',
  pickerEmptyHint: 'Попробуйте изменить запрос или выключите фильтр «Текущий проект»',
  pickerErrorTitle: 'Не удалось загрузить список задач',
  pickerSelectedCount: 'Выбрано:',
  pickerConfirmAttach: 'Привязать',
  pickerConfirmRelate: 'Связать',
  pickerNoProject: 'Без проекта',
  pickerMaxSelectedHint: 'Максимум 50 задач за один раз',

  /** Диалог подтверждения переноса ветки в другой проект / без проекта. */
  reparentMoveTitle: 'Перенести задачу в другой проект?',
  reparentMoveToProjectPrefix: 'Задача переедет в проект',
  reparentMoveToNoProject: 'Задача станет без проекта, так как выбранный родитель без проекта.',
  reparentMoveSubtreeNote: 'Вместе с ней перенесутся все её подзадачи.',
  reparentMoveExternalNote: 'В закрытый проект будут привлечены внешние участники:',
  reparentMoveConfirm: 'Перенести и привязать',

  /** Подтверждение отвязки от проекта или родительской задачи по крестику (защита от случайного клика, #2068). */
  detachProjectTitle: 'Отвязать задачу от проекта?',
  detachProjectPrefix: 'Задача будет отвязана от проекта',
  detachProjectFolderSuffix: 'и убрана из папки',
  detachProjectNoFolderSuffix: 'и станет внепроектной.',
  detachProjectSubtasksNote: 'Все её подзадачи также будут отвязаны от проекта и папок.',
  detachProjectConfirm: 'Отвязать',
  detachParentTitle: 'Открепить от родительской задачи?',
  detachParentPrefix: 'Задача перестанет быть подзадачей',
  detachParentSuffix: 'и станет самостоятельной. Её проект и папка сохранятся.',
  detachParentConfirm: 'Открепить',

  /** Блок и вкладка «Связанные задачи». */
  relationsTitle: 'Связанные задачи',
  relationAddShort: 'Связать',
  relationAdd: 'Связать задачу',
  relationAddTitle: 'Добавить связанные задачи',
  relationRemove: 'Отвязать задачу',
  relationAddedOne: 'Связь добавлена',
  relationAddedMany: 'Добавлено связей:',
  relationRemoved: 'Связь удалена',
  relationKindLabel: 'Тип связи',
  relationKinds: {
    relates: 'Связана с',
    blocks: 'Блокирует',
    blockedBy: 'Заблокирована',
    precedes: 'Предшествует',
    follows: 'Следует за',
    duplicates: 'Дублирует',
    duplicatedBy: 'Дубликат',
  },

  /** Строки журнала «История» задачи. */
  historyParentSet: 'Родительская задача:',
  historyParentSetHidden: 'Указана родительская задача',
  historyParentChanged: 'Сменён родитель на',
  historyParentChangedHidden: 'Сменена родительская задача',
  historyParentDetached: 'Откреплена от родительской задачи',
  historyRelationAdded: 'Добавлена связь',
  historyRelationRemoved: 'Удалена связь',
} as const;
