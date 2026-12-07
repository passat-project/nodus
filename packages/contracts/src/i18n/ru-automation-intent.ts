/** Дополнительные параметры кнопки, действия и удаления статуса (#430, #856) — вынесено из ru-automation.ts (I5). */
export const intentStrings = {
  intent: 'Рабочая кнопка',
  intentSegments: { action: 'Рабочая', service: 'Служебная' },
  intentActionHint:
    'Учитывается в счётчике раздела «Задачи», фильтре «Ждут моего решения» и главной кнопке канбана',
  intentServiceHint:
    'Служебная кнопка — не попадает в счётчик задач и не перебивает главную кнопку в канбане',
  advancedSection: 'Дополнительно',
  advancedDefaultSummary: 'По умолчанию',
  backToStage: 'Назад',
  deleteStageConfirmTitle: 'Удалить статус',
  deleteStageConfirmBody:
    'Связанные переходы и действия этого статуса будут удалены из черновика маршрута.',
  deleteStageConfirmTasksPrefix: 'В этом статусе находится карточек:',
  deleteStageConfirmTasksSuffix:
    'При публикации потребуется выбрать другой статус для их переноса.',
} as const;
