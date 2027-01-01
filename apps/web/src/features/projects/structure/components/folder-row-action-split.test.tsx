// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ui,
  type FolderActionDef,
  type FolderAvailableAction,
  type ProjectNode,
} from '@nodus/contracts';

import { FolderPanelActions, FolderRowActionSplit } from './folder-row-action-split.js';

const apiMock = vi.fn();
// jsdom не реализует ResizeObserver, который использует Radix Tooltip PopperContent.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
vi.mock('../../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

const NODE = { id: 'node-1', name: 'Том КР-1' } as unknown as ProjectNode;

const KIND_ACTIONS: FolderActionDef[] = [
  {
    id: 'act-primary',
    name: 'Создать работу в папке',
    display: 'primary',
    sortOrder: 0,
    rules: { deciders: [], conditions: [], validators: [], steps: [] },
    form: { enabled: false, fields: [], comment: 'hidden' },
  },
];

describe('FolderRowActionSplit — кнопка-молния действий на строке папки (#865)', () => {
  afterEach(() => {
    cleanup();
    apiMock.mockReset();
  });

  it('рендерит компактную кнопку-молнию без фонового запроса до открытия', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const parentClick = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <div onClick={parentClick}>
          <FolderRowActionSplit
            projectId="proj-1"
            node={NODE}
            kindActions={KIND_ACTIONS}
            onRunFolderAction={vi.fn()}
          />
        </div>
      </QueryClientProvider>,
    );

    const trigger = screen.getByRole('button', { name: ui.nodeKinds.actions.menuGroupTitle });
    expect(trigger).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();

    // Глушит всплытие React-клика на строку (не открывает/не сворачивает папку).
    fireEvent.click(trigger);
    expect(parentClick).not.toHaveBeenCalled();
  });

  it('не рендерится, если у типа папки нет действий', () => {
    const client = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={client}>
        <FolderRowActionSplit
          projectId="proj-1"
          node={NODE}
          kindActions={[]}
          onRunFolderAction={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it('при открытии второй молнии автоматически закрывает предыдущую без стопки попапов', async () => {
    apiMock.mockResolvedValue({
      actions: [
        {
          id: 'a1',
          name: 'Создать работу в папке',
          display: 'primary',
          blockedBy: [],
          validators: [],
          form: null,
        },
      ],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const nodeA = { id: 'node-a', name: 'Раздел 1' } as unknown as ProjectNode;
    const nodeB = { id: 'node-b', name: 'Раздел 2' } as unknown as ProjectNode;
    render(
      <QueryClientProvider client={client}>
        <div>
          <FolderRowActionSplit
            projectId="proj-1"
            node={nodeA}
            kindActions={KIND_ACTIONS}
            onRunFolderAction={vi.fn()}
          />
          <FolderRowActionSplit
            projectId="proj-1"
            node={nodeB}
            kindActions={KIND_ACTIONS}
            onRunFolderAction={vi.fn()}
          />
        </div>
      </QueryClientProvider>,
    );

    const [firstTrigger, secondTrigger] = screen.getAllByRole('button', {
      name: ui.nodeKinds.actions.menuGroupTitle,
    });
    expect(firstTrigger).toBeTruthy();
    expect(secondTrigger).toBeTruthy();

    // Открываем первую молнию.
    fireEvent.pointerDown(firstTrigger!, { button: 0, pointerType: 'mouse' });
    fireEvent.click(firstTrigger!);
    expect(firstTrigger!.getAttribute('aria-expanded')).toBe('true');
    expect(secondTrigger!.getAttribute('aria-expanded')).toBe('false');

    // Кликаем вторую молнию — первая обязана сразу закрыться, а вторая открыться.
    fireEvent.pointerDown(secondTrigger!, { button: 0, pointerType: 'mouse' });
    fireEvent.click(secondTrigger!);
    expect(firstTrigger!.getAttribute('aria-expanded')).toBe('false');
    expect(secondTrigger!.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('menu')).toHaveLength(1);
  });

  it('FolderPanelActions ставит замок только на внешние блокеры, оставляя вводные поля без замка (#1453)', () => {
    const onRun = vi.fn();
    const actions: FolderAvailableAction[] = [
      {
        id: 'a-fields',
        name: 'Заполнить атрибуты',
        display: 'primary',
        form: null,
        validators: [],
        blockedBy: [{ kind: 'fields_required', fields: ['cf.code'] }],
        canOverride: false,
        adminBypass: false,
      },
      {
        id: 'a-ext',
        name: 'Выдать комплект',
        display: 'button',
        form: null,
        validators: [],
        blockedBy: [{ kind: 'formula', title: 'Не пройдена проверка' }],
        canOverride: false,
        adminBypass: false,
      },
    ];
    render(<FolderPanelActions actions={actions} canEdit disabled={false} onRun={onRun} />);

    const fieldsBtn = screen.getByRole('button', { name: 'Заполнить атрибуты' });
    expect(fieldsBtn.getAttribute('data-blocked')).toBeNull();
    expect(fieldsBtn.querySelector('[data-slot-lock]')).toBeNull();

    const extBtn = screen.getByRole('button', { name: 'Выдать комплект' });
    expect(extBtn.getAttribute('data-blocked')).toBe('true');
    expect(extBtn.querySelector('[data-slot-lock]')).toBeTruthy();

    fireEvent.click(fieldsBtn);
    expect(onRun).toHaveBeenCalledWith(actions[0]);
  });

  it('заблокированное действие в выпадающем меню папки не дописывает причину в строку и показывает её в Tooltip (#2089)', async () => {
    apiMock.mockResolvedValue({
      actions: [
        {
          id: 'a-ext',
          name: 'Выдать комплект',
          display: 'primary',
          form: null,
          validators: [],
          blockedBy: [{ kind: 'formula', title: 'Не пройдена проверка комплектности' }],
          canOverride: false,
          adminBypass: false,
        },
      ],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FolderRowActionSplit
          projectId="proj-1"
          node={NODE}
          kindActions={KIND_ACTIONS}
          onRunFolderAction={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const trigger = screen.getByRole('button', { name: ui.nodeKinds.actions.menuGroupTitle });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' });
    fireEvent.click(trigger);

    const item = await screen.findByRole('menuitem', { name: 'Выдать комплект' });
    expect(item.getAttribute('data-blocked')).toBe('true');
    expect(item.querySelector('[data-slot-lock]')).toBeTruthy();
    expect(item.textContent).toBe('Выдать комплект');
    expect(item.textContent).not.toContain(ui.tasks.processBlockedMissing);

    fireEvent.pointerMove(item.firstElementChild as HTMLElement);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toContain('Не пройдена проверка комплектности');
  });
});
