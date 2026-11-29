// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogStep, ProcessCategory } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/** Строки шага проверяются по своей работе: соседние редакторы — заглушки,
 *  которые зовут `onChange` так же, как настоящие (свой тест у каждого). */
vi.mock('./condition-query-editor.js', () => ({
  ConditionQueryRows: ({
    subjects,
    onChange,
  }: {
    subjects?: readonly string[];
    onChange: (query: unknown) => void;
  }) => (
    <button
      type="button"
      aria-label="выборка"
      data-subjects={(subjects ?? ['any']).join(',')}
      onClick={() => onChange({ subject: { kind: 'self' }, where: [], quantifier: 'all' })}
    />
  ),
}));
vi.mock('./step-writes-editor.js', () => ({
  StepWritesEditor: ({
    allowPriority,
    onChange,
  }: {
    allowPriority?: boolean;
    onChange: (writes: unknown[]) => void;
  }) => (
    <button
      type="button"
      aria-label={allowPriority === false ? 'поля:без приоритета' : 'поля'}
      onClick={() => onChange([{ field: 'priority', value: { kind: 'value', value: 'high' } }])}
    />
  ),
}));
vi.mock('./step-people-editor.js', () => ({
  StepPeopleEditor: ({
    ariaLabel,
    value,
    onChange,
  }: {
    ariaLabel: string;
    value: { kind: string } | null;
    onChange: (people: unknown) => void;
  }) => (
    <>
      <button
        type="button"
        aria-label={`люди:${ariaLabel}`}
        data-value={value?.kind ?? 'none'}
        onClick={() => onChange({ kind: 'users', userIds: ['u1'] })}
      />
      <button type="button" aria-label={`очистить:${ariaLabel}`} onClick={() => onChange(null)} />
    </>
  ),
}));
vi.mock('./step-parts.js', () => ({
  StepTextEditor: ({ onChange }: { onChange: (text: unknown) => void }) => (
    <button
      type="button"
      aria-label="текст"
      onClick={() => onChange({ kind: 'text', text: 'Привет' })}
    />
  ),
  StepTransitionTargetEditor: ({ onChange }: { onChange: (to: unknown) => void }) => (
    <button
      type="button"
      aria-label="куда"
      onClick={() => onChange({ kind: 'outcome', outcome: 'cancelled' })}
    />
  ),
}));
vi.mock('./step-nested.js', () => ({
  NestedSteps: ({ step, onChange }: { step: CatalogStep; onChange: (next: unknown) => void }) => (
    <button type="button" aria-label="вложенные" onClick={() => onChange({ ...step, steps: [] })} />
  ),
}));
vi.mock('./step-create-tasks.js', () => ({
  CreateTasksRows: ({ category }: { category: string }) => (
    <div data-testid="create-tasks" data-category={category} />
  ),
}));

import { StepBody } from './step-body.js';

const s = ui.automation.steps;

const lookups = {
  fieldName: () => null,
  typeName: () => null,
  buttonName: () => null,
  stageName: () => null,
  userName: () => null,
  templateName: () => null,
};

const target = { subject: { kind: 'self' }, where: [], excludeHost: false } as const;

const STEP = {
  set_fields: { kind: 'set_fields', id: 's1', condition: null, target, writes: [] },
  set_participants: {
    kind: 'set_participants',
    id: 's2',
    condition: null,
    target,
    assignee: null,
    coexecutors: null,
    observers: null,
  },
  link_records: {
    kind: 'link_records',
    id: 's3',
    condition: null,
    target,
    relation: 'relates',
    direction: 'out',
  },
  transition: {
    kind: 'transition',
    id: 's4',
    condition: null,
    target,
    to: { kind: 'outcome', outcome: 'success' },
    writes: [],
    comment: '',
    runTargetSteps: false,
  },
  notify: {
    kind: 'notify',
    id: 's5',
    condition: null,
    recipients: [{ kind: 'record', role: 'assignee' }],
    text: { kind: 'text', text: '' },
  },
  post_message: {
    kind: 'post_message',
    id: 's6',
    condition: null,
    to: 'record_chat',
    text: { kind: 'text', text: '' },
  },
  for_each: { kind: 'for_each', id: 's7', condition: null, target, steps: [] },
  create_tasks: {
    kind: 'create_tasks',
    id: 's8',
    condition: null,
    templateId: '',
    place: { kind: 'same_folder' },
    mode: { kind: 'single' },
    untilClosed: true,
  },
} as unknown as Record<CatalogStep['kind'], CatalogStep>;

function renderBody(kind: CatalogStep['kind'], category: ProcessCategory = 'task') {
  const calls: CatalogStep[] = [];
  const initial = STEP[kind];
  function Harness() {
    const [step, setStep] = useState(initial);
    return (
      <StepBody
        step={step}
        number="1"
        index={0}
        count={1}
        category={category}
        typeId="type-1"
        types={[]}
        lookups={lookups}
        readOnly={false}
        onChange={(next) => {
          calls.push(next);
          setStep(next);
        }}
        onMove={vi.fn()}
        onRemove={vi.fn()}
      />
    );
  }
  render(<Harness />);
  return { calls, initial };
}

const choose = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

afterEach(cleanup);

describe('строки шага (#634)', () => {
  it('«Изменить поля»: выборка шага и поля записи', () => {
    const { calls, initial } = renderBody('set_fields');

    expect(screen.getByRole('button', { name: 'выборка' }).dataset['subjects']).toBe('any');
    fireEvent.click(screen.getByRole('button', { name: 'поля' }));
    expect(calls.at(-1)).toEqual({
      ...initial,
      writes: [{ field: 'priority', value: { kind: 'value', value: 'high' } }],
    });
  });

  it('«Эта запись»: исключение хозяина не теряется при правке выборки', () => {
    const { calls } = renderBody('set_fields');

    fireEvent.click(screen.getByRole('switch', { name: new RegExp(s.excludeHost) }));
    expect(calls.at(-1)).toMatchObject({ target: { excludeHost: true } });

    fireEvent.click(screen.getByRole('button', { name: 'выборка' }));
    expect(calls.at(-1)).toMatchObject({ target: { excludeHost: true } });
  });

  it('«Назначить людей»: три роли и подсказка у ответственного', () => {
    const { calls, initial } = renderBody('set_participants');

    // У соисполнителей и наблюдателей одна подпись источника (как в продукте).
    expect(screen.getByRole('button', { name: `люди:${s.rowAssignee}` })).toBeTruthy();
    expect(screen.getByRole('button', { name: `люди:${s.rowCoexecutors}` })).toBeTruthy();
    expect(screen.getByRole('button', { name: `люди:${s.rowObservers}` })).toBeTruthy();
    // Пустой ответственный — «Не менять», подсказки нет.
    expect(screen.queryByText(s.assigneeHint)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: `люди:${s.rowAssignee}` }));
    expect(calls.at(-1)).toMatchObject({ assignee: { kind: 'users', userIds: ['u1'] } });
    expect(screen.getByText(s.assigneeHint)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: `люди:${s.rowObservers}` }));
    expect(calls.at(-1)).toMatchObject({ observers: { kind: 'users', userIds: ['u1'] } });
    expect(calls.at(-1)).not.toEqual(initial);
  });

  it('«Связать записи»: вид связи и направление', () => {
    const { calls } = renderBody('link_records');

    expect(screen.getByRole('button', { name: 'выборка' }).dataset['subjects']).not.toContain(
      'self',
    );
    choose(s.rowRelation, s.relations.blocks);
    expect(calls.at(-1)).toMatchObject({ relation: 'blocks' });

    choose(s.rowDirection, s.directions.in);
    expect(calls.at(-1)).toMatchObject({ direction: 'in' });
  });

  it('«Перевести по кнопке»: цель, окно без приоритета и цепочка', () => {
    const { calls, initial } = renderBody('transition');

    // Запись-источник — только у перевода (#436).
    expect(screen.getByRole('button', { name: 'выборка' }).dataset['subjects']).toContain(
      'created_source',
    );
    fireEvent.click(screen.getByRole('button', { name: 'куда' }));
    expect(calls.at(-1)).toMatchObject({ to: { kind: 'outcome', outcome: 'cancelled' } });

    fireEvent.click(screen.getByRole('button', { name: 'поля:без приоритета' }));
    expect(calls.at(-1)).toMatchObject({
      writes: [{ field: 'priority', value: { kind: 'value', value: 'high' } }],
    });

    fireEvent.change(screen.getByRole('textbox', { name: s.rowComment }), {
      target: { value: 'по заявке' },
    });
    expect(calls.at(-1)).toMatchObject({ comment: 'по заявке' });

    fireEvent.click(screen.getByRole('switch', { name: new RegExp(s.cascade) }));
    expect(calls.at(-1)).toMatchObject({ runTargetSteps: true });
    expect(calls.at(-1)).not.toEqual(initial);
  });

  it('«Уведомить»: получатели добавляются и убираются', () => {
    const { calls } = renderBody('notify');

    expect(screen.getByRole('button', { name: `люди:${s.rowRecipients}` })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `люди:${s.rowRecipients}` }));
    expect(calls.at(-1)).toMatchObject({
      recipients: [{ kind: 'users', userIds: ['u1'] }],
    });

    fireEvent.click(screen.getByRole('button', { name: `очистить:${s.rowRecipients}` }));
    expect(calls.at(-1)).toMatchObject({ recipients: [] });

    fireEvent.click(screen.getByRole('button', { name: `люди:${s.addRecipient}` }));
    expect(calls.at(-1)).toMatchObject({
      recipients: [{ kind: 'users', userIds: ['u1'] }],
    });

    fireEvent.click(screen.getByRole('button', { name: 'текст' }));
    expect(calls.at(-1)).toMatchObject({ text: { kind: 'text', text: 'Привет' } });
  });

  it('«Написать в чат»: канал и текст', () => {
    const { calls } = renderBody('post_message');

    fireEvent.click(screen.getByRole('radio', { name: new RegExp(s.channels.project_channel) }));
    expect(calls.at(-1)).toMatchObject({ to: 'project_channel' });

    fireEvent.click(screen.getByRole('button', { name: 'текст' }));
    expect(calls.at(-1)).toMatchObject({ text: { kind: 'text', text: 'Привет' } });
  });

  it('«Для каждой записи»: вложенные шаги и множество задач этой записи', () => {
    const { calls, initial } = renderBody('for_each');

    const subjects = screen.getByRole('button', { name: 'выборка' }).dataset['subjects'] ?? '';
    expect(subjects).toContain('created_from_this');
    expect(subjects).not.toContain('self');

    fireEvent.click(screen.getByRole('button', { name: 'вложенные' }));
    expect(calls.at(-1)).toEqual({ ...initial, steps: [] });
  });

  it('«Создать задачи по шаблону»: у письма места задачи-подзадачи нет', () => {
    renderBody('create_tasks', 'letter');

    expect(screen.getByTestId('create-tasks').dataset['category']).toBe('letter');
  });
});
