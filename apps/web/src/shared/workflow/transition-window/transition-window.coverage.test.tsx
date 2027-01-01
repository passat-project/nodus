// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EffectiveSection, StepInputDescriptor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

vi.mock('../../chat/message-lookup-api.js', () => ({
  useMessagesLookup: () => ({ data: { items: [] } }),
}));
vi.mock('./window-sections.js', () => ({
  WindowSection: ({
    section,
    api,
  }: {
    section: EffectiveSection;
    api: { setComment: (s: string) => void; setResultText: (s: string) => void; disabled: boolean };
  }) => (
    <div data-testid={`sec-${section.kind}`} data-disabled={String(api.disabled)}>
      <button
        type="button"
        onClick={() =>
          section.kind === 'result'
            ? api.setResultText('Новая версия итога')
            : api.setComment('Новый текст')
        }
      >
        dirty-{section.kind}
      </button>
    </div>
  ),
}));
vi.mock('./press-return-section.js', () => ({
  PressReturnSection: ({ onChange }: { onChange: (ids: string[]) => void }) => (
    <button type="button" onClick={() => onChange([])}>
      clear-return
    </button>
  ),
}));
vi.mock('./submission-block.js', () => ({
  SubmissionBlock: () => <div data-testid="submission-block" />,
}));
vi.mock('./step-inputs-block.js', async () => {
  const helpers = await import('./step-inputs.helpers.js');
  return {
    ...helpers,
    StepInputsBlock: ({ onChange }: { onChange: (v: unknown) => void }) => (
      <button type="button" onClick={() => onChange({ s1: { nodeId: 'n-1' } })}>
        fill-step-folder
      </button>
    ),
  };
});

import { TransitionWindow, type WindowSource } from './transition-window.js';
import type { TransitionWindowContext } from './window-context.js';
import { PREVIEW_CONTEXT } from './window-labels.js';

const f = ui.projectScheme.forms;

/** Создаёт базовый контекст окна перехода для тестов. */
function makeContext(overrides: Partial<TransitionWindowContext> = {}): TransitionWindowContext {
  return { ...PREVIEW_CONTEXT, entityId: 'task-1', currentStageName: 'В работе', ...overrides };
}

/** Создаёт описание перехода/действия. */
function makeTransition(overrides: Partial<WindowSource> = {}): WindowSource {
  return {
    id: 'tr-1',
    name: 'Отправить',
    toStageName: 'На проверке',
    form: {
      enabled: true,
      windowWidth: 'normal',
      title: '',
      sections: [{ kind: 'comment', required: false }],
      locks: [],
    },
    formPrefill: undefined,
    validators: [],
    blockedBy: [],
    canOverride: false,
    stepInputs: [],
    ...overrides,
  };
}

/** Создаёт дескриптор шага. */
function makeStep(overrides: Partial<StepInputDescriptor> = {}): StepInputDescriptor {
  return {
    stepId: 's1',
    templateName: 'Шаг 1',
    picks: null,
    assignee: null,
    defaultAssignee: null,
    folder: false,
    projectId: null,
    pickPeople: false,
    rows: false,
    rowDefaults: null,
    form: null,
    ...overrides,
  };
}

afterEach(cleanup);

describe('TransitionWindow (#380, #434, #468)', () => {
  it('preview/press режимы, многостраничная навигация, Ctrl+Enter и диалог несохранённого закрытия', () => {
    const onCancel = vi.fn();
    const onSubmit = vi.fn();
    const multiTransition = makeTransition({
      form: {
        enabled: true,
        windowWidth: 'wide',
        title: 'Свое окно',
        sections: [
          { kind: 'comment', required: false },
          { kind: 'page_break', id: 'p1', label: 'Финал' },
          { kind: 'time', mode: 'always' },
        ],
        locks: [],
      },
      stepInputs: [makeStep({ stepId: 's1', folder: true })],
    });

    render(
      <TransitionWindow
        open
        mode="preview"
        variant="press"
        transition={multiTransition}
        context={null}
        onCancel={onCancel}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByText(ui.tasks.window.previewNote)).toBeTruthy();
    cleanup();

    render(
      <TransitionWindow
        open
        mode="live"
        transition={multiTransition}
        context={makeContext({
          pressReturn: {
            candidates: [{ userId: 'u1', displayName: 'А', state: 'pending' }],
            defaultUserIds: ['u1'],
          },
        })}
        onCancel={onCancel}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.click(screen.getByText('dirty-comment'));
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(screen.getByText(f.closeUnsavedTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: f.closeUnsavedCancel }));
    expect(onCancel).not.toHaveBeenCalled();

    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Enter', ctrlKey: true });
    expect(screen.getByTestId('sec-time')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: f.stepPrev }));
    fireEvent.click(screen.getByRole('button', { name: f.stepNext }));
    fireEvent.click(screen.getByText('fill-step-folder'));
    fireEvent.keyDown(dialog, { key: 'Enter', metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0].form).toMatchObject({
      pressReturnUserIds: ['u1'],
      steps: { s1: { nodeId: 'n-1' } },
    });

    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    fireEvent.click(screen.getByRole('button', { name: f.closeUnsavedConfirm }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('единая кнопка админа открывает компактное окно причины обхода поверх и сохраняет ввод (#1449)', () => {
    const onSubmit = vi.fn();
    const tr = makeTransition({
      canOverride: true,
      validators: [{ kind: 'no_open_subtasks' }] as unknown as WindowSource['validators'],
      blockedBy: [{ kind: 'no_open_subtasks', count: 1 }] as unknown as WindowSource['blockedBy'],
      form: {
        enabled: true,
        windowWidth: 'normal',
        title: '',
        sections: [{ kind: 'comment', required: false }],
        locks: [],
      },
      stepInputs: [],
    });
    render(
      <TransitionWindow
        open
        mode="live"
        transition={tr}
        context={makeContext()}
        onCancel={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    // Отдельной кнопки «Выполнить всё равно» и встроенного поля причины больше нет.
    expect(screen.queryByRole('button', { name: ui.tasks.overrideGate })).toBeNull();
    expect(screen.queryByLabelText(ui.tasks.overrideReason)).toBeNull();

    // Вводим данные в основное окно, нажимаем единую активную кнопку подтверждения.
    fireEvent.click(screen.getByText('dirty-comment'));
    const primaryBtn = screen.getByRole('button', { name: 'Отправить' }) as HTMLButtonElement;
    expect(primaryBtn.disabled).toBe(false);
    fireEvent.click(primaryBtn);

    // Открылось компактное окно причины обхода поверх.
    expect(screen.getByText(ui.tasks.overrideDialog.title)).toBeTruthy();
    const confirmBtn = screen.getByRole('button', {
      name: ui.tasks.overrideDialog.confirm,
    }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    // «Вернуться и заполнить» закрывает только модалку обхода, не теряя введённый комментарий.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.overrideDialog.backToFill }));
    expect(screen.queryByText(ui.tasks.overrideDialog.title)).toBeNull();

    // Повторное нажатие и подтверждение с причиной отправляет переход с сохранённым комментарием.
    fireEvent.click(primaryBtn);
    fireEvent.change(screen.getByLabelText(ui.tasks.overrideDialog.reasonLabel), {
      target: { value: 'Срочно' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.overrideDialog.confirm }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ form: expect.objectContaining({ comment: 'Новый текст' }) }),
      { override: true, reason: 'Срочно' },
    );
  });

  it('для обычного пользователя без canOverride кнопка подтверждения неактивна (#1449)', () => {
    const tr = makeTransition({
      canOverride: false,
      validators: [{ kind: 'no_open_subtasks' }] as unknown as WindowSource['validators'],
      blockedBy: [{ kind: 'no_open_subtasks', count: 1 }] as unknown as WindowSource['blockedBy'],
    });
    render(
      <TransitionWindow
        open
        mode="live"
        transition={tr}
        context={makeContext()}
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    const primaryBtn = screen.getByRole('button', { name: 'Отправить' }) as HTMLButtonElement;
    expect(primaryBtn.disabled).toBe(true);
  });

  it('показывает статус готового итога в шапке секции «Итог работы» и переключает на новую версию при правке (#2090)', () => {
    const tr = makeTransition({
      form: {
        enabled: true,
        windowWidth: 'normal',
        title: '',
        sections: [{ kind: 'result' }],
        locks: [],
      },
    });
    const chatContext = makeContext({
      lastResult: {
        text: 'Сообщение из чата',
        messageIds: ['10000000-0000-4000-8000-000000000001'],
        attachmentIds: [],
      },
    });
    render(
      <TransitionWindow
        open
        mode="live"
        transition={tr}
        context={chatContext}
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByTestId('result-section-status').textContent).toContain(
      ui.tasks.window.resultStatusFromChat,
    );
    fireEvent.click(screen.getByRole('button', { name: 'dirty-result' }));
    expect(screen.getByTestId('result-section-status').textContent).toContain(
      ui.tasks.window.resultStatusNewVersion,
    );
  });
});
