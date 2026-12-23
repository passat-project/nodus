/**
 * Строки условных веток старта маршрута в инспекторе панели редактора (#1808).
 * Вынесено из `ru-automation.ts` (лимит строк, I5).
 */
export const startBranchStrings = {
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
} as const;
