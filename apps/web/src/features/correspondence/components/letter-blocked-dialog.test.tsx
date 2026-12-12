// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LetterBlockedTransitionDialog } from './letter-blocked-dialog.js';

/**
 * Юнит-тесты диалога заблокированного перехода письма и обхода гейта (BIZ-04).
 */
describe('LetterBlockedTransitionDialog (BIZ-04)', () => {
  afterEach(() => cleanup());

  const blockedTransition = {
    id: 'tr-1',
    name: 'Закрыть письмо',
    blockedBy: [{ kind: 'no_open_subtasks' }],
    canOverride: true,
  } as unknown as WorkflowTransition;

  it('показывает причины блокировки и открывает компактное окно причины обхода поверх (#1449)', () => {
    const onClose = vi.fn();
    const onOverride = vi.fn();
    render(
      <LetterBlockedTransitionDialog
        transition={blockedTransition}
        submitting={false}
        onClose={onClose}
        onOverride={onOverride}
      />,
    );

    expect(screen.queryByRole('button', { name: ui.tasks.overrideGate })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть письмо' }));

    const confirmBtn = screen.getByRole('button', {
      name: ui.tasks.overrideDialog.confirm,
    }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    const textarea = screen.getByLabelText(ui.tasks.overrideDialog.reasonLabel);
    fireEvent.change(textarea, { target: { value: '  Утверждено директором  ' } });
    expect(confirmBtn.disabled).toBe(false);

    fireEvent.click(confirmBtn);
    expect(onOverride).toHaveBeenCalledWith(blockedTransition, 'Утверждено директором');
  });

  it('кнопка «Закрыть» вызывает onClose и закрывает диалог', () => {
    const onClose = vi.fn();
    render(
      <LetterBlockedTransitionDialog
        transition={blockedTransition}
        submitting={false}
        onClose={onClose}
        onOverride={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
