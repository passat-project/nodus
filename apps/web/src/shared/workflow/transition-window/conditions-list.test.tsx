// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { TaskListItem } from '@nodus/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { ConditionsList } from './conditions-list.js';
import type { WindowConditionLine } from './window-conditions.js';

const OPEN_SUBTASK = {
  id: '30000000-0000-4000-8000-000000000301',
  number: 301,
  title: 'Согласовать смету',
  stage: { name: 'В работе', systemState: 'active', color: 'green' },
} as unknown as TaskListItem;

const TASK = { subtasks: [OPEN_SUBTASK], checklistDone: 2, checklistTotal: 5 };

const lines = (ok: boolean): WindowConditionLine[] => [
  { validator: { kind: 'no_open_subtasks' }, ok, fixable: false },
];

describe('ConditionsList: формулировки условий окна перехода (#511)', () => {
  afterEach(cleanup);

  it('при ✗ называет проблему, а не положительное условие', () => {
    render(
      <ConditionsList
        lines={lines(false)}
        reasons={[{ kind: 'no_open_subtasks', count: 1 }]}
        gate={{ task: TASK, definitions: [] }}
      />,
    );

    expect(screen.getByText('Есть незавершённые подзадачи')).toBeTruthy();
    expect(screen.queryByText('Нет незавершённых подзадач')).toBeNull();
    expect(screen.getByText('Согласовать смету')).toBeTruthy();
  });

  it('при ✓ показывает положительную формулировку и не тянет список подзадач', () => {
    render(<ConditionsList lines={lines(true)} gate={{ task: TASK, definitions: [] }} />);

    expect(screen.getByText('Нет незавершённых подзадач')).toBeTruthy();
    expect(screen.queryByText('Есть незавершённые подзадачи')).toBeNull();
    expect(screen.queryByText('Согласовать смету')).toBeNull();
  });

  it('у незакрытого чек-листа оставляет числа «n из m»', () => {
    render(
      <ConditionsList
        lines={[{ validator: { kind: 'checklist_complete' }, ok: false, fixable: false }]}
        reasons={[{ kind: 'checklist_complete' }]}
        gate={{ task: TASK, definitions: [] }}
      />,
    );

    expect(screen.getByText('Чек-лист выполнен не полностью · 2 из 5')).toBeTruthy();
  });

  it('скрывает условия, исправимые в форме окна (fixable: true), оставляя только внешние блокеры (#1441)', () => {
    const { container } = render(
      <ConditionsList
        lines={[
          { validator: { kind: 'result_present' }, ok: false, fixable: true },
          {
            validator: { kind: 'fields_required', fields: ['deadline'] },
            ok: false,
            fixable: true,
            missingFields: ['deadline'],
          },
        ]}
        gate={{ task: TASK, definitions: [] }}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('показывает живые missingFields, счётчик файлов и две проверки records без склейки (#1441)', () => {
    render(
      <ConditionsList
        lines={[
          {
            validator: { kind: 'fields_required', fields: ['description', 'deadline'] },
            ok: false,
            fixable: false,
            missingFields: ['deadline'],
            reason: { kind: 'fields_required', fields: ['description', 'deadline'] },
          },
          {
            validator: { kind: 'result_files', min: 2 },
            ok: false,
            fixable: false,
            attachmentCount: 1,
            reason: { kind: 'result_files', count: 0, min: 2 },
          },
          {
            validator: {
              kind: 'records',
              title: 'Акт подписан',
              query: { subject: { kind: 'subtasks' }, where: [], quantifier: 'all' },
            },
            ok: true,
            fixable: false,
          },
          {
            validator: {
              kind: 'records',
              title: 'Смета согласована',
              query: { subject: { kind: 'subtasks' }, where: [], quantifier: 'all' },
            },
            ok: false,
            fixable: false,
            reason: { kind: 'records', title: 'Смета согласована' },
          },
        ]}
        gate={{ task: TASK, definitions: [] }}
      />,
    );
    expect(screen.getByText('Нет файлов итога · 1 из 2')).toBeTruthy();
    expect(screen.getByText('Смета согласована')).toBeTruthy();
    expect(screen.getByText('Проверка по записям пройдена')).toBeTruthy();
  });

  it('отображает внешние блокеры без собственного валидатора (decider_vacant / scheme_milestone, W16-18)', () => {
    render(
      <ConditionsList
        lines={[]}
        reasons={[
          { kind: 'decider_vacant' },
          { kind: 'scheme_milestone', title: 'Веха не пройдена' },
        ]}
      />,
    );
    expect(screen.getByText('Веха не пройдена')).toBeTruthy();
  });
});
