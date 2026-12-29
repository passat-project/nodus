// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { TaskAwaitingSummary, UserRef } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { BoardCardPeopleCluster } from './board-card-people.js';
import {
  formatAwaitingRule,
  isTaskAwaitingOverride,
  pickAwaitingPrimaryMember,
  taskAwaitingFieldDefs,
  TaskAwaitingInlineCell,
  TaskAwaitingTableCell,
} from './task-awaiting-hover.js';

const u = (id: string, displayName: string): UserRef => ({ id, displayName, avatarUrl: null });
const PUZIKOV = u('u-puzikov', 'Пузиков Алексей');
const SHAIDEROVA = u('u-shaiderova', 'Шайдерова Валерия');
const DIRECTOR = u('u-director', 'Директор Иван');
const HELPER = u('u-helper', 'Помощник Олег');

function wrap(node: React.ReactElement) {
  return render(<TooltipProvider>{node}</TooltipProvider>);
}

describe('BoardCardPeopleCluster и TaskAwaiting (#2018)', () => {
  afterEach(() => cleanup());

  it('объединяет ответственного и соисполнителей в одну пилюлю; для зрителя-соисполнителя рисует аватар внахлёст', () => {
    const { container, rerender } = wrap(
      <BoardCardPeopleCluster
        creator={DIRECTOR}
        assignee={PUZIKOV}
        coexecutors={[SHAIDEROVA, HELPER]}
        observers={[]}
        showCreator
        showAssignee
        showCoexecutors
        showObservers={false}
        viewerId={DIRECTOR.id}
      />,
    );
    const group = container.querySelector('[data-card-assignees-group="true"]');
    expect(group).not.toBeNull();
    expect(group?.textContent).toContain('+2');
    expect(container.querySelector('[data-viewer-overlap="true"]')).toBeNull();

    // Когда текущий пользователь — соисполнитель: свой аватар внахлёст, счётчик +1 (остальные).
    rerender(
      <TooltipProvider>
        <BoardCardPeopleCluster
          creator={DIRECTOR}
          assignee={PUZIKOV}
          coexecutors={[SHAIDEROVA, HELPER]}
          observers={[]}
          showCreator
          showAssignee
          showCoexecutors
          showObservers={false}
          viewerId={SHAIDEROVA.id}
        />
      </TooltipProvider>,
    );
    expect(container.querySelector('[data-viewer-overlap="true"]')).not.toBeNull();
    expect(container.querySelector('[data-card-assignees-group="true"]')?.textContent).toContain(
      '+1',
    );
  });

  it('обычная задача с соисполнителями, где actionHolders = ответственный + соисполнители, НЕ включает янтарный режим согласования', () => {
    const executorsAwaiting: TaskAwaitingSummary = {
      mode: 'any',
      required: 1,
      pressed: 0,
      total: 3,
      label: null,
      members: [
        { user: PUZIKOV, state: 'waiting' },
        { user: SHAIDEROVA, state: 'waiting' },
        { user: HELPER, state: 'waiting' },
      ],
    };
    expect(isTaskAwaitingOverride(executorsAwaiting, PUZIKOV.id, [SHAIDEROVA.id, HELPER.id])).toBe(
      false,
    );
    const { container } = wrap(
      <BoardCardPeopleCluster
        creator={DIRECTOR}
        assignee={PUZIKOV}
        coexecutors={[SHAIDEROVA, HELPER]}
        observers={[]}
        awaiting={executorsAwaiting}
        showCreator
        showAssignee
        showCoexecutors
        showObservers={false}
        viewerId={SHAIDEROVA.id}
      />,
    );
    expect(container.querySelector('[data-card-awaiting="true"]')).toBeNull();
    expect(container.querySelector('[data-viewer-overlap="true"]')).not.toBeNull();
  });

  it('на шаге согласования показывает Постановщик › Ожидающий (+N) вместо сам-себе', () => {
    const awaitingOne: TaskAwaitingSummary = {
      mode: 'single',
      required: 1,
      pressed: 0,
      total: 1,
      label: null,
      members: [{ user: SHAIDEROVA, state: 'waiting' }],
    };
    const { container, rerender } = wrap(
      <BoardCardPeopleCluster
        creator={PUZIKOV}
        assignee={PUZIKOV}
        coexecutors={[]}
        observers={[]}
        awaiting={awaitingOne}
        showCreator
        showAssignee
        showCoexecutors={false}
        showObservers={false}
        viewerId={PUZIKOV.id}
      />,
    );
    expect(container.querySelector('[data-card-awaiting="true"]')).not.toBeNull();

    const awaitingMany: TaskAwaitingSummary = {
      mode: 'all',
      required: 2,
      pressed: 1,
      total: 2,
      label: 'Согласовать',
      members: [
        { user: SHAIDEROVA, state: 'pressed' },
        { user: DIRECTOR, state: 'waiting' },
      ],
    };
    rerender(
      <TooltipProvider>
        <BoardCardPeopleCluster
          creator={PUZIKOV}
          assignee={PUZIKOV}
          coexecutors={[]}
          observers={[]}
          awaiting={awaitingMany}
          showCreator
          showAssignee
          showCoexecutors={false}
          showObservers={false}
          viewerId={PUZIKOV.id}
        />
      </TooltipProvider>,
    );
    const pill = container.querySelector('[data-card-awaiting="true"]');
    expect(pill?.textContent).toContain('+1');
    expect(isTaskAwaitingOverride(awaitingMany, PUZIKOV.id)).toBe(true);
    expect(formatAwaitingRule(awaitingMany)).toBe('Нужны все · 1 из 2');
    expect(formatAwaitingRule({ ...awaitingMany, mode: 'single' })).toBe('Ожидает решения');
    expect(formatAwaitingRule({ ...awaitingMany, mode: 'any' })).toBe('Достаточно одного');
    expect(formatAwaitingRule({ ...awaitingMany, mode: 'count', required: 2, total: 3 })).toBe(
      'Нужно 2 из 3 · 1 из 2',
    );
    expect(formatAwaitingRule({ ...awaitingMany, mode: 'sequential' })).toBe('По очереди · 1 из 2');
    expect(pickAwaitingPrimaryMember(awaitingMany, DIRECTOR.id).user.id).toBe(DIRECTOR.id);
    expect(pickAwaitingPrimaryMember(awaitingMany, PUZIKOV.id).user.id).toBe(DIRECTOR.id);
  });

  it('TaskAwaitingInlineCell, TaskAwaitingTableCell и taskAwaitingFieldDefs корректно рендерят пустое и активное состояния', () => {
    const { container, rerender } = wrap(<TaskAwaitingInlineCell awaiting={null} />);
    expect(container.textContent).toContain('—');

    const awaitingSeq: TaskAwaitingSummary = {
      mode: 'sequential',
      required: 3,
      pressed: 1,
      total: 3,
      label: 'Утвердить',
      members: [
        { user: SHAIDEROVA, state: 'pressed' },
        { user: DIRECTOR, state: 'waiting' },
        { user: HELPER, state: 'queued' },
      ],
    };
    rerender(
      <TooltipProvider>
        <TaskAwaitingTableCell
          awaiting={awaitingSeq}
          assignee={PUZIKOV}
          creator={PUZIKOV}
          showRuleBadge
        />
      </TooltipProvider>,
    );
    expect(container.textContent).toContain(DIRECTOR.displayName);
    expect(container.textContent).toContain('+2');
    expect(container.textContent).toContain('По очереди · 1 из 3');

    const defs = taskAwaitingFieldDefs({
      awaiting: awaitingSeq,
      assignee: PUZIKOV,
      creator: PUZIKOV,
      participants: [],
    });
    expect(defs).toHaveLength(1);
    expect(defs[0]?.key).toBe('awaiting');
    expect(
      taskAwaitingFieldDefs({
        awaiting: null,
        assignee: PUZIKOV,
        creator: PUZIKOV,
        participants: [],
      }),
    ).toEqual([]);
  });
});
