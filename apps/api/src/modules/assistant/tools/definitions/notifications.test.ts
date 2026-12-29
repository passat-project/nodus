import { describe, expect, it } from 'vitest';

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

  it('правка паузы концентрации и категорий отражается в summary и fields (#2021)', () => {
    const input = {
      patch: {
        pauseUntil: '2026-12-30T09:00:00.000Z',
        categories: {
          direct: { bell: true, push: false },
          groups: { bell: false },
        },
      },
    };
    const summary = notificationsUpdateSettingsTool.card!.summary(input, {} as never);
    expect(summary).toContain('пауза: до');
    expect(summary).toContain('Личные сообщения (колокольчик: вкл, пуши: выкл)');
    expect(summary).toContain('Группы, чаты проектов и каналы (колокольчик: выкл)');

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
