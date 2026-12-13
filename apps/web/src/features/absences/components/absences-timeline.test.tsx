// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type Absence, type UserListItem } from '@nodus/contracts';

import { buildTimeline } from '../../../shared/ui/timeline/timeline-scale.js';
import type { TimelineGroup } from '../lib/timeline-rows.js';
import { AbsencesTimeline } from './absences-timeline.js';

const TODAY = '2026-12-10';

const absence = (patch: Partial<Absence> = {}): Absence =>
  ({
    id: 'a1',
    userId: 'u1',
    type: 'vacation',
    status: 'confirmed',
    startDate: '2026-12-07',
    endDate: '2026-12-11',
    startTime: null,
    endTime: null,
    comment: null,
    substitute: null,
    createdBy: null,
    canEdit: true,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...patch,
  }) as Absence;

const user = (patch: Partial<UserListItem> = {}): UserListItem =>
  ({
    id: 'u1',
    displayName: 'Воронич Алина Петровна',
    avatarUrl: null,
    status: 'active',
    position: null,
    departmentId: null,
    ...patch,
  }) as UserListItem;

const groups: TimelineGroup[] = [
  {
    id: 'd1',
    name: 'BIM-технологии',
    rows: [
      {
        user: user(),
        laneCount: 1,
        bars: [
          {
            absence: absence(),
            bar: {
              startIndex: 6,
              endIndex: 10,
              clippedStart: false,
              clippedEnd: false,
              openEnded: false,
            },
            lane: 0,
          },
        ],
      },
    ],
  },
];

const handlers = {
  onOpenAbsence: vi.fn(),
  onOpenEmployee: vi.fn(),
  onBarDragStart: vi.fn(),
  onBarNudge: vi.fn(),
  onCreateStart: vi.fn(),
};

function renderTimeline(patch: Record<string, unknown> = {}) {
  return render(
    <AbsencesTimeline
      groups={groups}
      timeline={buildTimeline('month', TODAY)}
      today={TODAY}
      periodLabel="Декабрь 2026"
      anchor={TODAY}
      onPickDate={vi.fn()}
      onShiftPeriod={vi.fn()}
      canAddFor={() => true}
      vacationByUser={null}
      gesture={null}
      preview={null}
      handlers={handlers}
      isLoading={false}
      isError={false}
      onRetry={vi.fn()}
      {...patch}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('график отсутствий (#1097)', () => {
  it('рисует группу, строку, полосу с причиной и легенду', () => {
    renderTimeline();
    const groupLabel = screen.getByText('BIM-технологии').closest('div') as HTMLElement;
    expect(groupLabel).toBeTruthy();
    // Заголовок подразделения должен оставаться sticky (без перекрытия relative, #1171).
    expect(groupLabel.className).toContain('sticky');
    expect(groupLabel.className).not.toContain('relative');
    // Сетка календаря ограничена высотой реальных строк (без flex-1 в пустую зону).
    const gridBody = document.querySelector('[data-timeline-grid-body]') as HTMLElement;
    expect(gridBody).toBeTruthy();
    expect(gridBody.className).not.toContain('flex-1');
    expect(screen.getByText('Воронич Алина')).toBeTruthy();
    const bar = document.querySelector('[data-absence-bar]');
    expect(bar?.getAttribute('title')).toContain('Трудовой отпуск');
    expect(screen.getByText('Отпуск')).toBeTruthy();
  });

  it('полоса по ожидающему периоду стоит на новом месте до решения', () => {
    renderTimeline({
      preview: { userId: 'u1', absenceId: 'a1', startDate: '2026-12-09', endDate: '2026-12-14' },
    });
    const bar = document.querySelector('[data-absence-bar]') as HTMLElement;
    expect(bar.getAttribute('title')).toContain('9–14 декабря');
  });

  it('клик по полосе открывает запись, по сотруднику — карточку', () => {
    renderTimeline();
    fireEvent.click(document.querySelector('[data-absence-bar]') as HTMLElement);
    expect(handlers.onOpenAbsence).toHaveBeenCalledWith('a1');
    fireEvent.click(screen.getByText('Воронич Алина'));
    expect(handlers.onOpenEmployee).toHaveBeenCalled();
  });

  it('стрелки на полосе сдвигают край на день', () => {
    renderTimeline();
    const bar = document.querySelector('[data-absence-bar]') as HTMLElement;
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    fireEvent.keyDown(bar, { key: 'ArrowRight', shiftKey: true });
    fireEvent.keyDown(bar, { key: 'ArrowLeft', shiftKey: true });
    expect(handlers.onBarNudge).toHaveBeenCalled();
  });

  it('листалка периода: назад/вперёд и календарь даты', () => {
    renderTimeline();
    fireEvent.click(screen.getByRole('button', { name: 'Предыдущий период' }));
    fireEvent.click(screen.getByRole('button', { name: 'Следующий период' }));
    expect(screen.getByRole('button', { name: /Перейти к дате/ })).toBeTruthy();
  });

  it('загрузка — скелетон без строк, ошибка — текст и повтор', () => {
    renderTimeline({ groups: [], isLoading: true });
    expect(document.querySelector('[data-absence-row]')).toBeNull();
    cleanup();
    const retry = vi.fn();
    renderTimeline({ groups: [], isError: true, onRetry: retry });
    expect(screen.getByText('Не удалось загрузить график отсутствий')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(retry).toHaveBeenCalled();
  });

  it('пусто: сотрудников нет и кнопка сброса фильтров', () => {
    const onResetFilters = vi.fn();
    renderTimeline({ groups: [], hasActiveFilters: true, onResetFilters });
    expect(screen.getByText('Сотрудники не найдены')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.absences.resetFilters }));
    expect(onResetFilters).toHaveBeenCalledTimes(1);
  });

  it('ошибка при keepPreviousData показывается заметным верхним баннером', () => {
    const retry = vi.fn();
    renderTimeline({ isError: true, onRetry: retry });
    expect(screen.getByRole('alert').textContent).toContain(ui.absences.loadError);
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('открытый период, дорожки пересечений и счётчик отпуска', () => {
    const sick = absence({ id: 'a2', type: 'sick', endDate: null, startDate: '2026-12-09' });
    renderTimeline({
      vacationByUser: new Map([['u1', { planned: 14, used: 7 }]]),
      groups: [
        {
          id: 'd1',
          name: 'BIM-технологии',
          rows: [
            {
              user: user(),
              laneCount: 2,
              bars: [
                {
                  absence: absence(),
                  bar: {
                    startIndex: 6,
                    endIndex: 10,
                    clippedStart: false,
                    clippedEnd: false,
                    openEnded: false,
                  },
                  lane: 0,
                },
                {
                  absence: sick,
                  bar: {
                    startIndex: 8,
                    endIndex: 14,
                    clippedStart: false,
                    clippedEnd: false,
                    openEnded: true,
                  },
                  lane: 1,
                },
              ],
            },
          ],
        },
      ],
    });
    const bars = document.querySelectorAll('[data-absence-bar]');
    expect(bars).toHaveLength(2);
    expect(document.body.textContent).toContain('7/14');
  });

  it('протяжка: фантомная ячейка с датами и с часами в дневном масштабе', () => {
    renderTimeline({
      gesture: { kind: 'create', rowId: 'u1', fromIndex: 6, toIndex: 9 },
    });
    const ghost = document.querySelector('[data-absence-selection]');
    expect(ghost?.textContent).toMatch(/7–10 декабря/);
    cleanup();
    renderTimeline({
      timeline: buildTimeline('day', TODAY),
      gesture: {
        kind: 'create',
        rowId: 'u1',
        fromIndex: 0,
        toIndex: 0,
        fromSlot: 14,
        toSlot: 17,
        startTime: '15:00',
        endTime: '17:00',
      },
    });
    const dayGhost = document.querySelector('[data-absence-selection]');
    expect(dayGhost?.textContent).toContain('15:00–17:00');
  });

  it('режим «График отпусков»: полоса показывает адаптивные даты без лишнего слова «Отпуск»', () => {
    renderTimeline({
      timeline: buildTimeline('year', TODAY),
      vacationByUser: new Map([['u1', { planned: 14, used: 7 }]]),
    });
    const bar = document.querySelector('[data-absence-bar="a1"]') as HTMLElement;
    expect(bar.textContent).toContain('7');
    expect(bar.textContent).toContain('07.12');
    expect(bar.textContent).toContain('07.12–11.12');
    expect(bar.textContent).toContain('7–11 декабря');
    expect(bar.textContent).not.toContain('Отпуск');
  });

  it('год: шапка только с месяцами, подсвечена колонка текущего месяца целиком', () => {
    renderTimeline({ timeline: buildTimeline('year', TODAY) });
    expect(screen.getByText('янв')).toBeTruthy();
    const todayCol = document.querySelector('[data-today-line]') as HTMLElement;
    expect(todayCol).toBeTruthy();
    // Декабрь — 31/365 ≈ 8.49% ширины (не 0.27% одного дня).
    expect(Number.parseFloat(todayCol.style.width)).toBeGreaterThan(7);
  });

  it('день: подсвечена только колонка текущего часа в рабочем окне 08:00–20:00', () => {
    renderTimeline({ timeline: buildTimeline('day', TODAY), currentHour: 11 });
    const hourCol = document.querySelector('[data-today-line]') as HTMLElement;
    expect(hourCol).toBeTruthy();
    // 11:00 — четвёртая колонка окна 08:00–20:00 (3/12 = 25%, ширина 1/12 ≈ 8.33%).
    expect(hourCol.style.left).toBe('25%');
    expect(Number.parseFloat(hourCol.style.width)).toBeCloseTo(100 / 12, 1);
    expect(screen.getByText('11').className).toContain('text-primary');
    cleanup();
    // Ночью (вне рабочего окна) подсветки колонки нет.
    renderTimeline({ timeline: buildTimeline('day', TODAY), currentHour: 2 });
    expect(document.querySelector('[data-today-line]')).toBeNull();
  });
});
