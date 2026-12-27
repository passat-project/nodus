// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const { mutate, navigate, processTypesRef } = vi.hoisted(() => ({
  mutate: vi.fn(),
  navigate: vi.fn(),
  processTypesRef: {
    current: [] as Array<{
      id: string;
      name: string;
      category: 'task' | 'letter';
      direction: 'incoming' | 'outgoing' | null;
      archivedAt: string | null;
    }>,
  },
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
vi.mock('../../api/automation-api.js', () => ({
  useProcessTypes: () => ({ data: processTypesRef.current }),
  useCreateProcessType: () => ({ mutate, isPending: false }),
}));
vi.mock('../../lib/use-can-manage-workflows.js', () => ({ useCanManageWorkflows: () => true }));

import { ProcessTypeCreateDialog } from './type-create-dialog.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  processTypesRef.current = [];
});

describe('ProcessTypeCreateDialog (#403)', () => {
  it('новый тон палитры выбирается и уходит в создание типа', () => {
    render(<ProcessTypeCreateDialog onClose={() => void 0} />);
    fireEvent.change(screen.getByPlaceholderText(ui.automation.fieldNamePlaceholder), {
      target: { value: 'Новый тип' },
    });
    fireEvent.click(screen.getByLabelText(ui.tasks.stageColors.violet));
    fireEvent.click(screen.getByRole('button', { name: ui.automation.createSubmit }));
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ color: 'violet' }),
      expect.anything(),
    );
  });

  it('созданный тип остаётся в контексте списка (onCreated), окно закрывается', () => {
    const onCreated = vi.fn();
    const onClose = vi.fn();
    render(<ProcessTypeCreateDialog onClose={onClose} onCreated={onCreated} />);
    fireEvent.change(screen.getByPlaceholderText(ui.automation.fieldNamePlaceholder), {
      target: { value: 'Новый тип' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.automation.createSubmit }));

    const [, options] = mutate.mock.calls[0] as [
      unknown,
      { onSuccess: (type: { id: string }) => void },
    ];
    options.onSuccess({ id: 't-new' });
    expect(onCreated).toHaveBeenCalledWith('t-new');
    expect(onClose).toHaveBeenCalledTimes(1);
    // Без слота onCreated создание ведёт на маршрут типа (прежний канон).
    expect(navigate).not.toHaveBeenCalled();
  });

  it('без onCreated — переход на маршрут нового типа в «Процессах»', () => {
    const onClose = vi.fn();
    render(<ProcessTypeCreateDialog onClose={onClose} />);
    fireEvent.change(screen.getByPlaceholderText(ui.automation.fieldNamePlaceholder), {
      target: { value: 'Новый тип' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.automation.createSubmit }));

    const [, options] = mutate.mock.calls[0] as [
      unknown,
      { onSuccess: (type: { id: string }) => void },
    ];
    options.onSuccess({ id: 't-new' });
    expect(navigate).toHaveBeenCalledWith({
      to: '/automation',
      search: expect.any(Function),
    });
    const search = navigate.mock.calls[0]![0].search as (prev: Record<string, unknown>) => unknown;
    expect(search({ tab: 'settings' })).toEqual({ tab: 'processes', type: 't-new' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('имя занято живым типом — создание заблокировано', () => {
    render(<ProcessTypeCreateDialog onClose={() => void 0} />);
    fireEvent.change(screen.getByPlaceholderText(ui.automation.fieldNamePlaceholder), {
      target: { value: '  ' },
    });
    expect(screen.getByRole('button', { name: ui.automation.createSubmit })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.automation.createSubmit }));
    expect(mutate).not.toHaveBeenCalled();
  });

  it('при наличии типов задач по умолчанию выбран «Простой» и его можно выбрать снова после копии (#1381)', () => {
    processTypesRef.current = [
      {
        id: 't-existing',
        name: 'Согласование',
        category: 'task',
        direction: null,
        archivedAt: null,
      },
      {
        id: 'l-in',
        name: 'Входящее',
        category: 'letter',
        direction: 'incoming',
        archivedAt: null,
      },
    ];
    render(<ProcessTypeCreateDialog onClose={() => void 0} />);
    const trigger = screen.getByRole('combobox', { name: ui.automation.fieldBase });
    expect(trigger.textContent).toContain(ui.automation.baseSimple);

    // Переключаемся на копию существующего типа, затем обратно на «Простой».
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.click(
      screen.getByRole('option', { name: `${ui.automation.baseCopy}: Согласование` }),
    );
    expect(trigger.textContent).toContain('Согласование');

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('option', { name: ui.automation.baseSimple }));
    expect(trigger.textContent).toContain(ui.automation.baseSimple);

    fireEvent.change(screen.getByPlaceholderText(ui.automation.fieldNamePlaceholder), {
      target: { value: 'Базовая задача' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.automation.createSubmit }));
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'task',
        base: { kind: 'simple' },
      }),
      expect.anything(),
    );
  });

  it('для категории «Письмо» основой остаётся первый тип направления (#1381)', () => {
    processTypesRef.current = [
      {
        id: 't-existing',
        name: 'Согласование',
        category: 'task',
        direction: null,
        archivedAt: null,
      },
      {
        id: 'l-in',
        name: 'Входящее',
        category: 'letter',
        direction: 'incoming',
        archivedAt: null,
      },
    ];
    render(<ProcessTypeCreateDialog onClose={() => void 0} />);
    fireEvent.click(screen.getByRole('button', { name: ui.automation.categoryLetter }));
    const trigger = screen.getByRole('combobox', { name: ui.automation.fieldBase });
    expect(trigger.textContent).toContain('Входящее');
  });

  it('W1-08-4 (#1920): при копировании типа письма предвыбирает категорию «Письмо», направление и основу', () => {
    processTypesRef.current = [
      {
        id: 't-existing',
        name: 'Стандартный',
        category: 'task',
        direction: null,
        archivedAt: null,
      },
      {
        id: 'l-in',
        name: 'Входящее письмо',
        category: 'letter',
        direction: 'incoming',
        archivedAt: null,
      },
      {
        id: 'l-out',
        name: 'Исходящее письмо',
        category: 'letter',
        direction: 'outgoing',
        archivedAt: null,
      },
    ];
    render(
      <ProcessTypeCreateDialog
        defaultBaseTypeId="l-out"
        defaultCategory="letter"
        defaultDirection="outgoing"
        onClose={() => void 0}
      />,
    );
    const trigger = screen.getByRole('combobox', { name: ui.automation.fieldBase });
    expect(trigger.textContent).toContain('Исходящее письмо');

    fireEvent.change(screen.getByPlaceholderText(ui.automation.fieldNamePlaceholder), {
      target: { value: 'Письмо заказчику' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.automation.createSubmit }));
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Письмо заказчику',
        category: 'letter',
        direction: 'outgoing',
        base: { kind: 'copy', typeId: 'l-out' },
      }),
      expect.anything(),
    );
  });

  it('если defaultBaseTypeId нет среди активных типов задачи, отправляется основа simple (#1920)', () => {
    processTypesRef.current = [
      {
        id: 't-archived',
        name: 'Архивный тип',
        category: 'task',
        direction: null,
        archivedAt: '2026-01-01T00:00:00Z',
      },
    ];
    render(<ProcessTypeCreateDialog defaultBaseTypeId="t-archived" onClose={() => void 0} />);
    fireEvent.change(screen.getByPlaceholderText(ui.automation.fieldNamePlaceholder), {
      target: { value: 'Новая задача' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.automation.createSubmit }));
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'task',
        base: { kind: 'simple' },
      }),
      expect.anything(),
    );
  });
});
