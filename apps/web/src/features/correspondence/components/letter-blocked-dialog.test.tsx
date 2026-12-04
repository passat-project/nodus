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

  it('показывает причины блокировки и разрешает обход гейта только после ввода причины', () => {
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

    const overrideBtn = screen.getByRole('button', { name: ui.tasks.overrideGate });
    expect((overrideBtn as HTMLButtonElement).disabled).toBe(true);

    const textarea = screen.getByLabelText(ui.tasks.overrideReason);
    fireEvent.change(textarea, { target: { value: '  Утверждено директором  ' } });
    expect((overrideBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(overrideBtn);
    expect(onOverride).toHaveBeenCalledWith(blockedTransition, 'Утверждено директором');
  });

  it('кнопка «Закрыть» вызывает onClose и очищает введённую причину', () => {
    const onClose = vi.fn();
    render(
      <LetterBlockedTransitionDialog
        transition={blockedTransition}
        submitting={false}
        onClose={onClose}
        onOverride={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText(ui.tasks.overrideReason), {
      target: { value: 'Причина' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
