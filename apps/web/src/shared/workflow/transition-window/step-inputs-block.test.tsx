// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StepInputDescriptor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

// Дерево папок и поле «сотрудники» — тяжёлые виджеты со своими запросами:
// блоку окна важно только, что он отдаёт выбранное значение наверх.
vi.mock('../../tasks/task-create-structure.js', () => ({
  useTaskCreateStructure: () => ({ nodes: [], loading: false, required: false, visible: true }),
  TaskCreateStructure: ({ onChange }: { onChange: (nodeId: string) => void }) => (
    <button type="button" onClick={() => onChange('n-1')}>
      tree
    </button>
  ),
}));
vi.mock('../../ui/people-field.js', () => ({
  PeopleField: ({
    ariaLabel,
    selectedIds,
    onToggle,
  }: {
    ariaLabel: string;
    selectedIds: readonly string[];
    onToggle: (userId: string) => void;
  }) => (
    <button type="button" aria-label={ariaLabel} onClick={() => onToggle('u-1')}>
      {selectedIds.join(',') || '—'}
    </button>
  ),
}));

import { StepInputsBlock, stepInputsComplete, type StepInputsValue } from './step-inputs-block.js';

/** Окно дозаполнения шага «Создать задачи по шаблону» (#436): галочки «кому
 *  выдать» (уже выданное — недоступно и подписано задачей), исполнитель,
 *  папка; «Применить» доступна только когда всё спрошенное заполнено. */

const w = ui.automation.templates.window;

const descriptor = (patch: Partial<StepInputDescriptor> = {}): StepInputDescriptor => ({
  stepId: 's1',
  templateName: 'Поручение',
  picks: null,
  assignee: false,
  folder: false,
  projectId: null,
  ...patch,
});

const PICKS: StepInputDescriptor['picks'] = [
  { value: 'u-1', label: 'Иванов', issued: null },
  { value: 'u-2', label: 'Петров', issued: { taskId: 't-9', name: 'Поручение → Петров' } },
];

afterEach(cleanup);

describe('StepInputsBlock (#436)', () => {
  it('галочки: выбор отмечается и снимается, onChange несёт отмеченные значения', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <StepInputsBlock
        descriptors={[descriptor({ picks: PICKS })]}
        value={{}}
        disabled={false}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('region', { name: `${w.title}: Поручение` })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /Иванов/ }));
    expect(onChange).toHaveBeenLastCalledWith({ s1: { picks: ['u-1'] } });

    // Снятая галочка убирает значение из набора.
    const value: StepInputsValue = { s1: { picks: ['u-1'] } };
    rerender(
      <StepInputsBlock
        descriptors={[descriptor({ picks: PICKS })]}
        value={value}
        disabled={false}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: /Иванов/ }));
    expect(onChange).toHaveBeenLastCalledWith({ s1: { picks: [] } });
  });

  it('«уже выдано»: галочка недоступна и подписана незакрытой задачей', () => {
    render(
      <StepInputsBlock
        descriptors={[descriptor({ picks: PICKS })]}
        value={{}}
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    const issued = screen.getByRole('checkbox', { name: /Петров/ }) as HTMLButtonElement;
    expect(issued.disabled).toBe(true);
    expect(issued.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(`${w.issued} · Поручение → Петров`)).toBeTruthy();
    // Свободное значение остаётся доступным.
    expect((screen.getByRole('checkbox', { name: /Иванов/ }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('исполнитель и папка: выбор уходит наверх в ввод шага', () => {
    const onChange = vi.fn();
    render(
      <StepInputsBlock
        descriptors={[descriptor({ assignee: true, folder: true, projectId: 'p-1' })]}
        value={{}}
        disabled={false}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: w.assignee }));
    expect(onChange).toHaveBeenLastCalledWith({ s1: { assigneeId: 'u-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'tree' }));
    expect(onChange).toHaveBeenLastCalledWith({ s1: { nodeId: 'n-1' } });
  });
});

describe('stepInputsComplete (#436)', () => {
  const picks = descriptor({ picks: PICKS });

  it('галочки: без отмеченного значения окно не заполнено', () => {
    expect(stepInputsComplete([picks], {})).toBe(false);
    expect(stepInputsComplete([picks], { s1: { picks: [] } })).toBe(false);
    expect(stepInputsComplete([picks], { s1: { picks: ['u-1'] } })).toBe(true);
  });

  it('исполнитель и папка: каждое спрошенное поле обязательно', () => {
    expect(stepInputsComplete([descriptor({ assignee: true })], {})).toBe(false);
    expect(
      stepInputsComplete([descriptor({ assignee: true })], { s1: { assigneeId: 'u-1' } }),
    ).toBe(true);
    expect(stepInputsComplete([descriptor({ folder: true })], {})).toBe(false);
    expect(stepInputsComplete([descriptor({ folder: true })], { s1: { nodeId: 'n-1' } })).toBe(
      true,
    );
  });

  it('несколько шагов: заполнены должны быть все', () => {
    const second = descriptor({ stepId: 's2', assignee: true });
    expect(stepInputsComplete([picks, second], { s1: { picks: ['u-1'] } })).toBe(false);
    expect(
      stepInputsComplete([picks, second], { s1: { picks: ['u-1'] }, s2: { assigneeId: 'u-1' } }),
    ).toBe(true);
  });

  it('шаг без вопросов окно не держит', () => {
    expect(stepInputsComplete([descriptor()], {})).toBe(true);
  });
});
