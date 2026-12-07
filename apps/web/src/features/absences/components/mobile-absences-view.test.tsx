// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type Absence, type UserListItem } from '@nodus/contracts';

import type { TimelineGroup } from '../lib/timeline-rows.js';
import { MobileAbsencesView } from './mobile-absences-view.js';

const sampleUser = {
  id: 'u-1',
  displayName: 'Дмитрий Козлов',
  positionName: 'Архитектор',
  avatarUrl: null,
  status: 'active',
} as unknown as UserListItem;

const activeAbsence = {
  id: 'abs-1',
  userId: 'u-1',
  type: 'vacation',
  startDate: '2026-12-01',
  endDate: '2026-12-10',
  startTime: null,
  endTime: null,
  substitute: null,
} as unknown as Absence;

const upcomingAbsence = {
  id: 'abs-2',
  userId: 'u-1',
  type: 'business_trip',
  startDate: '2026-12-15',
  endDate: '2026-12-18',
  startTime: null,
  endTime: null,
  substitute: null,
} as unknown as Absence;

const pastAbsence = {
  id: 'abs-3',
  userId: 'u-1',
  type: 'sick',
  startDate: '2026-12-01',
  endDate: '2026-12-03',
  startTime: '09:00',
  endTime: '18:00',
  substitute: { id: 'u-2', displayName: 'Ольга Смирнова' },
} as unknown as Absence;

describe('MobileAbsencesView', () => {
  afterEach(() => {
    cleanup();
  });

  it('разделяет отсутствия на «Сейчас отсутствуют», «Ближайшие» и прошедшие, обрабатывает клики и поиск', () => {
    const onCreate = vi.fn();
    const onOpenAbsence = vi.fn();
    const onOpenEmployee = vi.fn();
    const onShiftPeriod = vi.fn();
    const onQueryChange = vi.fn();

    const groups: TimelineGroup[] = [
      {
        id: 'dep-1',
        name: 'Проектный отдел',
        rows: [
          {
            user: sampleUser,
            laneCount: 1,
            bars: [
              { absence: activeAbsence, bar: {} as never, lane: 0 },
              { absence: upcomingAbsence, bar: {} as never, lane: 0 },
              { absence: pastAbsence, bar: {} as never, lane: 0 },
            ],
          },
        ],
      },
    ];

    render(
      <MobileAbsencesView
        groups={groups}
        today="2026-12-06"
        periodLabel="Декабрь 2026"
        query=""
        onQueryChange={onQueryChange}
        onShiftPeriod={onShiftPeriod}
        onToday={vi.fn()}
        onPickDate={vi.fn()}
        onCreate={onCreate}
        onOpenAbsence={onOpenAbsence}
        onOpenEmployee={onOpenEmployee}
        isLoading={false}
      />,
    );

    expect(screen.getByText(ui.mobile.absences.awayNow)).toBeTruthy();
    expect(screen.getByText(ui.mobile.absences.upcoming)).toBeTruthy();

    // Клик по карточке отсутствия и по сотруднику + клавиатурная активация
    const cards = screen.getAllByText('Дмитрий Козлов');
    fireEvent.click(cards[0]!);
    expect(onOpenEmployee).toHaveBeenCalledWith('u-1');

    const cardDiv = cards[0]!.closest('[role="button"]') as HTMLElement;
    fireEvent.click(cardDiv);
    fireEvent.keyDown(cardDiv, { key: 'Enter' });
    expect(onOpenAbsence).toHaveBeenCalledWith('abs-1');

    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));
    expect(onCreate).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: ui.absences.prevPeriod }));
    expect(onShiftPeriod).toHaveBeenCalledWith(-1);

    fireEvent.click(screen.getByRole('button', { name: ui.absences.nextPeriod }));
    expect(onShiftPeriod).toHaveBeenCalledWith(1);

    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersTitle }));
    fireEvent.change(screen.getByLabelText(ui.mobile.menu.employees), {
      target: { value: 'Козлов' },
    });
    expect(onQueryChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(onQueryChange).toHaveBeenCalledWith('Козлов');
  });

  it('показывает скелетоны при загрузке', () => {
    const { container } = render(
      <MobileAbsencesView
        groups={[]}
        today="2026-12-06"
        periodLabel="Декабрь 2026"
        query=""
        onQueryChange={vi.fn()}
        onShiftPeriod={vi.fn()}
        onToday={vi.fn()}
        onPickDate={vi.fn()}
        onCreate={vi.fn()}
        onOpenAbsence={vi.fn()}
        onOpenEmployee={vi.fn()}
        isLoading
      />,
    );
    expect(container.querySelectorAll('.h-20').length).toBe(4);
  });

  it('показывает пустое состояние при отсутствии записей', () => {
    render(
      <MobileAbsencesView
        groups={[]}
        today="2026-12-06"
        periodLabel="Декабрь 2026"
        query=""
        onQueryChange={vi.fn()}
        onShiftPeriod={vi.fn()}
        onToday={vi.fn()}
        onPickDate={vi.fn()}
        onCreate={vi.fn()}
        onOpenAbsence={vi.fn()}
        onOpenEmployee={vi.fn()}
        isLoading={false}
      />,
    );
    expect(screen.getByText(ui.mobile.absences.empty)).toBeTruthy();
  });
});
