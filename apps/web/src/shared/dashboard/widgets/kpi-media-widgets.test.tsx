// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const navMock = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navMock,
}));

import { getBuilderGroupFilterDimension } from '../model/cross-filter.js';
import { DashboardRuntimeProvider } from '../model/dashboard-runtime.js';
import { KpiWidget } from './kpi-widget.js';
import { MediaWidget, resolveMediaItemSrc } from './media-widget.js';

describe('KpiWidget, MediaWidget и cross-filter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('KpiWidget рендерит светофоры lower_better/higher_better, спарклайн, цель и переходы', () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const baseWidget = {
      id: 'k1',
      kind: 'kpi' as const,
      source: 'tasks' as const,
      title: 'Просрочка',
      metric: 'tasks_overdue' as const,
      icon: 'tasks' as const,
      tone: 'chart-1' as const,
      period: '30d' as const,
      showSparkline: true,
      linkTo: '/tasks',
      thresholds: { direction: 'lower_better' as const, good: 2, warn: 5 },
      layout: { x: 0, y: 0, w: 3, h: 3 },
    };

    const { rerender, container } = render(
      <KpiWidget
        widget={baseWidget}
        data={{
          kind: 'kpi',
          value: 4,
          unit: 'шт.',
          previousValue: 6,
          deltaPercent: -33,
          sparkline: [8, 6, 4],
        }}
        isEditing={false}
      />,
    );
    expect(container.querySelector('svg polyline')).not.toBeNull();
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' });
    expect(navMock).toHaveBeenCalledWith({ href: '/tasks' });

    // Внешняя ссылка + higher_better + цель (targetValue)
    rerender(
      <KpiWidget
        widget={{
          ...baseWidget,
          linkTo: 'https://example.com',
          targetValue: 100,
          thresholds: { direction: 'higher_better', good: 80, warn: 50 },
        }}
        data={{ kind: 'kpi', value: 90, previousValue: 80, deltaPercent: 12 }}
        isEditing={false}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(openSpy).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');
    expect(screen.getByText('90%')).toBeTruthy();

    // danger-пороги для обоих направлений
    rerender(
      <KpiWidget
        widget={{ ...baseWidget, thresholds: { direction: 'lower_better', good: 2, warn: 5 } }}
        data={{ kind: 'kpi', value: 10, previousValue: 5, deltaPercent: 100 }}
        isEditing={false}
      />,
    );
    expect(screen.getByText('10')).toBeTruthy();
  });

  it('MediaWidget поддерживает пустой экран, карусель, автопролистывание, ошибки и ссылки', () => {
    vi.useFakeTimers();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const runtime = {
      queryPrefix: 'test',
      queryWidget: vi.fn(),
      resolveFileUrl: (fileId: string) => `/signed/${fileId}`,
    };

    // 1. resolveMediaItemSrc для file + retry и невалидного url
    expect(
      resolveMediaItemSrc(
        { id: 'i1', source: 'file', fileId: 'f1' },
        2,
        (id) => `/files/${id}?sig=1`,
      ),
    ).toBe('/files/f1?sig=1&_r=2');
    expect(
      resolveMediaItemSrc(
        {
          id: 'i2',
          source: 'url',
          url: 'http://[::1',
          cacheBustDaily: true,
        },
        0,
      ),
    ).toBe('http://[::1');

    // 2. Пустой виджет
    const { rerender } = render(
      <DashboardRuntimeProvider value={runtime}>
        <MediaWidget
          widget={{
            id: 'm1',
            kind: 'media',
            title: 'Галерея',
            displayMode: 'carousel',
            fit: 'cover',
            autoPlaySeconds: 5,
            items: [],
            layout: { x: 0, y: 0, w: 6, h: 4 },
          }}
          isEditing={false}
        />
      </DashboardRuntimeProvider>,
    );
    expect(screen.getByText(/Добавьте изображение/i)).toBeTruthy();

    // 3. Карусель + автопролистывание + ошибка + Повторить + ссылки
    rerender(
      <DashboardRuntimeProvider value={runtime}>
        <MediaWidget
          widget={{
            id: 'm1',
            kind: 'media',
            title: 'Галерея',
            displayMode: 'carousel',
            fit: 'contain',
            autoPlaySeconds: 5,
            items: [
              { id: 'a', source: 'file', fileId: 'f1', caption: 'Фото 1', linkTo: '/projects' },
              {
                id: 'b',
                source: 'url',
                url: 'https://img.example/2.png',
                caption: 'Фото 2',
                linkTo: 'https://example.org',
                cacheBustDaily: false,
              },
              { id: 'c', source: 'file', fileId: 'f3', caption: 'Фото 3' },
            ],
            layout: { x: 0, y: 0, w: 6, h: 4 },
          }}
          isEditing={false}
        />
      </DashboardRuntimeProvider>,
    );
    expect(screen.getByText('1 / 3')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText('2 / 3')).toBeTruthy();
    fireEvent.click(screen.getByAltText('Фото 2'));
    expect(openSpy).toHaveBeenCalledWith('https://example.org', '_blank', 'noopener,noreferrer');

    // Ошибка картинки → кнопка Повторить
    fireEvent.error(screen.getByAltText('Фото 2'));
    fireEvent.click(screen.getByRole('button', { name: /Повторить/i }));
    expect(screen.getByAltText('Фото 2')).toBeTruthy();
    vi.useRealTimers();
  });

  it('getBuilderGroupFilterDimension сопоставляет все поля конструктора', () => {
    const expected: Array<[string, string | undefined]> = [
      ['portfolioId', 'portfolioId'],
      ['projectId', 'projectId'],
      ['projectStatus', 'projectStatus'],
      ['projectTypeId', 'projectTypeId'],
      ['status', 'taskStatus'],
      ['priority', 'taskPriority'],
      ['typeId', 'taskTypeId'],
      ['assigneeId', 'userId'],
      ['departmentId', 'departmentId'],
      ['direction', 'letterDirection'],
      ['stageId', 'letterStageId'],
      ['absenceType', 'absenceType'],
      ['unknownField', undefined],
    ];
    for (const [field, dim] of expected) {
      expect(getBuilderGroupFilterDimension(field)).toBe(dim);
    }
  });
});
