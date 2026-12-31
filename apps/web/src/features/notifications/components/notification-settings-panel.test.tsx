// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFICATION_CATEGORIES, ui, type NotificationSettings } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  settings: null as NotificationSettings | null,
  mutate: vi.fn(),
}));

vi.mock('../api/notifications-api.js', () => ({
  useNotificationSettings: () => ({ data: h.settings }),
  useUpdateNotificationSettings: () => ({ mutate: h.mutate }),
}));

vi.mock('../../../shared/ui/web-push-toggle.js', () => ({
  WebPushToggle: () => <div data-testid="web-push-toggle" />,
}));

import {
  formatPauseUntil,
  NotificationSettingsPanel,
  tomorrowMorningIso,
} from './notification-settings-panel.js';

function defaultSettings(): NotificationSettings {
  return {
    dndEnabled: true,
    dndStart: '22:00',
    dndEnd: '08:00',
    pauseUntil: null,
    categories: DEFAULT_NOTIFICATION_CATEGORIES,
    soundEnabled: true,
    soundPreset: 'nodus',
  };
}

beforeEach(() => {
  h.settings = defaultSettings();
});

afterEach(() => {
  cleanup();
  h.mutate.mockClear();
  h.settings = defaultSettings();
});

/** Unit-тесты встроенной панели настроек Центра уведомлений (#2021). */
describe('NotificationSettingsPanel (#2021)', () => {
  it('отображает пресеты паузы, DND и 7 категорий; клик по пресету и свитчу отправляет PATCH', () => {
    const onBack = vi.fn();
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <NotificationSettingsPanel onBack={onBack} />
      </QueryClientProvider>,
    );

    // Кнопка паузы «1 час», «30 мин», «2 часа», «До завтра» отправляют PATCH с ISO-датой.
    for (const label of [
      ui.notifications.pause30m,
      ui.notifications.pause1h,
      ui.notifications.pause2h,
      ui.notifications.pauseUntilTomorrow,
    ]) {
      h.mutate.mockClear();
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(h.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ pauseUntil: expect.any(String) }),
      );
    }

    // DND тумблер и поля времени отправляют PATCH.
    h.mutate.mockClear();
    fireEvent.click(screen.getByRole('switch', { name: ui.notifications.dndTitle }));
    expect(h.mutate).toHaveBeenCalledWith({ dndEnabled: false });
    fireEvent.change(screen.getByLabelText(ui.notifications.dndFrom), {
      target: { value: '23:00' },
    });
    expect(h.mutate).toHaveBeenCalledWith({ dndStart: '23:00' });
    fireEvent.change(screen.getByLabelText(ui.notifications.dndTo), {
      target: { value: '07:30' },
    });
    expect(h.mutate).toHaveBeenCalledWith({ dndEnd: '07:30' });

    // Категория «Срочные» заблокирована замками во всех 3 столбцах (без свитчей).
    expect(screen.getAllByLabelText(ui.notifications.categoryAlwaysOn)).toHaveLength(3);

    // Переключатели колокольчика, пушей и панели задач отправляют PATCH categories.
    h.mutate.mockClear();
    const directBell = screen.getByRole('switch', {
      name: `${ui.notifications.categoryLabels.direct}: ${ui.notifications.categoryColBell}`,
    });
    fireEvent.click(directBell);
    expect(h.mutate).toHaveBeenCalledWith({ categories: { direct: { bell: true } } });

    const directPush = screen.getByRole('switch', {
      name: `${ui.notifications.categoryLabels.direct}: ${ui.notifications.categoryColPush}`,
    });
    fireEvent.click(directPush);
    expect(h.mutate).toHaveBeenCalledWith({ categories: { direct: { push: false } } });

    const directTaskbar = screen.getByRole('switch', {
      name: `${ui.notifications.categoryLabels.direct}: ${ui.notifications.categoryColTaskbar}`,
    });
    fireEvent.click(directTaskbar);
    expect(h.mutate).toHaveBeenCalledWith({ categories: { direct: { taskbar: false } } });

    const tasksTaskbar = screen.getByRole('switch', {
      name: `${ui.notifications.categoryLabels.tasks}: ${ui.notifications.categoryColTaskbar}`,
    });
    fireEvent.click(tasksTaskbar);
    expect(h.mutate).toHaveBeenCalledWith({ categories: { tasks: { taskbar: true } } });

    // Кнопка «К списку» возвращает к ленте.
    fireEvent.click(screen.getByRole('button', { name: ui.notifications.backToList }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('при активной паузе показывает плашку и кнопку «Снять паузу»', () => {
    h.settings = {
      ...defaultSettings(),
      pauseUntil: new Date(Date.now() + 3600_000).toISOString(),
    };
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <NotificationSettingsPanel onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    const resumeBtn = screen.getByRole('button', { name: ui.notifications.pauseResume });
    fireEvent.click(resumeBtn);
    expect(h.mutate).toHaveBeenCalledWith({ pauseUntil: null });
  });

  it('formatPauseUntil показывает время сегодня, ДД.ММ в текущем году и ДД.ММ.ГГГГ на стыке лет (#2078)', () => {
    const dec31 = new Date(2026, 11, 31, 17, 0);
    const sameDay = new Date(2026, 11, 31, 19, 0).toISOString();
    expect(formatPauseUntil(sameDay, dec31)).toBe('19:00');

    const dec15 = new Date(2026, 11, 15, 17, 0);
    expect(formatPauseUntil(tomorrowMorningIso(dec15), dec15)).toBe('16.12, 09:00');

    // Стык годов: 31 декабря «До завтра» → 01.01.2027 09:00 с явным годом.
    expect(formatPauseUntil(tomorrowMorningIso(dec31), dec31)).toBe('01.01.2027, 09:00');
    expect(formatPauseUntil('not-a-date', dec31)).toBe('');
  });
});
