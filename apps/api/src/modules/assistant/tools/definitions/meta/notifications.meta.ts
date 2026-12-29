import type { ToolStandard } from '../../tool-definition.js';

/** Стандарт описания настроек уведомлений (#932, #2021): DND, пауза концентрации, звук и категории. */
export const notificationsMeta = {
  'notifications.settings': {
    why: 'Показать личные настройки уведомлений: режим «не беспокоить», паузу концентрации, звук и матрицу категорий (колокольчик и пуши).',
    whenToUse:
      '«Покажи мои настройки уведомлений», «когда у меня режим тишины», «включена ли пауза», «какие категории приходят в колокольчик».',
    whenNotToUse:
      'Не для журнала уведомлений (notifications.list) и не для правки (notifications.update_settings).',
    subject: 'уведомление',
    effect: 'read',
    example: { input: {}, note: 'без аргументов: настройки текущего сотрудника' },
    returns: 'Режим тишины («ЧЧ:ММ–ЧЧ:ММ»), пауза концентрации, звук и матрица категорий.',
    nextStep: 'Предложи изменить окно тишины, паузу или категории, если сотрудник просит.',
    intent: 'get',
  },
  'notifications.update_settings': {
    why: 'Настроить режим «не беспокоить», паузу концентрации, звук и матрицу категорий доставки (колокольчик и пуши).',
    whenToUse:
      '«Включи режим не беспокоить», «поставь паузу уведомлений на час», «выключи пуши для групп», «тишина с 22:00 до 08:00».',
    whenNotToUse:
      'Не для просмотра (notifications.settings) и не для чужих настроек — правятся только свои.',
    subject: 'уведомление',
    effect: 'irreversible',
    example: {
      input: { patch: { dndEnabled: true, dndStart: '22:00', dndEnd: '08:00' } },
      note: 'patch — updateNotificationSettingsBodySchema; хотя бы одно поле',
    },
    returns: 'Карточка подтверждения; после выполнения — обновлённые настройки уведомлений.',
    nextStep: 'Покажи настройки уведомлений, чтобы сотрудник убедился.',
    intent: 'update',
  },
} satisfies Record<string, ToolStandard>;
