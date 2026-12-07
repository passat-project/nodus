// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Play, Pause, X } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type TaskDetail } from '@nodus/contracts';

vi.mock('./task-time.js', () => ({
  TaskTimerButton: () => <button type="button">0:00</button>,
}));

import { MobileTaskActionBar } from './mobile-task-action-bar.js';

const baseTask = {
  id: 't-1',
  stage: { name: 'В работе', color: 'info', systemState: 'in_progress', outcome: null },
} as unknown as TaskDetail;

/** Тесты стабильной однострочной нижней панели действий мобильной карточки задачи (#1283). */
describe('MobileTaskActionBar', () => {
  afterEach(cleanup);

  it('держит 1 строку (главная + кнопка ⋯ + таймер) и открывает остальные действия в AdaptiveSheet', () => {
    const onPrimary = vi.fn();
    const onPause = vi.fn();
    const onCancel = vi.fn();

    render(
      <MobileTaskActionBar
        task={baseTask}
        closed={false}
        negative={false}
        primaryItem={{
          id: 'finish',
          name: 'Завершить',
          icon: <Play className="size-4" />,
          onSelect: onPrimary,
        }}
        extraItems={[
          {
            id: 'pause',
            name: 'Приостановить',
            icon: <Pause className="size-4" />,
            onSelect: onPause,
          },
          {
            id: 'cancel',
            name: 'Отменить',
            icon: <X className="size-4" />,
            rare: true,
            onSelect: onCancel,
          },
        ]}
        showTime
      />,
    );

    // Главная кнопка на месте; таймер живёт на вкладке «Таймер»; «Приостановить» — в шторке «⋯»
    fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '0:00' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Приостановить' })).toBeNull();

    // Открытие шторки дополнительных действий
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.card.moreProcessActions }));
    fireEvent.click(screen.getByRole('button', { name: 'Приостановить' }));
    expect(onPause).toHaveBeenCalledTimes(1);
  });

  it('для закрытой задачи показывает чип итогового статуса', () => {
    render(
      <MobileTaskActionBar
        task={
          {
            ...baseTask,
            stage: {
              name: 'Завершена',
              color: 'success',
              systemState: 'done',
              outcome: 'completed',
            },
          } as unknown as TaskDetail
        }
        closed
        negative={false}
        primaryItem={null}
        extraItems={[]}
        showTime={false}
      />,
    );

    expect(screen.getByText('Завершена')).toBeTruthy();
  });
});
