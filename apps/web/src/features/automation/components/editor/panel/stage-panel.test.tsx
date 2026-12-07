// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { WorkflowDraftDocument, WorkflowDraftStage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const { patchStage, toggleAny, removeStage } = vi.hoisted(() => ({
  patchStage: vi.fn(),
  toggleAny: vi.fn(),
  removeStage: vi.fn(),
}));

vi.mock('../../../model/route-doc-store.js', () => ({
  useRouteDocStore: {
    getState: () => ({ patchStage, toggleAny, removeStage }),
  },
}));

import { StagePanel } from './stage-panel.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const document = {
  stages: [
    { id: 's1', name: 'В работе' },
    { id: 's2', name: 'Выполнена' },
  ],
  transitions: [],
} as unknown as WorkflowDraftDocument;

const stage = {
  id: 's1',
  code: null,
  name: 'В работе',
  color: 'neutral',
  systemState: 'active',
  outcome: null,
  resultIssued: false,
  isInitial: false,
  sortOrder: 0,
} as unknown as WorkflowDraftStage;

describe('StagePanel: отметка «Результат выдан» и разгрузка в «Дополнительно» (#635, #856)', () => {
  it('редкие флаги свёрнуты в «Дополнительно», тумблер ставит resultIssued', () => {
    render(
      <StagePanel
        stage={stage}
        document={document}
        taskCount={0}
        readOnly={false}
        autoFocusName={false}
      />,
    );

    // По умолчанию блок свёрнут — «Как увидят в карточке» удалён.
    expect(screen.queryByText(ui.automation.resultIssued)).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(ui.automation.panel.advancedSection) }),
    );

    const row = screen.getByText(ui.automation.resultIssued).closest('label')!;
    fireEvent.click(within(row).getByRole('switch'));
    expect(patchStage).toHaveBeenCalledWith('s1', { resultIssued: true });
  });

  it('активная отметка видна в сводке «Дополнительно» и отражается тумблером', () => {
    render(
      <StagePanel
        stage={{ ...stage, resultIssued: true }}
        document={document}
        taskCount={0}
        readOnly={false}
        autoFocusName={false}
      />,
    );
    const toggleBtn = screen.getByRole('button', {
      name: new RegExp(ui.automation.panel.advancedSection),
    });
    expect(toggleBtn.textContent).toContain(ui.automation.resultIssued);

    fireEvent.click(toggleBtn);
    const row = screen
      .getAllByText(ui.automation.resultIssued)
      .find((el) => el.closest('label'))!
      .closest('label')!;
    const toggle = within(row).getByRole('switch');
    expect(toggle.getAttribute('data-state')).toBe('checked');
    expect(screen.getByText(ui.automation.resultIssuedHint)).toBeTruthy();
  });

  it('кнопка «Удалить статус» короткая, подтверждение показывает число карточек и удаляет статус', () => {
    render(
      <StagePanel
        stage={stage}
        document={document}
        taskCount={4}
        readOnly={false}
        autoFocusName={false}
      />,
    );

    const deleteBtn = screen.getByRole('button', { name: ui.automation.deleteStage });
    expect(deleteBtn.textContent).toBe(ui.automation.deleteStage);

    fireEvent.click(deleteBtn);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(new RegExp('4'))).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: ui.automation.deleteStage }));
    expect(removeStage).toHaveBeenCalledWith('s1');
  });
});
