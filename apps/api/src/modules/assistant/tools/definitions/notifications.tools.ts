import { z } from 'zod';

import {
  CONFIGURABLE_NOTIFICATION_CATEGORIES,
  isNotificationPaused,
  ui,
  updateNotificationSettingsBodySchema,
  type NotificationCategoriesPatch,
  type NotificationCategoriesSettings,
  type NotificationSettings,
  type NotificationSoundPreset,
} from '@nodus/contracts';

import { companyDateTimeRu } from '../../../../core/time/company-time.js';
import { defineTool } from '../tool-definition.js';
import { asTyped } from '../projections.js';
import { field, fieldsOf } from './write-cards.js';
import { notificationsMeta } from './meta/notifications.meta.js';

/**
 * Настройки уведомлений сотрудника (#932, #2021, #2081): режим «не беспокоить»,
 * пауза концентрации, звук и матрица категорий (Колокольчик × Пуши × Панель задач).
 * Только свои настройки (API привязан к текущему сотруднику);
 * правка — карточкой подтверждения (ADR-0048, ADR-0049).
 */

/** Возвращает русскую подпись встроенной мелодии уведомлений (I15). */
function soundPresetLabel(preset: NotificationSoundPreset | undefined): string {
  return ui.notifications.soundPresets[preset ?? 'nodus'] ?? ui.notifications.soundPresets.nodus;
}

/** Форматирует ISO-метку паузы концентрации в поясе компании (с годом на стыке лет, #2078). */
function formatPauseLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return companyDateTimeRu(date);
}

/** Описывает патч матрицы категорий простым русским языком для карточки подтверждения. */
function formatCategoriesPatch(patch: NotificationCategoriesPatch | undefined): string | undefined {
  if (!patch) return undefined;
  const parts: string[] = [];
  for (const key of CONFIGURABLE_NOTIFICATION_CATEGORIES) {
    const rule = patch[key];
    if (!rule) continue;
    const channels: string[] = [];
    if (rule.bell !== undefined) {
      channels.push(`колокольчик: ${rule.bell ? 'вкл' : 'выкл'}`);
    }
    if (rule.push !== undefined) {
      channels.push(`пуши: ${rule.push ? 'вкл' : 'выкл'}`);
    }
    if (rule.taskbar !== undefined) {
      channels.push(`панель задач: ${rule.taskbar ? 'вкл' : 'выкл'}`);
    }
    if (channels.length > 0) {
      parts.push(`${ui.notifications.categoryLabels[key]} (${channels.join(', ')})`);
    }
  }
  return parts.length > 0 ? parts.join('; ') : undefined;
}

/** Описывает текущую матрицу категорий в проекции чтения настроек. */
function formatCategoriesSummary(
  categories: NotificationCategoriesSettings | undefined,
): string | null {
  if (!categories) return null;
  const parts = CONFIGURABLE_NOTIFICATION_CATEGORIES.map((key) => {
    const rule = categories[key];
    return `${ui.notifications.categoryLabels[key]}: колокольчик ${rule.bell ? 'вкл' : 'выкл'}, пуши ${rule.push ? 'вкл' : 'выкл'}, панель задач ${rule.taskbar ? 'вкл' : 'выкл'}`;
  });
  return `Категории: ${parts.join('; ')}`;
}

function settingsText(data: unknown): string {
  const settings = asTyped<NotificationSettings>(data);
  if (!settings) return 'Настройки уведомлений недоступны.';
  const dndText = settings.dndEnabled
    ? `Не беспокоить: включено, тишина ${settings.dndStart}–${settings.dndEnd}`
    : 'Не беспокоить: выключено (уведомления приходят круглосуточно)';
  const soundText =
    settings.soundEnabled === false
      ? 'Звук уведомлений: выключен'
      : `Звук уведомлений: включён (${soundPresetLabel(settings.soundPreset)})`;
  const parts = [dndText, soundText];
  if (settings.pauseUntil && isNotificationPaused(settings.pauseUntil)) {
    parts.push(`Пауза уведомлений: до ${formatPauseLabel(settings.pauseUntil)}`);
  }
  const categoriesText = formatCategoriesSummary(settings.categories);
  if (categoriesText) parts.push(categoriesText);
  return parts.join('. ');
}

export const notificationsSettingsTool = defineTool({
  ...notificationsMeta['notifications.settings'],
  id: 'notifications.settings',
  title: 'Уведомления: настройки',
  description:
    'Личные настройки уведомлений текущего сотрудника: режим «не беспокоить», пауза концентрации, звук и матрица категорий (колокольчик, пуши и панель задач).',
  keywords: [
    'настройки уведомлений',
    'не беспокоить',
    'режим тишины',
    'пауза уведомлений',
    'категории уведомлений',
    'dnd',
    'уведомления настройки',
  ],
  module: 'notifications',
  kind: 'read',
  featureFlag: 'notifications',
  hot: false,
  input: z.object({}),
  api: { method: 'GET', path: '/notifications/settings' },
  build: () => ({ path: '/notifications/settings' }),
  project: (data) => ({ text: settingsText(data) }),
});

export const notificationsUpdateSettingsTool = defineTool({
  ...notificationsMeta['notifications.update_settings'],
  id: 'notifications.update_settings',
  title: 'Уведомления: настроить тишину и категории',
  description:
    'Изменить режим «не беспокоить», паузу концентрации, звук или матрицу категорий (колокольчик, пуши и панель задач). Передаются только изменяемые поля; действие появится карточкой подтверждения.',
  keywords: [
    'включить не беспокоить',
    'выключить не беспокоить',
    'тишина с 22 до 8',
    'пауза уведомлений',
    'режим концентрации',
    'категории уведомлений',
    'панель задач счётчик',
    'пуши на реакции',
    'реакции уведомления',
    'dnd настройка',
    'update notification settings',
  ],
  module: 'notifications',
  kind: 'write',
  featureFlag: 'notifications',
  hot: false,
  input: z.object({ patch: updateNotificationSettingsBodySchema }),
  api: { method: 'PATCH', path: '/notifications/settings' },
  build: (input) => ({
    method: 'PATCH',
    path: '/notifications/settings',
    body: input.patch,
  }),
  project: (data) => ({ text: settingsText(data) }),
  card: {
    title: 'Обновить настройки уведомлений',
    summary: (input) => {
      const parts: string[] = [];
      if (input.patch.dndEnabled !== undefined) {
        parts.push(`не беспокоить: ${input.patch.dndEnabled ? 'включить' : 'выключить'}`);
      }
      if (input.patch.dndStart) parts.push(`с ${input.patch.dndStart}`);
      if (input.patch.dndEnd) parts.push(`до ${input.patch.dndEnd}`);
      if (input.patch.pauseUntil !== undefined) {
        parts.push(
          input.patch.pauseUntil === null
            ? 'пауза: снять'
            : `пауза: до ${formatPauseLabel(input.patch.pauseUntil)}`,
        );
      }
      if (input.patch.soundEnabled !== undefined) {
        parts.push(`звук: ${input.patch.soundEnabled ? 'включить' : 'выключить'}`);
      }
      if (input.patch.soundPreset) {
        parts.push(`мелодия: ${soundPresetLabel(input.patch.soundPreset)}`);
      }
      const categoriesSummary = formatCategoriesPatch(input.patch.categories);
      if (categoriesSummary) {
        parts.push(`категории: ${categoriesSummary}`);
      }
      return parts.length > 0 ? parts.join(', ') : 'Настройки уведомлений: без изменений';
    },
    fields: (input) =>
      fieldsOf([
        field(
          'Не беспокоить',
          input.patch.dndEnabled === undefined
            ? undefined
            : input.patch.dndEnabled
              ? 'включено'
              : 'выключено',
        ),
        field('Начало тишины', input.patch.dndStart),
        field('Конец тишины', input.patch.dndEnd),
        field(
          'Пауза концентрации',
          input.patch.pauseUntil === undefined
            ? undefined
            : input.patch.pauseUntil === null
              ? 'снять паузу'
              : `до ${formatPauseLabel(input.patch.pauseUntil)}`,
        ),
        field(
          'Звук уведомлений',
          input.patch.soundEnabled === undefined
            ? undefined
            : input.patch.soundEnabled
              ? 'включён'
              : 'выключен',
        ),
        field(
          'Мелодия уведомлений',
          input.patch.soundPreset ? soundPresetLabel(input.patch.soundPreset) : undefined,
        ),
        field('Категории уведомлений', formatCategoriesPatch(input.patch.categories)),
      ]),
    consequences:
      'Изменятся ваши личные настройки уведомлений (режим «не беспокоить», пауза концентрации, звук и/или категории доставки). Срочные уведомления всегда пробивают режим тишины; настройки видны только вам.',
  },
});

export const notificationsTools = [notificationsSettingsTool, notificationsUpdateSettingsTool];
