// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DashboardWidget, WidgetQueryPayload } from '@nodus/contracts';

import { ChartWidget } from './chart-widget.js';
import { CalendarTodayWidget } from './calendar-today-widget.js';
import { registerCardBridge } from '../../lib/card-bridge.js';
import {
  AbsencesTodayWidget,
  BannerWidget,
  BirthdaysWidget,
  NewsFeedWidget,
} from './corporate-widgets.js';
import { KpiWidget } from './kpi-widget.js';
import { LeaderboardWidget } from './leaderboard-widget.js';
import { isInternalPortalPath, isSafeExternalHttpUrl } from './widget-icons.js';

const mockNavigate = vi.fn();

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}));

// В jsdom у ResizeObserver нет реализации — подставляем минимальный стаб для Apache ECharts.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub;

afterEach(() => {
  cleanup();
  mockNavigate.mockReset();
});

const baseLayout = { x: 0, y: 0, w: 4, h: 4 };

/** Юнит-тесты рендера всех BI- и корпоративных виджетов Главной (#1201). */
describe('Dashboard widgets (#1201)', () => {
  it('виджет календаря открывает конкретный день серии, бронь или весь раздел', () => {
    const open = vi.fn();
    const release = registerCardBridge(open);
    const time = {
      startsAt: '2032-04-01T12:00:00Z',
      endsAt: '2032-04-01T13:00:00Z',
      allDay: false,
    };
    const data = {
      kind: 'calendar_today' as const,
      activeResourceBookingsCount: 1,
      pendingInvitesCount: 1,
    };
    const page = render(
      <CalendarTodayWidget
        isEditing={false}
        data={{
          ...data,
          items: [
            {
              ...time,
              id: 'm',
              kind: 'meeting',
              title: 'Встреча',
              occurrenceStart: time.startsAt,
              rsvpStatus: 'pending',
              locationLabel: 'Зал',
            },
            { ...time, id: 'b', kind: 'booking', title: 'Выезд' },
          ],
        }}
      />,
    );
    fireEvent.click(screen.getByText('Встреча'));
    expect(open).toHaveBeenCalledWith(
      { kind: 'meeting', id: 'm', occurrenceStart: time.startsAt },
      undefined,
    );
    fireEvent.click(screen.getByText('Выезд'));
    expect(open).toHaveBeenCalledWith({ kind: 'booking', id: 'b' }, undefined);
    page.rerender(<CalendarTodayWidget isEditing={false} data={{ ...data, items: [] }} />);
    expect(screen.getByText('На сегодня встреч нет')).toBeTruthy();
    fireEvent.click(screen.getByText('Открыть календарь'));
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/calendar', search: {} });
    release();
  });
  it('KpiWidget отображает число, дельту и переходит по внутренней ссылке в режиме просмотра', () => {
    const widget: Extract<DashboardWidget, { kind: 'kpi' }> = {
      id: 'k1',
      kind: 'kpi',
      title: 'Активные задачи',
      layout: baseLayout,
      source: 'tasks',
      metric: 'tasks_active',
      period: '30d',
      tone: 'chart-1',
      icon: 'tasks',
      linkTo: '/tasks',
    };
    const data: Extract<WidgetQueryPayload, { kind: 'kpi' }> = {
      kind: 'kpi',
      value: 84,
      unit: 'шт.',
      previousValue: 70,
      deltaPercent: 20,
    };

    render(<KpiWidget widget={widget} data={data} isEditing={false} />);
    expect(screen.getByText('84')).toBeTruthy();
    expect(screen.getByText('+20%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button'));
    expect(mockNavigate).toHaveBeenCalledWith({ href: '/tasks' });
  });

  it('KpiWidget при минимальной высоте h=2 рендерит компактный однострочный режим с дельтой без обрезки', () => {
    const widget: Extract<DashboardWidget, { kind: 'kpi' }> = {
      id: 'k-compact',
      kind: 'kpi',
      title: 'Входящие письма',
      layout: { x: 0, y: 0, w: 3, h: 2 },
      source: 'correspondence',
      metric: 'letters_incoming',
      period: '30d',
      tone: 'chart-4',
      icon: 'mail',
    };
    render(
      <KpiWidget
        widget={widget}
        data={{ kind: 'kpi', value: 12, previousValue: 10, deltaPercent: -15 }}
        isEditing={false}
      />,
    );
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.getByText('-15%')).toBeTruthy();
    // В компактном режиме длинная подпись «к прошлому периоду» перенесена в title-тултип.
    expect(screen.queryByText('к прошлому периоду')).toBeNull();
  });

  it('ChartWidget рендерит все 5 типов графиков без ошибок', () => {
    const points = [
      { key: 'a', label: 'В работе', value: 12 },
      { key: 'b', label: 'Закрыты', value: 24 },
    ];
    for (const chartType of ['bar', 'horizontal_bar', 'line', 'area', 'donut'] as const) {
      const { unmount } = render(
        <ChartWidget
          widget={{
            id: `c-${chartType}`,
            kind: 'chart',
            title: 'График',
            layout: baseLayout,
            source: 'tasks',
            metric: 'tasks_by_status',
            chartType,
            period: '30d',
            tone: 'chart-2',
            showLegend: true,
          }}
          data={{ kind: 'chart', points, total: 36 }}
        />,
      );
      unmount();
    }
  });

  it('LeaderboardWidget поддерживает кросс-фильтрацию кликом и переход по стрелке', () => {
    const onToggle = vi.fn();
    render(
      <LeaderboardWidget
        widget={{
          id: 'l1',
          kind: 'leaderboard',
          title: 'Топ проектов',
          layout: baseLayout,
          source: 'tasks',
          metric: 'projects_top_tasks',
          period: '30d',
          limit: 5,
          tone: 'chart-3',
        }}
        data={{
          kind: 'leaderboard',
          unit: 'ч',
          rows: [
            {
              id: '00000000-0000-4000-8000-00000000a001',
              label: 'ЖК Северный',
              value: 42,
              linkTo: '/projects',
            },
            {
              id: '00000000-0000-4000-8000-00000000b001',
              label: 'Иван Петров',
              value: 12,
              user: {
                id: '00000000-0000-4000-8000-00000000b001',
                displayName: 'Иван Петров',
                avatarUrl: null,
              },
            },
          ],
        }}
        isEditing={false}
        onToggleCrossFilter={onToggle}
      />,
    );
    expect(screen.getByText('ЖК Северный')).toBeTruthy();
    expect(screen.getByText('42 ч')).toBeTruthy();
    fireEvent.click(screen.getByText('ЖК Северный'), { ctrlKey: true });
    expect(onToggle).toHaveBeenCalledWith(
      {
        dimension: 'projectId',
        value: '00000000-0000-4000-8000-00000000a001',
        label: 'ЖК Северный',
        sourceWidgetId: 'l1',
      },
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Открыть раздел' }));
    expect(mockNavigate).toHaveBeenCalledWith({ href: '/projects' });
  });

  it('рендерит корпоративные виджеты: новости, отсутствия, дни рождения и баннер', () => {
    render(
      <div>
        <NewsFeedWidget
          isEditing={false}
          data={{
            kind: 'news_feed',
            channelId: 'c1',
            channelTitle: 'Новости компании',
            items: [
              {
                id: 'm1',
                seq: 1,
                text: 'Запущен дашборд',
                author: { id: 'u1', displayName: 'Анна', avatarUrl: null },
                createdAt: '2026-12-02T09:00:00.000Z',
                attachmentCount: 1,
              },
            ],
          }}
        />
        <AbsencesTodayWidget
          isEditing={false}
          data={{
            kind: 'absences_today',
            todayCount: 1,
            items: [
              {
                user: { id: 'u2', displayName: 'Павел', avatarUrl: null },
                type: 'vacation',
                startDate: '2026-12-01',
                endDate: '2026-12-10',
                isCurrent: true,
              },
            ],
          }}
        />
        <BirthdaysWidget
          data={{
            kind: 'birthdays',
            items: [
              {
                user: { id: 'u3', displayName: 'Ольга', avatarUrl: null },
                date: '2026-12-02',
                isToday: true,
              },
            ],
          }}
        />
        <BannerWidget
          isEditing={false}
          widget={{
            id: 'b1',
            kind: 'banner',
            title: 'Объявление',
            layout: baseLayout,
            body: 'Общий сбор в пятницу в 15:00.',
            actionLabel: 'Открыть задачи',
            actionUrl: '/tasks',
            tone: 'chart-1',
          }}
        />
      </div>,
    );

    expect(screen.getByText('Запущен дашборд')).toBeTruthy();
    expect(screen.getByText('Павел')).toBeTruthy();
    expect(screen.getByText('Ольга')).toBeTruthy();
    expect(screen.getByText('Общий сбор в пятницу в 15:00.')).toBeTruthy();

    fireEvent.click(screen.getByText('Запущен дашборд'));
    expect(mockNavigate).toHaveBeenCalledWith({
      to: '/chat/$conversationId',
      params: { conversationId: 'c1' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Открыть задачи/ }));
    expect(mockNavigate).toHaveBeenCalledWith({ href: '/tasks' });
  });

  it('защита URL на клиенте: режет /\\evil.com, //evil.com и javascript: (Sec-2)', () => {
    expect(isInternalPortalPath('/projects?cards=project:p1')).toBe(true);
    expect(isInternalPortalPath('/\\evil.com')).toBe(false);
    expect(isInternalPortalPath('//evil.com')).toBe(false);
    expect(isInternalPortalPath('/\tevil.com')).toBe(false);
    expect(isSafeExternalHttpUrl('https://nodus.by')).toBe(true);
    expect(isSafeExternalHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalHttpUrl('data:text/html,hi')).toBe(false);
  });
});
