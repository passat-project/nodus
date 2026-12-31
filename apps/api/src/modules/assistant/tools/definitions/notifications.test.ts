import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTIFICATION_CATEGORIES } from '@nodus/contracts';

import { buildCatalog } from '../catalog.js';
import {
  notificationsSettingsTool,
  notificationsUpdateSettingsTool,
} from './notifications.tools.js';

/** #932: настройки уведомлений — просмотр, карточка правки, флаг модуля. */

describe('настройки уведомлений', () => {
  it('просмотр: путь и человеческий текст', () => {
    expect(notificationsSettingsTool.build!({})).toEqual({ path: '/notifications/settings' });
    expect(
      notificationsSettingsTool.project!(
        {
          dndEnabled: true,
          dndStart: '22:00',
          dndEnd: '08:00',
          soundEnabled: true,
          soundPreset: 'nodus',
        },
        {},
      ).text,
    ).toBe('Не беспокоить: включено, тишина 22:00–08:00. Звук уведомлений: включён (Nodus)');
    expect(
      notificationsSettingsTool.project!(
        {
          dndEnabled: false,
          dndStart: '22:00',
          dndEnd: '08:00',
          soundEnabled: false,
          soundPreset: 'knock',
        },
        {},
      ).text,
    ).toContain('Звук уведомлений: выключен');
  });

  it('правка: частичный патч в теле и карточка словами (DND и звук)', () => {
    const input = {
      patch: {
        dndEnabled: true,
        dndStart: '22:00',
        dndEnd: '08:00',
        soundEnabled: true,
        soundPreset: 'knock' as const,
      },
    };
    expect(notificationsUpdateSettingsTool.build!(input)).toEqual({
      method: 'PATCH',
      path: '/notifications/settings',
      body: input.patch,
    });
    expect(notificationsUpdateSettingsTool.card!.summary(input, {} as never)).toBe(
      'не беспокоить: включить, с 22:00, до 08:00, звук: включить, мелодия: Стук',
    );
    const fields = notificationsUpdateSettingsTool.card!.fields(input, {} as never);
    expect(fields).toEqual(
      expect.arrayContaining([
        { label: 'Не беспокоить', value: 'включено' },
        { label: 'Начало тишины', value: '22:00' },
        { label: 'Конец тишины', value: '08:00' },
        { label: 'Звук уведомлений', value: 'включён' },
        { label: 'Мелодия уведомлений', value: 'Стук' },
      ]),
    );
  });

  it('пустой патч и неверное время отклоняются схемой', () => {
    expect(notificationsUpdateSettingsTool.input.safeParse({ patch: {} }).success).toBe(false);
    expect(
      notificationsUpdateSettingsTool.input.safeParse({ patch: { dndStart: '99:99' } }).success,
    ).toBe(false);
  });

  it('правка паузы концентрации и категорий (включая панель задач) отражается в summary, fields и проекции чтения (#2021, #2081)', () => {
    const input = {
      patch: {
        pauseUntil: '2026-12-30T09:00:00.000Z',
        categories: {
          direct: { bell: true, push: false },
          groups: { bell: false },
          tasks: { taskbar: true },
        },
      },
    };
    const summary = notificationsUpdateSettingsTool.card!.summary(input, {} as never);
    expect(summary).toContain('пауза: до');
    expect(summary).toContain('Личные сообщения (колокольчик: вкл, пуши: выкл)');
    expect(summary).toContain('Группы, чаты проектов и каналы (колокольчик: выкл)');
    expect(summary).toContain('Задачи, сроки и согласования (панель задач: вкл)');

    // Патч ТОЛЬКО столбца «Панель задач» не теряется в карточке подтверждения (#2081).
    const taskbarOnly = { patch: { categories: { groups: { taskbar: false } } } };
    expect(notificationsUpdateSettingsTool.card!.summary(taskbarOnly, {} as never)).toBe(
      'категории: Группы, чаты проектов и каналы (панель задач: выкл)',
    );
    expect(notificationsUpdateSettingsTool.card!.fields(taskbarOnly, {} as never)).toEqual([
      {
        label: 'Категории уведомлений',
        value: 'Группы, чаты проектов и каналы (панель задач: выкл)',
      },
    ]);

    // Проекция чтения настроек включает статус столбца «Панель задач».
    const readText = notificationsSettingsTool.project!(
      {
        dndEnabled: false,
        dndStart: '22:00',
        dndEnd: '08:00',
        soundEnabled: true,
        soundPreset: 'nodus',
        categories: DEFAULT_NOTIFICATION_CATEGORIES,
      },
      {},
    ).text;
    expect(readText).toContain('Личные сообщения: колокольчик выкл, пуши вкл, панель задач вкл');
    expect(readText).toContain(
      'Задачи, сроки и согласования: колокольчик вкл, пуши вкл, панель задач выкл',
    );

    const fields = notificationsUpdateSettingsTool.card!.fields(input, {} as never);
    expect(fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Пауза концентрации' }),
        expect.objectContaining({
          label: 'Категории уведомлений',
          value: expect.stringContaining('Личные сообщения'),
        }),
      ]),
    );

    const clearPause = { patch: { pauseUntil: null } };
    expect(notificationsUpdateSettingsTool.card!.summary(clearPause, {} as never)).toBe(
      'пауза: снять',
    );
  });

  it('без флага notifications инструментов модуля нет', () => {
    const without = buildCatalog({ permissions: ['assistant.use'], features: [] });
    expect(without.some((tool) => tool.id.startsWith('notifications.'))).toBe(false);
    const withFlag = buildCatalog({ permissions: ['assistant.use'], features: ['notifications'] });
    expect(withFlag.some((tool) => tool.id === 'notifications.settings')).toBe(true);
  });
});
