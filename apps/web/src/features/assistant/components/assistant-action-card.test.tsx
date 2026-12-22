// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type AssistantAction } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  executeMutate: vi.fn(),
  cancelMutate: vi.fn(),
  undoMutate: vi.fn(),
}));

vi.mock('../api/assistant-actions-api.js', () => ({
  useExecuteAssistantAction: () => ({ mutate: h.executeMutate, isPending: false }),
  useCancelAssistantAction: () => ({ mutate: h.cancelMutate, isPending: false }),
  useUndoAssistantAction: () => ({ mutate: h.undoMutate, isPending: false }),
}));

import { AssistantActionCard } from './assistant-action-card.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function action(overrides: Partial<AssistantAction> = {}): AssistantAction {
  return {
    id: 'a-1',
    messageId: null,
    toolId: 'tasks.create',
    title: 'Создать задачу',
    summary: 'Задача «Проверить смету» в проекте «Смета-2026»',
    fields: [
      { label: 'Название', value: 'Проверить смету' },
      { label: 'Исполнитель', value: 'Иванов Иван' },
    ],
    consequences: 'Задача появится в портале',
    undoable: true,
    automatic: false,
    state: 'proposed',
    resultPreview: null,
    href: null,
    hrefLabel: null,
    errorCode: null,
    createdAt: '2026-11-27T10:00:00.000Z',
    executedAt: null,
    undoneAt: null,
    ...overrides,
  };
}

describe('AssistantActionCard: подтверждение (Ф2)', () => {
  it('предложенное действие: поля и кнопки «Выполнить»/«Отмена»', () => {
    render(<AssistantActionCard action={action()} sessionId="s-1" />);
    expect(screen.getByText('Создать задачу')).toBeTruthy();
    expect(screen.getByText('Исполнитель')).toBeTruthy();
    expect(screen.getByText('Иванов Иван')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.assistant.actionExecute }));
    expect(h.executeMutate).toHaveBeenCalledWith('a-1', expect.anything());

    fireEvent.click(screen.getByRole('button', { name: ui.assistant.actionCancel }));
    expect(h.cancelMutate).toHaveBeenCalledWith('a-1', expect.anything());
  });

  it('выполненное: результат, «Открыть» и «Отменить» (если API позволяет)', () => {
    render(
      <AssistantActionCard
        action={action({
          state: 'executed',
          resultPreview: 'Задача создана: №5 «Проверить смету»',
          href: '?cards=task:task-1',
          hrefLabel: '№5 Проверить смету',
        })}
        sessionId="s-1"
      />,
    );
    expect(screen.getByText(ui.assistant.actionExecuted)).toBeTruthy();
    expect(screen.getByText('Задача создана: №5 «Проверить смету»')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Открыть/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.assistant.actionUndo }));
    expect(h.undoMutate).toHaveBeenCalledWith('a-1', expect.anything());
  });

  it('усечённый текст поля: пометка, раскрытие полного текста и сворачивание (#1701)', () => {
    const full = `${'Очень длинное сообщение. '.repeat(30)}@[Все](user:all)`;
    const preview = `${full.slice(0, 599).trimEnd()}…`;
    render(
      <AssistantActionCard
        action={action({
          toolId: 'chat.send',
          title: 'Отправить сообщение',
          fields: [{ label: 'Текст', value: preview, fullValue: full }],
        })}
        sessionId="s-1"
      />,
    );

    const shown = preview.endsWith('…') ? preview.length - 1 : preview.length;
    expect(screen.getByText(ui.assistant.actionFieldTruncated(shown, full.length))).toBeTruthy();
    expect(screen.queryByText(full)).toBeNull();

    const expand = screen.getByRole('button', { name: `${ui.assistant.actionFieldExpand}: Текст` });
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(expand);
    expect(screen.getByText(full)).toBeTruthy();
    const collapse = screen.getByRole('button', {
      name: `${ui.assistant.actionFieldCollapse}: Текст`,
    });
    expect(collapse.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(collapse);
    expect(screen.queryByText(full)).toBeNull();
    expect(screen.getByText(ui.assistant.actionFieldTruncated(shown, full.length))).toBeTruthy();
  });

  it('составное поле длиннее потолка: после раскрытия честно показан предел (#1701)', () => {
    const full = 'а'.repeat(16_000);
    render(
      <AssistantActionCard
        action={action({
          toolId: 'letters.press_action',
          fields: [
            {
              label: 'Окно',
              value: `${'а'.repeat(599)}…`,
              fullValue: full,
              fullLength: 20_000,
            },
          ],
        })}
        sessionId="s-1"
      />,
    );

    expect(screen.getByText(ui.assistant.actionFieldTruncated(599, 20_000))).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: `${ui.assistant.actionFieldExpand}: Окно` }),
    );
    expect(screen.getByText(ui.assistant.actionFieldStillTruncated(16_000, 20_000))).toBeTruthy();
  });

  it('два длинных поля можно раскрывать одновременно, при смене карточки — сброс', () => {
    const oldText = `${'Б'.repeat(700)} старый-хвост`;
    const newText = `${'С'.repeat(700)} новый-хвост`;
    const fields = [
      { label: 'Было', value: `${'Б'.repeat(599)}…`, fullValue: oldText },
      { label: 'Станет', value: `${'С'.repeat(599)}…`, fullValue: newText },
    ];
    const { rerender } = render(
      <AssistantActionCard
        action={action({ id: 'a-edit-1', toolId: 'chat.edit_message', fields })}
        sessionId="s-1"
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: `${ui.assistant.actionFieldExpand}: Было` }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: `${ui.assistant.actionFieldExpand}: Станет` }),
    );
    expect(screen.getByText(oldText)).toBeTruthy();
    expect(screen.getByText(newText)).toBeTruthy();

    rerender(
      <AssistantActionCard
        action={action({ id: 'a-edit-2', toolId: 'chat.edit_message', fields })}
        sessionId="s-1"
      />,
    );
    expect(screen.queryByText(oldText)).toBeNull();
    expect(screen.queryByText(newText)).toBeNull();
  });

  it('длинная подпись «Открыть» обрезается внутри карточки (#936)', () => {
    render(
      <AssistantActionCard
        action={action({
          state: 'executed',
          href: '?cards=task:task-1',
          hrefLabel: '№29 '.repeat(30).trim(),
        })}
        sessionId="s-1"
      />,
    );
    const button = screen.getByRole('button', { name: /Открыть/ });
    expect(button.className).toContain('max-w-full');
    expect(button.className).toContain('min-w-0');
    expect(button.querySelector('span')?.className).toContain('truncate');
  });

  it('необратимое выполненное — без кнопки «Отменить»', () => {
    render(
      <AssistantActionCard
        action={action({ state: 'executed', undoable: false })}
        sessionId="s-1"
      />,
    );
    expect(screen.queryByRole('button', { name: ui.assistant.actionUndo })).toBeNull();
  });

  it('байпас: пометка «выполнено автоматически»', () => {
    render(
      <AssistantActionCard
        action={action({ state: 'executed', automatic: true, resultPreview: 'Готово' })}
        sessionId="s-1"
      />,
    );
    expect(screen.getByText(ui.assistant.actionExecutedAuto)).toBeTruthy();
  });

  it('ошибка: «Повторить» снова выполняет карточку; отменённая — без кнопок', () => {
    const { rerender } = render(
      <AssistantActionCard
        action={action({ state: 'failed', resultPreview: 'Нет прав' })}
        sessionId="s-1"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.assistant.actionRetry }));
    expect(h.executeMutate).toHaveBeenCalledWith('a-1', expect.anything());

    rerender(<AssistantActionCard action={action({ state: 'cancelled' })} sessionId="s-1" />);
    expect(screen.getByText(ui.assistant.actionCancelled)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.assistant.actionExecute })).toBeNull();
  });
});
