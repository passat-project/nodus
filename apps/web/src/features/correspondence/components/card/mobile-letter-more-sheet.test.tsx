// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FileCheck } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type WorkflowAction, type WorkflowTransition } from '@nodus/contracts';

import { MobileLetterMoreSheet } from './mobile-letter-more-sheet.js';

const TRANSITION_VISIBLE = {
  id: 'tr-1',
  name: 'Передать на подпись',
} as unknown as WorkflowTransition;

const TRANSITION_MENU = {
  id: 'tr-2',
  name: 'Вернуть в черновик',
} as unknown as WorkflowTransition;

const ACTION_SLOT = {
  id: 'act-1',
  name: 'Зарегистрировать',
} as unknown as WorkflowAction;

/** Тесты мобильной шторки дополнительных действий письма (#1283). */
describe('MobileLetterMoreSheet', () => {
  afterEach(cleanup);

  it('не рендерит кнопку, если нет ни одного доступного действия', () => {
    const { container } = render(
      <MobileLetterMoreSheet
        visible={[]}
        slotActions={[]}
        menu={[]}
        canInvite={false}
        canDeleteSpam={false}
        iconOf={() => FileCheck}
        onSelectTransition={vi.fn()}
        onSelectAction={vi.fn()}
        onInvite={vi.fn()}
        onDeleteSpam={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('открывает шторку и вызывает колбэки переходов, действий, приглашения и спама', () => {
    const onSelectTransition = vi.fn();
    const onSelectAction = vi.fn();
    const onInvite = vi.fn();
    const onDeleteSpam = vi.fn();

    render(
      <MobileLetterMoreSheet
        visible={[TRANSITION_VISIBLE]}
        slotActions={[ACTION_SLOT]}
        menu={[TRANSITION_MENU]}
        canInvite
        canDeleteSpam
        iconOf={() => FileCheck}
        onSelectTransition={onSelectTransition}
        onSelectAction={onSelectAction}
        onInvite={onInvite}
        onDeleteSpam={onDeleteSpam}
      />,
    );

    const open = () =>
      fireEvent.click(screen.getByRole('button', { name: ui.letters.pipeline.more }));

    open();
    fireEvent.click(screen.getByRole('button', { name: TRANSITION_VISIBLE.name }));
    expect(onSelectTransition).toHaveBeenCalledWith(TRANSITION_VISIBLE);

    open();
    fireEvent.click(screen.getByRole('button', { name: ACTION_SLOT.name }));
    expect(onSelectAction).toHaveBeenCalledWith(ACTION_SLOT);

    open();
    fireEvent.click(screen.getByRole('button', { name: TRANSITION_MENU.name }));
    expect(onSelectTransition).toHaveBeenCalledWith(TRANSITION_MENU);

    open();
    fireEvent.click(screen.getByRole('button', { name: ui.letters.card.invite }));
    expect(onInvite).toHaveBeenCalledTimes(1);

    open();
    fireEvent.click(screen.getByRole('button', { name: ui.letters.pipeline.deleteSpam }));
    expect(onDeleteSpam).toHaveBeenCalledTimes(1);
  });
});
