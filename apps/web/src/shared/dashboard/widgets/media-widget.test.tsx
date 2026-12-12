// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { DashboardWidget } from '@nodus/contracts';

import { DashboardRuntimeProvider } from '../model/dashboard-runtime.js';
import { MediaWidget, buildDailyDateStamp, resolveMediaItemSrc } from './media-widget.js';

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}));

const dummyRuntime = {
  queryPrefix: 'test',
  queryWidget: vi.fn(),
};

/** Юнит-тесты медиа-виджета «Изображение / Галерея» (адвент-календарь URL + галерея + C4 fallback, #1466). */
describe('MediaWidget (#1466)', () => {
  it('добавляет ежедневный `_d=YYYY-MM-DD` к внешней ссылке адвент-календаря', () => {
    const date = new Date(2026, 11, 12);
    expect(buildDailyDateStamp(date)).toBe('2026-12-12');
    const url = resolveMediaItemSrc(
      {
        id: 'adv-1',
        source: 'url',
        url: 'https://cdn.example.com/advent/today.png',
        cacheBustDaily: true,
      },
      0,
      undefined,
      date,
    );
    expect(url).toBe('https://cdn.example.com/advent/today.png?_d=2026-12-12');
  });

  it('рендерит `<img>` с `referrerPolicy="no-referrer"` и показывает заглушку с «Повторить» при ошибке (C4)', () => {
    const widget: Extract<DashboardWidget, { kind: 'media' }> = {
      id: 'w-media-1',
      kind: 'media',
      title: 'Адвент-календарь',
      layout: { x: 0, y: 0, w: 6, h: 6 },
      displayMode: 'single',
      fit: 'cover',
      autoPlaySeconds: 0,
      items: [
        {
          id: 'item-1',
          source: 'url',
          url: 'https://cdn.example.com/broken.png',
          cacheBustDaily: true,
          caption: 'Открытка дня',
        },
      ],
    };

    render(
      <DashboardRuntimeProvider value={dummyRuntime}>
        <MediaWidget widget={widget} isEditing={false} />
      </DashboardRuntimeProvider>,
    );

    const img = screen.getByRole('img', { name: 'Открытка дня' });
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img.getAttribute('src')).toContain('_d=');

    fireEvent.error(img);
    expect(screen.getByText('Изображение недоступно')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Повторить/i })).toBeTruthy();
  });
});
