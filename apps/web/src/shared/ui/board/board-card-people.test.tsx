// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import type { TaskListItem } from '@nodus/contracts';

import { useAuthStore } from '../../auth-store.js';
import { prioritizeViewerFirst } from './board-card-people.js';
import { BoardTaskCard } from './board-task-card.js';

/** Тесты блока ролей (`Постановщик › Ответственный`, соисполнители, наблюдатели),
 *  правила «Я — первый», чек-листа и вложений карточки канбана (#1901). */

const CREATOR = { id: 'u-creator', displayName: 'Иванов И.', avatarUrl: null };
const ASSIGNEE = { id: 'u-assignee', displayName: 'Петров П.', avatarUrl: null };
const CO1 = { id: 'u-co-1', displayName: 'Сидоров С.', avatarUrl: null };
const CO2 = { id: 'u-co-2', displayName: 'Ночная А.', avatarUrl: null };
const CO3 = { id: 'u-co-3', displayName: 'Воронич А.', avatarUrl: null };
const OBS1 = { id: 'u-obs-1', displayName: 'Маторин А.', avatarUrl: null };
const OBS2 = { id: 'u-obs-2', displayName: 'Ночная А.', avatarUrl: null };

function taskOf(extra: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: '21000000-0000-4000-8000-000000000001',
    number: 201,
    title: 'Согласовать АР',
    type: {
      id: '31000000-0000-4000-8000-000000000001',
      code: 'std',
      name: 'Стандартный',
      category: 'task',
      icon: 'square-check',
      color: 'teal',
    },
    stage: {
      id: '32000000-0000-4000-8000-000000000001',
      name: 'В работе',
      order: 0,
      systemState: 'active',
      color: 'info',
      outcome: null,
    },
    personalStageId: null,
    priority: 'normal',
    deadline: null,
    creator: CREATOR,
    assignee: ASSIGNEE,
    participants: [],
    observers: [],
    project: null,
    parentId: null,
    nodeId: null,
    spentMinutes: 0,
    plannedMinutes: null,
    commentsCount: 0,
    attachmentsCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    source: 'manual',
    customFields: {},
    updatedAt: '2026-12-25T09:00:00.000Z',
    ...extra,
  };
}

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
});

describe('BoardCardPeopleCluster & счетчики карточки (#1901)', () => {
  it('prioritizeViewerFirst поднимает текущего пользователя первым в списке без мутации исходного массива', () => {
    const source = [CO1, CO2, CO3];
    expect(prioritizeViewerFirst(source, 'u-co-2').map((u) => u.id)).toEqual([
      'u-co-2',
      'u-co-1',
      'u-co-3',
    ]);
    expect(source.map((u) => u.id)).toEqual(['u-co-1', 'u-co-2', 'u-co-3']);
    expect(prioritizeViewerFirst(source, null).map((u) => u.id)).toEqual([
      'u-co-1',
      'u-co-2',
      'u-co-3',
    ]);
  });

  it('рисует Постановщика, Ответственного, соисполнителей (+N), наблюдателей (+N), чек-лист и файлы, поднимая «Я» первым', () => {
    useAuthStore.setState({
      user: {
        id: 'u-obs-2',
        email: 'night-a@nodus.local',
        displayName: 'Ночная А.',
        avatarUrl: null,
        permissions: [],
      } as never,
    });

    const { container } = render(
      <TooltipProvider>
        <BoardTaskCard
          task={taskOf({
            participants: [CO1, CO2, CO3],
            observers: [OBS1, OBS2],
            checklistDone: 3,
            checklistTotal: 5,
            attachmentsCount: 4,
            commentsCount: 7,
            spentMinutes: 90,
          })}
          isVisible={() => true}
          onOpen={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(screen.getByText('3/5')).toBeTruthy();
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText('7')).toBeTruthy();

    const coBlock = container.querySelector('[data-card-coexecutors]')!;
    expect(coBlock.textContent).toContain('+2');

    const obsBlock = container.querySelector('[data-card-observers]')!;
    expect(obsBlock.textContent).toContain('+1');
    // Текущий пользователь (`u-obs-2` — «Ночная А.» → инициалы «НА») показан первым в наблюдателях.
    expect(obsBlock.querySelector('[data-slot="avatar-fallback"]')?.textContent).toBe('НА');
  });

  it('схлопывает Постановщика и Ответственного в одну аватарку при постановке задачи самому себе', () => {
    const { container } = render(
      <TooltipProvider>
        <BoardTaskCard
          task={taskOf({ creator: CREATOR, assignee: CREATOR })}
          isVisible={() => true}
          onOpen={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(container.querySelectorAll('[data-slot="avatar"]')).toHaveLength(1);
  });

  it('уважает шестерёнку видимости: скрытие соисполнителей, наблюдателей и чек-листа убирает их блоки', () => {
    const { container } = render(
      <TooltipProvider>
        <BoardTaskCard
          task={taskOf({
            participants: [CO1, CO2],
            observers: [OBS1],
            checklistDone: 1,
            checklistTotal: 2,
            attachmentsCount: 2,
          })}
          isVisible={(id) => id === 'assignee'}
          onOpen={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(container.querySelector('[data-card-coexecutors]')).toBeNull();
    expect(container.querySelector('[data-card-observers]')).toBeNull();
    expect(screen.queryByText('1/2')).toBeNull();
    expect(screen.queryByText('2')).toBeNull();
    expect(container.querySelectorAll('[data-slot="avatar"]')).toHaveLength(1);
  });
});
