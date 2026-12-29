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

import { NotificationSettingsPanel } from './notification-settings-panel.js';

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

    // Кнопка паузы «1 час» вызывает PATCH с ISO-датой в будущем.
    fireEvent.click(screen.getByRole('button', { name: ui.notifications.pause1h }));
    expect(h.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ pauseUntil: expect.any(String) }),
    );

    // Категория «Срочные» заблокирована замками (без свитчей).
    expect(screen.getAllByLabelText(ui.notifications.categoryAlwaysOn)).toHaveLength(2);

    // Переключатель колокольчика для личных сообщений вызывает PATCH categories.direct.bell.
    h.mutate.mockClear();
    const directBell = screen.getByRole('switch', {
      name: `${ui.notifications.categoryLabels.direct}: ${ui.notifications.categoryColBell}`,
    });
    fireEvent.click(directBell);
    expect(h.mutate).toHaveBeenCalledWith({ categories: { direct: { bell: true } } });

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
});
