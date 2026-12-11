// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail, WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import {
  MobileSlotSheetRow,
  ProcessButtonSlot,
  type ProcessSlotItem,
} from '../../../shared/workflow/process-button-slot.js';
import { MobileTaskActionBar } from './mobile-task-action-bar.js';
import { TransitionDialog } from './task-transition-dialog.js';

afterEach(cleanup);

/** Создаёт тестовый элемент слота панели процесса (#1441). */
function slotItem(over: Partial<ProcessSlotItem>): ProcessSlotItem {
  return {
    id: 't1',
    name: 'Отправить на проверку',
    icon: <span data-testid="custom-icon" />,
    onSelect: vi.fn(),
    ...over,
  };
}

describe('ProcessButtonSlot и MobileTaskActionBar: единый вид внешних блокеров (#1441)', () => {
  it('активная кнопка без замочка и opacity-50; внешне заблокированная — замочек слева без opacity-50', () => {
    const { rerender } = render(
      <ProcessButtonSlot items={[slotItem({ blocked: false })]} main slotLabel="Главное" />,
    );
    const active = screen.getByRole('button', { name: 'Отправить на проверку' });
    expect(active.getAttribute('data-blocked')).toBeNull();
    expect(active.className).not.toContain('opacity-50');
    expect(active.querySelector('[data-slot-lock]')).toBeNull();

    rerender(
      <ProcessButtonSlot
        items={[
          slotItem({
            id: 't2',
            name: 'Завершить',
            blocked: true,
            blockedText: 'Не хватает: Есть незавершённые подзадачи',
          }),
          slotItem({ id: 't3', name: 'Отменить', blocked: false }),
        ]}
        main
        slotLabel="Главное"
      />,
    );
    const blocked = screen.getByRole('button', { name: 'Завершить' });
    expect(blocked.getAttribute('data-blocked')).toBe('true');
    expect(blocked.className).not.toContain('opacity-50');
    expect(blocked.querySelector('[data-slot-lock]')).toBeTruthy();
    // Тултип дизайн-системы заменяет нативный title.
    expect(blocked.getAttribute('title')).toBeNull();
  });

  it('мобильная кнопка и строка шторки показывают замочек слева без opacity-50', () => {
    const task = {
      id: 'task-1',
      stage: { name: 'В работе', color: 'info', systemState: 'active', outcome: null },
    } as unknown as TaskDetail;
    const blockedItem = slotItem({
      name: 'Закрыть',
      blocked: true,
      blockedText: 'Не хватает: Чек-лист выполнен не полностью',
    });

    render(
      <>
        <MobileTaskActionBar
          task={task}
          closed={false}
          negative={false}
          primaryItem={blockedItem}
          extraItems={[]}
          pressStatusNode={null}
          showTime={false}
        />
        <MobileSlotSheetRow item={blockedItem} onClose={vi.fn()} />
      </>,
    );

    const mobilePrimary = screen.getByRole('button', { name: 'Закрыть' });
    expect(mobilePrimary.className).not.toContain('opacity-50');
    expect(mobilePrimary.querySelector('[data-mobile-primary-lock]')).toBeTruthy();
    expect(document.querySelector('[data-slot-row-lock]')).toBeTruthy();
  });
});

describe('TransitionDialog: подзаголовок при windowHelpful и сброс причины (#1441)', () => {
  const blockedTransition = (id: string, canOverride = false): WorkflowTransition =>
    ({
      id,
      name: 'Завершить',
      toStageId: 'st-2',
      toStageName: 'Завершена',
      toStageColor: 'success',
      toStageState: 'closed',
      toStageOutcome: 'success',
      display: 'primary',
      intent: 'action',
      validators: [{ kind: 'result_present' }, { kind: 'no_open_subtasks' }],
      blockedBy: [{ kind: 'no_open_subtasks', count: 1 }],
      canOverride,
      form: null,
    }) as unknown as WorkflowTransition;

  const gate = {
    task: { subtasks: [], checklistDone: 0, checklistTotal: 0 },
    definitions: [],
  };

  it('показывает корректную подсказку вместо «Обход условий» и сбрасывает текст причины при смене перехода', () => {
    const { rerender } = render(
      <TransitionDialog
        transition={blockedTransition('tr-1', true)}
        onClose={vi.fn()}
        onExecute={vi.fn()}
        executing={false}
        gate={gate}
      />,
    );
    expect(screen.getByText(ui.tasks.window.blockedWithWindowHint)).toBeTruthy();
    expect(screen.queryByText(ui.tasks.window.overrideSection)).toBeNull();

    const textarea = screen.getByRole('textbox', {
      name: ui.tasks.overrideReason,
    }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Срочный выпуск' } });
    expect(textarea.value).toBe('Срочный выпуск');

    // После закрытия и повторного открытия с другим переходом причина должна очиститься.
    rerender(
      <TransitionDialog
        transition={null}
        onClose={vi.fn()}
        onExecute={vi.fn()}
        executing={false}
        gate={gate}
      />,
    );
    rerender(
      <TransitionDialog
        transition={blockedTransition('tr-2', true)}
        onClose={vi.fn()}
        onExecute={vi.fn()}
        executing={false}
        gate={gate}
      />,
    );
    const reopened = screen.getByRole('textbox', {
      name: ui.tasks.overrideReason,
    }) as HTMLTextAreaElement;
    expect(reopened.value).toBe('');
  });
});
