// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StepInputDescriptor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

// Изолируем сетевые хуки и тяжёлые подкомпоненты, оставляя реальную логику окна.
vi.mock('../../chat/message-lookup-api.js', () => ({
  useMessagesLookup: () => ({ data: undefined }),
}));
vi.mock('./step-inputs-block.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./step-inputs-block.js')>();
  return {
    ...actual,
    StepInputsBlock: () => <div data-testid="step-inputs-block" />,
  };
});

import { TransitionWindow, type WindowSource } from './transition-window.js';
import type { TransitionWindowContext } from './window-context.js';

/** Базовый контекст окна без обязательных полей и чата. */
const CONTEXT: TransitionWindowContext = {
  entityId: 'task-1',
  conversationId: null,
  currentStageName: 'В работе',
  fields: {
    description: '',
    deadline: null,
    assigneeId: null,
    plannedMinutes: null,
    customFields: {},
  },
  spentMinutes: 0,
  lastResult: null,
  access: { canEdit: true, canLogTime: true, canCheck: true },
  submission: null,
  scope: 'entity',
  customFieldDefinitions: [],
  customFieldRefs: [],
};

/** Обязательный шаг создания задачи по форме: в обычном переходе требует ввода и меняет подпись на «Создать». */
const REQUIRED_STEP: StepInputDescriptor = {
  stepId: 'step-create',
  templateName: 'Поручение',
  picks: null,
  assignee: 'required',
  defaultAssignee: null,
  folder: false,
  projectId: null,
  pickPeople: false,
  rows: true,
  rowDefaults: null,
  form: null,
};

/** Кнопка с опциональным комментарием и обязательным шагом. */
const TRANSITION: WindowSource = {
  id: 'tr-1',
  name: 'Согласовать',
  form: {
    enabled: true,
    sections: [{ kind: 'comment', label: 'Комментарий', required: false }],
  },
  validators: [],
  blockedBy: [],
  canOverride: false,
  stepInputs: [REQUIRED_STEP],
};

afterEach(cleanup);

describe('TransitionWindow — variant="press" с stepInputs (#1109)', () => {
  it('не блокирует отправку, не меняет подпись на «Создать» и не шлёт steps', () => {
    const onSubmit = vi.fn();
    render(
      <TransitionWindow
        open
        mode="live"
        variant="press"
        transition={TRANSITION}
        context={CONTEXT}
        onCancel={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.queryByTestId('step-inputs-block')).toBeNull();
    expect(screen.queryByRole('button', { name: ui.common.create })).toBeNull();

    const submitButton = screen.getByRole('button', { name: 'Согласовать' }) as HTMLButtonElement;
    expect(submitButton.disabled).toBe(false);

    fireEvent.click(submitButton);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [submittedBody] = onSubmit.mock.calls[0]!;
    expect(submittedBody.form?.steps).toBeUndefined();
  });

  it('в обычном variant="transition" рендерит шаги, блокирует отправку и ставит подпись «Создать»', () => {
    render(
      <TransitionWindow
        open
        mode="live"
        variant="transition"
        transition={TRANSITION}
        context={CONTEXT}
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByTestId('step-inputs-block')).toBeTruthy();
    const submitButton = screen.getByRole('button', {
      name: ui.common.create,
    }) as HTMLButtonElement;
    expect(submitButton.disabled).toBe(true);
  });

  it('синхронный submittingRef блокирует двойной клик в одном тике до ре-рендера (W16-02)', () => {
    const onSubmit = vi.fn();
    render(
      <TransitionWindow
        open
        mode="live"
        variant="press"
        transition={TRANSITION}
        context={CONTEXT}
        onCancel={vi.fn()}
        onSubmit={onSubmit}
      />,
    );
    const submitButton = screen.getByRole('button', { name: 'Согласовать' });
    fireEvent.click(submitButton);
    fireEvent.click(submitButton);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('Escape во время submitting не закрывает окно перехода (W16-13)', () => {
    const onCancel = vi.fn();
    render(
      <TransitionWindow
        open
        mode="live"
        variant="press"
        submitting
        transition={TRANSITION}
        context={CONTEXT}
        onCancel={onCancel}
        onSubmit={vi.fn()}
      />,
    );
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('повторное открытие сбрасывает черновик окна перехода (W16-14)', () => {
    const { rerender } = render(
      <TransitionWindow
        open
        mode="live"
        variant="press"
        transition={TRANSITION}
        context={CONTEXT}
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Черновик прошлой сессии' } });
    expect(textarea.value).toBe('Черновик прошлой сессии');

    rerender(
      <TransitionWindow
        open={false}
        mode="live"
        variant="press"
        transition={TRANSITION}
        context={CONTEXT}
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    rerender(
      <TransitionWindow
        open
        mode="live"
        variant="press"
        transition={TRANSITION}
        context={CONTEXT}
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  });
});
