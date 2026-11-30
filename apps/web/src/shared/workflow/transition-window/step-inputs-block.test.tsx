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
    placeholder,
    disabled,
    onToggle,
  }: {
    ariaLabel: string;
    selectedIds: readonly string[];
    placeholder: string;
    disabled: boolean;
    onToggle: (userId: string) => void;
  }) => (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onToggle('u-new')}
    >
      {selectedIds.join(',') || placeholder}
    </button>
  ),
}));

import { StepInputsBlock, stepInputsComplete, type StepInputsValue } from './step-inputs-block.js';

/** Окно дозаполнения шага «Создать задачи по шаблону» (#436): галочки «кому
 *  выдать» (уже выданное — недоступно и подписано задачей), СВОЙ исполнитель
 *  у каждой отмеченной строки (по умолчанию — по правилу шаблона, заменить
 *  можно), папка; «Применить» доступна только когда всё спрошенное заполнено. */

const w = ui.automation.templates.window;

const descriptor = (patch: Partial<StepInputDescriptor> = {}): StepInputDescriptor => ({
  stepId: 's1',
  templateName: 'Поручение',
  picks: null,
  assignee: null,
  defaultAssignee: null,
  folder: false,
  projectId: null,
  pickPeople: false,
  rows: false,
  rowDefaults: null,
  form: null,
  ...patch,
});

const AR = { id: 'u-ar', name: 'Глава АР' };
const KZH = { id: 'u-kzh', name: 'Глава КЖ' };
const VK = { id: 'u-vk', name: 'Глава ВК' };

/** Четыре отмеченных подразделения: у трёх правило дало руководителя, у ЭО
 *  его нет — в окне поле пустое и обязательное. */
const PICKS: StepInputDescriptor['picks'] = [
  { value: 'd-ar', label: 'АР', assignee: AR, issued: null },
  { value: 'd-kzh', label: 'КЖ', assignee: KZH, issued: null },
  { value: 'd-vk', label: 'ВК', assignee: VK, issued: null },
  { value: 'd-eo', label: 'ЭО', assignee: null, issued: null },
];

/** Одна строка уже выдана: незакрытая задача этого шага за это значение. */
const ISSUED_PICKS: StepInputDescriptor['picks'] = [
  { value: 'u-1', label: 'Иванов', assignee: AR, issued: null },
  {
    value: 'u-2',
    label: 'Петров',
    assignee: KZH,
    issued: { taskId: 't-9', name: 'Поручение → Петров' },
  },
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
    fireEvent.click(screen.getByRole('checkbox', { name: /АР/ }));
    expect(onChange).toHaveBeenLastCalledWith({ s1: { picks: ['d-ar'] } });

    // Снятая галочка убирает значение из набора.
    const value: StepInputsValue = { s1: { picks: ['d-ar'] } };
    rerender(
      <StepInputsBlock
        descriptors={[descriptor({ picks: PICKS })]}
        value={value}
        disabled={false}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: /АР/ }));
    expect(onChange).toHaveBeenLastCalledWith({ s1: { picks: [] } });
  });

  it('у каждой отмеченной строки — свой исполнитель из умолчания правила', () => {
    render(
      <StepInputsBlock
        descriptors={[descriptor({ picks: PICKS, assignee: 'editable' })]}
        value={{ s1: { picks: ['d-ar', 'd-kzh', 'd-vk', 'd-eo'] } }}
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    // Задание АР — руководителю АР, КЖ — руководителю КЖ, ВК — руководителю ВК.
    const assigneeOf = (label: string) =>
      screen.getByRole('button', { name: `${w.assignee}: ${label}` }).textContent;
    expect(assigneeOf('АР')).toBe(AR.id);
    expect(assigneeOf('КЖ')).toBe(KZH.id);
    expect(assigneeOf('ВК')).toBe(VK.id);
    // У ЭО руководителя нет — окно просит выбрать, а не подставляет нажавшего.
    expect(assigneeOf('ЭО')).toBe(w.assigneeMissing);
  });

  it('замена исполнителя у одной строки пишет assignees[значение]', () => {
    const onChange = vi.fn();
    render(
      <StepInputsBlock
        descriptors={[descriptor({ picks: PICKS, assignee: 'editable' })]}
        value={{ s1: { picks: ['d-ar', 'd-kzh'] } }}
        disabled={false}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: `${w.assignee}: АР` }));
    // Заменили только АР: КЖ остался на умолчании правила (ключа нет).
    expect(onChange).toHaveBeenLastCalledWith({
      s1: { picks: ['d-ar', 'd-kzh'], assignees: { 'd-ar': 'u-new' } },
    });
  });

  it('одиночная задача: исполнитель пишется под ключом пустой строки', () => {
    const onChange = vi.fn();
    render(
      <StepInputsBlock
        descriptors={[descriptor({ assignee: 'editable', defaultAssignee: AR })]}
        value={{}}
        disabled={false}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('button', { name: w.assignee }).textContent).toBe(AR.id);
    fireEvent.click(screen.getByRole('button', { name: w.assignee }));
    expect(onChange).toHaveBeenLastCalledWith({ s1: { assignees: { '': 'u-new' } } });
  });

  it('assignee: null — исполнитель не спрашивается вовсе', () => {
    render(
      <StepInputsBlock
        descriptors={[descriptor({ picks: PICKS })]}
        value={{ s1: { picks: ['d-ar'] } }}
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: new RegExp(w.assignee) })).toBeNull();
    // Колонки «Исполнитель» в окне нет: правило шаблона не спрашивает замену.
    expect(screen.queryByText(w.assignee)).toBeNull();
  });

  it('«уже выдано»: галочка недоступна и подписана незакрытой задачей', () => {
    render(
      <StepInputsBlock
        descriptors={[descriptor({ picks: ISSUED_PICKS, assignee: 'editable' })]}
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

  it('папка «из окна»: выбранная уходит наверх в ввод шага', () => {
    const onChange = vi.fn();
    render(
      <StepInputsBlock
        descriptors={[descriptor({ folder: true, projectId: 'p-1' })]}
        value={{}}
        disabled={false}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'tree' }));
    expect(onChange).toHaveBeenLastCalledWith({ s1: { nodeId: 'n-1' } });
  });
});

describe('stepInputsComplete (#436)', () => {
  const perValue = descriptor({ picks: PICKS, assignee: 'editable' });

  it('галочки: без отмеченного значения окно не заполнено', () => {
    expect(stepInputsComplete([perValue], {})).toBe(false);
    expect(stepInputsComplete([perValue], { s1: { picks: [] } })).toBe(false);
    // АР отмечен и правило дало исполнителя — заполнено.
    expect(stepInputsComplete([perValue], { s1: { picks: ['d-ar'] } })).toBe(true);
  });

  it('строка без умолчания: окно не заполнено, пока исполнителя не выбрали', () => {
    expect(stepInputsComplete([perValue], { s1: { picks: ['d-eo'] } })).toBe(false);
    expect(
      stepInputsComplete([perValue], { s1: { picks: ['d-eo'], assignees: { 'd-eo': 'u-1' } } }),
    ).toBe(true);
  });

  it('одиночная задача: умолчание правила или выбор нажавшего', () => {
    const editable = descriptor({ assignee: 'editable', defaultAssignee: AR });
    expect(stepInputsComplete([editable], {})).toBe(true);
    // Правило пусто — поле обязательное.
    const required = descriptor({ assignee: 'required' });
    expect(stepInputsComplete([required], {})).toBe(false);
    expect(stepInputsComplete([required], { s1: { assignees: { '': 'u-1' } } })).toBe(true);
  });

  it('assignee: null — исполнитель не спрашивается', () => {
    const noAssignee = descriptor({ picks: PICKS });
    expect(stepInputsComplete([noAssignee], { s1: { picks: ['d-eo'] } })).toBe(true);
    expect(stepInputsComplete([descriptor()], {})).toBe(true);
  });

  it('папка: без выбранной папки окно не заполнено', () => {
    expect(stepInputsComplete([descriptor({ folder: true })], {})).toBe(false);
    expect(stepInputsComplete([descriptor({ folder: true })], { s1: { nodeId: 'n-1' } })).toBe(
      true,
    );
  });

  it('несколько шагов: заполнены должны быть все', () => {
    const second = descriptor({ stepId: 's2', assignee: 'required' });
    expect(stepInputsComplete([perValue, second], { s1: { picks: ['d-ar'] } })).toBe(false);
    expect(
      stepInputsComplete([perValue, second], {
        s1: { picks: ['d-ar'] },
        s2: { assignees: { '': 'u-1' } },
      }),
    ).toBe(true);
  });
});
